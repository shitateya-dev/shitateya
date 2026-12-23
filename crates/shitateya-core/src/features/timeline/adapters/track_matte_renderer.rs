//! トラックマット（アルファマット・ルミナンスマットおよび反転）の単一合成器。
//!
//! 確認再生（`frame_renderer`）と実 FFmpeg 書き出し（`smooth_zoom_renderer`）の両方が
//! [`apply_track_matte_rgba`] を共有することで、移動する文字・図形の内側表示、
//! 半透明エッジ（アンチエイリアス・フェザー）を保ったままの反転、
//! 確認用マット源の非露出をプレビュー PNG と書き出し MP4 で一致させる。

use std::collections::BTreeMap;
#[cfg(unix)]
use std::io::Read;
#[cfg(unix)]
use std::path::Path;
#[cfg(unix)]
use std::process::Child;

use image::RgbaImage;

#[cfg(unix)]
use super::smooth_zoom_renderer::{
    cleanup_video_decoder, probe_video_dimensions_for_matte, render_smooth_zoom_opaque_rgba_into,
    render_smooth_zoom_rgba_into, resolve_layer_transform_with_motion_pub,
    spawn_video_decoder_for_matte, SmoothZoomScratch,
};
#[cfg(unix)]
use crate::features::timeline::application::ports::TimelineModel3dRendererPort;
#[cfg(unix)]
use crate::features::timeline::domain::{
    apply_clip_color_pipeline_rgba, apply_clip_keyer_rgba, apply_tracked_mosaic_blur_rgba,
    ClipAdvancedColorSpec, ClipTransform, CustomLutEntry, Model3dClipSpec, RationalFps,
    SmoothZoomMapping, VideoLayerPlan,
};
use crate::features::timeline::domain::{
    matte_factor_from_channel, raw_matte_channel_value, ClipTrackMatteSpec,
};

/// 塗り側（映像側）フルキャンバス直アルファ RGBA バッファへ、マット源 RGBA を単一ロジックで適用する。
///
/// - `matte_rgba` が `None`（マット源クリップの時間外フレーム）の場合は全面透明マット（`raw = 0.0`）として扱い、
///   通常マット時は全面非表示、反転マット時は全面表示（Adobe After Effects と同一挙動）になる。
/// - 半透明の縁（アンチエイリアス画素およびフェザー領域）は二値化せず、実数係数で滑らかに乗算する。
/// - `scale` はプレビュー解像度倍率（フル解像度書き出し時は `1.0`）で、`feather_px` を解像度比で揃える。
pub fn apply_track_matte_rgba(
    fill_rgba: &mut [u8],
    matte_rgba: Option<&[u8]>,
    width: u32,
    height: u32,
    spec: &ClipTrackMatteSpec,
    scale: f64,
) {
    if !spec.is_active() || width == 0 || height == 0 {
        return;
    }
    let pixel_count = (width as usize).saturating_mul(height as usize);
    let expected_len = pixel_count.saturating_mul(4);
    if fill_rgba.len() != expected_len {
        return;
    }

    let Some(matte_bytes) = matte_rgba.filter(|bytes| bytes.len() == expected_len) else {
        // マット源が存在しない時刻: raw = 0.0 -> 通常は非表示、反転は全面維持
        if !spec.mode.is_inverted() {
            fill_rgba.fill(0);
        }
        return;
    };

    let feather_sigma = (spec.feather_px * scale.clamp(1e-3, 16.0) * 0.5) as f32;
    if feather_sigma > 0.05 {
        let mut matte_field = Vec::with_capacity(pixel_count);
        for &chunk in matte_bytes.as_chunks::<4>().0 {
            matte_field.push(raw_matte_channel_value(chunk, spec.mode));
        }
        let blurred = blur_scalar_field_separable(
            &matte_field,
            width as usize,
            height as usize,
            feather_sigma,
        );
        for (px, &raw) in fill_rgba
            .as_chunks_mut::<4>()
            .0
            .iter_mut()
            .zip(blurred.iter())
        {
            let factor = matte_factor_from_channel(raw, spec.mode);
            let new_a = (f32::from(px[3]) * factor).round().clamp(0.0, 255.0) as u8;
            px[3] = new_a;
            if new_a == 0 {
                px[0] = 0;
                px[1] = 0;
                px[2] = 0;
            }
        }
    } else {
        for (px, &mpx) in fill_rgba
            .as_chunks_mut::<4>()
            .0
            .iter_mut()
            .zip(matte_bytes.as_chunks::<4>().0.iter())
        {
            let raw = raw_matte_channel_value(mpx, spec.mode);
            let factor = matte_factor_from_channel(raw, spec.mode);
            let new_a = (f32::from(px[3]) * factor).round().clamp(0.0, 255.0) as u8;
            px[3] = new_a;
            if new_a == 0 {
                px[0] = 0;
                px[1] = 0;
                px[2] = 0;
            }
        }
    }
}

