//! 多層撮影（2.5D カメラ・多層視差・被写界深度ピント移動）の単一描画器および FFmpeg ストリーミング供給器。
//!
//! 確認再生（`frame_renderer`）と実動画書き出し（`ffmpeg_exporter`）の両方が
//! [`render_depth_camera_stage_rgba`] を共有することで、前景・人物・背景の視差・前後遮蔽・ピント移動を
//! プレビュー PNG・`.sht` 保存再読込・納品 MP4 で完全に一致させる。

use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File, OpenOptions};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};

use image::RgbaImage;

use super::particle_renderer::render_particle_layers_frame_rgba_rational;
use crate::features::timeline::application::ports::TimelineModel3dRendererPort;
use crate::features::timeline::domain::{
    apply_clip_color_pipeline_rgba, apply_clip_keyer_rgba_scaled, compute_depth_coc_px,
    compute_plane_depths_at_pose, film_grain_frame_seed, is_model3d_path,
    map_clip_output_to_source_sec, ClipAdvancedColorSpec, ClipColorAdjustment, ClipDepthPlaneSpec,
    ClipFitMode, ClipKeyerSpec, ClipTransform, CustomLutEntry, DepthCameraBasis, DepthCameraSpec,
    DepthPlaneGeometry, KeyframeProperty, Model3dClipSpec, ParticleLayer, ParticleLayerDepth,
    RationalFps, TimelineError, TimelineFrameSpec, TimelineRenderPlan, VideoLayerPlan,
    DEPTH_CAMERA_NEAR,
};
use crate::media_binaries::{resolve_media_binary, MediaBinary};

static DEPTH_CAMERA_FIFO_COUNTER: AtomicU64 = AtomicU64::new(1);

/// 2.5D 多層カメラステージへ渡す 1 枚の有効奥行き面入力。
pub struct DepthStagePlaneInput<'a> {
    pub clip_id: &'a str,
    pub track_order: usize,
    pub source_path: &'a str,
    pub is_still_image: bool,
    pub source_time_sec: f64,
    pub model3d: Option<&'a Model3dClipSpec>,
    pub model3d_local_ms: f64,
    pub transform: &'a ClipTransform,
    pub adjustment: &'a ClipColorAdjustment,
    pub fit_mode: ClipFitMode,
    pub advanced_color: Option<&'a ClipAdvancedColorSpec>,
    pub keyer: Option<&'a ClipKeyerSpec>,
    pub depth_plane: &'a ClipDepthPlaneSpec,
}

/// 多層カメラステージ内（`track_order == 0` 面描画直後）へ統合合成する背面パーティクル指定。
pub struct DepthBehindParticles<'a> {
    pub layers: &'a [ParticleLayer],
    pub frame_index: u64,
    pub rate: RationalFps,
    pub scale: f64,
}

/// 確認再生用キャンバスへ、指定フレームの 2.5D 多層カメラステージを直接合成する。
pub fn composite_depth_camera_stage_onto_canvas(
    canvas: &mut RgbaImage,
    spec: &TimelineFrameSpec,
    depth_camera: &DepthCameraSpec,
    behind_particles: Option<DepthBehindParticles<'_>>,
    model3d_renderer: Option<&dyn TimelineModel3dRendererPort>,
    active_clip_ids: &mut Vec<String>,
) -> Result<(), TimelineError> {
    let mut planes = Vec::new();
    for layer in &spec.layers {
        let Some(ref plane) = layer.depth_plane else {
            continue;
        };
        if !plane.enabled {
            continue;
        }
        let source_time_sec = layer
            .source_time_sec
            .unwrap_or_else(|| f64::from(layer.source_time_ms) / 1_000.0);
        planes.push(DepthStagePlaneInput {
            clip_id: &layer.clip_id,
            track_order: layer.track_order,
            source_path: &layer.source_path,
            is_still_image: layer.is_still_image,
            source_time_sec,
            model3d: layer.model3d.as_ref(),
            model3d_local_ms: f64::from(layer.local_time_ms),
            transform: &layer.transform,
            adjustment: &layer.adjustment,
            fit_mode: layer.fit_mode,
            advanced_color: layer.advanced_color.as_ref(),
            keyer: layer.keyer.as_ref(),
            depth_plane: plane,
        });
    }
    if planes.is_empty() {
        return Ok(());
    }

    let mut image_cache = HashMap::new();
    let frame_seed = film_grain_frame_seed(spec.time_ms, spec.fps);
    if let Some(rendered) = render_depth_camera_stage_rgba(
        depth_camera,
        &planes,
        behind_particles,
        f64::from(spec.time_ms),
        spec.width,
        spec.height,
        spec.preview_scale,
        &spec.custom_luts,
        frame_seed,
        model3d_renderer,
        &mut image_cache,
    )? {
        composite_straight_rgba_over(canvas, &rendered);
        for plane in &planes {
            active_clip_ids.push(plane.clip_id.to_string());
        }
    }
    Ok(())
}

fn render_behind_particles_only(
    behind_particles: Option<DepthBehindParticles<'_>>,
    width: u32,
    height: u32,
) -> Result<Option<RgbaImage>, TimelineError> {
    let Some(bp) = behind_particles else {
        return Ok(None);
    };
    render_particle_layers_frame_rgba_rational(
        bp.layers,
        ParticleLayerDepth::Behind,
        bp.frame_index,
        bp.rate,
        width,
        height,
        bp.scale,
    )
}

