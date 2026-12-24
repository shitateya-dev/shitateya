use std::collections::BTreeMap;
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

use image::codecs::jpeg::JpegEncoder;
use image::codecs::png::{CompressionType, FilterType as PngFilterType, PngEncoder};
use image::imageops::{self, FilterType};
use image::{ColorType, ImageEncoder, ImageFormat, RgbImage, Rgba, RgbaImage};

use super::adjustment_clip_renderer::apply_adjustment_clip;
use super::depth_camera_renderer::{
    composite_depth_camera_stage_onto_canvas, DepthBehindParticles,
};
use super::particle_renderer::composite_particle_layers_onto_canvas_rational;
use super::smooth_zoom_renderer::{render_smooth_zoom_frame, render_smooth_zoom_opaque_frame};
use super::styled_transition_renderer::apply_styled_transition;
use super::subtitle_renderer::{composite_subtitle, render_subtitle_cue_rgba_at_ms};
use super::track_matte_renderer::apply_track_matte_rgba;
use super::trim_path_renderer::composite_trim_paths_onto_canvas_rational;
use crate::features::timeline::application::ports::{
    TimelineFrameRendererPort, TimelineModel3dRendererPort,
};
use crate::features::timeline::domain::{
    angled_wipe_mask_alpha, apply_clip_color_pipeline_rgba, apply_clip_keyer_rgba_scaled,
    apply_tracked_mosaic_blur_rgba, dip_to_color_channel, film_grain_frame_seed, fit_target_box,
    is_model3d_path, should_composite_behind_particles_in_depth_stage, slide_in_x_px,
    vignette_angle_for_intensity, ActiveFrameLayer, AdjustmentClip, AdjustmentPlacement,
    ClipFitMode, ClipKeyerSpec, ClipTransform, CustomLutEntry, EffectKind, EffectSpec,
    Model3dClipSpec, ParticleLayerDepth, PreviewTransitionMode, RenderedTimelineFrame,
    SmoothZoomMapping, SubtitleCue, SubtitleMotionPlan, TimelineBlendMode, TimelineError,
    TimelineFrameImageFormat, TimelineFrameSpec,
};
use crate::media_binaries::{resolve_media_binary, MediaBinary};

struct CachedStillImage {
    path: PathBuf,
    file_len: u64,
    modified: Option<SystemTime>,
    content_hash: String,
    image: Arc<RgbaImage>,
    is_opaque: bool,
}

static STILL_IMAGE_CACHE: Mutex<Option<CachedStillImage>> = Mutex::new(None);

/// Real timeline frame compositor backed by `image` and `ffmpeg` (for video
/// frame extraction). Composites all active visible photo/video layers at
/// `spec.time_ms` with keyframed transform, crop, color adjustments, and
/// visual effects into a PNG binary.
#[derive(Default)]
pub struct RealTimelineFrameRenderer;

pub(super) fn load_still_cached(path: &Path) -> Option<(Arc<RgbaImage>, bool)> {
    let meta = fs::metadata(path).ok()?;
    let file_len = meta.len();
    let modified = meta.modified().ok();
    let content_hash = super::preview_cache_renderer::compute_file_content_fingerprint_hex(path)?;

    if let Ok(guard) = STILL_IMAGE_CACHE.lock() {
        if let Some(ref cached) = *guard {
            if cached.path == path
                && cached.file_len == file_len
                && cached.modified == modified
                && cached.content_hash == content_hash
            {
                return Some((Arc::clone(&cached.image), cached.is_opaque));
            }
        }
    }

    let img = crate::shared::image_io::decode_image_file(path)
        .ok()?
        .to_rgba8();
    let is_opaque = img.pixels().all(|px| px[3] == 255);
    let arc_img = Arc::new(img);
    if let Ok(mut guard) = STILL_IMAGE_CACHE.lock() {
        *guard = Some(CachedStillImage {
            path: path.to_path_buf(),
            file_len,
            modified,
            content_hash,
            image: Arc::clone(&arc_img),
            is_opaque,
        });
    }
    Some((arc_img, is_opaque))
}

/// Timeline frame renderer that shares `RealTimelineFrameRenderer` compositing while
/// injecting a Composition-Root 3D software rasterizer for `.glb`/`.obj` clips.
#[derive(Default)]
pub struct Model3dAwareTimelineFrameRenderer {
    model3d_renderer: Option<Arc<dyn TimelineModel3dRendererPort>>,
}

impl Model3dAwareTimelineFrameRenderer {
    pub fn with_model3d_renderer(model3d_renderer: Arc<dyn TimelineModel3dRendererPort>) -> Self {
        Self {
            model3d_renderer: Some(model3d_renderer),
        }
    }

    pub fn render_frame_with_format(
        &self,
        spec: &TimelineFrameSpec,
        format: TimelineFrameImageFormat,
    ) -> Result<RenderedTimelineFrame, TimelineError> {
        RealTimelineFrameRenderer.render_frame_with_model3d_and_format(
            spec,
            self.model3d_renderer.as_deref(),
            format,
        )
    }
}

impl TimelineFrameRendererPort for Model3dAwareTimelineFrameRenderer {
    fn render_frame(
        &self,
        spec: &TimelineFrameSpec,
    ) -> Result<RenderedTimelineFrame, TimelineError> {
        RealTimelineFrameRenderer.render_frame_with_model3d(spec, self.model3d_renderer.as_deref())
    }
}

impl TimelineFrameRendererPort for RealTimelineFrameRenderer {
    fn render_frame(
        &self,
        spec: &TimelineFrameSpec,
    ) -> Result<RenderedTimelineFrame, TimelineError> {
        self.render_frame_with_model3d(spec, None)
    }
}

impl RealTimelineFrameRenderer {
    pub fn render_frame_with_model3d(
        &self,
        spec: &TimelineFrameSpec,
        model3d_renderer: Option<&dyn TimelineModel3dRendererPort>,
    ) -> Result<RenderedTimelineFrame, TimelineError> {
        self.render_frame_with_model3d_and_format(
            spec,
            model3d_renderer,
            TimelineFrameImageFormat::Png,
        )
    }

    pub fn render_frame_with_model3d_and_format(
        &self,
        spec: &TimelineFrameSpec,
        model3d_renderer: Option<&dyn TimelineModel3dRendererPort>,
        format: TimelineFrameImageFormat,
    ) -> Result<RenderedTimelineFrame, TimelineError> {
        let (canvas, active_clip_ids) = FrameSources {
            model: model3d_renderer,
            images: &BTreeMap::new(),
            titles: &[],
        }
        .compose(spec)?;
        let bytes = encode_rgba_frame(&canvas, spec.width, spec.height, format)?;

        Ok(RenderedTimelineFrame {
            project_id: spec.project_id.clone(),
            revision: spec.revision,
            time_ms: spec.time_ms,
            frame_index: spec.frame_index,
            width: spec.width,
            height: spec.height,
            mime_type: format.mime_type().to_string(),
            bytes,
            active_clip_ids,
        })
    }
}

/// 書き出しでは表示中の素材だけを再利用し、手動シークでは必要なコマを直接読む。
#[derive(Clone, Copy)]
pub(super) struct FrameSources<'a> {
    pub model: Option<&'a dyn TimelineModel3dRendererPort>,
    pub images: &'a BTreeMap<String, (Arc<RgbaImage>, bool)>,
    pub titles: &'a [(SubtitleCue, RgbaImage)],
}

