//! Pure-domain Z-Buffer Depth-of-Field (Bokeh) post-processing pass for the 3D software rasterizer.
//!
//! Uses exact camera-space linear depth inverted from the rasterizer's NDC depth buffer to compute
//! per-pixel Circle of Confusion (CoC) and applies a two-layer scatter-as-gather Vogel disk bokeh
//! filter in premultiplied RGBA space.
//!
//! Design properties:
//! - Completely no-op (zero allocation, zero pixel touch) when `enabled == false` or `blur_radius <= 0.01`.
//! - In-focus pixels (`|depth - focus_distance| <= focus_range * 0.5`) remain bit-exact sharp unless
//!   veiled by an out-of-focus foreground silhouette.
//! - Sharp in-focus silhouettes never bleed color onto blurred backgrounds, and blurred backgrounds
//!   never contaminate sharp in-focus foregrounds.
//! - Transparent backgrounds (`BackgroundMode::Transparent`) blur cleanly in premultiplied RGBA
//!   without dark fringes or hard silhouette clipping.

use std::thread;

use serde::{Deserialize, Serialize};

use crate::features::scene3d::domain::animation::Camera3D;
use crate::features::scene3d::domain::math::float_to_u8;
use crate::features::scene3d::domain::scene::{AlphaMode, Scene3DError};

const TILE_SIZE: usize = 8;
const MAX_DOF_PARALLEL_THREADS: usize = 8;
const GOLDEN_ANGLE_RAD: f32 = 2.399_963_2;

fn default_focus_distance() -> f32 {
    5.0
}

fn default_focus_range() -> f32 {
    1.2
}

fn default_blur_radius() -> f32 {
    4.0
}

fn default_auto_focus_subject() -> bool {
    true
}

/// Camera Depth-of-Field (Z-Buffer bokeh blur) configuration for 3D software rendering.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct DepthOfFieldConfig {
    #[serde(default)]
    pub enabled: bool,
    /// Focal plane distance from the camera in world units `[0.1, 500.0]`.
    #[serde(default = "default_focus_distance")]
    pub focus_distance: f32,
    /// Full depth width around `focus_distance` that stays sharp `[0.05, 200.0]`.
    #[serde(default = "default_focus_range")]
    pub focus_range: f32,
    /// Maximum bokeh Circle-of-Confusion radius in output pixels `[0.0, 24.0]`.
    #[serde(default = "default_blur_radius")]
    pub blur_radius: f32,
    /// When `true`, automatically focuses on the Euclidean distance from `camera.position` to `camera.target`.
    #[serde(default = "default_auto_focus_subject")]
    pub auto_focus_subject: bool,
}

impl Default for DepthOfFieldConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            focus_distance: default_focus_distance(),
            focus_range: default_focus_range(),
            blur_radius: default_blur_radius(),
            auto_focus_subject: default_auto_focus_subject(),
        }
    }
}

impl DepthOfFieldConfig {
    /// Returns `true` only when DoF will visibly blur pixels (`enabled && blur_radius > 0.01`).
    #[inline]
    pub fn is_active(&self) -> bool {
        self.enabled && self.blur_radius.is_finite() && self.blur_radius > 0.01
    }

    pub fn validate(&self) -> Result<(), Scene3DError> {
        if !self.focus_distance.is_finite() || !(0.1..=500.0).contains(&self.focus_distance) {
            return Err(Scene3DError::InvalidConfig(format!(
                "dof.focus_distance ({}) must be finite and within [0.1, 500.0]",
                self.focus_distance
            )));
        }
        if !self.focus_range.is_finite() || !(0.05..=200.0).contains(&self.focus_range) {
            return Err(Scene3DError::InvalidConfig(format!(
                "dof.focus_range ({}) must be finite and within [0.05, 200.0]",
                self.focus_range
            )));
        }
        if !self.blur_radius.is_finite() || !(0.0..=24.0).contains(&self.blur_radius) {
            return Err(Scene3DError::InvalidConfig(format!(
                "dof.blur_radius ({}) must be finite and within [0.0, 24.0]",
                self.blur_radius
            )));
        }
        Ok(())
    }