/// 共有 2.5D カメラで全有効奥行き面（前景・人物・背景等）を透視投影・奥行き順遮蔽・被写界深度ボケ付きで合成する。
#[allow(clippy::too_many_arguments)]
pub fn render_depth_camera_stage_rgba(
    camera: &DepthCameraSpec,
    planes: &[DepthStagePlaneInput<'_>],
    behind_particles: Option<DepthBehindParticles<'_>>,
    time_ms: f64,
    width: u32,
    height: u32,
    preview_scale: f64,
    custom_luts: &BTreeMap<String, CustomLutEntry>,
    frame_seed: i32,
    model3d_renderer: Option<&dyn TimelineModel3dRendererPort>,
    image_cache: &mut HashMap<String, Arc<RgbaImage>>,
) -> Result<Option<RgbaImage>, TimelineError> {
    if !camera.enabled || width == 0 || height == 0 {
        return Ok(None);
    }
    if planes.is_empty() {
        return render_behind_particles_only(behind_particles, width, height);
    }

    let safe_scale = if preview_scale.is_finite() && preview_scale > 0.0 {
        preview_scale.clamp(1e-3, 16.0)
    } else {
        1.0
    };

    let pose = camera.evaluate_camera_pose_at_ms(time_ms);
    let basis = DepthCameraBasis::from_pose(pose, width, height);

    let mut plane_spec_map = BTreeMap::new();
    for p in planes {
        if p.depth_plane.enabled {
            plane_spec_map.insert(p.clip_id.to_string(), p.depth_plane.clone());
        }
    }
    let plane_depths = compute_plane_depths_at_pose(pose, &plane_spec_map, width, height);
    let eval_cam = camera.evaluate_at_ms(time_ms, &plane_depths);

    // 各奥行き面の幾何・カメラ空間中心距離を算出し、奥（距離大）→ 手前（距離小）へ厳密ソート。
    struct PreparedPlane<'a> {
        input: &'a DepthStagePlaneInput<'a>,
        geom: DepthPlaneGeometry,
        center_depth: f64,
    }

    let mut prepared: Vec<PreparedPlane<'_>> = Vec::with_capacity(planes.len());
    for input in planes {
        if !input.depth_plane.enabled {
            continue;
        }
        let geom = DepthPlaneGeometry::from_spec(input.depth_plane, width, height);
        let center_depth = basis.linear_depth_of_point(geom.center);
        if !center_depth.is_finite() || center_depth <= DEPTH_CAMERA_NEAR * 0.5 {
            continue;
        }
        prepared.push(PreparedPlane {
            input,
            geom,
            center_depth,
        });
    }

    if prepared.is_empty() {
        return render_behind_particles_only(behind_particles, width, height);
    }

    // 奥→手前（center_depth 降順）。同一奥行き時はトラック順・クリップ ID 昇順で安定化。
    prepared.sort_by(|a, b| {
        b.center_depth
            .total_cmp(&a.center_depth)
            .then_with(|| a.input.track_order.cmp(&b.input.track_order))
            .then_with(|| a.input.clip_id.cmp(b.input.clip_id))
    });

    let w_usize = width as usize;
    let h_usize = height as usize;
    let mut stage_premul = vec![[0.0_f32; 4]; w_usize * h_usize];

    let scaled_max_blur = if eval_cam.dof_enabled {
        (eval_cam.blur_radius * safe_scale).clamp(0.0, 48.0)
    } else {
        0.0
    };

    let last_track_zero_idx = if behind_particles.is_some() {
        prepared
            .iter()
            .rposition(|item| item.input.track_order == 0)
    } else {
        None
    };
    let mut behind_composited = false;
    let composite_behind_now = |stage: &mut [[f32; 4]],
                                behind: &Option<DepthBehindParticles<'_>>|
     -> Result<(), TimelineError> {
        let Some(bp) = behind else {
            return Ok(());
        };
        if let Some(img) = render_particle_layers_frame_rgba_rational(
            bp.layers,
            ParticleLayerDepth::Behind,
            bp.frame_index,
            bp.rate,
            width,
            height,
            bp.scale,
        )? {
            composite_straight_rgba_over_premul(stage, &img);
        }
        Ok(())
    };

    for (item_idx, item) in prepared.iter().enumerate() {
        // track_order == 0 の面が非表示（opacity=0 や画面外）でスキップされても、
        // 上位奥行き面を描く前に必ず背面パーティクルを合成する。
        if behind_particles.is_some()
            && !behind_composited
            && last_track_zero_idx.is_none_or(|last_idx| item_idx > last_idx)
        {
            composite_behind_now(&mut stage_premul, &behind_particles)?;
            behind_composited = true;
        }
        let opacity = item.input.transform.opacity.clamp(0.0, 1.0) as f32;
        if opacity <= 1e-4 {
            continue;
        }

        let Some(src_img) = load_plane_source_rgba(
            item.input,
            width,
            height,
            safe_scale,
            custom_luts,
            frame_seed,
            model3d_renderer,
            image_cache,
        )?
        else {
            continue;
        };

        let is_tilted = item.input.depth_plane.is_tilted();
        let uniform_coc = if eval_cam.dof_enabled && scaled_max_blur > 0.01 && !is_tilted {
            compute_depth_coc_px(
                item.center_depth,
                eval_cam.focus_distance,
                eval_cam.focus_range,
                scaled_max_blur,
            )
        } else {
            0.0
        };

        let blur_pad_px = if eval_cam.dof_enabled && scaled_max_blur > 0.01 {
            let eff_coc = if is_tilted {
                scaled_max_blur
            } else {
                uniform_coc
            };
            (eff_coc * 1.5).ceil() as u32
        } else {
            0
        };

        let Some((x0, y0, x1, y1)) =
            item.geom
                .projected_screen_bounds(&basis, width, height, blur_pad_px)
        else {
            continue;
        };

        let roi_w = (x1 - x0) as usize;
        let roi_h = (y1 - y0) as usize;
        if roi_w == 0 || roi_h == 0 {
            continue;
        }

        let src_w = src_img.width() as f64;
        let src_h = src_img.height() as f64;
        let plane_aspect = f64::from(width) / f64::from(height);
        let src_aspect = (src_w / src_h.max(1.0)).max(1e-4);
        let (uv_scale_x, uv_scale_y) = match item.input.fit_mode {
            ClipFitMode::Contain => {
                if src_aspect > plane_aspect {
                    (1.0, src_aspect / plane_aspect)
                } else {
                    (plane_aspect / src_aspect, 1.0)
                }
            }
            ClipFitMode::Cover => {
                if src_aspect > plane_aspect {
                    (plane_aspect / src_aspect, 1.0)
                } else {
                    (1.0, src_aspect / plane_aspect)
                }
            }
        };

        let mut roi_premul = vec![[0.0_f32; 4]; roi_w * roi_h];
        let mut roi_depth = if is_tilted && eval_cam.dof_enabled && scaled_max_blur > 0.01 {
            vec![f32::INFINITY; roi_w * roi_h]
        } else {
            Vec::new()
        };

        let src_raw = src_img.as_raw();
        let src_w_usize = src_img.width() as usize;
        let src_h_usize = src_img.height() as usize;
        let edge_u = (1.0 / src_w.max(1.0)).min(0.02);
        let edge_v = (1.0 / src_h.max(1.0)).min(0.02);

        for ry in 0..roi_h {
            let py = f64::from(y0 + ry as u32);
            let row_off = ry * roi_w;
            for rx in 0..roi_w {
                let px = f64::from(x0 + rx as u32);
                let ray = basis.pixel_ray_world(px, py, width, height);
                let Some((u_plane, v_plane, z_cam)) = item.geom.intersect_ray(basis.position, ray)
                else {
                    continue;
                };

                let u_img = (u_plane - 0.5) * uv_scale_x + 0.5;
                let v_img = (v_plane - 0.5) * uv_scale_y + 0.5;
                if u_img < -edge_u
                    || u_img > 1.0 + edge_u
                    || v_img < -edge_v
                    || v_img > 1.0 + edge_v
                {
                    continue;
                }

                let edge_alpha_u = smooth_unit_coverage(u_img, edge_u);
                let edge_alpha_v = smooth_unit_coverage(v_img, edge_v);
                let edge_alpha = (edge_alpha_u * edge_alpha_v) as f32;
                if edge_alpha <= 1e-4 {
                    continue;
                }

                let sampled = sample_rgba_premul_bilinear(
                    src_raw,
                    src_w_usize,
                    src_h_usize,
                    u_img.clamp(0.0, 1.0),
                    v_img.clamp(0.0, 1.0),
                );
                let mult = opacity * edge_alpha;
                let a = (sampled[3] * mult).clamp(0.0, 1.0);
                if a <= 1e-5 {
                    continue;
                }
                roi_premul[row_off + rx] =
                    [sampled[0] * mult, sampled[1] * mult, sampled[2] * mult, a];
                if !roi_depth.is_empty() {
                    roi_depth[row_off + rx] = z_cam as f32;
                }
            }
        }

        if eval_cam.dof_enabled && scaled_max_blur > 0.01 {
            if !is_tilted {
                if uniform_coc > 0.15 {
                    let sigma = (uniform_coc * 0.5) as f32;
                    gaussian_blur_premul_separable(&mut roi_premul, roi_w, roi_h, sigma);
                }
            } else if !roi_depth.is_empty() {
                roi_premul = gaussian_blur_premul_variable_depth(
                    &roi_premul,
                    &roi_depth,
                    roi_w,
                    roi_h,
                    eval_cam.focus_distance,
                    eval_cam.focus_range,
                    scaled_max_blur,
                );
            }
        }

        // Premultiplied alpha-over onto stage canvas.
        for ry in 0..roi_h {
            let gy = (y0 as usize) + ry;
            let dst_row = gy * w_usize + (x0 as usize);
            let src_row = ry * roi_w;
            for rx in 0..roi_w {
                let s = roi_premul[src_row + rx];
                if s[3] <= 1e-5 {
                    continue;
                }
                let d = &mut stage_premul[dst_row + rx];
                let inv_a = 1.0 - s[3].clamp(0.0, 1.0);
                d[0] = s[0] + d[0] * inv_a;
                d[1] = s[1] + d[1] * inv_a;
                d[2] = s[2] + d[2] * inv_a;
                d[3] = (s[3] + d[3] * inv_a).clamp(0.0, 1.0);
            }
        }

        if Some(item_idx) == last_track_zero_idx && !behind_composited {
            composite_behind_now(&mut stage_premul, &behind_particles)?;
            behind_composited = true;
        }
    }

    if behind_particles.is_some() && !behind_composited {
        composite_behind_now(&mut stage_premul, &behind_particles)?;
    }

    let mut out_raw = vec![0u8; w_usize * h_usize * 4];
    for (dst, src) in out_raw
        .as_chunks_mut::<4>()
        .0
        .iter_mut()
        .zip(stage_premul.iter())
    {
        let a = src[3].clamp(0.0, 1.0);
        if a > 1e-5 {
            let inv_a = 1.0 / a;
            dst[0] = ((src[0] * inv_a).clamp(0.0, 1.0) * 255.0).round() as u8;
            dst[1] = ((src[1] * inv_a).clamp(0.0, 1.0) * 255.0).round() as u8;
            dst[2] = ((src[2] * inv_a).clamp(0.0, 1.0) * 255.0).round() as u8;
            dst[3] = (a * 255.0).round() as u8;
        }
    }

    let img = RgbaImage::from_raw(width, height, out_raw).ok_or_else(|| {
        TimelineError::Preview("多層カメラ RGBA バッファの組み立てに失敗しました".to_string())
    })?;
    Ok(Some(img))
}