impl FrameSources<'_> {
    fn shared(self, layer: &ActiveFrameLayer) -> Option<(Arc<RgbaImage>, bool)> {
        self.images
            .get(&layer.clip_id)
            .cloned()
            .or_else(|| load_layer_frame_shared(layer))
    }

    fn owned(self, layer: &ActiveFrameLayer) -> Option<RgbaImage> {
        self.images
            .get(&layer.clip_id)
            .map(|(im, _)| (**im).clone())
            .or_else(|| load_layer_frame(layer))
    }

    pub(super) fn compose(
        self,
        spec: &TimelineFrameSpec,
    ) -> Result<(RgbaImage, Vec<String>), TimelineError> {
        let sources = self;
        let bg = parse_hex_rgba(&spec.background_hex).unwrap_or(Rgba([20, 21, 24, 255]));
        let mut canvas = RgbaImage::from_pixel(spec.width, spec.height, bg);
        let mut active_clip_ids = Vec::new();
        let preview_scale = normalize_preview_scale(spec.preview_scale);

        // Resolve renderable video track ordering and classify adjustment clips by placement.
        let renderable_track_ids: Vec<String> = if !spec.video_track_ids.is_empty() {
            spec.video_track_ids.clone()
        } else {
            let mut ids = Vec::new();
            for layer in &spec.layers {
                if !ids.contains(&layer.track_id) {
                    ids.push(layer.track_id.clone());
                }
            }
            ids
        };
        let all_track_ids: &[String] = if !spec.all_video_track_ids.is_empty() {
            &spec.all_video_track_ids
        } else {
            &renderable_track_ids
        };

        let mut after_track_adjs: Vec<Vec<&AdjustmentClip>> =
            vec![Vec::new(); renderable_track_ids.len()];
        let mut isolated_adjs: Vec<(Vec<usize>, &AdjustmentClip)> = Vec::new();
        let mut global_adjs: Vec<&AdjustmentClip> = Vec::new();

        for adj in &spec.adjustment_clips {
            match adj.resolve_placement(all_track_ids, &renderable_track_ids) {
                AdjustmentPlacement::AfterAllVideoTracks => global_adjs.push(adj),
                AdjustmentPlacement::AfterTrackOrder(order) => {
                    if let Some(slot) = after_track_adjs.get_mut(order) {
                        slot.push(adj);
                    }
                }
                AdjustmentPlacement::IsolatedTrackOrders(orders) => {
                    isolated_adjs.push((orders, adj));
                }
                AdjustmentPlacement::NoTargetTracks => {}
            }
        }

        let resolve_layer_order = |layer: &ActiveFrameLayer| -> usize {
            renderable_track_ids
                .iter()
                .position(|id| id == &layer.track_id)
                .unwrap_or(layer.track_order)
        };

        let track_count = renderable_track_ids.len().max(
            spec.layers
                .iter()
                .map(&resolve_layer_order)
                .max()
                .map_or(0, |m| m + 1),
        );

        let active_depth_camera = spec.depth_camera.as_ref().filter(|cam| cam.enabled);
        let depth_stage_track_order = active_depth_camera.and_then(|_| {
            spec.layers
                .iter()
                .filter(|layer| layer.depth_plane.as_ref().is_some_and(|p| p.enabled))
                .map(&resolve_layer_order)
                .max()
        });
        let skip_depth_planes = depth_stage_track_order.is_some();
        let has_behind_particles = spec
            .particle_layers
            .iter()
            .any(|layer| layer.enabled && layer.depth == ParticleLayerDepth::Behind);
        let behind_in_depth_stage = should_composite_behind_particles_in_depth_stage(
            skip_depth_planes,
            has_behind_particles,
            spec.layers
                .iter()
                .filter(|layer| layer.depth_plane.as_ref().is_some_and(|p| p.enabled))
                .map(&resolve_layer_order),
        );

        let mut layer_cursor = 0usize;
        if track_count <= 1 && !behind_in_depth_stage {
            composite_particle_layers_onto_canvas_rational(
                &mut canvas,
                &spec.particle_layers,
                ParticleLayerDepth::Behind,
                spec.frame_index,
                spec.rational_fps(),
                preview_scale,
            )?;
        }
        for track_order in 0..track_count {
            let isolated_for_track: Vec<&AdjustmentClip> = isolated_adjs
                .iter()
                .filter(|(orders, _)| orders.contains(&track_order))
                .map(|(_, adj)| *adj)
                .collect();

            if isolated_for_track.is_empty() {
                render_track_layers_onto_canvas(
                    &mut canvas,
                    spec,
                    &mut layer_cursor,
                    track_order,
                    &resolve_layer_order,
                    &mut active_clip_ids,
                    sources,
                    skip_depth_planes,
                );
            } else {
                let mut track_buf =
                    RgbaImage::from_pixel(spec.width, spec.height, Rgba([0, 0, 0, 0]));
                render_track_layers_onto_canvas(
                    &mut track_buf,
                    spec,
                    &mut layer_cursor,
                    track_order,
                    &resolve_layer_order,
                    &mut active_clip_ids,
                    sources,
                    skip_depth_planes,
                );
                for adj in isolated_for_track {
                    track_buf = apply_adjustment_clip(track_buf, adj, spec.time_ms, preview_scale);
                }
                composite_full_canvas(&mut canvas, &track_buf, 1.0, TimelineBlendMode::Normal);
            }

            if depth_stage_track_order == Some(track_order) {
                if let Some(depth_cam) = active_depth_camera {
                    let behind_particles = behind_in_depth_stage.then_some(DepthBehindParticles {
                        layers: &spec.particle_layers,
                        frame_index: spec.frame_index,
                        rate: spec.rational_fps(),
                        scale: preview_scale,
                    });
                    composite_depth_camera_stage_onto_canvas(
                        &mut canvas,
                        spec,
                        depth_cam,
                        behind_particles,
                        sources.model,
                        &mut active_clip_ids,
                    )?;
                }
            }

            if let Some(adjs) = after_track_adjs.get(track_order) {
                for adj in adjs {
                    canvas = apply_adjustment_clip(canvas, adj, spec.time_ms, preview_scale);
                }
            }

            if track_count >= 2 && track_order == 0 && !behind_in_depth_stage {
                composite_particle_layers_onto_canvas_rational(
                    &mut canvas,
                    &spec.particle_layers,
                    ParticleLayerDepth::Behind,
                    spec.frame_index,
                    spec.rational_fps(),
                    preview_scale,
                )?;
            }
        }

        for adj in global_adjs {
            canvas = apply_adjustment_clip(canvas, adj, spec.time_ms, preview_scale);
        }

        composite_particle_layers_onto_canvas_rational(
            &mut canvas,
            &spec.particle_layers,
            ParticleLayerDepth::Front,
            spec.frame_index,
            spec.rational_fps(),
            preview_scale,
        )?;

        composite_trim_paths_onto_canvas_rational(
            &mut canvas,
            &spec.trim_paths,
            spec.frame_index,
            spec.rational_fps(),
            preview_scale,
        )?;

        for cue in &spec.subtitles {
            let rendered;
            let subtitle =
                if let Some((_, image)) = sources.titles.iter().find(|(cached, _)| cached == cue) {
                    image
                } else {
                    rendered =
                        render_subtitle_cue_rgba_at_ms(cue, spec.time_ms, spec.width, spec.height)?;
                    &rendered
                };
            let motion = SubtitleMotionPlan::for_cue(cue, spec.width, spec.height).at(spec.time_ms);
            composite_subtitle(&mut canvas, subtitle, motion);
        }

        Ok((canvas, active_clip_ids))
    }
}

fn encode_rgba_frame(
    canvas: &RgbaImage,
    width: u32,
    height: u32,
    format: TimelineFrameImageFormat,
) -> Result<Vec<u8>, TimelineError> {
    let mut cursor = Cursor::new(Vec::new());
    match format {
        TimelineFrameImageFormat::Png => {
            let encoder = PngEncoder::new_with_quality(
                &mut cursor,
                CompressionType::Fast,
                PngFilterType::NoFilter,
            );
            encoder
                .write_image(canvas.as_raw(), width, height, ColorType::Rgba8.into())
                .map_err(|err| {
                    TimelineError::Preview(format!("Failed to encode frame PNG: {err}"))
                })?;
        }
        TimelineFrameImageFormat::Jpeg { .. } => {
            let quality = format.clamped_jpeg_quality();
            let mut rgb = RgbImage::new(width, height);
            for (dst, src) in rgb
                .as_mut()
                .as_chunks_mut::<3>()
                .0
                .iter_mut()
                .zip(canvas.as_raw().as_chunks::<4>().0.iter())
            {
                dst[0] = src[0];
                dst[1] = src[1];
                dst[2] = src[2];
            }
            let encoder = JpegEncoder::new_with_quality(&mut cursor, quality);
            encoder
                .write_image(rgb.as_raw(), width, height, ColorType::Rgb8.into())
                .map_err(|err| {
                    TimelineError::Preview(format!("Failed to encode frame JPEG: {err}"))
                })?;
        }
    }
    Ok(cursor.into_inner())
}