    /// Resolves the effective camera-space focus distance in world units.
    #[inline]
    pub fn resolve_focus_distance(&self, camera: &Camera3D) -> f32 {
        if self.auto_focus_subject {
            if camera.target.is_finite() && camera.position.is_finite() {
                let dx = f64::from(camera.target.x) - f64::from(camera.position.x);
                let dy = f64::from(camera.target.y) - f64::from(camera.position.y);
                let dz = f64::from(camera.target.z) - f64::from(camera.position.z);
                let dist = (dx * dx + dy * dy + dz * dz).sqrt();
                if dist.is_finite() {
                    dist.clamp(0.1, 500.0) as f32
                } else {
                    default_focus_distance()
                }
            } else {
                default_focus_distance()
            }
        } else if self.focus_distance.is_finite() {
            self.focus_distance.clamp(0.1, 500.0)
        } else {
            default_focus_distance()
        }
    }
}

/// Converts a right-handed perspective NDC depth (`[0.0, 1.0]` for `[near, far]`) back into
/// linear camera-space distance along the view axis. Uncovered pixels (`!is_finite`) return `INFINITY`.
#[inline]
pub fn ndc_z_to_camera_distance(ndc_z: f32, near: f32, far: f32) -> f32 {
    if !ndc_z.is_finite()
        || ndc_z < 0.0
        || ndc_z >= 1.0
        || !near.is_finite()
        || !far.is_finite()
        || near <= 0.0
        || far <= near
    {
        return f32::INFINITY;
    }
    let prod_f32 = far * near;
    if !prod_f32.is_finite() {
        return f32::INFINITY;
    }
    let z = f64::from(ndc_z);
    let n = f64::from(near);
    let f = f64::from(far);
    let denom = f - z * (f - n);
    if !denom.is_finite() || denom <= 1e-12 {
        far
    } else {
        let dist = ((f * n) / denom) as f32;
        if dist.is_finite() {
            dist
        } else {
            f32::INFINITY
        }
    }
}

/// Computes the Circle-of-Confusion radius in output pixels for a pixel at `linear_depth`.
///
/// Pixels within `focus_distance +/- focus_range * 0.5` return `0.0` (completely sharp).
/// Uncovered background pixels (`!linear_depth.is_finite()`) return `0.0` so empty background
/// never scatters over sharp foreground subjects.
#[inline]
pub fn compute_coc_px(
    linear_depth: f32,
    focus_distance: f32,
    focus_range: f32,
    blur_radius: f32,
) -> f32 {
    if !linear_depth.is_finite()
        || linear_depth <= 0.0
        || !focus_distance.is_finite()
        || focus_distance <= 0.0
        || !focus_range.is_finite()
        || focus_range <= 0.0
        || !blur_radius.is_finite()
        || blur_radius <= 0.01
    {
        return 0.0;
    }
    let half_range = (f64::from(focus_range) * 0.5).max(0.025);
    let dist = (f64::from(linear_depth) - f64::from(focus_distance)).abs();
    if dist <= half_range {
        return 0.0;
    }
    let excess = dist - half_range;
    let scale = f64::from(focus_range).max(0.25);
    let denom = scale + 0.35 * excess;
    let t = if denom.is_finite() && denom > 0.0 {
        (excess / denom).clamp(0.0, 1.0)
    } else {
        1.0
    };
    let clamped_blur = f64::from(blur_radius.min(24.0));
    (t * clamped_blur).max(0.0) as f32
}