#[inline]
fn smooth_unit_coverage(coord: f64, feather: f64) -> f64 {
    if feather <= 1e-9 {
        return if (0.0..=1.0).contains(&coord) {
            1.0
        } else {
            0.0
        };
    }
    let lo = ((coord + feather) / (2.0 * feather)).clamp(0.0, 1.0);
    let hi = ((1.0 + feather - coord) / (2.0 * feather)).clamp(0.0, 1.0);
    lo.min(hi)
}

#[inline]
fn sample_rgba_premul_bilinear(raw: &[u8], w: usize, h: usize, u: f64, v: f64) -> [f32; 4] {
    const INV_255: f32 = 1.0 / 255.0;
    if w == 0 || h == 0 {
        return [0.0; 4];
    }
    let fx = (u * (w as f64) - 0.5).clamp(0.0, (w.saturating_sub(1)) as f64);
    let fy = (v * (h as f64) - 0.5).clamp(0.0, (h.saturating_sub(1)) as f64);
    let x0 = fx.floor() as usize;
    let y0 = fy.floor() as usize;
    let x1 = (x0 + 1).min(w - 1);
    let y1 = (y0 + 1).min(h - 1);
    let tx = (fx - x0 as f64) as f32;
    let ty = (fy - y0 as f64) as f32;

    let read_premul = |x: usize, y: usize| -> [f32; 4] {
        let idx = (y * w + x) * 4;
        let a = f32::from(raw[idx + 3]) * INV_255;
        [
            f32::from(raw[idx]) * INV_255 * a,
            f32::from(raw[idx + 1]) * INV_255 * a,
            f32::from(raw[idx + 2]) * INV_255 * a,
            a,
        ]
    };

    let c00 = read_premul(x0, y0);
    let c10 = read_premul(x1, y0);
    let c01 = read_premul(x0, y1);
    let c11 = read_premul(x1, y1);

    let w00 = (1.0 - tx) * (1.0 - ty);
    let w10 = tx * (1.0 - ty);
    let w01 = (1.0 - tx) * ty;
    let w11 = tx * ty;

    [
        c00[0] * w00 + c10[0] * w10 + c01[0] * w01 + c11[0] * w11,
        c00[1] * w00 + c10[1] * w10 + c01[1] * w01 + c11[1] * w11,
        c00[2] * w00 + c10[2] * w10 + c01[2] * w01 + c11[2] * w11,
        c00[3] * w00 + c10[3] * w10 + c01[3] * w01 + c11[3] * w11,
    ]
}