#[allow(clippy::too_many_arguments)]
fn render_track_layers_onto_canvas(
    canvas: &mut RgbaImage,
    spec: &TimelineFrameSpec,
    idx: &mut usize,
    target_track_order: usize,
    resolve_layer_order: &dyn Fn(&ActiveFrameLayer) -> usize,
    active_clip_ids: &mut Vec<String>,
    sources: FrameSources<'_>,
    skip_depth_planes: bool,
) {
    while *idx < spec.layers.len() {
        if resolve_layer_order(&spec.layers[*idx]) != target_track_order {
            break;
        }
        if skip_depth_planes
            && spec.layers[*idx]
                .depth_plane
                .as_ref()
                .is_some_and(|p| p.enabled)
        {
            *idx += 1;
            continue;
        }
        let next_paired_mode = spec
            .layers
            .get(*idx + 1)
            .filter(|next| resolve_layer_order(next) == target_track_order)
            .and_then(|next| next.transition.as_ref())
            .filter(|tr| tr.blend_with_previous)
            .map(|tr| tr.mode);

        let frame_seed = film_grain_frame_seed(spec.time_ms, spec.fps);
        if let Some(mode) = next_paired_mode {
            let outgoing = &spec.layers[*idx];
            let incoming = &spec.layers[*idx + 1];
            match mode {
                PreviewTransitionMode::SlideInFromRight
                | PreviewTransitionMode::AngledWipe
                | PreviewTransitionMode::WhipZoomIn
                | PreviewTransitionMode::WhipZoomOut
                | PreviewTransitionMode::Spin
                | PreviewTransitionMode::LightLeak
                | PreviewTransitionMode::GlitchRgb
                | PreviewTransitionMode::FilmBurn => {
                    if render_standalone_layer_onto_canvas(
                        canvas,
                        outgoing,
                        spec.width,
                        spec.height,
                        spec.preview_scale,
                        &spec.custom_luts,
                        &spec.track_matte_sources,
                        frame_seed,
                        sources,
                    ) {
                        active_clip_ids.push(outgoing.clip_id.clone());
                    }
                    if render_standalone_layer_onto_canvas(
                        canvas,
                        incoming,
                        spec.width,
                        spec.height,
                        spec.preview_scale,
                        &spec.custom_luts,
                        &spec.track_matte_sources,
                        frame_seed,
                        sources,
                    ) {
                        active_clip_ids.push(incoming.clip_id.clone());
                    }
                }
                PreviewTransitionMode::CrossDissolve | PreviewTransitionMode::DipToColor => {
                    let tr = incoming
                        .transition
                        .as_ref()
                        .expect("checked blend_with_previous above");
                    let out_canvas = render_layer_onto_transparent_canvas(
                        outgoing,
                        spec.width,
                        spec.height,
                        spec.preview_scale,
                        0.0,
                        None,
                        &spec.custom_luts,
                        &spec.track_matte_sources,
                        frame_seed,
                        sources,
                    );
                    let in_canvas = render_layer_onto_transparent_canvas(
                        incoming,
                        spec.width,
                        spec.height,
                        spec.preview_scale,
                        tr.blur_sigma,
                        None,
                        &spec.custom_luts,
                        &spec.track_matte_sources,
                        frame_seed,
                        sources,
                    );
                    if out_canvas.is_some() {
                        active_clip_ids.push(outgoing.clip_id.clone());
                    }
                    if in_canvas.is_some() {
                        active_clip_ids.push(incoming.clip_id.clone());
                    }
                    composite_cross_dissolve(
                        canvas,
                        out_canvas.as_ref(),
                        in_canvas.as_ref(),
                        tr.progress,
                    );
                }
            }
            *idx += 2;
            continue;
        }

        let layer = &spec.layers[*idx];
        if render_standalone_layer_onto_canvas(
            canvas,
            layer,
            spec.width,
            spec.height,
            spec.preview_scale,
            &spec.custom_luts,
            &spec.track_matte_sources,
            frame_seed,
            sources,
        ) {
            active_clip_ids.push(layer.clip_id.clone());
        }
        *idx += 1;
    }
}

#[allow(clippy::too_many_arguments)]
fn render_standalone_layer_onto_canvas(
    canvas: &mut RgbaImage,
    layer: &ActiveFrameLayer,
    canvas_w: u32,
    canvas_h: u32,
    preview_scale: f64,
    custom_luts: &BTreeMap<String, CustomLutEntry>,
    track_matte_sources: &BTreeMap<String, ActiveFrameLayer>,
    frame_seed: i32,
    sources: FrameSources<'_>,
) -> bool {
    if layer.is_blank_frame {
        return false;
    }
    let scale = normalize_preview_scale(preview_scale);
    let (opacity_mult, extra_blur_sigma, dip_color, slide_progress, angled_wipe, styled_effect) =
        match layer.transition.as_ref() {
            Some(tr) => match tr.mode {
                PreviewTransitionMode::DipToColor => {
                    let rgba = tr
                        .dip_color_hex
                        .as_deref()
                        .and_then(parse_hex_rgba)
                        .unwrap_or(Rgba([0, 0, 0, 255]));
                    (
                        1.0,
                        tr.blur_sigma,
                        Some((rgba, tr.progress)),
                        None,
                        None,
                        None,
                    )
                }
                PreviewTransitionMode::SlideInFromRight => {
                    (1.0, tr.blur_sigma, None, Some(tr.progress), None, None)
                }
                PreviewTransitionMode::AngledWipe => (
                    1.0,
                    tr.blur_sigma,
                    None,
                    None,
                    Some((tr.wipe_angle_deg, tr.progress)),
                    None,
                ),
                PreviewTransitionMode::WhipZoomIn
                | PreviewTransitionMode::WhipZoomOut
                | PreviewTransitionMode::Spin
                | PreviewTransitionMode::LightLeak
                | PreviewTransitionMode::GlitchRgb
                | PreviewTransitionMode::FilmBurn => {
                    let alpha = tr
                        .styled_effect
                        .as_ref()
                        .map_or_else(|| tr.progress.clamp(0.0, 1.0), |fx| fx.fade_alpha());
                    (
                        alpha,
                        tr.blur_sigma,
                        None,
                        None,
                        None,
                        tr.styled_effect.as_ref(),
                    )
                }
                PreviewTransitionMode::CrossDissolve => (
                    tr.progress.clamp(0.0, 1.0),
                    tr.blur_sigma,
                    None,
                    None,
                    None,
                    None,
                ),
            },
            None => (1.0, 0.0, None, None, None, None),
        };
    let scaled_extra_blur = extra_blur_sigma * scale;
    let (target_box_w_f, target_box_h_f) = fit_target_box(
        layer.fit_mode,
        canvas_w,
        canvas_h,
        layer.transform.zoom,
        layer.transform.rotation_deg,
    );
    let styled_box_w = (target_box_w_f.round() as u32).min(canvas_w).max(2);
    let styled_box_h = (target_box_h_f.round() as u32).min(canvas_h).max(2);

    if layer.model3d.is_some() || is_model3d_path(&layer.source_path) {
        let Some(raw_img) = render_model3d_layer_image(layer, canvas_w, canvas_h, sources.model)
        else {
            return false;
        };
        let mut processed = if is_identity_clip_transform(&layer.transform) {
            raw_img
        } else {
            let mapping = SmoothZoomMapping::compute(
                raw_img.width(),
                raw_img.height(),
                canvas_w,
                canvas_h,
                layer.fit_mode,
                &layer.transform,
            );
            render_smooth_zoom_frame(&raw_img, &mapping)
        };
        apply_layer_keyer(&mut processed, layer, scale);
        apply_layer_color_pipeline(&mut processed, layer, custom_luts, frame_seed);
        apply_layer_tracked_mosaic(&mut processed, layer);
        processed = apply_visual_effects(processed, layer, scale);
        if let Some(effect) = styled_effect {
            processed = apply_styled_transition(processed, effect, canvas_w, canvas_h, scale);
        }
        if scaled_extra_blur > 0.05 {
            processed = imageops::blur(&processed, (scaled_extra_blur as f32).clamp(0.1, 30.0));
        }
        if let Some((dip_rgba, progress)) = dip_color {
            apply_dip_color(&mut processed, dip_rgba, progress);
        }
        if let Some((angle_deg, progress)) = angled_wipe {
            apply_angled_wipe_mask(&mut processed, angle_deg, progress);
        }
        apply_layer_track_matte(
            &mut processed,
            layer,
            canvas_w,
            canvas_h,
            preview_scale,
            custom_luts,
            track_matte_sources,
            frame_seed,
            sources,
        );
        composite_full_canvas(
            canvas,
            &processed,
            layer.transform.opacity * opacity_mult,
            layer.blend_mode,
        );
        return true;
    }

    if layer.smooth_zoom {
        let Some((raw_img, is_opaque)) = sources.shared(layer) else {
            return false;
        };
        let has_frame_effects = has_box_frame_effects(&layer.effects);
        let mut processed = if has_frame_effects {
            render_box_framed_layer_onto_full_canvas(
                &raw_img,
                &layer.transform,
                layer.fit_mode,
                &layer.effects,
                canvas_w,
                canvas_h,
                scale,
            )
        } else if is_identity_clip_transform(&layer.transform)
            && raw_img.width() == canvas_w
            && raw_img.height() == canvas_h
        {
            (*raw_img).clone()
        } else {
            let mapping = SmoothZoomMapping::compute(
                raw_img.width(),
                raw_img.height(),
                canvas_w,
                canvas_h,
                layer.fit_mode,
                &layer.transform,
            );
            if is_opaque {
                render_smooth_zoom_opaque_frame(&raw_img, &mapping)
            } else {
                render_smooth_zoom_frame(&raw_img, &mapping)
            }
        };
        apply_layer_keyer(&mut processed, layer, scale);
        apply_layer_color_pipeline(&mut processed, layer, custom_luts, frame_seed);
        apply_layer_tracked_mosaic(&mut processed, layer);
        processed = apply_visual_effects_with_filter(
            processed,
            &layer.effects,
            scale,
            !has_frame_effects,
            !layer_has_active_keyer(layer),
        );
        if let Some(effect) = styled_effect {
            processed = apply_styled_transition(processed, effect, canvas_w, canvas_h, scale);
        }
        if scaled_extra_blur > 0.05 {
            processed = imageops::blur(&processed, (scaled_extra_blur as f32).clamp(0.1, 30.0));
        }
        if let Some((dip_rgba, progress)) = dip_color {
            apply_dip_color(&mut processed, dip_rgba, progress);
        }
        if let Some((angle_deg, progress)) = angled_wipe {
            apply_angled_wipe_mask(&mut processed, angle_deg, progress);
        }
        apply_layer_track_matte(
            &mut processed,
            layer,
            canvas_w,
            canvas_h,
            preview_scale,
            custom_luts,
            track_matte_sources,
            frame_seed,
            sources,
        );
        composite_full_canvas(
            canvas,
            &processed,
            layer.transform.opacity * opacity_mult,
            layer.blend_mode,
        );
    } else {
        let Some(raw_img) = sources.owned(layer) else {
            return false;
        };
        let mut processed = apply_crop_and_scale(raw_img, layer, canvas_w, canvas_h);
        apply_layer_keyer(&mut processed, layer, scale);
        apply_layer_color_pipeline(&mut processed, layer, custom_luts, frame_seed);
        apply_layer_tracked_mosaic(&mut processed, layer);
        processed = apply_visual_effects(processed, layer, scale);
        if let Some(effect) = styled_effect {
            processed =
                apply_styled_transition(processed, effect, styled_box_w, styled_box_h, scale);
        }
        if scaled_extra_blur > 0.05 {
            processed = imageops::blur(&processed, (scaled_extra_blur as f32).clamp(0.1, 30.0));
        }
        if let Some((dip_rgba, progress)) = dip_color {
            apply_dip_color(&mut processed, dip_rgba, progress);
        }
        if let Some((angle_deg, progress)) = angled_wipe {
            apply_angled_wipe_mask(&mut processed, angle_deg, progress);
        }
        if layer
            .track_matte
            .as_ref()
            .is_some_and(crate::features::timeline::domain::ClipTrackMatteSpec::is_active)
        {
            let mut full_buf = RgbaImage::from_pixel(canvas_w, canvas_h, Rgba([0, 0, 0, 0]));
            composite_layer_with_opacity(
                &mut full_buf,
                &processed,
                layer,
                1.0,
                slide_progress,
                TimelineBlendMode::Normal,
            );
            apply_layer_track_matte(
                &mut full_buf,
                layer,
                canvas_w,
                canvas_h,
                preview_scale,
                custom_luts,
                track_matte_sources,
                frame_seed,
                sources,
            );
            composite_full_canvas(
                canvas,
                &full_buf,
                layer.transform.opacity * opacity_mult,
                layer.blend_mode,
            );
        } else {
            composite_layer_with_opacity(
                canvas,
                &processed,
                layer,
                layer.transform.opacity * opacity_mult,
                slide_progress,
                layer.blend_mode,
            );
        }
    }
    true
}