/// 1 チャンネル浮動小数フィールドへ分離型ガウスぼかしを適用する（フェザー専用）。
fn blur_scalar_field_separable(src: &[f32], width: usize, height: usize, sigma: f32) -> Vec<f32> {
    let radius = ((sigma * 3.0).ceil() as usize).clamp(1, 64);
    let mut kernel = Vec::with_capacity(radius * 2 + 1);
    let inv_two_sigma_sq = 1.0 / (2.0 * sigma * sigma);
    let mut weight_sum = 0.0_f32;
    for k in -(radius as isize)..=(radius as isize) {
        let kf = k as f32;
        let w = (-(kf * kf) * inv_two_sigma_sq).exp();
        kernel.push(w);
        weight_sum += w;
    }
    if weight_sum > 0.0 {
        for w in &mut kernel {
            *w /= weight_sum;
        }
    }

    let mut horiz = vec![0.0_f32; width * height];
    for y in 0..height {
        let row_off = y * width;
        for x in 0..width {
            let mut acc = 0.0_f32;
            for (ki, &w) in kernel.iter().enumerate() {
                let dx = ki as isize - radius as isize;
                let sx = (x as isize + dx).clamp(0, width as isize - 1) as usize;
                acc += src[row_off + sx] * w;
            }
            horiz[row_off + x] = acc;
        }
    }

    let mut out = vec![0.0_f32; width * height];
    for y in 0..height {
        for x in 0..width {
            let mut acc = 0.0_f32;
            for (ki, &w) in kernel.iter().enumerate() {
                let dy = ki as isize - radius as isize;
                let sy = (y as isize + dy).clamp(0, height as isize - 1) as usize;
                acc += horiz[sy * width + x] * w;
            }
            out[y * width + x] = acc.clamp(0.0, 1.0);
        }
    }
    out
}

/// 書き出し FIFO ストリーム内でマット源レイヤーを独立時刻評価してフルキャンバス RGBA を生成する評価器。
#[cfg(unix)]
pub(crate) struct ExportTrackMatteEvaluator {
    spec: ClipTrackMatteSpec,
    matte_layer: Option<VideoLayerPlan>,
    still_img: Option<(RgbaImage, bool)>,
    video_decoder: Option<(
        Child,
        u32,
        u32,
        Vec<u8>,
        crate::shared::observability::FfmpegProcessGuard,
    )>,
    decoded_video_frames: u32,
    has_video_frame: bool,
    last_still_tr: Option<ClipTransform>,
    last_still_blur_key: Option<u32>,
    still_base_buf: Vec<u8>,
    matte_buf: Vec<u8>,
    scratch: SmoothZoomScratch,
}