#[inline]
fn smoothstep(edge0: f32, edge1: f32, x: f32) -> f32 {
    let denom = edge1 - edge0;
    if denom.abs() <= 1e-6 {
        return if x >= edge1 { 1.0 } else { 0.0 };
    }
    let t = ((x - edge0) / denom).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

#[inline]
fn disk_coverage(dist: f32, coc: f32) -> f32 {
    if coc <= 0.25 {
        return 0.0;
    }
    1.0 - smoothstep(coc - 0.65, coc + 0.65, dist)
}

#[inline]
fn unpack_premul(px: &[u8], alpha_mode: AlphaMode) -> [f32; 4] {
    const INV_255: f32 = 1.0 / 255.0;
    let r = f32::from(px[0]) * INV_255;
    let g = f32::from(px[1]) * INV_255;
    let b = f32::from(px[2]) * INV_255;
    let a = f32::from(px[3]) * INV_255;
    match alpha_mode {
        AlphaMode::Premultiplied => [r, g, b, a],
        AlphaMode::Straight => [r * a, g * a, b * a, a],
    }
}

#[inline]
fn pack_premul(col: [f32; 4], alpha_mode: AlphaMode, dst: &mut [u8]) {
    let a = col[3].clamp(0.0, 1.0);
    match alpha_mode {
        AlphaMode::Premultiplied => {
            dst[0] = float_to_u8(col[0]);
            dst[1] = float_to_u8(col[1]);
            dst[2] = float_to_u8(col[2]);
            dst[3] = float_to_u8(a);
        }
        AlphaMode::Straight => {
            if a > 1e-5 {
                let inv_a = 1.0 / a;
                dst[0] = float_to_u8(col[0] * inv_a);
                dst[1] = float_to_u8(col[1] * inv_a);
                dst[2] = float_to_u8(col[2] * inv_a);
                dst[3] = float_to_u8(a);
            } else {
                dst[0] = 0;
                dst[1] = 0;
                dst[2] = 0;
                dst[3] = 0;
            }
        }
    }
}

struct VogelTap {
    dx: f32,
    dy: f32,
    r_norm: f32,
}

fn build_vogel_taps(count: usize) -> Vec<VogelTap> {
    let mut taps = Vec::with_capacity(count);
    let inv_n = 1.0 / (count as f32);
    for k in 0..count {
        let r_norm = ((k as f32 + 0.5) * inv_n).sqrt();
        let theta = (k as f32) * GOLDEN_ANGLE_RAD;
        taps.push(VogelTap {
            dx: r_norm * theta.cos(),
            dy: r_norm * theta.sin(),
            r_norm,
        });
    }
    taps
}

/// Applies Z-Buffer Depth-of-Field post-processing in place onto `out_pixels`.
///
/// `ndc_depth` must have length `width * height` containing NDC Z values in `[0.0, 1.0]`
/// (or `f32::INFINITY` for uncovered background pixels).
#[allow(clippy::too_many_arguments)]
pub fn apply_depth_of_field_rgba(
    out_pixels: &mut [u8],
    ndc_depth: &[f32],
    width: u32,
    height: u32,
    active_rect: (u32, u32, u32, u32),
    camera: &Camera3D,
    dof: &DepthOfFieldConfig,
    alpha_mode: AlphaMode,
    allow_internal_parallel: bool,
) {
    if !dof.is_active() || width == 0 || height == 0 {
        return;
    }
    let w = width as usize;
    let h = height as usize;
    let Some(pixel_count) = w.checked_mul(h) else {
        return;
    };
    let Some(byte_count) = pixel_count.checked_mul(4) else {
        return;
    };
    if out_pixels.len() < byte_count || ndc_depth.len() < pixel_count {
        return;
    }

    let (ax0, ax1, ay0, ay1) = active_rect;
    if ax0 >= ax1 || ay0 >= ay1 {
        return;
    }
    let blur_radius = dof.blur_radius.clamp(0.0, 24.0);
    let pad = blur_radius.ceil() as u32;
    let roi_x0 = ax0.saturating_sub(pad).min(width) as usize;
    let roi_x1 = ax1.saturating_add(pad).min(width) as usize;
    let roi_y0 = ay0.saturating_sub(pad).min(height) as usize;
    let roi_y1 = ay1.saturating_add(pad).min(height) as usize;
    if roi_x0 >= roi_x1 || roi_y0 >= roi_y1 {
        return;
    }

    let roi_w = roi_x1 - roi_x0;
    let roi_h = roi_y1 - roi_y0;
    let focus_dist = dof.resolve_focus_distance(camera);
    let focus_range = if dof.focus_range.is_finite() {
        dof.focus_range.clamp(0.05, 200.0)
    } else {
        default_focus_range()
    };
    let near = camera.near;
    let far = camera.far;
    if !near.is_finite()
        || !far.is_finite()
        || near <= 0.0
        || far <= near
        || !(far * near).is_finite()
    {
        return;
    }

    // 1. Convert ROI to premultiplied RGBA, linear camera depth, and per-pixel CoC.
    let Some(roi_pixels) = roi_w.checked_mul(roi_h) else {
        return;
    };
    let mut src_premul = vec![[0.0_f32; 4]; roi_pixels];
    let mut lin_depth = vec![f32::INFINITY; roi_pixels];
    let mut coc_buf = vec![0.0_f32; roi_pixels];

    let tiles_x = roi_w.div_ceil(TILE_SIZE);
    let tiles_y = roi_h.div_ceil(TILE_SIZE);
    let Some(tile_count) = tiles_x.checked_mul(tiles_y) else {
        return;
    };
    let mut tile_max_coc = vec![0.0_f32; tile_count];
    let mut any_blur = false;

    for ry in 0..roi_h {
        let gy = roi_y0 + ry;
        let global_row = gy * w;
        let roi_row = ry * roi_w;
        let ty = ry / TILE_SIZE;
        let tile_row = ty * tiles_x;

        for rx in 0..roi_w {
            let gx = roi_x0 + rx;
            let g_idx = global_row + gx;
            let r_idx = roi_row + rx;
            let px = &out_pixels[g_idx * 4..g_idx * 4 + 4];
            src_premul[r_idx] = unpack_premul(px, alpha_mode);

            let ld = ndc_z_to_camera_distance(ndc_depth[g_idx], near, far);
            lin_depth[r_idx] = ld;
            let coc = compute_coc_px(ld, focus_dist, focus_range, blur_radius);
            coc_buf[r_idx] = coc;
            if coc > 0.25 {
                any_blur = true;
                let tx = rx / TILE_SIZE;
                let cell = &mut tile_max_coc[tile_row + tx];
                if coc > *cell {
                    *cell = coc;
                }
            }
        }
    }

    if !any_blur {
        return;
    }

    // 2. Dilate tile-max CoC by ceil(blur_radius / TILE_SIZE) so tiles adjacent to blurred
    //    foreground silhouettes gather the bleeding foreground bokeh halo cleanly.
    let tile_dilate = (blur_radius.ceil() as usize).div_ceil(TILE_SIZE);
    let mut dilated_tile_coc = vec![0.0_f32; tiles_x * tiles_y];
    for ty in 0..tiles_y {
        let ty0 = ty.saturating_sub(tile_dilate);
        let ty1 = (ty + tile_dilate).min(tiles_y - 1);
        for tx in 0..tiles_x {
            let tx0 = tx.saturating_sub(tile_dilate);
            let tx1 = (tx + tile_dilate).min(tiles_x - 1);
            let mut m = 0.0_f32;
            for ny in ty0..=ty1 {
                let row = ny * tiles_x;
                for nx in tx0..=tx1 {
                    let v = tile_max_coc[row + nx];
                    if v > m {
                        m = v;
                    }
                }
            }
            dilated_tile_coc[ty * tiles_x + tx] = m;
        }
    }

    // Precompute Vogel spiral tap tables for adaptive tap counts.
    let taps_16 = build_vogel_taps(16);
    let taps_32 = build_vogel_taps(32);
    let taps_48 = build_vogel_taps(48);
    let taps_64 = build_vogel_taps(64);

    let parallel_threads = if allow_internal_parallel && roi_h >= 64 {
        thread::available_parallelism()
            .map(|n| n.get().min(MAX_DOF_PARALLEL_THREADS))
            .unwrap_or(1)
            .min((roi_h / 16).max(1))
    } else {
        1
    };

    let Some(row_bytes) = w.checked_mul(4) else {
        return;
    };
    let active_out_slice = &mut out_pixels[roi_y0 * row_bytes..roi_y1 * row_bytes];

    if parallel_threads <= 1 {
        filter_dof_band(
            0,
            roi_h,
            roi_x0,
            roi_w,
            roi_h,
            w,
            tiles_x,
            &src_premul,
            &lin_depth,
            &coc_buf,
            &dilated_tile_coc,
            &taps_16,
            &taps_32,
            &taps_48,
            &taps_64,
            alpha_mode,
            active_out_slice,
        );
    } else {
        let rows_per_band = roi_h.div_ceil(parallel_threads);
        let src_ref = &src_premul;
        let depth_ref = &lin_depth;
        let coc_ref = &coc_buf;
        let tile_ref = &dilated_tile_coc;
        let t16 = &taps_16;
        let t32 = &taps_32;
        let t48 = &taps_48;
        let t64 = &taps_64;

        thread::scope(|scope| {
            let mut remaining = active_out_slice;
            let mut cur_ry = 0usize;
            while cur_ry < roi_h && !remaining.is_empty() {
                let band_h = rows_per_band.min(roi_h - cur_ry);
                let (band_slice, rest) = remaining.split_at_mut(band_h * row_bytes);
                let ry0 = cur_ry;
                let ry1 = cur_ry + band_h;
                cur_ry = ry1;
                remaining = rest;

                scope.spawn(move || {
                    filter_dof_band(
                        ry0, ry1, roi_x0, roi_w, roi_h, w, tiles_x, src_ref, depth_ref, coc_ref,
                        tile_ref, t16, t32, t48, t64, alpha_mode, band_slice,
                    );
                });
            }
        });
    }
}

#[allow(clippy::too_many_arguments)]
fn filter_dof_band(
    ry_start: usize,
    ry_end: usize,
    roi_x0: usize,
    roi_w: usize,
    roi_h: usize,
    global_w: usize,
    tiles_x: usize,
    src_premul: &[[f32; 4]],
    lin_depth: &[f32],
    coc_buf: &[f32],
    dilated_tile_coc: &[f32],
    taps_16: &[VogelTap],
    taps_32: &[VogelTap],
    taps_48: &[VogelTap],
    taps_64: &[VogelTap],
    alpha_mode: AlphaMode,
    band_out_pixels: &mut [u8],
) {
    let max_rx = (roi_w - 1) as i32;
    let max_ry = (roi_h - 1) as i32;

    for ry in ry_start..ry_end {
        let roi_row = ry * roi_w;
        let tile_row = (ry / TILE_SIZE) * tiles_x;
        let out_row = ((ry - ry_start) * global_w + roi_x0) * 4;

        for rx in 0..roi_w {
            let max_coc = dilated_tile_coc[tile_row + (rx / TILE_SIZE)];
            if max_coc <= 0.25 {
                continue;
            }

            let center_idx = roi_row + rx;
            let z_p = lin_depth[center_idx];
            let c_p = coc_buf[center_idx];
            let col_p = src_premul[center_idx];

            // Choose gather radius & tap density adaptively for speed + smoothness.
            let gather_r = max_coc.max(c_p);
            let taps = if gather_r <= 2.5 {
                taps_16
            } else if gather_r <= 5.5 {
                taps_32
            } else if gather_r <= 11.0 {
                taps_48
            } else {
                taps_64
            };
            let inv_taps = 1.0 / (taps.len() as f32);
            let z_eps = if z_p.is_finite() {
                (z_p * 0.015).max(0.04)
            } else {
                0.04
            };

            let mut bg_col = col_p;
            let mut bg_w = 1.0_f32;
            let mut fg_col = [0.0_f32; 4];
            let mut fg_w = 0.0_f32;

            let rx_i = rx as i32;
            let ry_i = ry as i32;

            for tap in taps {
                let dist = tap.r_norm * gather_r;
                let sx = (rx_i + (tap.dx * gather_r).round() as i32).clamp(0, max_rx) as usize;
                let sy = (ry_i + (tap.dy * gather_r).round() as i32).clamp(0, max_ry) as usize;
                let q_idx = sy * roi_w + sx;

                let z_q = lin_depth[q_idx];
                let c_q = coc_buf[q_idx];
                let col_q = src_premul[q_idx];

                if z_q < z_p - z_eps {
                    // Neighbor is strictly closer than center: foreground bokeh scatters over center
                    // only when neighbor's own blur disk reaches center (`dist <= c_q`).
                    let cov = disk_coverage(dist, c_q);
                    if cov > 0.0 {
                        let ratio = gather_r / c_q.max(1.0);
                        let area_w = cov * (ratio * ratio) * inv_taps;
                        fg_col[0] += col_q[0] * area_w;
                        fg_col[1] += col_q[1] * area_w;
                        fg_col[2] += col_q[2] * area_w;
                        fg_col[3] += col_q[3] * area_w;
                        fg_w += area_w;
                    }
                } else if c_p > 0.25 {
                    // Neighbor is at same surface or behind center: gather using center's own CoC.
                    let cov = disk_coverage(dist, c_p);
                    if cov > 0.0 {
                        bg_col[0] += col_q[0] * cov;
                        bg_col[1] += col_q[1] * cov;
                        bg_col[2] += col_q[2] * cov;
                        bg_col[3] += col_q[3] * cov;
                        bg_w += cov;
                    }
                }
            }

            let inv_bg_w = 1.0 / bg_w;
            let bg_res = [
                bg_col[0] * inv_bg_w,
                bg_col[1] * inv_bg_w,
                bg_col[2] * inv_bg_w,
                bg_col[3] * inv_bg_w,
            ];

            let out_col = if fg_w > 1e-5 {
                let fg_scale = if fg_w > 1.0 { 1.0 / fg_w } else { 1.0 };
                let f0 = fg_col[0] * fg_scale;
                let f1 = fg_col[1] * fg_scale;
                let f2 = fg_col[2] * fg_scale;
                let fa = (fg_col[3] * fg_scale).clamp(0.0, 1.0);
                let inv_fa = 1.0 - fa;
                [
                    f0 + bg_res[0] * inv_fa,
                    f1 + bg_res[1] * inv_fa,
                    f2 + bg_res[2] * inv_fa,
                    fa + bg_res[3] * inv_fa,
                ]
            } else {
                bg_res
            };

            let dst = &mut band_out_pixels[out_row + rx * 4..out_row + rx * 4 + 4];
            pack_premul(out_col, alpha_mode, dst);
        }
    }
}