#[allow(clippy::too_many_arguments)]
fn render_layer_onto_transparent_canvas(
    layer: &ActiveFrameLayer,
    canvas_w: u32,
    canvas_h: u32,
    preview_scale: f64,
    extra_blur_sigma: f64,
    dip_color: Option<(Rgba<u8>, f64)>,
    custom_luts: &BTreeMap<String, CustomLutEntry>,
    track_matte_sources: &BTreeMap<String, ActiveFrameLayer>,
    frame_seed: i32,
    sources: FrameSources<'_>,
) -> Option<RgbaImage> {
    if layer.is_blank_frame {
        return None;
    }
    let scale = normalize_preview_scale(preview_scale);
    let scaled_extra_blur = extra_blur_sigma * scale;
    let mut buf = RgbaImage::from_pixel(canvas_w, canvas_h, Rgba([0, 0, 0, 0]));
    if layer.model3d.is_some() || is_model3d_path(&layer.source_path) {
        let raw_img = render_model3d_layer_image(layer, canvas_w, canvas_h, sources.model)?;
        let mut processed = if is_identity_clip_transform(&layer.transform) {
            raw_img
        } else {
            let mapping = SmoothZoomMapping::compute(
                raw_img.width(),
                raw_img.height(),
                canvas_w,
                canvas_h,
                layer.fit_mode,
                &layer.transform,
            );
            render_smooth_zoom_frame(&raw_img, &mapping)
        };
        apply_layer_keyer(&mut processed, layer, scale);
        apply_layer_color_pipeline(&mut processed, layer, custom_luts, frame_seed);
        apply_layer_tracked_mosaic(&mut processed, layer);
        processed = apply_visual_effects(processed, layer, scale);
        if scaled_extra_blur > 0.05 {
            processed = imageops::blur(&processed, (scaled_extra_blur as f32).clamp(0.1, 30.0));
        }
        if let Some((dip_rgba, progress)) = dip_color {
            apply_dip_color(&mut processed, dip_rgba, progress);
        }
        apply_layer_track_matte(
            &mut processed,
            layer,
            canvas_w,
            canvas_h,
            preview_scale,
            custom_luts,
            track_matte_sources,
            frame_seed,
            sources,
        );
        composite_full_canvas(
            &mut buf,
            &processed,
            layer.transform.opacity,
            TimelineBlendMode::Normal,
        );
        return Some(buf);
    }
    if layer.smooth_zoom {
        let (raw_img, is_opaque) = sources.shared(layer)?;
        let has_frame_effects = has_box_frame_effects(&layer.effects);
        let mut processed = if has_frame_effects {
            render_box_framed_layer_onto_full_canvas(
                &raw_img,
                &layer.transform,
                layer.fit_mode,
                &layer.effects,
                canvas_w,
                canvas_h,
                scale,
            )
        } else if is_identity_clip_transform(&layer.transform)
            && raw_img.width() == canvas_w
            && raw_img.height() == canvas_h
        {
            (*raw_img).clone()
        } else {
            let mapping = SmoothZoomMapping::compute(
                raw_img.width(),
                raw_img.height(),
                canvas_w,
                canvas_h,
                layer.fit_mode,
                &layer.transform,
            );
            if is_opaque {
                render_smooth_zoom_opaque_frame(&raw_img, &mapping)
            } else {
                render_smooth_zoom_frame(&raw_img, &mapping)
            }
        };
        apply_layer_keyer(&mut processed, layer, scale);
        apply_layer_color_pipeline(&mut processed, layer, custom_luts, frame_seed);
        apply_layer_tracked_mosaic(&mut processed, layer);
        processed = apply_visual_effects_with_filter(
            processed,
            &layer.effects,
            scale,
            !has_frame_effects,
            !layer_has_active_keyer(layer),
        );
        if scaled_extra_blur > 0.05 {
            processed = imageops::blur(&processed, (scaled_extra_blur as f32).clamp(0.1, 30.0));
        }
        if let Some((dip_rgba, progress)) = dip_color {
            apply_dip_color(&mut processed, dip_rgba, progress);
        }
        apply_layer_track_matte(
            &mut processed,
            layer,
            canvas_w,
            canvas_h,
            preview_scale,
            custom_luts,
            track_matte_sources,
            frame_seed,
            sources,
        );
        composite_full_canvas(
            &mut buf,
            &processed,
            layer.transform.opacity,
            TimelineBlendMode::Normal,
        );
    } else {
        let raw_img = sources.owned(layer)?;
        let mut processed = apply_crop_and_scale(raw_img, layer, canvas_w, canvas_h);
        apply_layer_keyer(&mut processed, layer, scale);
        apply_layer_color_pipeline(&mut processed, layer, custom_luts, frame_seed);
        apply_layer_tracked_mosaic(&mut processed, layer);
        processed = apply_visual_effects(processed, layer, scale);
        if scaled_extra_blur > 0.05 {
            processed = imageops::blur(&processed, (scaled_extra_blur as f32).clamp(0.1, 30.0));
        }
        if let Some((dip_rgba, progress)) = dip_color {
            apply_dip_color(&mut processed, dip_rgba, progress);
        }
        composite_layer_with_opacity(
            &mut buf,
            &processed,
            layer,
            layer.transform.opacity,
            None,
            TimelineBlendMode::Normal,
        );
        apply_layer_track_matte(
            &mut buf,
            layer,
            canvas_w,
            canvas_h,
            preview_scale,
            custom_luts,
            track_matte_sources,
            frame_seed,
            sources,
        );
    }
    Some(buf)
}

fn normalize_preview_scale(preview_scale: f64) -> f64 {
    if preview_scale.is_finite() && preview_scale > 0.0 {
        preview_scale.clamp(1e-3, 1.0)
    } else {
        1.0
    }
}

fn is_identity_clip_transform(tr: &ClipTransform) -> bool {
    tr.crop_x.abs() <= 1e-6
        && tr.crop_y.abs() <= 1e-6
        && (tr.crop_width - 1.0).abs() <= 1e-6
        && (tr.crop_height - 1.0).abs() <= 1e-6
        && (tr.zoom - 1.0).abs() <= 1e-6
        && tr.pan_x.abs() <= 1e-6
        && tr.pan_y.abs() <= 1e-6
        && tr.rotation_deg.abs() <= 1e-6
}

fn render_model3d_layer_image(
    layer: &ActiveFrameLayer,
    canvas_w: u32,
    canvas_h: u32,
    model3d_renderer: Option<&dyn TimelineModel3dRendererPort>,
) -> Option<RgbaImage> {
    let renderer = model3d_renderer?;
    let default_spec = Model3dClipSpec::default();
    let spec = layer.model3d.as_ref().unwrap_or(&default_spec);
    let rgba = renderer
        .render_model3d_frame_rgba(
            &layer.source_path,
            spec,
            f64::from(layer.local_time_ms),
            canvas_w,
            canvas_h,
        )
        .ok()?;
    RgbaImage::from_raw(canvas_w, canvas_h, rgba)
}

fn apply_dip_color(img: &mut RgbaImage, dip_rgba: Rgba<u8>, progress: f64) {
    for px in img.pixels_mut() {
        for ch in 0..3 {
            px[ch] = dip_to_color_channel(dip_rgba[ch], px[ch], progress);
        }
    }
}