fn build_gaussian_kernel_1d(sigma: f32) -> (usize, Vec<f32>) {
    let radius = (sigma * 2.5).ceil().clamp(1.0, 64.0) as usize;
    let mut kernel = Vec::with_capacity(radius * 2 + 1);
    let inv_two_sigma2 = 1.0 / (2.0 * sigma * sigma).max(1e-6);
    let mut sum = 0.0_f32;
    for i in -(radius as isize)..=(radius as isize) {
        let d = i as f32;
        let w = (-d * d * inv_two_sigma2).exp();
        kernel.push(w);
        sum += w;
    }
    let inv_sum = 1.0 / sum.max(1e-6);
    for w in &mut kernel {
        *w *= inv_sum;
    }
    (radius, kernel)
}

fn gaussian_blur_premul_separable(buf: &mut [[f32; 4]], w: usize, h: usize, sigma: f32) {
    if sigma <= 0.1 || w == 0 || h == 0 {
        return;
    }
    let (radius, kernel) = build_gaussian_kernel_1d(sigma);
    let r_i = radius as isize;
    let max_x = (w - 1) as isize;
    let max_y = (h - 1) as isize;

    let mut tmp = vec![[0.0_f32; 4]; w * h];
    for y in 0..h {
        let row = y * w;
        for x in 0..w {
            let mut acc = [0.0_f32; 4];
            let xi = x as isize;
            for (k_idx, &kw) in kernel.iter().enumerate() {
                let sx = (xi + (k_idx as isize) - r_i).clamp(0, max_x) as usize;
                let p = buf[row + sx];
                acc[0] += p[0] * kw;
                acc[1] += p[1] * kw;
                acc[2] += p[2] * kw;
                acc[3] += p[3] * kw;
            }
            tmp[row + x] = acc;
        }
    }

    for y in 0..h {
        let yi = y as isize;
        let row = y * w;
        for x in 0..w {
            let mut acc = [0.0_f32; 4];
            for (k_idx, &kw) in kernel.iter().enumerate() {
                let sy = (yi + (k_idx as isize) - r_i).clamp(0, max_y) as usize;
                let p = tmp[sy * w + x];
                acc[0] += p[0] * kw;
                acc[1] += p[1] * kw;
                acc[2] += p[2] * kw;
                acc[3] += p[3] * kw;
            }
            buf[row + x] = acc;
        }
    }
}