#[cfg(unix)]
impl ExportTrackMatteEvaluator {
    pub(crate) fn prepare(
        ffmpeg_path: &Path,
        spec: ClipTrackMatteSpec,
        matte_layer: Option<VideoLayerPlan>,
        canvas_w: u32,
        canvas_h: u32,
        rate: RationalFps,
    ) -> Result<Self, String> {
        let frame_bytes = (canvas_w as usize) * (canvas_h as usize) * 4;
        let mut still_img = None;
        let mut video_decoder = None;

        if let Some(ref ml) = matte_layer {
            if ml.is_model3d() {
                // Rendered per-frame via model3d_renderer
            } else if ml.is_still_image {
                let img = crate::shared::image_io::decode_image_file(Path::new(&ml.source_path))
                    .map_err(|err| {
                        format!(
                            "マット源の静止画 '{}' を開けませんでした: {err}",
                            ml.source_path
                        )
                    })?
                    .to_rgba8();
                let opaque = img.pixels().all(|px| px[3] == 255);
                still_img = Some((img, opaque));
            } else {
                let matte_frame_count = ml
                    .duration_frames
                    .map(|df| df.clamp(1, u64::from(u32::MAX)) as u32)
                    .unwrap_or_else(|| {
                        rate.duration_ms_to_frame_count(ml.duration_ms)
                            .clamp(1, u64::from(u32::MAX)) as u32
                    });
                let (src_w, src_h) = probe_video_dimensions_for_matte(
                    ffmpeg_path,
                    &ml.source_path,
                    ml.source_in_ms,
                )?;
                let (child, ffmpeg_guard) =
                    spawn_video_decoder_for_matte(ffmpeg_path, ml, rate, matte_frame_count)?;
                let raw_buf = vec![0u8; (src_w as usize) * (src_h as usize) * 4];
                video_decoder = Some((child, src_w, src_h, raw_buf, ffmpeg_guard));
            }
        }

        Ok(Self {
            spec,
            matte_layer,
            still_img,
            video_decoder,
            decoded_video_frames: 0,
            has_video_frame: false,
            last_still_tr: None,
            last_still_blur_key: None,
            still_base_buf: Vec::new(),
            matte_buf: vec![0u8; frame_bytes],
            scratch: SmoothZoomScratch::default(),
        })
    }

    pub(crate) fn spec(&self) -> &ClipTrackMatteSpec {
        &self.spec
    }