fn apply_angled_wipe_mask(img: &mut RgbaImage, angle_deg: f64, progress: f64) {
    let w = f64::from(img.width().max(1));
    let h = f64::from(img.height().max(1));
    for (x, y, px) in img.enumerate_pixels_mut() {
        let mask = angled_wipe_mask_alpha(f64::from(x), f64::from(y), w, h, angle_deg, progress);
        px[3] = (f64::from(px[3]) * mask).round().clamp(0.0, 255.0) as u8;
    }
}

#[allow(clippy::too_many_arguments)]
fn apply_layer_track_matte(
    processed: &mut RgbaImage,
    layer: &ActiveFrameLayer,
    canvas_w: u32,
    canvas_h: u32,
    preview_scale: f64,
    custom_luts: &BTreeMap<String, CustomLutEntry>,
    track_matte_sources: &BTreeMap<String, ActiveFrameLayer>,
    frame_seed: i32,
    sources: FrameSources<'_>,
) {
    let Some(ref matte_spec) = layer.track_matte else {
        return;
    };
    if !matte_spec.is_active() {
        return;
    }
    let scale = normalize_preview_scale(preview_scale);
    let empty_mattes = BTreeMap::new();
    let matte_img = track_matte_sources
        .get(matte_spec.matte_clip_id.trim())
        .and_then(|matte_layer| {
            render_layer_onto_transparent_canvas(
                matte_layer,
                canvas_w,
                canvas_h,
                preview_scale,
                0.0,
                None,
                custom_luts,
                &empty_mattes,
                frame_seed,
                sources,
            )
        });
    apply_track_matte_rgba(
        processed.as_mut(),
        matte_img.as_ref().map(|img| img.as_raw().as_slice()),
        canvas_w,
        canvas_h,
        matte_spec,
        scale,
    );
}

/// 2 枚のフルキャンバス RGBA レイヤーをプレマルチプライ線形補間
/// `(1 - p) * outgoing + p * incoming` で合成してキャンバスへ載せる。
/// 不透明同士の重なりでは輝度低下（暗転）が起きず、サイズ違いの余白も滑らかに消える。
fn composite_cross_dissolve(
    canvas: &mut RgbaImage,
    outgoing: Option<&RgbaImage>,
    incoming: Option<&RgbaImage>,
    progress: f64,
) {
    let p = progress.clamp(0.0, 1.0);
    let w_out = 1.0 - p;
    let w_in = p;

    match (outgoing, incoming) {
        (Some(out_img), Some(in_img)) => {
            let w = canvas.width().min(out_img.width()).min(in_img.width());
            let h = canvas.height().min(out_img.height()).min(in_img.height());
            for y in 0..h {
                for x in 0..w {
                    let opx = *out_img.get_pixel(x, y);
                    let ipx = *in_img.get_pixel(x, y);
                    let oa = f64::from(opx[3]) / 255.0;
                    let ia = f64::from(ipx[3]) / 255.0;
                    let mix_a = w_out * oa + w_in * ia;
                    if mix_a <= 1e-6 {
                        continue;
                    }
                    if mix_a >= 0.999_9 {
                        let r = (w_out * f64::from(opx[0]) + w_in * f64::from(ipx[0]))
                            .round()
                            .clamp(0.0, 255.0) as u8;
                        let g = (w_out * f64::from(opx[1]) + w_in * f64::from(ipx[1]))
                            .round()
                            .clamp(0.0, 255.0) as u8;
                        let b = (w_out * f64::from(opx[2]) + w_in * f64::from(ipx[2]))
                            .round()
                            .clamp(0.0, 255.0) as u8;
                        *canvas.get_pixel_mut(x, y) = Rgba([r, g, b, 255]);
                    } else {
                        let r = ((w_out * f64::from(opx[0]) * oa + w_in * f64::from(ipx[0]) * ia)
                            / mix_a)
                            .round()
                            .clamp(0.0, 255.0) as u8;
                        let g = ((w_out * f64::from(opx[1]) * oa + w_in * f64::from(ipx[1]) * ia)
                            / mix_a)
                            .round()
                            .clamp(0.0, 255.0) as u8;
                        let b = ((w_out * f64::from(opx[2]) * oa + w_in * f64::from(ipx[2]) * ia)
                            / mix_a)
                            .round()
                            .clamp(0.0, 255.0) as u8;
                        let a = (mix_a * 255.0).round().clamp(0.0, 255.0) as u8;
                        blend_pixel(
                            canvas.get_pixel_mut(x, y),
                            Rgba([r, g, b, a]),
                            1.0,
                            TimelineBlendMode::Normal,
                        );
                    }
                }
            }
        }
        (Some(out_img), None) => {
            composite_full_canvas(canvas, out_img, w_out, TimelineBlendMode::Normal)
        }
        (None, Some(in_img)) => {
            composite_full_canvas(canvas, in_img, w_in, TimelineBlendMode::Normal)
        }
        (None, None) => {}
    }
}

fn load_layer_frame_shared(layer: &ActiveFrameLayer) -> Option<(Arc<RgbaImage>, bool)> {
    let path = Path::new(&layer.source_path);
    if !path.is_file() {
        return None;
    }
    if layer.is_still_image {
        return load_still_cached(path);
    }
    load_layer_frame(layer).map(|img| (Arc::new(img), true))
}

fn load_layer_frame(layer: &ActiveFrameLayer) -> Option<RgbaImage> {
    let path = Path::new(&layer.source_path);
    if !path.is_file() {
        return None;
    }

    if layer.is_still_image {
        return crate::shared::image_io::decode_image_file(path)
            .ok()
            .map(|img| img.to_rgba8());
    }

    let ffmpeg = resolve_media_binary(MediaBinary::Ffmpeg).ok()?;
    let target_sec = layer
        .source_time_sec
        .filter(|v| v.is_finite() && *v >= 0.0)
        .unwrap_or_else(|| f64::from(layer.source_time_ms) / 1_000.0);

    // Select the exact source frame matching export's `-ss {source_in}` +
    // `fps={fps}:start_time=0:round=up:eof_action=pass` sample selection across CFR and VFR clips:
    // - At a trimmed clip's exact first frame (`local_time_ms == 0` with `source_in_ms > 0`),
    //   use input `-ss {target_sec}` so the initial frame matches export's `-ss {source_in}` cut.
    // - Otherwise normalize to a microsecond timebase (`settb=1/1000000`) and select the last
    //   decoded frame with `PTS <= target_sec`. Because `trim=end` is strictly exclusive
    //   (`pts < end`) in the stream timebase, a `+5 µs` guard retains exact rational-grid CFR
    //   frames (`PTS == target_sec`) while strictly excluding smartphone VFR frames that land
    //   `+11..67 µs` past the target grid boundary.
    if target_sec > 0.0 {
        if layer.local_time_ms > 0 {
            let pre_sec = (target_sec - 0.15).max(0.0);
            let rel_end_sec = (target_sec - pre_sec) + 0.000_005;
            let active_frame = {
                let _ffmpeg_guard = crate::shared::observability::enter_ffmpeg_process();
                Command::new(&ffmpeg.path)
                    .args([
                        "-v",
                        "error",
                        "-ss",
                        &format!("{pre_sec:.6}"),
                        "-i",
                        &layer.source_path,
                        "-vf",
                        &format!("settb=1/1000000,trim=end={rel_end_sec:.6},reverse"),
                        "-frames:v",
                        "1",
                        "-f",
                        "image2pipe",
                        "-vcodec",
                        "png",
                        "pipe:1",
                    ])
                    .output()
                    .ok()?
            };
            if active_frame.status.success() && !active_frame.stdout.is_empty() {
                return image::load_from_memory_with_format(&active_frame.stdout, ImageFormat::Png)
                    .ok()
                    .map(|img| img.to_rgba8());
            }
        }

        // Direct seek for `local_time_ms == 0` (matches export `-ss source_in`) and fallback
        // for very low-FPS sources where no frame fell inside `[pre_sec, target_sec]`.
        let direct_seek = {
            let _ffmpeg_guard = crate::shared::observability::enter_ffmpeg_process();
            Command::new(&ffmpeg.path)
                .args([
                    "-v",
                    "error",
                    "-ss",
                    &format!("{target_sec:.6}"),
                    "-i",
                    &layer.source_path,
                    "-frames:v",
                    "1",
                    "-f",
                    "image2pipe",
                    "-vcodec",
                    "png",
                    "pipe:1",
                ])
                .output()
                .ok()?
        };
        if direct_seek.status.success() && !direct_seek.stdout.is_empty() {
            return image::load_from_memory_with_format(&direct_seek.stdout, ImageFormat::Png)
                .ok()
                .map(|img| img.to_rgba8());
        }

        // Hold the last valid source frame when seek passes EOF (matches export's `tpad=stop_mode=clone`).
        let tail_hold = {
            let _ffmpeg_guard = crate::shared::observability::enter_ffmpeg_process();
            Command::new(&ffmpeg.path)
                .args([
                    "-v",
                    "error",
                    "-sseof",
                    "-0.25",
                    "-i",
                    &layer.source_path,
                    "-vf",
                    "reverse",
                    "-frames:v",
                    "1",
                    "-f",
                    "image2pipe",
                    "-vcodec",
                    "png",
                    "pipe:1",
                ])
                .output()
                .ok()?
        };
        if tail_hold.status.success() && !tail_hold.stdout.is_empty() {
            return image::load_from_memory_with_format(&tail_hold.stdout, ImageFormat::Png)
                .ok()
                .map(|img| img.to_rgba8());
        }
    }

    // t=0 or final fallback for ultra-short / single-frame clips
    let _ffmpeg_guard = crate::shared::observability::enter_ffmpeg_process();
    let fallback = Command::new(&ffmpeg.path)
        .args([
            "-v",
            "error",
            "-i",
            &layer.source_path,
            "-frames:v",
            "1",
            "-f",
            "image2pipe",
            "-vcodec",
            "png",
            "pipe:1",
        ])
        .output()
        .ok()?;
    if fallback.status.success() && !fallback.stdout.is_empty() {
        return image::load_from_memory_with_format(&fallback.stdout, ImageFormat::Png)
            .ok()
            .map(|img| img.to_rgba8());
    }
    None
}