fn gaussian_blur_premul_variable_depth(
    src: &[[f32; 4]],
    depth: &[f32],
    w: usize,
    h: usize,
    focus_distance: f64,
    focus_range: f64,
    max_blur_radius: f64,
) -> Vec<[f32; 4]> {
    let mut out = vec![[0.0_f32; 4]; w * h];
    let max_x = (w - 1) as isize;
    let max_y = (h - 1) as isize;

    for y in 0..h {
        let row = y * w;
        for x in 0..w {
            let idx = row + x;
            let d = f64::from(depth[idx]);
            if !d.is_finite() {
                out[idx] = src[idx];
                continue;
            }
            let coc = compute_depth_coc_px(d, focus_distance, focus_range, max_blur_radius);
            if coc <= 0.15 {
                out[idx] = src[idx];
                continue;
            }
            let sigma = (coc * 0.5) as f32;
            let radius = (sigma * 2.2).ceil().clamp(1.0, 24.0) as isize;
            let inv_two_sigma2 = 1.0 / (2.0 * sigma * sigma).max(1e-6);
            let mut acc = [0.0_f32; 4];
            let mut w_sum = 0.0_f32;
            let xi = x as isize;
            let yi = y as isize;
            for dy in -radius..=radius {
                let sy = (yi + dy).clamp(0, max_y) as usize;
                let s_row = sy * w;
                let dy2 = (dy * dy) as f32;
                for dx in -radius..=radius {
                    let dist2 = (dx * dx) as f32 + dy2;
                    let kw = (-dist2 * inv_two_sigma2).exp();
                    let sx = (xi + dx).clamp(0, max_x) as usize;
                    let p = src[s_row + sx];
                    acc[0] += p[0] * kw;
                    acc[1] += p[1] * kw;
                    acc[2] += p[2] * kw;
                    acc[3] += p[3] * kw;
                    w_sum += kw;
                }
            }
            let inv_w = 1.0 / w_sum.max(1e-6);
            out[idx] = [
                acc[0] * inv_w,
                acc[1] * inv_w,
                acc[2] * inv_w,
                acc[3] * inv_w,
            ];
        }
    }
    out
}

#[allow(clippy::too_many_arguments)]
fn load_plane_source_rgba(
    plane: &DepthStagePlaneInput<'_>,
    stage_width: u32,
    stage_height: u32,
    preview_scale: f64,
    custom_luts: &BTreeMap<String, CustomLutEntry>,
    frame_seed: i32,
    model3d_renderer: Option<&dyn TimelineModel3dRendererPort>,
    image_cache: &mut HashMap<String, Arc<RgbaImage>>,
) -> Result<Option<Arc<RgbaImage>>, TimelineError> {
    let base_img: Arc<RgbaImage> = if plane.model3d.is_some() || is_model3d_path(plane.source_path)
    {
        let Some(renderer) = model3d_renderer else {
            return Ok(None);
        };
        let default_spec = Model3dClipSpec::default();
        let spec = plane.model3d.unwrap_or(&default_spec);
        let rgba = renderer.render_model3d_frame_rgba(
            plane.source_path,
            spec,
            plane.model3d_local_ms,
            stage_width,
            stage_height,
        )?;
        let expected_len = (stage_width as usize) * (stage_height as usize) * 4;
        let actual_len = rgba.len();
        let img = RgbaImage::from_raw(stage_width, stage_height, rgba).ok_or_else(|| {
            TimelineError::Preview(format!(
                "奥行きステージの 3D 描画バッファ長が不正です: expected={expected_len}, actual={actual_len} ({stage_width}x{stage_height})"
            ))
        })?;
        Arc::new(img)
    } else if plane.is_still_image {
        if let Some(cached) = image_cache.get(plane.source_path) {
            Arc::clone(cached)
        } else {
            let Ok(decoded) =
                crate::shared::image_io::decode_image_file(Path::new(plane.source_path))
            else {
                return Ok(None);
            };
            let loaded = Arc::new(decoded.to_rgba8());
            image_cache.insert(plane.source_path.to_string(), Arc::clone(&loaded));
            loaded
        }
    } else {
        let Some(frame) =
            extract_video_frame_rgba_for_depth(plane.source_path, plane.source_time_sec)
        else {
            return Ok(None);
        };
        Arc::new(frame)
    };

    let needs_crop = plane.transform.crop_x > 1e-4
        || plane.transform.crop_y > 1e-4
        || plane.transform.crop_width < 0.999_9
        || plane.transform.crop_height < 0.999_9;
    let needs_color = *plane.adjustment != ClipColorAdjustment::default()
        || plane
            .advanced_color
            .is_some_and(ClipAdvancedColorSpec::is_active);
    let needs_keyer = plane.keyer.is_some_and(ClipKeyerSpec::is_active);

    if !needs_crop && !needs_color && !needs_keyer {
        return Ok(Some(base_img));
    }

    let mut working = if needs_crop {
        let sw = base_img.width();
        let sh = base_img.height();
        let cx = ((plane.transform.crop_x.clamp(0.0, 0.99) * f64::from(sw)).round() as u32)
            .min(sw.saturating_sub(1));
        let cy = ((plane.transform.crop_y.clamp(0.0, 0.99) * f64::from(sh)).round() as u32)
            .min(sh.saturating_sub(1));
        let cw = ((plane.transform.crop_width.clamp(0.01, 1.0) * f64::from(sw)).round() as u32)
            .max(1)
            .min(sw.saturating_sub(cx).max(1));
        let ch = ((plane.transform.crop_height.clamp(0.01, 1.0) * f64::from(sh)).round() as u32)
            .max(1)
            .min(sh.saturating_sub(cy).max(1));
        image::imageops::crop_imm(base_img.as_ref(), cx, cy, cw, ch).to_image()
    } else {
        (*base_img).clone()
    };

    if needs_keyer {
        if let Some(keyer) = plane.keyer {
            let w = working.width();
            let h = working.height();
            apply_clip_keyer_rgba_scaled(working.as_mut(), w, h, keyer, preview_scale);
        }
    }

    if needs_color {
        let w = working.width();
        let h = working.height();
        apply_clip_color_pipeline_rgba(
            working.as_mut(),
            w,
            h,
            plane.adjustment,
            plane.advanced_color,
            custom_luts,
            frame_seed,
            false,
        );
    }

    Ok(Some(Arc::new(working)))
}