    /// 指定タイムライン時刻 `timeline_ms`（および `timeline_frame_idx`）におけるマット源 RGBA を評価する。
    /// マット源クリップの表示範囲外のフレームでは `Ok(None)` を返す。
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn evaluate_at(
        &mut self,
        timeline_frame_idx: u64,
        timeline_ms: f64,
        canvas_w: u32,
        canvas_h: u32,
        rate: RationalFps,
        custom_luts: &BTreeMap<String, CustomLutEntry>,
        model3d_renderer: Option<&dyn TimelineModel3dRendererPort>,
    ) -> Result<Option<&[u8]>, String> {
        let Some(ref ml) = self.matte_layer else {
            return Ok(None);
        };
        let fps = rate.nominal_int_fps().max(1);
        let fps_f = rate.as_f64();

        let (active, matte_local_ms, target_video_frame_idx) =
            if let Some((sf, ef)) = ml.effective_frame_range_rational(rate) {
                if timeline_frame_idx < sf || timeline_frame_idx >= ef {
                    (false, 0.0, 0_u32)
                } else {
                    let local_f = timeline_frame_idx.saturating_sub(sf);
                    let local_ms = (local_f as f64) * 1_000.0 / fps_f;
                    (true, local_ms, local_f.min(u64::from(u32::MAX)) as u32)
                }
            } else {
                let start = f64::from(ml.start_ms);
                let end = f64::from(ml.start_ms.saturating_add(ml.duration_ms));
                if timeline_ms + 0.5 < start || timeline_ms + 0.5 >= end {
                    (false, 0.0, 0_u32)
                } else {
                    let local_ms = (timeline_ms - start).max(0.0);
                    let local_f = ((local_ms * fps_f) / 1_000.0).round().max(0.0) as u32;
                    (true, local_ms, local_f)
                }
            };

        if !active {
            return Ok(None);
        }

        let tr =
            resolve_layer_transform_with_motion_pub(ml, matte_local_ms, canvas_w, canvas_h, fps);
        let apply_keyer = ml.has_active_keyer();
        let has_tracked_mosaic = ml.has_active_mosaic_blur();
        let has_keyframed_blur = ml.has_keyframed_blur();
        let apply_adv_color = ml.has_advanced_color_grade()
            || apply_keyer
            || has_tracked_mosaic
            || has_keyframed_blur;
        let has_animated_grain = ml
            .advanced_color
            .as_ref()
            .is_some_and(ClipAdvancedColorSpec::has_animated_grain);
        let per_frame_still_color_or_mosaic =
            (apply_adv_color && has_animated_grain) || has_tracked_mosaic;
        let per_frame_still_post = per_frame_still_color_or_mosaic || has_keyframed_blur;
        let frame_seed = timeline_frame_idx.min(i32::MAX as u64) as i32;
        let has_frame_effects = super::frame_renderer::has_box_frame_effects(&ml.effects);
        let out_frame_bytes = self.matte_buf.len();

        if ml.is_model3d() {
            let renderer = model3d_renderer.ok_or_else(|| {
                "3D モデルをマット源として書き出すには 3D レンダラーの接続が必要です".to_string()
            })?;
            let default_spec = Model3dClipSpec::default();
            let spec3d = ml.model3d.as_ref().unwrap_or(&default_spec);
            let raw = renderer
                .render_model3d_frame_rgba(
                    &ml.source_path,
                    spec3d,
                    matte_local_ms,
                    canvas_w,
                    canvas_h,
                )
                .map_err(|err| format!("マット源 3D モデル描画に失敗しました: {err}"))?;
            let mapping = SmoothZoomMapping::compute(
                canvas_w,
                canvas_h,
                canvas_w,
                canvas_h,
                ml.fit_mode,
                &tr,
            );
            render_smooth_zoom_rgba_into(
                &raw,
                canvas_w,
                &mapping,
                &mut self.scratch,
                &mut self.matte_buf,
            );
            if apply_keyer {
                if let Some(ref keyer) = ml.keyer {
                    apply_clip_keyer_rgba(&mut self.matte_buf, canvas_w, canvas_h, keyer);
                }
            }
            if apply_adv_color {
                apply_clip_color_pipeline_rgba(
                    &mut self.matte_buf,
                    canvas_w,
                    canvas_h,
                    &ml.adjustment,
                    ml.advanced_color.as_ref(),
                    custom_luts,
                    frame_seed,
                    false,
                );
            }
        } else if let Some((ref img, opaque)) = self.still_img {
            let transform_changed = self.last_still_tr.as_ref() != Some(&tr);
            if transform_changed {
                let target_buf: &mut [u8] = if per_frame_still_post {
                    if self.still_base_buf.len() != out_frame_bytes {
                        self.still_base_buf.resize(out_frame_bytes, 0);
                    }
                    &mut self.still_base_buf
                } else {
                    &mut self.matte_buf
                };
                if has_frame_effects {
                    let rendered = super::frame_renderer::render_box_framed_layer_onto_full_canvas(
                        img,
                        &tr,
                        ml.fit_mode,
                        &ml.effects,
                        canvas_w,
                        canvas_h,
                        1.0,
                    );
                    target_buf.copy_from_slice(rendered.as_raw());
                } else {
                    let mapping = SmoothZoomMapping::compute(
                        img.width(),
                        img.height(),
                        canvas_w,
                        canvas_h,
                        ml.fit_mode,
                        &tr,
                    );
                    if opaque {
                        render_smooth_zoom_opaque_rgba_into(
                            img.as_raw(),
                            img.width(),
                            &mapping,
                            &mut self.scratch,
                            target_buf,
                        );
                    } else {
                        render_smooth_zoom_rgba_into(
                            img.as_raw(),
                            img.width(),
                            &mapping,
                            &mut self.scratch,
                            target_buf,
                        );
                    }
                }
                if apply_keyer {
                    if let Some(ref keyer) = ml.keyer {
                        apply_clip_keyer_rgba(target_buf, canvas_w, canvas_h, keyer);
                    }
                }
                if apply_adv_color && !has_animated_grain {
                    apply_clip_color_pipeline_rgba(
                        target_buf,
                        canvas_w,
                        canvas_h,
                        &ml.adjustment,
                        ml.advanced_color.as_ref(),
                        custom_luts,
                        frame_seed,
                        false,
                    );
                }
                apply_opacity_to_rgba(target_buf, tr.opacity);
                self.last_still_tr = Some(tr.clone());
                self.last_still_blur_key = None;
            }
            if per_frame_still_post {
                let blur_sigma = if has_keyframed_blur {
                    ml.evaluate_blur_radius_at_ms(matte_local_ms, fps)
                        .unwrap_or(0.0)
                } else {
                    0.0
                };
                let blur_key = (blur_sigma * 10_000.0).round() as u32;
                let can_reuse =
                    !per_frame_still_color_or_mosaic && self.last_still_blur_key == Some(blur_key);
                if !can_reuse {
                    self.matte_buf.copy_from_slice(&self.still_base_buf);
                    if apply_adv_color && has_animated_grain {
                        apply_clip_color_pipeline_rgba(
                            &mut self.matte_buf,
                            canvas_w,
                            canvas_h,
                            &ml.adjustment,
                            ml.advanced_color.as_ref(),
                            custom_luts,
                            frame_seed,
                            false,
                        );
                    }
                    if let Some(ref track) = ml.motion_track {
                        if track.is_mosaic_blur_active() {
                            apply_tracked_mosaic_blur_rgba(
                                &mut self.matte_buf,
                                canvas_w,
                                canvas_h,
                                track,
                                matte_local_ms,
                            );
                        }
                    }
                    if has_keyframed_blur && blur_sigma > 0.05 {
                        if let Some(img) = RgbaImage::from_raw(
                            canvas_w,
                            canvas_h,
                            std::mem::take(&mut self.matte_buf),
                        ) {
                            self.matte_buf =
                                image::imageops::blur(&img, (blur_sigma as f32).clamp(0.1, 50.0))
                                    .into_raw();
                        } else {
                            self.matte_buf = vec![0u8; out_frame_bytes];
                        }
                    }
                    if !per_frame_still_color_or_mosaic {
                        self.last_still_blur_key = Some(blur_key);
                    }
                }
            }
        } else if let Some((ref mut child, src_w, src_h, ref mut raw_buf, _)) = self.video_decoder {
            let stdout = child.stdout.as_mut().ok_or_else(|| {
                "マット源動画デコーダの標準出力を取得できませんでした".to_string()
            })?;
            while self.decoded_video_frames <= target_video_frame_idx {
                match stdout.read_exact(raw_buf) {
                    Ok(()) => {
                        self.has_video_frame = true;
                        self.decoded_video_frames = self.decoded_video_frames.saturating_add(1);
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::UnexpectedEof => {
                        if !self.has_video_frame {
                            return Err(format!(
                                "マット源動画 '{}' からフレームを 1 枚も復号できませんでした",
                                ml.source_path
                            ));
                        }
                        self.decoded_video_frames = target_video_frame_idx.saturating_add(1);
                        break;
                    }
                    Err(err) => {
                        return Err(format!(
                            "マット源動画 '{}' の復号読み込みに失敗しました: {err}",
                            ml.source_path
                        ));
                    }
                }
            }
            let mapping =
                SmoothZoomMapping::compute(src_w, src_h, canvas_w, canvas_h, ml.fit_mode, &tr);
            render_smooth_zoom_rgba_into(
                raw_buf,
                src_w,
                &mapping,
                &mut self.scratch,
                &mut self.matte_buf,
            );
            if apply_keyer {
                if let Some(ref keyer) = ml.keyer {
                    apply_clip_keyer_rgba(&mut self.matte_buf, canvas_w, canvas_h, keyer);
                }
            }
            if apply_adv_color {
                apply_clip_color_pipeline_rgba(
                    &mut self.matte_buf,
                    canvas_w,
                    canvas_h,
                    &ml.adjustment,
                    ml.advanced_color.as_ref(),
                    custom_luts,
                    frame_seed,
                    false,
                );
            }
            apply_opacity_to_rgba(&mut self.matte_buf, tr.opacity);
        }

        if ml.is_model3d() {
            apply_opacity_to_rgba(&mut self.matte_buf, tr.opacity);
        }

        Ok(Some(&self.matte_buf))
    }
}

#[cfg(unix)]
impl Drop for ExportTrackMatteEvaluator {
    fn drop(&mut self) {
        cleanup_video_decoder(self.video_decoder.take());
    }
}

#[cfg(unix)]
fn apply_opacity_to_rgba(buf: &mut [u8], opacity: f64) {
    let op = opacity.clamp(0.0, 1.0);
    if (op - 1.0).abs() <= 1e-4 {
        return;
    }
    for px in buf.as_chunks_mut::<4>().0 {
        px[3] = (f64::from(px[3]) * op).round().clamp(0.0, 255.0) as u8;
    }
}