pub(super) fn has_box_frame_effects(effects: &[EffectSpec]) -> bool {
    effects
        .iter()
        .any(|eff| eff.enabled && matches!(eff.kind, EffectKind::Border | EffectKind::DropShadow))
}

/// Renders a rotated / zoom-animated clip with box-frame effects (`Border`, `DropShadow`)
/// onto a full-canvas transparent RGBA buffer so preview stills and FFmpeg smooth-zoom exports
/// execute the exact same frame-then-rotate pipeline with zero corner gaps and pixel parity.
pub(super) fn render_box_framed_layer_onto_full_canvas(
    src: &RgbaImage,
    transform: &ClipTransform,
    fit_mode: ClipFitMode,
    effects: &[EffectSpec],
    canvas_w: u32,
    canvas_h: u32,
    preview_scale: f64,
) -> RgbaImage {
    let mut card =
        apply_crop_and_scale_for_transform(src.clone(), transform, fit_mode, canvas_w, canvas_h);
    card = apply_box_frame_effects_only(card, effects, preview_scale);
    let mut canvas = RgbaImage::from_pixel(canvas_w, canvas_h, Rgba([0, 0, 0, 0]));
    composite_transformed_card(
        &mut canvas,
        &card,
        transform,
        1.0,
        None,
        TimelineBlendMode::Normal,
    );
    canvas
}

fn apply_crop_and_scale(
    src: RgbaImage,
    layer: &ActiveFrameLayer,
    canvas_w: u32,
    canvas_h: u32,
) -> RgbaImage {
    apply_crop_and_scale_for_transform(src, &layer.transform, layer.fit_mode, canvas_w, canvas_h)
}

fn apply_crop_and_scale_for_transform(
    src: RgbaImage,
    tr: &ClipTransform,
    fit_mode: ClipFitMode,
    canvas_w: u32,
    canvas_h: u32,
) -> RgbaImage {
    let (sw, sh) = src.dimensions();
    let has_crop =
        tr.crop_x > 1e-4 || tr.crop_y > 1e-4 || tr.crop_width < 0.999_9 || tr.crop_height < 0.999_9;

    // Cover + slot crop fits the full source image via Cover directly into the canvas-relative
    // slot frame `(target_box_w * crop_width, target_box_h * crop_height)` so mixed portrait and
    // landscape media always fill multi-row / split-frame slots uniformly without collapsing.
    if fit_mode == ClipFitMode::Cover && has_crop {
        let (base_box_w, base_box_h) =
            fit_target_box(fit_mode, canvas_w, canvas_h, tr.zoom, tr.rotation_deg);
        let slot_box_w = (base_box_w * tr.crop_width.clamp(0.01, 1.0)).max(2.0);
        let slot_box_h = (base_box_h * tr.crop_height.clamp(0.01, 1.0)).max(2.0);
        let scale_x = slot_box_w / f64::from(sw.max(1));
        let scale_y = slot_box_h / f64::from(sh.max(1));
        let max_dim = f64::from(canvas_w.max(canvas_h).saturating_mul(4));
        let max_scale = (max_dim / f64::from(sw.max(1))).min(max_dim / f64::from(sh.max(1)));
        let scale = scale_x.max(scale_y).clamp(0.01, max_scale.min(8.0));
        let dst_w = (f64::from(sw) * scale).ceil().max(1.0) as u32;
        let dst_h = (f64::from(sh) * scale).ceil().max(1.0) as u32;
        let resized = if dst_w == sw && dst_h == sh {
            src
        } else {
            imageops::resize(&src, dst_w, dst_h, FilterType::Triangle)
        };
        let crop_w = (slot_box_w.round().max(1.0) as u32).min(resized.width());
        let crop_h = (slot_box_h.round().max(1.0) as u32).min(resized.height());
        let focal_x = if tr.crop_width < 0.999_9 {
            (tr.crop_x / (1.0 - tr.crop_width)).clamp(0.0, 1.0)
        } else {
            0.5
        };
        let focal_y = if tr.crop_height < 0.999_9 {
            (tr.crop_y / (1.0 - tr.crop_height)).clamp(0.0, 1.0)
        } else {
            0.5
        };
        let crop_x = ((f64::from(resized.width().saturating_sub(crop_w)) * focal_x).floor() as u32)
            .min(resized.width().saturating_sub(crop_w));
        let crop_y = ((f64::from(resized.height().saturating_sub(crop_h)) * focal_y).floor()
            as u32)
            .min(resized.height().saturating_sub(crop_h));
        return imageops::crop_imm(&resized, crop_x, crop_y, crop_w, crop_h).to_image();
    }

    let cropped = if has_crop {
        let cx = ((f64::from(sw) * tr.crop_x).round() as u32).min(sw.saturating_sub(1));
        let cy = ((f64::from(sh) * tr.crop_y).round() as u32).min(sh.saturating_sub(1));
        let cw = ((f64::from(sw) * tr.crop_width).round().max(1.0) as u32).min(sw - cx);
        let ch = ((f64::from(sh) * tr.crop_height).round().max(1.0) as u32).min(sh - cy);
        imageops::crop_imm(&src, cx, cy, cw.max(1), ch.max(1)).to_image()
    } else {
        src
    };

    let (cw, ch) = cropped.dimensions();
    let (target_box_w, target_box_h) =
        fit_target_box(fit_mode, canvas_w, canvas_h, tr.zoom, tr.rotation_deg);
    let scale_x = target_box_w / f64::from(cw.max(1));
    let scale_y = target_box_h / f64::from(ch.max(1));

    match fit_mode {
        ClipFitMode::Cover => {
            let max_dim = f64::from(canvas_w.max(canvas_h).saturating_mul(4));
            let max_scale = (max_dim / f64::from(cw.max(1))).min(max_dim / f64::from(ch.max(1)));
            let scale = scale_x.max(scale_y).clamp(0.01, max_scale.min(8.0));
            let dst_w = (f64::from(cw) * scale).ceil().max(1.0) as u32;
            let dst_h = (f64::from(ch) * scale).ceil().max(1.0) as u32;
            let resized = if dst_w == cw && dst_h == ch {
                cropped
            } else {
                imageops::resize(&cropped, dst_w, dst_h, FilterType::Triangle)
            };
            let crop_w = (target_box_w.ceil().max(1.0) as u32).min(resized.width());
            let crop_h = (target_box_h.ceil().max(1.0) as u32).min(resized.height());
            let crop_x = resized.width().saturating_sub(crop_w) / 2;
            let crop_y = resized.height().saturating_sub(crop_h) / 2;
            imageops::crop_imm(&resized, crop_x, crop_y, crop_w, crop_h).to_image()
        }
        ClipFitMode::Contain => {
            let scale = scale_x.min(scale_y).clamp(0.01, 8.0);
            let dst_w = ((f64::from(cw) * scale).round().max(1.0) as u32).min(canvas_w * 4);
            let dst_h = ((f64::from(ch) * scale).round().max(1.0) as u32).min(canvas_h * 4);
            if dst_w == cw && dst_h == ch {
                cropped
            } else {
                imageops::resize(&cropped, dst_w, dst_h, FilterType::Triangle)
            }
        }
    }
}

fn layer_has_active_keyer(layer: &ActiveFrameLayer) -> bool {
    layer.keyer.as_ref().is_some_and(ClipKeyerSpec::is_active)
}

fn apply_layer_keyer(img: &mut RgbaImage, layer: &ActiveFrameLayer, preview_scale: f64) {
    if let Some(ref keyer) = layer.keyer {
        if keyer.is_active() {
            let (w, h) = img.dimensions();
            apply_clip_keyer_rgba_scaled(img.as_mut(), w, h, keyer, preview_scale);
        }
    }
}

fn apply_layer_tracked_mosaic(img: &mut RgbaImage, layer: &ActiveFrameLayer) {
    if let Some(ref track) = layer.motion_track {
        if track.is_mosaic_blur_active() {
            let (w, h) = img.dimensions();
            let local_ms = layer
                .local_time_ms_f64
                .unwrap_or_else(|| f64::from(layer.local_time_ms));
            apply_tracked_mosaic_blur_rgba(img.as_mut(), w, h, track, local_ms);
        }
    }
}