fn extract_video_frame_rgba_for_depth(
    source_path: &str,
    source_time_sec: f64,
) -> Option<RgbaImage> {
    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).ok()?;
    let seek_sec = source_time_sec.max(0.0);
    let _ffmpeg_guard = crate::shared::observability::enter_ffmpeg_process();
    let output = Command::new(&ffmpeg.path)
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            &format!("{seek_sec:.6}"),
            "-i",
            source_path,
            "-frames:v",
            "1",
            "-f",
            "image2pipe",
            "-vcodec",
            "png",
            "-",
        ])
        .output()
        .ok()?;
    if !output.status.success() || output.stdout.is_empty() {
        return None;
    }
    image::load_from_memory(&output.stdout)
        .ok()
        .map(|img| img.to_rgba8())
}

fn composite_straight_rgba_over_premul(dst_premul: &mut [[f32; 4]], src: &RgbaImage) {
    const INV_255: f32 = 1.0 / 255.0;
    for (d, s) in dst_premul
        .iter_mut()
        .zip(src.as_raw().as_chunks::<4>().0.iter())
    {
        let sa = f32::from(s[3]) * INV_255;
        if sa <= 1e-5 {
            continue;
        }
        let inv_a = 1.0 - sa.clamp(0.0, 1.0);
        d[0] = f32::from(s[0]) * INV_255 * sa + d[0] * inv_a;
        d[1] = f32::from(s[1]) * INV_255 * sa + d[1] * inv_a;
        d[2] = f32::from(s[2]) * INV_255 * sa + d[2] * inv_a;
        d[3] = (sa + d[3] * inv_a).clamp(0.0, 1.0);
    }
}

fn composite_straight_rgba_over(dst: &mut RgbaImage, src: &RgbaImage) {
    let dst_raw = dst.as_mut();
    let src_raw = src.as_raw();
    debug_assert_eq!(dst_raw.len(), src_raw.len());
    for (d, s) in dst_raw
        .as_chunks_mut::<4>()
        .0
        .iter_mut()
        .zip(src_raw.as_chunks::<4>().0.iter())
    {
        let sa = f32::from(s[3]) / 255.0;
        if sa <= 0.0 {
            continue;
        }
        if sa >= 1.0 {
            d.copy_from_slice(s);
            continue;
        }
        let da = f32::from(d[3]) / 255.0;
        let out_a = sa + da * (1.0 - sa);
        if out_a <= 1e-6 {
            d.copy_from_slice(&[0, 0, 0, 0]);
            continue;
        }
        let inv_out = 1.0 / out_a;
        for c in 0..3 {
            let sr = f32::from(s[c]) / 255.0;
            let dr = f32::from(d[c]) / 255.0;
            let out_c = (sr * sa + dr * da * (1.0 - sa)) * inv_out;
            d[c] = (out_c.clamp(0.0, 1.0) * 255.0).round() as u8;
        }
        d[3] = (out_a.clamp(0.0, 1.0) * 255.0).round() as u8;
    }
}

/// FFmpeg 実書き出しへ多層カメラ合成ステージをフレーム単位の raw RGBA ストリームで供給するセッション。
#[cfg(unix)]
pub(crate) struct DepthCameraFifoSession {
    fifo_dir: PathBuf,
    fifo_path: PathBuf,
    depth_camera: DepthCameraSpec,
    depth_layers: Vec<VideoLayerPlan>,
    behind_particle_layers: Vec<ParticleLayer>,
    custom_luts: BTreeMap<String, CustomLutEntry>,
    total_frames: u64,
    width: u32,
    height: u32,
    fps: u32,
    rational_fps: RationalFps,
    scale: f64,
    model3d_renderer: Option<Arc<dyn TimelineModel3dRendererPort>>,
    cancel: Arc<AtomicBool>,
    handle: Option<JoinHandle<Result<(), String>>>,
}