fn apply_layer_color_pipeline(
    img: &mut RgbaImage,
    layer: &ActiveFrameLayer,
    custom_luts: &BTreeMap<String, CustomLutEntry>,
    frame_seed: i32,
) {
    let (w, h) = img.dimensions();
    apply_clip_color_pipeline_rgba(
        img.as_mut(),
        w,
        h,
        &layer.adjustment,
        layer.advanced_color.as_ref(),
        custom_luts,
        frame_seed,
        true,
    );
}

fn apply_visual_effects(img: RgbaImage, layer: &ActiveFrameLayer, preview_scale: f64) -> RgbaImage {
    apply_visual_effects_with_filter(
        img,
        &layer.effects,
        preview_scale,
        true,
        !layer_has_active_keyer(layer),
    )
}

fn apply_box_frame_effects_only(
    mut img: RgbaImage,
    effects: &[EffectSpec],
    preview_scale: f64,
) -> RgbaImage {
    for effect in effects {
        if !effect.enabled {
            continue;
        }
        match effect.kind {
            EffectKind::Border if effect.intensity >= 1.0 => {
                let full_px = (effect.intensity.round() as u32).min(64);
                let px = (f64::from(full_px) * preview_scale).round() as u32;
                if px > 0 {
                    let color = effect
                        .color_hex
                        .as_deref()
                        .and_then(parse_hex_rgba)
                        .unwrap_or(Rgba([255, 255, 255, 255]));
                    let mut framed =
                        RgbaImage::from_pixel(img.width() + px * 2, img.height() + px * 2, color);
                    imageops::overlay(&mut framed, &img, i64::from(px), i64::from(px));
                    img = framed;
                }
            }
            EffectKind::DropShadow if effect.intensity > 0.01 => {
                let full_offset = effect
                    .secondary
                    .unwrap_or(6.0)
                    .abs()
                    .clamp(2.0, 32.0)
                    .round();
                let offset = (full_offset * preview_scale).round() as u32;
                if offset > 0 {
                    let base = effect
                        .color_hex
                        .as_deref()
                        .and_then(parse_hex_rgba)
                        .unwrap_or(Rgba([0, 0, 0, 255]));
                    let shadow_alpha = (effect.intensity.clamp(0.0, 1.0) * 200.0).round() as u8;
                    let shadow_px = Rgba([base[0], base[1], base[2], shadow_alpha]);
                    let mut shadowed = RgbaImage::from_pixel(
                        img.width() + offset,
                        img.height() + offset,
                        Rgba([0, 0, 0, 0]),
                    );
                    for y in 0..img.height() {
                        for x in 0..img.width() {
                            if img.get_pixel(x, y)[3] > 16 {
                                shadowed.put_pixel(x + offset, y + offset, shadow_px);
                            }
                        }
                    }
                    imageops::overlay(&mut shadowed, &img, 0, 0);
                    img = shadowed;
                }
            }
            _ => {}
        }
    }
    img
}

fn apply_visual_effects_with_filter(
    mut img: RgbaImage,
    effects: &[EffectSpec],
    preview_scale: f64,
    include_box_frame_effects: bool,
    include_legacy_chroma_key: bool,
) -> RgbaImage {
    for effect in effects {
        match effect.kind {
            EffectKind::GaussianBlur if effect.intensity > 0.05 => {
                let sigma = effect.intensity * preview_scale;
                if sigma > 0.05 {
                    img = imageops::blur(&img, (sigma as f32).clamp(0.1, 50.0));
                }
            }
            EffectKind::Border if include_box_frame_effects && effect.intensity >= 1.0 => {
                let full_px = (effect.intensity.round() as u32).min(64);
                let px = (f64::from(full_px) * preview_scale).round() as u32;
                if px > 0 {
                    let color = effect
                        .color_hex
                        .as_deref()
                        .and_then(parse_hex_rgba)
                        .unwrap_or(Rgba([255, 255, 255, 255]));
                    let mut framed =
                        RgbaImage::from_pixel(img.width() + px * 2, img.height() + px * 2, color);
                    imageops::overlay(&mut framed, &img, i64::from(px), i64::from(px));
                    img = framed;
                }
            }
            EffectKind::Vignette if effect.intensity > 0.01 => {
                let (w, h) = img.dimensions();
                if w > 0 && h > 0 {
                    let angle = vignette_angle_for_intensity(effect.intensity);
                    let x0 = f64::from(w) * 0.5;
                    let y0 = f64::from(h) * 0.5;
                    let dmax = x0.hypot(y0).max(1.0);
                    let angle_div_dmax = angle / dmax;
                    for (x, y, px) in img.enumerate_pixels_mut() {
                        let dx = f64::from(x) - x0;
                        let dy = f64::from(y) - y0;
                        let theta =
                            (dx.hypot(dy) * angle_div_dmax).min(std::f64::consts::FRAC_PI_2);
                        let c = theta.cos();
                        let factor = c * c * c * c;
                        px[0] = (f64::from(px[0]) * factor).round().clamp(0.0, 255.0) as u8;
                        px[1] = (f64::from(px[1]) * factor).round().clamp(0.0, 255.0) as u8;
                        px[2] = (f64::from(px[2]) * factor).round().clamp(0.0, 255.0) as u8;
                    }
                }
            }
            EffectKind::ChromaKey if include_legacy_chroma_key => {
                let key = effect
                    .color_hex
                    .as_deref()
                    .and_then(parse_hex_rgba)
                    .unwrap_or(Rgba([0, 255, 0, 255]));
                let similarity = effect.intensity.clamp(0.01, 1.0);
                let blend = effect.secondary.unwrap_or(0.08).clamp(0.0, 1.0);
                let max_rgb_dist = (255.0_f64 * 255.0 * 3.0).sqrt();
                for px in img.pixels_mut() {
                    let dr = f64::from(px[0]) - f64::from(key[0]);
                    let dg = f64::from(px[1]) - f64::from(key[1]);
                    let db = f64::from(px[2]) - f64::from(key[2]);
                    let diff = (dr * dr + dg * dg + db * db).sqrt() / max_rgb_dist;
                    let key_alpha = if blend > 0.0001 {
                        ((diff - similarity) / blend).clamp(0.0, 1.0)
                    } else if diff > similarity {
                        1.0
                    } else {
                        0.0
                    };
                    px[3] = (f64::from(px[3]) * key_alpha).round().clamp(0.0, 255.0) as u8;
                }
            }
            EffectKind::Glow if effect.intensity > 0.05 => {
                let full_radius = effect.secondary.unwrap_or(4.0).clamp(1.0, 18.0);
                let radius = (full_radius * preview_scale).max(0.1) as f32;
                let blurred = imageops::blur(&img, radius);
                let strength = effect.intensity.clamp(0.0, 1.0);
                for (px, bpx) in img.pixels_mut().zip(blurred.pixels()) {
                    for ch in 0..3 {
                        let a = f64::from(px[ch]) / 255.0;
                        let b = f64::from(bpx[ch]) / 255.0;
                        let screened = 1.0 - (1.0 - a) * (1.0 - b);
                        let mixed = a + (screened - a) * strength;
                        px[ch] = (mixed.clamp(0.0, 1.0) * 255.0).round() as u8;
                    }
                }
            }
            EffectKind::DropShadow if include_box_frame_effects && effect.intensity > 0.01 => {
                let full_offset = effect
                    .secondary
                    .unwrap_or(6.0)
                    .abs()
                    .clamp(2.0, 32.0)
                    .round();
                let offset = (full_offset * preview_scale).round() as u32;
                if offset > 0 {
                    let shadow_alpha = (effect.intensity.clamp(0.0, 1.0) * 200.0).round() as u8;
                    let mut shadowed = RgbaImage::from_pixel(
                        img.width() + offset,
                        img.height() + offset,
                        Rgba([0, 0, 0, 0]),
                    );
                    for y in 0..img.height() {
                        for x in 0..img.width() {
                            if img.get_pixel(x, y)[3] > 16 {
                                shadowed.put_pixel(
                                    x + offset,
                                    y + offset,
                                    Rgba([0, 0, 0, shadow_alpha]),
                                );
                            }
                        }
                    }
                    imageops::overlay(&mut shadowed, &img, 0, 0);
                    img = shadowed;
                }
            }
            EffectKind::Speed
            | EffectKind::GaussianBlur
            | EffectKind::Border
            | EffectKind::Vignette
            | EffectKind::ChromaKey
            | EffectKind::Glow
            | EffectKind::DropShadow => {}
        }
    }
    img
}