#[cfg(unix)]
impl DepthCameraFifoSession {
    pub(crate) fn prepare(
        plan: &TimelineRenderPlan,
        model3d_renderer: Option<Arc<dyn TimelineModel3dRendererPort>>,
    ) -> Result<Option<Self>, TimelineError> {
        if !plan.has_active_depth_camera() {
            return Ok(None);
        }
        let Some(ref depth_camera) = plan.depth_camera else {
            return Ok(None);
        };
        let depth_layers: Vec<VideoLayerPlan> = plan
            .video_layers
            .iter()
            .filter(|layer| layer.has_active_depth_plane())
            .cloned()
            .collect();
        if depth_layers.is_empty() {
            return Ok(None);
        }
        if depth_layers.iter().any(VideoLayerPlan::is_model3d) && model3d_renderer.is_none() {
            return Err(TimelineError::Export(
                "3D モデルクリップを含む多層カメラ書き出しには 3D レンダラーの接続が必要です"
                    .to_string(),
            ));
        }

        let fps = plan.fps.max(1);
        let rational_fps = plan.rational_fps();
        let max_layer_end_frame = plan
            .video_layers
            .iter()
            .filter_map(|layer| {
                layer
                    .effective_frame_range_rational(rational_fps)
                    .map(|(_, ef)| ef)
            })
            .max()
            .unwrap_or(0);
        let dur_frames = rational_fps.duration_ms_to_frame_count(plan.total_duration_ms.max(1_000));
        let behind_end_frame = if plan.composites_behind_particles_in_depth_stage() {
            crate::features::timeline::domain::particles_active_frame_span_rational(
                &plan.particle_layers,
                ParticleLayerDepth::Behind,
                rational_fps,
            )
            .map_or(0, |(_, ef)| ef)
        } else {
            0
        };
        let total_frames = dur_frames
            .max(max_layer_end_frame)
            .max(behind_end_frame)
            .max(1);

        let fifo_dir = super::create_exclusive_temp_dir(
            "shitateya_depth_camera_fifo",
            &DEPTH_CAMERA_FIFO_COUNTER,
            "多層カメラ FIFO ディレクトリを作成できませんでした",
        )?;
        let fifo_path = fifo_dir.join("depth_camera.rgba");
        create_depth_camera_fifo(&fifo_path).map_err(|err| {
            let _ = fs::remove_dir_all(&fifo_dir);
            TimelineError::Export(err)
        })?;

        let behind_particle_layers = if plan.composites_behind_particles_in_depth_stage() {
            plan.particle_layers.clone()
        } else {
            Vec::new()
        };

        Ok(Some(Self {
            fifo_dir,
            fifo_path,
            depth_camera: depth_camera.clone(),
            depth_layers,
            behind_particle_layers,
            custom_luts: plan.custom_luts.clone(),
            total_frames,
            width: plan.width,
            height: plan.height,
            fps,
            rational_fps,
            scale: plan.depth_camera_scale,
            model3d_renderer,
            cancel: Arc::new(AtomicBool::new(false)),
            handle: None,
        }))
    }

    pub(crate) fn fifo_path(&self) -> &Path {
        &self.fifo_path
    }

    pub(crate) fn start_feeders(&mut self) {
        let fifo_path = self.fifo_path.clone();
        let depth_camera = self.depth_camera.clone();
        let depth_layers = self.depth_layers.clone();
        let behind_particle_layers = self.behind_particle_layers.clone();
        let custom_luts = self.custom_luts.clone();
        let total_frames = self.total_frames;
        let width = self.width;
        let height = self.height;
        let fps = self.fps;
        let rational_fps = self.rational_fps;
        let scale = self.scale;
        let model3d_renderer = self.model3d_renderer.clone();
        let cancel = Arc::clone(&self.cancel);
        let handle = thread::spawn(move || {
            feed_depth_camera_to_fifo(
                &fifo_path,
                &depth_camera,
                &depth_layers,
                &behind_particle_layers,
                &custom_luts,
                total_frames,
                width,
                height,
                fps,
                rational_fps,
                scale,
                model3d_renderer,
                &cancel,
            )
        });
        self.handle = Some(handle);
    }

    pub(crate) fn finish(mut self, ffmpeg_succeeded: bool) -> Result<(), TimelineError> {
        self.cancel.store(true, Ordering::SeqCst);
        let _ = OpenOptions::new()
            .read(true)
            .write(true)
            .open(&self.fifo_path);
        let mut first_error: Option<String> = None;
        if let Some(handle) = self.handle.take() {
            match handle.join() {
                Ok(Ok(())) => {}
                Ok(Err(err)) => first_error = Some(err),
                Err(_) => {
                    first_error = Some("多層カメラ供給スレッドが異常終了しました".to_string());
                }
            }
        }
        if ffmpeg_succeeded {
            if let Some(err) = first_error {
                return Err(TimelineError::Export(err));
            }
        }
        Ok(())
    }
}

#[cfg(unix)]
impl Drop for DepthCameraFifoSession {
    fn drop(&mut self) {
        self.cancel.store(true, Ordering::SeqCst);
        let _ = OpenOptions::new()
            .read(true)
            .write(true)
            .open(&self.fifo_path);
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
        let _ = fs::remove_dir_all(&self.fifo_dir);
    }
}