fn composite_full_canvas(
    canvas: &mut RgbaImage,
    src: &RgbaImage,
    opacity: f64,
    blend_mode: TimelineBlendMode,
) {
    let opacity = opacity.clamp(0.0, 1.0);
    if opacity <= 0.001 {
        return;
    }
    let w = canvas.width().min(src.width()) as usize;
    let h = canvas.height().min(src.height()) as usize;
    let cw = canvas.width() as usize;
    let sw = src.width() as usize;
    let dst_raw = canvas.as_mut();
    let src_raw = src.as_raw();
    let opaque_normal_layer = opacity >= 0.999 && blend_mode == TimelineBlendMode::Normal;

    for y in 0..h {
        let mut d_off = y * cw * 4;
        let mut s_off = y * sw * 4;
        for _ in 0..w {
            let sa = src_raw[s_off + 3];
            if sa == 0 {
                // 透明画素はスキップ
            } else if opaque_normal_layer && sa == 255 {
                dst_raw[d_off] = src_raw[s_off];
                dst_raw[d_off + 1] = src_raw[s_off + 1];
                dst_raw[d_off + 2] = src_raw[s_off + 2];
                dst_raw[d_off + 3] = 255;
            } else {
                let mut dst_px = Rgba([
                    dst_raw[d_off],
                    dst_raw[d_off + 1],
                    dst_raw[d_off + 2],
                    dst_raw[d_off + 3],
                ]);
                let src_px = Rgba([src_raw[s_off], src_raw[s_off + 1], src_raw[s_off + 2], sa]);
                blend_pixel(&mut dst_px, src_px, opacity, blend_mode);
                dst_raw[d_off] = dst_px[0];
                dst_raw[d_off + 1] = dst_px[1];
                dst_raw[d_off + 2] = dst_px[2];
                dst_raw[d_off + 3] = dst_px[3];
            }
            d_off += 4;
            s_off += 4;
        }
    }
}

fn composite_layer_with_opacity(
    canvas: &mut RgbaImage,
    src: &RgbaImage,
    layer: &ActiveFrameLayer,
    raw_opacity: f64,
    slide_progress: Option<f64>,
    blend_mode: TimelineBlendMode,
) {
    composite_transformed_card(
        canvas,
        src,
        &layer.transform,
        raw_opacity,
        slide_progress,
        blend_mode,
    );
}

fn composite_transformed_card(
    canvas: &mut RgbaImage,
    src: &RgbaImage,
    transform: &ClipTransform,
    raw_opacity: f64,
    slide_progress: Option<f64>,
    blend_mode: TimelineBlendMode,
) {
    let (cw, ch) = canvas.dimensions();
    let (sw, sh) = src.dimensions();
    let opacity = raw_opacity.clamp(0.0, 1.0);
    if opacity <= 0.001 {
        return;
    }

    let mut center_x = f64::from(cw) * 0.5 + transform.pan_x * f64::from(cw);
    let center_y = f64::from(ch) * 0.5 + transform.pan_y * f64::from(ch);
    if let Some(progress) = slide_progress {
        let base_x = center_x - f64::from(sw) * 0.5;
        let slide_x = slide_in_x_px(f64::from(cw), base_x, progress);
        center_x += slide_x - base_x;
    }
    let rot_rad = transform.rotation_deg.to_radians();

    if rot_rad.abs() < 1e-3 {
        let origin_x = (center_x - f64::from(sw) * 0.5).round() as i64;
        let origin_y = (center_y - f64::from(sh) * 0.5).round() as i64;
        for sy in 0..sh {
            let dy = origin_y + i64::from(sy);
            if dy < 0 || dy >= i64::from(ch) {
                continue;
            }
            for sx in 0..sw {
                let dx = origin_x + i64::from(sx);
                if dx < 0 || dx >= i64::from(cw) {
                    continue;
                }
                blend_pixel(
                    canvas.get_pixel_mut(dx as u32, dy as u32),
                    *src.get_pixel(sx, sy),
                    opacity,
                    blend_mode,
                );
            }
        }
    } else {
        // Inverse-mapped premultiplied-bilinear rotation around clip center so tilted edges
        // (especially crisp borders) stay anti-aliased and match FFmpeg export parity.
        let cos_r = rot_rad.cos();
        let sin_r = rot_rad.sin();
        let half_sw = f64::from(sw) * 0.5;
        let half_sh = f64::from(sh) * 0.5;
        let bound_r = (half_sw * half_sw + half_sh * half_sh).sqrt() + 1.0;
        let min_x = ((center_x - bound_r).floor() as i64).clamp(0, i64::from(cw)) as u32;
        let max_x = ((center_x + bound_r).ceil() as i64).clamp(0, i64::from(cw)) as u32;
        let min_y = ((center_y - bound_r).floor() as i64).clamp(0, i64::from(ch)) as u32;
        let max_y = ((center_y + bound_r).ceil() as i64).clamp(0, i64::from(ch)) as u32;

        let sample_rgba = |ix: i64, iy: i64| -> [f64; 4] {
            if ix >= 0 && ix < i64::from(sw) && iy >= 0 && iy < i64::from(sh) {
                let p = src.get_pixel(ix as u32, iy as u32);
                [
                    f64::from(p[0]),
                    f64::from(p[1]),
                    f64::from(p[2]),
                    f64::from(p[3]),
                ]
            } else {
                [0.0, 0.0, 0.0, 0.0]
            }
        };

        for dy in min_y..max_y {
            let rel_y = f64::from(dy) + 0.5 - center_y;
            for dx in min_x..max_x {
                let rel_x = f64::from(dx) + 0.5 - center_x;
                let src_x = rel_x * cos_r + rel_y * sin_r + half_sw - 0.5;
                let src_y = -rel_x * sin_r + rel_y * cos_r + half_sh - 0.5;
                if src_x <= -1.0
                    || src_x >= f64::from(sw)
                    || src_y <= -1.0
                    || src_y >= f64::from(sh)
                {
                    continue;
                }
                let x0 = src_x.floor() as i64;
                let y0 = src_y.floor() as i64;
                let fx = src_x - (x0 as f64);
                let fy = src_y - (y0 as f64);
                let c00 = sample_rgba(x0, y0);
                let c10 = sample_rgba(x0 + 1, y0);
                let c01 = sample_rgba(x0, y0 + 1);
                let c11 = sample_rgba(x0 + 1, y0 + 1);
                let w00 = (1.0 - fx) * (1.0 - fy);
                let w10 = fx * (1.0 - fy);
                let w01 = (1.0 - fx) * fy;
                let w11 = fx * fy;
                let a = c00[3] * w00 + c10[3] * w10 + c01[3] * w01 + c11[3] * w11;
                if a <= 0.5 {
                    continue;
                }
                let pm_r = c00[0] * c00[3] * w00
                    + c10[0] * c10[3] * w10
                    + c01[0] * c01[3] * w01
                    + c11[0] * c11[3] * w11;
                let pm_g = c00[1] * c00[3] * w00
                    + c10[1] * c10[3] * w10
                    + c01[1] * c01[3] * w01
                    + c11[1] * c11[3] * w11;
                let pm_b = c00[2] * c00[3] * w00
                    + c10[2] * c10[3] * w10
                    + c01[2] * c01[3] * w01
                    + c11[2] * c11[3] * w11;
                let px = Rgba([
                    (pm_r / a).round().clamp(0.0, 255.0) as u8,
                    (pm_g / a).round().clamp(0.0, 255.0) as u8,
                    (pm_b / a).round().clamp(0.0, 255.0) as u8,
                    a.round().clamp(0.0, 255.0) as u8,
                ]);
                blend_pixel(canvas.get_pixel_mut(dx, dy), px, opacity, blend_mode);
            }
        }
    }
}

fn blend_pixel(dst: &mut Rgba<u8>, src: Rgba<u8>, opacity: f64, blend_mode: TimelineBlendMode) {
    if src[3] == 255 && opacity == 1.0 && blend_mode == TimelineBlendMode::Normal {
        *dst = src;
        return;
    }
    let sa = (f64::from(src[3]) / 255.0) * opacity;
    if sa <= 0.001 {
        return;
    }
    let da = f64::from(dst[3]) / 255.0;
    let out_a = sa + da * (1.0 - sa);
    if out_a <= 1e-6 {
        return;
    }
    for ch in 0..3 {
        let sc = f64::from(src[ch]) / 255.0;
        let dc = f64::from(dst[ch]) / 255.0;
        let blended_s = if da > 1e-6 && blend_mode != TimelineBlendMode::Normal {
            (1.0 - da) * sc + da * blend_mode.blend_channel(dc, sc)
        } else {
            sc
        };
        let out_c = (blended_s * sa + dc * da * (1.0 - sa)) / out_a;
        dst[ch] = (out_c.clamp(0.0, 1.0) * 255.0).round() as u8;
    }
    dst[3] = (out_a.clamp(0.0, 1.0) * 255.0).round() as u8;
}

fn parse_hex_rgba(hex: &str) -> Option<Rgba<u8>> {
    let trimmed = hex.trim();
    if trimmed.eq_ignore_ascii_case("transparent") {
        return Some(Rgba([0, 0, 0, 0]));
    }
    let clean = trimmed.trim_start_matches('#');
    if !clean.is_ascii() || (clean.len() != 6 && clean.len() != 8) {
        return None;
    }
    let r = u8::from_str_radix(&clean[0..2], 16).ok()?;
    let g = u8::from_str_radix(&clean[2..4], 16).ok()?;
    let b = u8::from_str_radix(&clean[4..6], 16).ok()?;
    let a = if clean.len() == 8 {
        u8::from_str_radix(&clean[6..8], 16).ok()?
    } else {
        255
    };
    Some(Rgba([r, g, b, a]))
}