#[cfg(unix)]
fn create_depth_camera_fifo(path: &Path) -> Result<(), String> {
    let mkfifo_bin = if Path::new("/usr/bin/mkfifo").is_file() {
        "/usr/bin/mkfifo"
    } else {
        "mkfifo"
    };
    let output = Command::new(mkfifo_bin)
        .arg(path)
        .output()
        .map_err(|err| format!("mkfifo の起動に失敗しました: {err}"))?;
    if !output.status.success() {
        return Err(format!(
            "多層カメラ FIFO の作成に失敗しました: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(())
}

#[cfg(unix)]
#[allow(clippy::too_many_arguments)]
fn feed_depth_camera_to_fifo(
    fifo_path: &Path,
    depth_camera: &DepthCameraSpec,
    depth_layers: &[VideoLayerPlan],
    behind_particle_layers: &[ParticleLayer],
    custom_luts: &BTreeMap<String, CustomLutEntry>,
    total_frames: u64,
    width: u32,
    height: u32,
    fps: u32,
    rational_fps: RationalFps,
    scale: f64,
    model3d_renderer: Option<Arc<dyn TimelineModel3dRendererPort>>,
    cancel: &AtomicBool,
) -> Result<(), String> {
    let frame_bytes = (width as usize) * (height as usize) * 4;
    let transparent_frame = vec![0u8; frame_bytes];

    let fifo_file = File::create(fifo_path)
        .map_err(|err| format!("多層カメラ FIFO を開けませんでした: {err}"))?;
    if cancel.load(Ordering::SeqCst) {
        return Ok(());
    }
    let mut writer = BufWriter::with_capacity(frame_bytes.min(4 * 1024 * 1024), fifo_file);
    let mut image_cache: HashMap<String, Arc<RgbaImage>> = HashMap::new();

    for frame_idx in 0..=total_frames {
        if cancel.load(Ordering::SeqCst) {
            return Ok(());
        }
        let time_ms = rational_fps.frame_to_time_ms(frame_idx);
        let frame_seed = film_grain_frame_seed(time_ms, fps);

        // 各有効レイヤーの時刻・変換を評価して単一描画器へ渡す。
        let mut active_transforms: Vec<(usize, ClipTransform, f64, f64)> = Vec::new();
        for (idx, layer) in depth_layers.iter().enumerate() {
            let (is_active, local_ms) =
                if let Some((sf, ef)) = layer.effective_frame_range_rational(rational_fps) {
                    if frame_idx < sf || frame_idx >= ef {
                        (false, 0u32)
                    } else {
                        (
                            true,
                            rational_fps.frame_to_time_ms(frame_idx.saturating_sub(sf)),
                        )
                    }
                } else {
                    let end_ms = layer.start_ms.saturating_add(layer.duration_ms);
                    (
                        time_ms >= layer.start_ms && time_ms < end_ms,
                        time_ms.saturating_sub(layer.start_ms),
                    )
                };
            if !is_active {
                continue;
            }
            let mut tr = layer.transform.clone();
            if let Some(op) =
                evaluate_layer_keyframe_scalar(layer, KeyframeProperty::Opacity, local_ms, fps)
            {
                tr.opacity = op.clamp(0.0, 1.0);
            }
            let source_time_sec = if layer.is_still_image {
                0.0
            } else {
                let local_sec = f64::from(local_ms) / 1_000.0;
                // Re-use clip retiming logic matching preview.
                let dummy_clip = crate::features::timeline::domain::TimelineClip {
                    id: layer.clip_id.clone(),
                    name: layer.clip_name.clone(),
                    source_path: layer.source_path.clone(),
                    start_ms: layer.start_ms,
                    duration_ms: layer.duration_ms,
                    source_in_ms: layer.source_in_ms,
                    transform: tr.clone(),
                    adjustment: layer.adjustment.clone(),
                    transition_in: layer.transition_in.clone(),
                    keyframes: layer.keyframes.clone(),
                    effects: layer.effects.clone(),
                    volume_db: 0.0,
                    audio_gain_db: 0.0,
                    fade_in_ms: 0,
                    fade_out_ms: 0,
                    muted: false,
                    fit_mode: Some(layer.fit_mode),
                    start_frame: layer.start_frame,
                    duration_frames: layer.duration_frames,
                    source_in_frame: layer.source_in_frame,
                };
                map_clip_output_to_source_sec(&dummy_clip, layer.speed_ramp.as_ref(), local_sec)
            };
            active_transforms.push((idx, tr, source_time_sec, f64::from(local_ms)));
        }

        let planes: Vec<DepthStagePlaneInput<'_>> = active_transforms
            .iter()
            .filter_map(|(idx, tr, src_sec, model3d_local_ms)| {
                let layer = &depth_layers[*idx];
                let depth_plane = layer.depth_plane.as_ref()?;
                Some(DepthStagePlaneInput {
                    clip_id: &layer.clip_id,
                    track_order: layer.track_order,
                    source_path: &layer.source_path,
                    is_still_image: layer.is_still_image,
                    source_time_sec: *src_sec,
                    model3d: layer.model3d.as_ref(),
                    model3d_local_ms: *model3d_local_ms,
                    transform: tr,
                    adjustment: &layer.adjustment,
                    fit_mode: layer.fit_mode,
                    advanced_color: layer.advanced_color.as_ref(),
                    keyer: layer.keyer.as_ref(),
                    depth_plane,
                })
            })
            .collect();

        let behind_particles =
            (!behind_particle_layers.is_empty()).then_some(DepthBehindParticles {
                layers: behind_particle_layers,
                frame_index: frame_idx,
                rate: rational_fps,
                scale,
            });
        let write_result = match render_depth_camera_stage_rgba(
            depth_camera,
            &planes,
            behind_particles,
            f64::from(time_ms),
            width,
            height,
            scale,
            custom_luts,
            frame_seed,
            model3d_renderer.as_deref(),
            &mut image_cache,
        ) {
            Ok(Some(img)) => writer.write_all(img.as_raw()),
            Ok(None) => writer.write_all(&transparent_frame),
            Err(err) => return Err(err.to_string()),
        };

        if let Err(err) = write_result {
            if cancel.load(Ordering::SeqCst) || err.kind() == std::io::ErrorKind::BrokenPipe {
                return Ok(());
            }
            return Err(format!("多層カメラ FIFO 書き込み失敗: {err}"));
        }
    }

    let _ = writer.flush();
    Ok(())
}

#[cfg(unix)]
fn evaluate_layer_keyframe_scalar(
    layer: &VideoLayerPlan,
    property: KeyframeProperty,
    local_ms: u32,
    fps: u32,
) -> Option<f64> {
    crate::features::timeline::domain::evaluate_keyframes_at_ms_f64_with_fps(
        &layer.keyframes,
        property,
        f64::from(local_ms),
        Some(fps),
    )
}
