//! 単一パス分離型サブピクセル Lanczos3 リサンプラと、FFmpeg 書き出し向けストリーミング供給器。
//!
//! プレビュー（`frame_renderer`）と MP4 書き出し（`ffmpeg_exporter`）の両方から同じ
//! [`render_smooth_zoom_frame_into`] を呼ぶことで、整数丸めによる座標揺れと多段縮小ボケを解消し、
//! プレビューと書き出しの画質・構図を一致させる。

use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::{BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};

use image::{imageops, RgbaImage};

use super::track_matte_renderer::{apply_track_matte_rgba, ExportTrackMatteEvaluator};
use crate::features::timeline::application::ports::TimelineModel3dRendererPort;
use crate::features::timeline::domain::{
    apply_clip_color_pipeline_rgba, apply_clip_keyer_rgba, apply_tracked_mosaic_blur_rgba,
    evaluate_stabilization_transform, evaluate_track_pin_offset, evaluate_world_transform_at_ms,
    resolve_smooth_zoom_transform_with_fps, ClipAdvancedColorSpec, ClipTransform, CustomLutEntry,
    Model3dClipSpec, RationalFps, ResolvedSequenceFrame, SmoothZoomMapping, TimelineError,
    TimelineRenderPlan, VideoLayerPlan,
};

const LANCZOS_RADIUS: f64 = 3.0;
const MAX_WORKER_THREADS: usize = 4;

static FIFO_SESSION_COUNTER: AtomicU64 = AtomicU64::new(1);

/// 1 次元のサブピクセル Lanczos3 フィルタ係数テーブル（全出力画素分をフラットに格納）。
struct AxisTapTable {
    /// 各出力画素の開始位置とタップ数・重み配列オフセット。
    spans: Vec<TapSpan>,
    /// 全タップの正規化済み重み。
    weights: Vec<f32>,
    /// 全出力画素が参照する元素材インデックスの最小・最大（両端含む）。
    min_src_idx: usize,
    max_src_idx: usize,
}

#[derive(Clone, Copy)]
struct TapSpan {
    src_start: usize,
    weight_offset: usize,
    len: usize,
}

/// フレームをまたいで使い回す作業バッファ（連続書き出し時のメモリ確保を抑える）。
#[derive(Default)]
pub(crate) struct SmoothZoomScratch {
    horiz: Vec<[f32; 4]>,
    horiz_rgb: Vec<[f32; 3]>,
    cov_x: Vec<f32>,
    mip_a: Vec<u8>,
    mip_b: Vec<u8>,
}

/// 1 枚の元素材を `mapping` に従って単一パス・サブピクセル Lanczos3 でフルキャンバス RGBA へ描画する。
pub(crate) fn render_smooth_zoom_frame(src: &RgbaImage, mapping: &SmoothZoomMapping) -> RgbaImage {
    let mut scratch = SmoothZoomScratch::default();
    let mut out = vec![0u8; (mapping.canvas_w as usize) * (mapping.canvas_h as usize) * 4];
    render_smooth_zoom_rgba_into(src.as_raw(), src.width(), mapping, &mut scratch, &mut out);
    RgbaImage::from_raw(mapping.canvas_w, mapping.canvas_h, out)
        .expect("smooth zoom output buffer dimensions match canvas")
}

/// 不透明と分かっている 1 枚の元素材をアルファ畳み込み省略でフルキャンバス RGBA へ描画する。
pub(crate) fn render_smooth_zoom_opaque_frame(
    src: &RgbaImage,
    mapping: &SmoothZoomMapping,
) -> RgbaImage {
    let mut scratch = SmoothZoomScratch::default();
    let mut out = vec![0u8; (mapping.canvas_w as usize) * (mapping.canvas_h as usize) * 4];
    render_smooth_zoom_opaque_rgba_into(src.as_raw(), src.width(), mapping, &mut scratch, &mut out);
    RgbaImage::from_raw(mapping.canvas_w, mapping.canvas_h, out)
        .expect("smooth zoom output buffer dimensions match canvas")
}

/// 呼び出し側が用意した `out`（`canvas_w * canvas_h * 4` バイト）へ単一パス Lanczos3 で描画する。
pub(crate) fn render_smooth_zoom_rgba_into(
    src_raw: &[u8],
    src_width: u32,
    mapping: &SmoothZoomMapping,
    scratch: &mut SmoothZoomScratch,
    out: &mut [u8],
) {
    render_smooth_zoom_rgba_inner(src_raw, src_width, mapping, false, scratch, out);
}

/// 不透明な元素材（動画・不透明写真）向けにアルファ畳み込みを省いた高速経路で描画する。
pub(crate) fn render_smooth_zoom_opaque_rgba_into(
    src_raw: &[u8],
    src_width: u32,
    mapping: &SmoothZoomMapping,
    scratch: &mut SmoothZoomScratch,
    out: &mut [u8],
) {
    render_smooth_zoom_rgba_inner(src_raw, src_width, mapping, true, scratch, out);
}

fn render_smooth_zoom_rgba_inner(
    src_raw: &[u8],
    src_width: u32,
    mapping: &SmoothZoomMapping,
    assume_opaque: bool,
    scratch: &mut SmoothZoomScratch,
    out: &mut [u8],
) {
    if mapping.is_rotated() {
        render_rotated_rgba_inner(src_raw, src_width, mapping, assume_opaque, scratch, out);
        return;
    }

    let canvas_w = mapping.canvas_w as usize;
    let canvas_h = mapping.canvas_h as usize;
    debug_assert_eq!(out.len(), canvas_w * canvas_h * 4);

    let dst_x0 = mapping.dst_x0 as usize;
    let dst_x1 = mapping.dst_x1 as usize;
    let dst_y0 = mapping.dst_y0 as usize;
    let dst_y1 = mapping.dst_y1 as usize;

    // クリップ外枠が画面全体より小さいときだけ透明初期化する（全面時は全画素上書きのため不要）
    let covers_entire_canvas =
        dst_x0 == 0 && dst_y0 == 0 && dst_x1 == canvas_w && dst_y1 == canvas_h;
    if !covers_entire_canvas {
        out.fill(0);
    }
    if dst_x0 >= dst_x1 || dst_y0 >= dst_y1 {
        return;
    }

    let dst_w = dst_x1 - dst_x0;
    let x_table = build_axis_taps(
        dst_x0..dst_x1,
        mapping.src_crop_x as usize,
        mapping.src_crop_w as usize,
        mapping.scale,
        |edge| mapping.dst_to_src_x(edge),
    );
    let y_table = build_axis_taps(
        dst_y0..dst_y1,
        mapping.src_crop_y as usize,
        mapping.src_crop_h as usize,
        mapping.scale,
        |edge| mapping.dst_to_src_y(edge),
    );

    let active_src_y0 = y_table.min_src_idx;
    let active_src_y1 = y_table.max_src_idx;
    let active_src_rows = active_src_y1 - active_src_y0 + 1;

    scratch.cov_x.clear();
    scratch
        .cov_x
        .extend((dst_x0..dst_x1).map(|dx| mapping.pixel_coverage_x(dx as u32) as f32));

    let src_w = src_width as usize;
    let workers = worker_thread_count(active_src_rows.max(dst_y1 - dst_y0));

    let is_opaque = assume_opaque
        || is_active_region_opaque(
            src_raw,
            src_w,
            active_src_y0,
            active_src_y1,
            x_table.min_src_idx,
            x_table.max_src_idx,
        );

    if is_opaque {
        scratch.horiz_rgb.resize(active_src_rows * dst_w, [0.0; 3]);
        {
            let horiz = &mut scratch.horiz_rgb;
            let x_spans = &x_table.spans;
            let x_weights = &x_table.weights;

            if workers <= 1 {
                convolve_horizontal_rows_rgb(
                    src_raw,
                    src_w,
                    active_src_y0,
                    dst_w,
                    x_spans,
                    x_weights,
                    horiz,
                );
            } else {
                let chunk_rows = active_src_rows.div_ceil(workers);
                thread::scope(|scope| {
                    for (chunk_idx, horiz_chunk) in horiz.chunks_mut(chunk_rows * dst_w).enumerate()
                    {
                        let row_start = active_src_y0 + chunk_idx * chunk_rows;
                        scope.spawn(move || {
                            convolve_horizontal_rows_rgb(
                                src_raw,
                                src_w,
                                row_start,
                                dst_w,
                                x_spans,
                                x_weights,
                                horiz_chunk,
                            );
                        });
                    }
                });
            }
        }
        {
            let horiz = &scratch.horiz_rgb;
            let cov_x = &scratch.cov_x;
            let y_spans = &y_table.spans;
            let y_weights = &y_table.weights;
            let active_out_rows = dst_y1 - dst_y0;
            let out_active = &mut out[(dst_y0 * canvas_w * 4)..(dst_y1 * canvas_w * 4)];

            if workers <= 1 {
                convolve_vertical_rows_rgb(
                    horiz,
                    active_src_y0,
                    dst_w,
                    canvas_w,
                    dst_x0,
                    dst_y0,
                    mapping,
                    cov_x,
                    y_spans,
                    y_weights,
                    out_active,
                );
            } else {
                let chunk_rows = active_out_rows.div_ceil(workers);
                let row_bytes = canvas_w * 4;
                thread::scope(|scope| {
                    for (chunk_idx, out_chunk) in
                        out_active.chunks_mut(chunk_rows * row_bytes).enumerate()
                    {
                        let local_y_start = chunk_idx * chunk_rows;
                        let dy_start = dst_y0 + local_y_start;
                        let span_end =
                            (local_y_start + out_chunk.len() / row_bytes).min(y_spans.len());
                        let sub_spans = &y_spans[local_y_start..span_end];
                        scope.spawn(move || {
                            convolve_vertical_rows_rgb(
                                horiz,
                                active_src_y0,
                                dst_w,
                                canvas_w,
                                dst_x0,
                                dy_start,
                                mapping,
                                cov_x,
                                sub_spans,
                                y_weights,
                                out_chunk,
                            );
                        });
                    }
                });
            }
        }
        return;
    }

    scratch.horiz.resize(active_src_rows * dst_w, [0.0; 4]);

    // Pass 1: 必要な元素材行だけ水平 Lanczos3 畳み込み（f32 4ch 保持で負のローブを潰さない）
    {
        let horiz = &mut scratch.horiz;
        let x_spans = &x_table.spans;
        let x_weights = &x_table.weights;

        if workers <= 1 {
            convolve_horizontal_rows(
                src_raw,
                src_w,
                active_src_y0,
                dst_w,
                x_spans,
                x_weights,
                horiz,
            );
        } else {
            let chunk_rows = active_src_rows.div_ceil(workers);
            thread::scope(|scope| {
                for (chunk_idx, horiz_chunk) in horiz.chunks_mut(chunk_rows * dst_w).enumerate() {
                    let row_start = active_src_y0 + chunk_idx * chunk_rows;
                    scope.spawn(move || {
                        convolve_horizontal_rows(
                            src_raw,
                            src_w,
                            row_start,
                            dst_w,
                            x_spans,
                            x_weights,
                            horiz_chunk,
                        );
                    });
                }
            });
        }
    }

    // Pass 2: 垂直 Lanczos3 畳み込み + サブピクセル外枠被覆率アルファ適用
    {
        let horiz = &scratch.horiz;
        let cov_x = &scratch.cov_x;
        let y_spans = &y_table.spans;
        let y_weights = &y_table.weights;
        let active_out_rows = dst_y1 - dst_y0;
        let out_active = &mut out[(dst_y0 * canvas_w * 4)..(dst_y1 * canvas_w * 4)];

        if workers <= 1 {
            convolve_vertical_rows(
                horiz,
                active_src_y0,
                dst_w,
                canvas_w,
                dst_x0,
                dst_y0,
                mapping,
                cov_x,
                y_spans,
                y_weights,
                out_active,
            );
        } else {
            let chunk_rows = active_out_rows.div_ceil(workers);
            let row_bytes = canvas_w * 4;
            thread::scope(|scope| {
                for (chunk_idx, out_chunk) in
                    out_active.chunks_mut(chunk_rows * row_bytes).enumerate()
                {
                    let local_y_start = chunk_idx * chunk_rows;
                    let dy_start = dst_y0 + local_y_start;
                    let span_end = (local_y_start + out_chunk.len() / row_bytes).min(y_spans.len());
                    let sub_spans = &y_spans[local_y_start..span_end];
                    scope.spawn(move || {
                        convolve_vertical_rows(
                            horiz,
                            active_src_y0,
                            dst_w,
                            canvas_w,
                            dst_x0,
                            dy_start,
                            mapping,
                            cov_x,
                            sub_spans,
                            y_weights,
                            out_chunk,
                        );
                    });
                }
            });
        }
    }
}

fn is_active_region_opaque(
    src_raw: &[u8],
    src_w: usize,
    y0: usize,
    y1: usize,
    x0: usize,
    x1: usize,
) -> bool {
    let row_bytes = src_w * 4;
    let mut y = y0;
    while y <= y1 {
        let base = y * row_bytes;
        let mut off = base + x0 * 4 + 3;
        let end = base + x1 * 4 + 3;
        while off <= end {
            if src_raw[off] != 255 {
                return false;
            }
            off += 4;
        }
        y += 1;
    }
    true
}

fn convolve_horizontal_rows_rgb(
    src_raw: &[u8],
    src_w: usize,
    row_start: usize,
    dst_w: usize,
    x_spans: &[TapSpan],
    x_weights: &[f32],
    horiz_out: &mut [[f32; 3]],
) {
    let src_row_bytes = src_w * 4;
    let num_rows = horiz_out.len() / dst_w;
    for local_row in 0..num_rows {
        let sy = row_start + local_row;
        let src_row = &src_raw[(sy * src_row_bytes)..((sy + 1) * src_row_bytes)];
        let out_row = &mut horiz_out[(local_row * dst_w)..((local_row + 1) * dst_w)];

        for dx in 0..dst_w {
            let span = x_spans[dx];
            let weights = &x_weights[span.weight_offset..(span.weight_offset + span.len)];
            let mut s_off = span.src_start * 4;
            let mut r = 0.0_f32;
            let mut g = 0.0_f32;
            let mut b = 0.0_f32;
            for &w in weights {
                r += (src_row[s_off] as f32) * w;
                g += (src_row[s_off + 1] as f32) * w;
                b += (src_row[s_off + 2] as f32) * w;
                s_off += 4;
            }
            out_row[dx] = [r, g, b];
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn convolve_vertical_rows_rgb(
    horiz: &[[f32; 3]],
    active_src_y0: usize,
    dst_w: usize,
    canvas_w: usize,
    dst_x0: usize,
    dy_start: usize,
    mapping: &SmoothZoomMapping,
    cov_x: &[f32],
    y_spans: &[TapSpan],
    y_weights: &[f32],
    out_rows: &mut [u8],
) {
    let row_bytes = canvas_w * 4;
    let mut row_acc = vec![[0.0_f32; 3]; dst_w];

    for (local_row, span) in y_spans.iter().enumerate() {
        row_acc.fill([0.0; 3]);

        let weights = &y_weights[span.weight_offset..(span.weight_offset + span.len)];
        let base_h_row = span.src_start - active_src_y0;
        for (tap_idx, &w) in weights.iter().enumerate() {
            let h_row_start = (base_h_row + tap_idx) * dst_w;
            let h_row = &horiz[h_row_start..(h_row_start + dst_w)];
            for dx in 0..dst_w {
                let px = h_row[dx];
                let acc = &mut row_acc[dx];
                acc[0] += px[0] * w;
                acc[1] += px[1] * w;
                acc[2] += px[2] * w;
            }
        }

        let cov_y = mapping.pixel_coverage_y((dy_start + local_row) as u32) as f32;
        let out_row = &mut out_rows[(local_row * row_bytes)..((local_row + 1) * row_bytes)];
        let full_cov_y = (cov_y - 1.0).abs() < 1e-6;
        let mut d_off = dst_x0 * 4;
        for dx in 0..dst_w {
            let acc = row_acc[dx];
            let alpha_scale = if full_cov_y {
                cov_x[dx]
            } else {
                cov_x[dx] * cov_y
            };
            out_row[d_off] = fast_clamp_u8(acc[0]);
            out_row[d_off + 1] = fast_clamp_u8(acc[1]);
            out_row[d_off + 2] = fast_clamp_u8(acc[2]);
            out_row[d_off + 3] = fast_clamp_u8(255.0 * alpha_scale);
            d_off += 4;
        }
    }
}

fn convolve_horizontal_rows(
    src_raw: &[u8],
    src_w: usize,
    row_start: usize,
    dst_w: usize,
    x_spans: &[TapSpan],
    x_weights: &[f32],
    horiz_out: &mut [[f32; 4]],
) {
    let src_row_bytes = src_w * 4;
    let num_rows = horiz_out.len() / dst_w;
    for local_row in 0..num_rows {
        let sy = row_start + local_row;
        let src_row = &src_raw[(sy * src_row_bytes)..((sy + 1) * src_row_bytes)];
        let out_row = &mut horiz_out[(local_row * dst_w)..((local_row + 1) * dst_w)];

        for dx in 0..dst_w {
            let span = x_spans[dx];
            let weights = &x_weights[span.weight_offset..(span.weight_offset + span.len)];
            let mut s_off = span.src_start * 4;
            let mut r = 0.0_f32;
            let mut g = 0.0_f32;
            let mut b = 0.0_f32;
            let mut a = 0.0_f32;
            for &w in weights {
                r += (src_row[s_off] as f32) * w;
                g += (src_row[s_off + 1] as f32) * w;
                b += (src_row[s_off + 2] as f32) * w;
                a += (src_row[s_off + 3] as f32) * w;
                s_off += 4;
            }
            out_row[dx] = [r, g, b, a];
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn convolve_vertical_rows(
    horiz: &[[f32; 4]],
    active_src_y0: usize,
    dst_w: usize,
    canvas_w: usize,
    dst_x0: usize,
    dy_start: usize,
    mapping: &SmoothZoomMapping,
    cov_x: &[f32],
    y_spans: &[TapSpan],
    y_weights: &[f32],
    out_rows: &mut [u8],
) {
    let row_bytes = canvas_w * 4;
    let mut row_acc = vec![[0.0_f32; 4]; dst_w];

    for (local_row, span) in y_spans.iter().enumerate() {
        row_acc.fill([0.0; 4]);

        let weights = &y_weights[span.weight_offset..(span.weight_offset + span.len)];
        let base_h_row = span.src_start - active_src_y0;
        for (tap_idx, &w) in weights.iter().enumerate() {
            let h_row_start = (base_h_row + tap_idx) * dst_w;
            let h_row = &horiz[h_row_start..(h_row_start + dst_w)];
            for dx in 0..dst_w {
                let px = h_row[dx];
                let acc = &mut row_acc[dx];
                acc[0] += px[0] * w;
                acc[1] += px[1] * w;
                acc[2] += px[2] * w;
                acc[3] += px[3] * w;
            }
        }

        let cov_y = mapping.pixel_coverage_y((dy_start + local_row) as u32) as f32;
        let out_row = &mut out_rows[(local_row * row_bytes)..((local_row + 1) * row_bytes)];
        let full_cov_y = (cov_y - 1.0).abs() < 1e-6;
        let mut d_off = dst_x0 * 4;
        for dx in 0..dst_w {
            let acc = row_acc[dx];
            let alpha_scale = if full_cov_y {
                cov_x[dx]
            } else {
                cov_x[dx] * cov_y
            };
            out_row[d_off] = fast_clamp_u8(acc[0]);
            out_row[d_off + 1] = fast_clamp_u8(acc[1]);
            out_row[d_off + 2] = fast_clamp_u8(acc[2]);
            out_row[d_off + 3] = fast_clamp_u8(acc[3] * alpha_scale);
            d_off += 4;
        }
    }
}

#[inline(always)]
fn fast_clamp_u8(v: f32) -> u8 {
    if v <= 0.0 {
        0
    } else if v >= 255.0 {
        255
    } else {
        (v + 0.5) as u8
    }
}

fn build_axis_taps<F>(
    dst_range: std::ops::Range<usize>,
    src_crop_offset: usize,
    src_crop_len: usize,
    scale: f64,
    dst_to_src: F,
) -> AxisTapTable
where
    F: Fn(f64) -> f64,
{
    let src_step = 1.0 / scale;
    let filter_scale = src_step.max(1.0);
    let support = LANCZOS_RADIUS * filter_scale;
    let inv_filter_scale = 1.0 / filter_scale;
    let max_local = (src_crop_len.saturating_sub(1)) as isize;

    let mut spans = Vec::with_capacity(dst_range.len());
    let mut weights = Vec::with_capacity(dst_range.len() * ((support * 2.0).ceil() as usize + 2));
    let mut min_src_idx = usize::MAX;
    let mut max_src_idx = 0usize;

    let mut local_weights: Vec<f64> = Vec::with_capacity(32);

    for d in dst_range {
        let src_center = dst_to_src(d as f64 + 0.5);
        let s_min = (src_center - support - 0.5).ceil() as isize;
        let s_max = (src_center + support - 0.5).floor() as isize;

        let clamped_first = s_min.clamp(0, max_local);
        let clamped_last = s_max.clamp(0, max_local);
        let span_len = (clamped_last - clamped_first + 1).max(1) as usize;

        local_weights.clear();
        local_weights.resize(span_len, 0.0);

        let mut weight_sum = 0.0_f64;
        for s in s_min..=s_max {
            let dist = ((s as f64 + 0.5) - src_center) * inv_filter_scale;
            let w = lanczos3(dist);
            if w != 0.0 {
                let idx = (s.clamp(0, max_local) - clamped_first) as usize;
                local_weights[idx] += w;
                weight_sum += w;
            }
        }

        let weight_offset = weights.len();
        if weight_sum.abs() < 1e-12 {
            let nearest = ((src_center - 0.5).round() as isize).clamp(0, max_local);
            let src_idx = src_crop_offset + nearest as usize;
            weights.push(1.0);
            min_src_idx = min_src_idx.min(src_idx);
            max_src_idx = max_src_idx.max(src_idx);
            spans.push(TapSpan {
                src_start: src_idx,
                weight_offset,
                len: 1,
            });
        } else {
            let inv_sum = 1.0 / weight_sum;
            for &w in &local_weights {
                weights.push((w * inv_sum) as f32);
            }
            let src_start = src_crop_offset + clamped_first as usize;
            let src_end = src_start + span_len - 1;
            min_src_idx = min_src_idx.min(src_start);
            max_src_idx = max_src_idx.max(src_end);
            spans.push(TapSpan {
                src_start,
                weight_offset,
                len: span_len,
            });
        }
    }

    if min_src_idx == usize::MAX {
        min_src_idx = src_crop_offset;
        max_src_idx = src_crop_offset;
    }

    AxisTapTable {
        spans,
        weights,
        min_src_idx,
        max_src_idx,
    }
}

/// 回転を伴うアフィン変換（カバー・全体表示・ズーム・パン）を単一パス・サブピクセル補間で描画する。
/// 縮小率が 0.5 未満のときは 2×2 ボックス縮小ミップでモアレを抑えつつ中心座標を厳密に保つ。
fn render_rotated_rgba_inner(
    src_raw: &[u8],
    src_width: u32,
    mapping: &SmoothZoomMapping,
    assume_opaque: bool,
    scratch: &mut SmoothZoomScratch,
    out: &mut [u8],
) {
    let canvas_w = mapping.canvas_w as usize;
    let canvas_h = mapping.canvas_h as usize;
    debug_assert_eq!(out.len(), canvas_w * canvas_h * 4);

    let dst_x0 = mapping.dst_x0 as usize;
    let dst_x1 = mapping.dst_x1 as usize;
    let dst_y0 = mapping.dst_y0 as usize;
    let dst_y1 = mapping.dst_y1 as usize;
    if dst_x0 >= dst_x1 || dst_y0 >= dst_y1 {
        out.fill(0);
        return;
    }

    let crop_x = mapping.src_crop_x as usize;
    let crop_y = mapping.src_crop_y as usize;
    let crop_w = mapping.src_crop_w as usize;
    let crop_h = mapping.src_crop_h as usize;
    let src_stride = src_width as usize;

    let is_opaque = assume_opaque
        || is_active_region_opaque(
            src_raw,
            src_stride,
            crop_y,
            crop_y + crop_h.saturating_sub(1),
            crop_x,
            crop_x + crop_w.saturating_sub(1),
        );

    #[derive(Clone, Copy)]
    enum MipSlot {
        Orig,
        MipA,
        MipB,
    }

    let mut slot = MipSlot::Orig;
    let mut cur_crop_x = crop_x;
    let mut cur_crop_y = crop_y;
    let mut cur_w = crop_w;
    let mut cur_h = crop_h;
    let mut cur_stride = src_stride;
    let mut eff_scale = mapping.scale;

    while eff_scale < 0.5
        && cur_w >= 4
        && cur_h >= 4
        && cur_w.is_multiple_of(2)
        && cur_h.is_multiple_of(2)
    {
        let next_w = cur_w / 2;
        let next_h = cur_h / 2;
        let next_len = next_w * next_h * 4;
        match slot {
            MipSlot::Orig => {
                scratch.mip_a.resize(next_len, 0);
                downsample_box_2x(
                    src_raw,
                    cur_stride,
                    cur_crop_x,
                    cur_crop_y,
                    next_w,
                    next_h,
                    is_opaque,
                    &mut scratch.mip_a,
                );
                slot = MipSlot::MipA;
            }
            MipSlot::MipA => {
                scratch.mip_b.resize(next_len, 0);
                downsample_box_2x(
                    &scratch.mip_a,
                    cur_stride,
                    cur_crop_x,
                    cur_crop_y,
                    next_w,
                    next_h,
                    is_opaque,
                    &mut scratch.mip_b,
                );
                slot = MipSlot::MipB;
            }
            MipSlot::MipB => {
                scratch.mip_a.resize(next_len, 0);
                downsample_box_2x(
                    &scratch.mip_b,
                    cur_stride,
                    cur_crop_x,
                    cur_crop_y,
                    next_w,
                    next_h,
                    is_opaque,
                    &mut scratch.mip_a,
                );
                slot = MipSlot::MipA;
            }
        }
        cur_crop_x = 0;
        cur_crop_y = 0;
        cur_w = next_w;
        cur_h = next_h;
        cur_stride = next_w;
        eff_scale *= 2.0;
    }

    let sample_buf: &[u8] = match slot {
        MipSlot::Orig => src_raw,
        MipSlot::MipA => &scratch.mip_a,
        MipSlot::MipB => &scratch.mip_b,
    };

    let cw_f = f64::from(mapping.canvas_w);
    let ch_f = f64::from(mapping.canvas_h);
    let max_rx = (0.5 - mapping.center_x)
        .abs()
        .max((cw_f - 0.5 - mapping.center_x).abs());
    let max_ry = (0.5 - mapping.center_y)
        .abs()
        .max((ch_f - 0.5 - mapping.center_y).abs());
    let max_lx = max_rx * mapping.cos_r.abs() + max_ry * mapping.sin_r.abs();
    let max_ly = max_rx * mapping.sin_r.abs() + max_ry * mapping.cos_r.abs();
    let full_opaque_canvas =
        is_opaque && max_lx <= mapping.half_w - 0.5 && max_ly <= mapping.half_h - 0.5;

    if !full_opaque_canvas {
        out.fill(0);
    }

    let params = RotatedSampleParams {
        buf: sample_buf,
        stride: cur_stride,
        crop_x: cur_crop_x,
        crop_y: cur_crop_y,
        src_w: cur_w,
        src_h: cur_h,
        canvas_w,
        dst_x0,
        dst_x1,
        center_x: mapping.center_x,
        center_y: mapping.center_y,
        cos_r: mapping.cos_r,
        sin_r: mapping.sin_r,
        inv_scale: 1.0 / eff_scale,
        half_w: mapping.half_w,
        half_h: mapping.half_h,
        is_opaque,
        full_opaque_canvas,
    };

    let active_rows = dst_y1 - dst_y0;
    let workers = worker_thread_count(active_rows);
    let row_bytes = canvas_w * 4;
    let out_active = &mut out[(dst_y0 * row_bytes)..(dst_y1 * row_bytes)];

    if workers <= 1 {
        render_rotated_rows(&params, dst_y0, out_active);
    } else {
        let chunk_rows = active_rows.div_ceil(workers);
        thread::scope(|scope| {
            for (chunk_idx, out_chunk) in out_active.chunks_mut(chunk_rows * row_bytes).enumerate()
            {
                let y_start = dst_y0 + chunk_idx * chunk_rows;
                scope.spawn(move || {
                    render_rotated_rows(&params, y_start, out_chunk);
                });
            }
        });
    }
}

#[derive(Clone, Copy)]
struct RotatedSampleParams<'a> {
    buf: &'a [u8],
    stride: usize,
    crop_x: usize,
    crop_y: usize,
    src_w: usize,
    src_h: usize,
    canvas_w: usize,
    dst_x0: usize,
    dst_x1: usize,
    center_x: f64,
    center_y: f64,
    cos_r: f64,
    sin_r: f64,
    inv_scale: f64,
    half_w: f64,
    half_h: f64,
    is_opaque: bool,
    full_opaque_canvas: bool,
}

fn render_rotated_rows(params: &RotatedSampleParams<'_>, dy_start: usize, out_rows: &mut [u8]) {
    let row_bytes = params.canvas_w * 4;
    let num_rows = out_rows.len() / row_bytes;
    let src_row_bytes = params.stride * 4;
    let max_x = params.src_w.saturating_sub(1);
    let max_y = params.src_h.saturating_sub(1);
    let max_x_f = max_x as f64;
    let max_y_f = max_y as f64;
    let half_src_x = (params.src_w as f64) * 0.5 - 0.5;
    let half_src_y = (params.src_h as f64) * 0.5 - 0.5;
    let d_fx = params.cos_r * params.inv_scale;
    let d_fy = -params.sin_r * params.inv_scale;
    let x_start_rel = (params.dst_x0 as f64 + 0.5) - params.center_x;

    if params.full_opaque_canvas {
        for local_row in 0..num_rows {
            let dy = dy_start + local_row;
            let ry = (dy as f64 + 0.5) - params.center_y;
            let lx0 = x_start_rel * params.cos_r + ry * params.sin_r;
            let ly0 = -x_start_rel * params.sin_r + ry * params.cos_r;
            let mut fx = half_src_x + lx0 * params.inv_scale;
            let mut fy = half_src_y + ly0 * params.inv_scale;

            let out_row = &mut out_rows[(local_row * row_bytes)..((local_row + 1) * row_bytes)];
            let mut d_off = params.dst_x0 * 4;
            for _ in params.dst_x0..params.dst_x1 {
                let cfx = fx.clamp(0.0, max_x_f);
                let cfy = fy.clamp(0.0, max_y_f);
                let x0 = cfx as usize;
                let y0 = cfy as usize;
                let x1 = (x0 + 1).min(max_x);
                let y1 = (y0 + 1).min(max_y);
                let tx = (cfx - x0 as f64) as f32;
                let ty = (cfy - y0 as f64) as f32;
                let itx = 1.0 - tx;
                let ity = 1.0 - ty;
                let w00 = itx * ity;
                let w10 = tx * ity;
                let w01 = itx * ty;
                let w11 = tx * ty;

                let r0 = (params.crop_y + y0) * src_row_bytes;
                let r1 = (params.crop_y + y1) * src_row_bytes;
                let cx0 = (params.crop_x + x0) * 4;
                let cx1 = (params.crop_x + x1) * 4;
                let p00 = r0 + cx0;
                let p10 = r0 + cx1;
                let p01 = r1 + cx0;
                let p11 = r1 + cx1;

                let r = (params.buf[p00] as f32) * w00
                    + (params.buf[p10] as f32) * w10
                    + (params.buf[p01] as f32) * w01
                    + (params.buf[p11] as f32) * w11;
                let g = (params.buf[p00 + 1] as f32) * w00
                    + (params.buf[p10 + 1] as f32) * w10
                    + (params.buf[p01 + 1] as f32) * w01
                    + (params.buf[p11 + 1] as f32) * w11;
                let b = (params.buf[p00 + 2] as f32) * w00
                    + (params.buf[p10 + 2] as f32) * w10
                    + (params.buf[p01 + 2] as f32) * w01
                    + (params.buf[p11 + 2] as f32) * w11;

                out_row[d_off] = fast_clamp_u8(r);
                out_row[d_off + 1] = fast_clamp_u8(g);
                out_row[d_off + 2] = fast_clamp_u8(b);
                out_row[d_off + 3] = 255;

                fx += d_fx;
                fy += d_fy;
                d_off += 4;
            }
        }
        return;
    }

    for local_row in 0..num_rows {
        let dy = dy_start + local_row;
        let ry = (dy as f64 + 0.5) - params.center_y;
        let mut lx = x_start_rel * params.cos_r + ry * params.sin_r;
        let mut ly = -x_start_rel * params.sin_r + ry * params.cos_r;

        let out_row = &mut out_rows[(local_row * row_bytes)..((local_row + 1) * row_bytes)];
        let mut d_off = params.dst_x0 * 4;
        for _ in params.dst_x0..params.dst_x1 {
            let cov_x = (params.half_w - lx.abs() + 0.5).clamp(0.0, 1.0);
            if cov_x > 0.0 {
                let cov_y = (params.half_h - ly.abs() + 0.5).clamp(0.0, 1.0);
                if cov_y > 0.0 {
                    let cov = (cov_x * cov_y) as f32;
                    let cfx = (half_src_x + lx * params.inv_scale).clamp(0.0, max_x_f);
                    let cfy = (half_src_y + ly * params.inv_scale).clamp(0.0, max_y_f);
                    let x0 = cfx as usize;
                    let y0 = cfy as usize;
                    let x1 = (x0 + 1).min(max_x);
                    let y1 = (y0 + 1).min(max_y);
                    let tx = (cfx - x0 as f64) as f32;
                    let ty = (cfy - y0 as f64) as f32;
                    let itx = 1.0 - tx;
                    let ity = 1.0 - ty;
                    let w00 = itx * ity;
                    let w10 = tx * ity;
                    let w01 = itx * ty;
                    let w11 = tx * ty;

                    let r0 = (params.crop_y + y0) * src_row_bytes;
                    let r1 = (params.crop_y + y1) * src_row_bytes;
                    let cx0 = (params.crop_x + x0) * 4;
                    let cx1 = (params.crop_x + x1) * 4;
                    let p00 = r0 + cx0;
                    let p10 = r0 + cx1;
                    let p01 = r1 + cx0;
                    let p11 = r1 + cx1;

                    if params.is_opaque {
                        let r = (params.buf[p00] as f32) * w00
                            + (params.buf[p10] as f32) * w10
                            + (params.buf[p01] as f32) * w01
                            + (params.buf[p11] as f32) * w11;
                        let g = (params.buf[p00 + 1] as f32) * w00
                            + (params.buf[p10 + 1] as f32) * w10
                            + (params.buf[p01 + 1] as f32) * w01
                            + (params.buf[p11 + 1] as f32) * w11;
                        let b = (params.buf[p00 + 2] as f32) * w00
                            + (params.buf[p10 + 2] as f32) * w10
                            + (params.buf[p01 + 2] as f32) * w01
                            + (params.buf[p11 + 2] as f32) * w11;
                        out_row[d_off] = fast_clamp_u8(r);
                        out_row[d_off + 1] = fast_clamp_u8(g);
                        out_row[d_off + 2] = fast_clamp_u8(b);
                        out_row[d_off + 3] = fast_clamp_u8(255.0 * cov);
                    } else {
                        let a00 = (params.buf[p00 + 3] as f32) * w00;
                        let a10 = (params.buf[p10 + 3] as f32) * w10;
                        let a01 = (params.buf[p01 + 3] as f32) * w01;
                        let a11 = (params.buf[p11 + 3] as f32) * w11;
                        let a_sum = a00 + a10 + a01 + a11;
                        if a_sum > 1e-4 {
                            let inv_a = 1.0 / a_sum;
                            let r = ((params.buf[p00] as f32) * a00
                                + (params.buf[p10] as f32) * a10
                                + (params.buf[p01] as f32) * a01
                                + (params.buf[p11] as f32) * a11)
                                * inv_a;
                            let g = ((params.buf[p00 + 1] as f32) * a00
                                + (params.buf[p10 + 1] as f32) * a10
                                + (params.buf[p01 + 1] as f32) * a01
                                + (params.buf[p11 + 1] as f32) * a11)
                                * inv_a;
                            let b = ((params.buf[p00 + 2] as f32) * a00
                                + (params.buf[p10 + 2] as f32) * a10
                                + (params.buf[p01 + 2] as f32) * a01
                                + (params.buf[p11 + 2] as f32) * a11)
                                * inv_a;
                            out_row[d_off] = fast_clamp_u8(r);
                            out_row[d_off + 1] = fast_clamp_u8(g);
                            out_row[d_off + 2] = fast_clamp_u8(b);
                            out_row[d_off + 3] = fast_clamp_u8(a_sum * cov);
                        }
                    }
                }
            }
            lx += params.cos_r;
            ly -= params.sin_r;
            d_off += 4;
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn downsample_box_2x(
    src: &[u8],
    src_stride: usize,
    crop_x: usize,
    crop_y: usize,
    dst_w: usize,
    dst_h: usize,
    is_opaque: bool,
    dst: &mut [u8],
) {
    let src_row_bytes = src_stride * 4;
    let dst_row_bytes = dst_w * 4;
    for y in 0..dst_h {
        let r0 = (crop_y + y * 2) * src_row_bytes;
        let r1 = r0 + src_row_bytes;
        let d_row = y * dst_row_bytes;
        for x in 0..dst_w {
            let cx = (crop_x + x * 2) * 4;
            let p00 = r0 + cx;
            let p10 = p00 + 4;
            let p01 = r1 + cx;
            let p11 = p01 + 4;
            let d = d_row + x * 4;
            if is_opaque {
                dst[d] = ((u16::from(src[p00])
                    + u16::from(src[p10])
                    + u16::from(src[p01])
                    + u16::from(src[p11])
                    + 2)
                    / 4) as u8;
                dst[d + 1] = ((u16::from(src[p00 + 1])
                    + u16::from(src[p10 + 1])
                    + u16::from(src[p01 + 1])
                    + u16::from(src[p11 + 1])
                    + 2)
                    / 4) as u8;
                dst[d + 2] = ((u16::from(src[p00 + 2])
                    + u16::from(src[p10 + 2])
                    + u16::from(src[p01 + 2])
                    + u16::from(src[p11 + 2])
                    + 2)
                    / 4) as u8;
                dst[d + 3] = 255;
            } else {
                let a00 = u32::from(src[p00 + 3]);
                let a10 = u32::from(src[p10 + 3]);
                let a01 = u32::from(src[p01 + 3]);
                let a11 = u32::from(src[p11 + 3]);
                let a_sum = a00 + a10 + a01 + a11;
                if a_sum == 0 {
                    dst[d] = 0;
                    dst[d + 1] = 0;
                    dst[d + 2] = 0;
                    dst[d + 3] = 0;
                } else {
                    let half = a_sum / 2;
                    dst[d] = ((u32::from(src[p00]) * a00
                        + u32::from(src[p10]) * a10
                        + u32::from(src[p01]) * a01
                        + u32::from(src[p11]) * a11
                        + half)
                        / a_sum) as u8;
                    dst[d + 1] = ((u32::from(src[p00 + 1]) * a00
                        + u32::from(src[p10 + 1]) * a10
                        + u32::from(src[p01 + 1]) * a01
                        + u32::from(src[p11 + 1]) * a11
                        + half)
                        / a_sum) as u8;
                    dst[d + 2] = ((u32::from(src[p00 + 2]) * a00
                        + u32::from(src[p10 + 2]) * a10
                        + u32::from(src[p01 + 2]) * a01
                        + u32::from(src[p11 + 2]) * a11
                        + half)
                        / a_sum) as u8;
                    dst[d + 3] = ((a_sum + 2) / 4) as u8;
                }
            }
        }
    }
}

#[inline]
fn lanczos3(x: f64) -> f64 {
    let ax = x.abs();
    if ax < 1e-12 {
        1.0
    } else if ax >= LANCZOS_RADIUS {
        0.0
    } else {
        let pi_x = std::f64::consts::PI * ax;
        let pi_x_a = pi_x / LANCZOS_RADIUS;
        (pi_x.sin() / pi_x) * (pi_x_a.sin() / pi_x_a)
    }
}

fn worker_thread_count(rows: usize) -> usize {
    if rows < 64 {
        return 1;
    }
    thread::available_parallelism()
        .map(|n| n.get().min(MAX_WORKER_THREADS))
        .unwrap_or(1)
}

// ---- FFmpeg 書き出し向け FIFO ストリーミング供給（Unix） ----

#[cfg(unix)]
pub(crate) struct SmoothZoomFifoSpec {
    pub layer_index: usize,
    pub fifo_path: PathBuf,
    layer: VideoLayerPlan,
}

#[cfg(unix)]
pub(crate) struct SmoothZoomExportSession {
    fifo_dir: PathBuf,
    specs: Vec<SmoothZoomFifoSpec>,
    ffmpeg_path: PathBuf,
    canvas_w: u32,
    canvas_h: u32,
    rate: RationalFps,
    custom_luts: Arc<BTreeMap<String, CustomLutEntry>>,
    track_matte_sources: Arc<BTreeMap<String, VideoLayerPlan>>,
    model3d_renderer: Option<Arc<dyn TimelineModel3dRendererPort>>,
    cancel: Arc<AtomicBool>,
    handles: Vec<JoinHandle<Result<(), String>>>,
}

#[cfg(unix)]
impl SmoothZoomExportSession {
    /// 滑らかなズーム／3D モデル描画対象レイヤーごとに名前付きパイプ（FIFO）を作成する。
    pub(crate) fn prepare(
        ffmpeg_path: &Path,
        plan: &TimelineRenderPlan,
        layer_indices: &[usize],
        model3d_renderer: Option<Arc<dyn TimelineModel3dRendererPort>>,
    ) -> Result<Self, TimelineError> {
        let fifo_dir = super::create_exclusive_temp_dir(
            "shitateya_smooth_zoom_fifo",
            &FIFO_SESSION_COUNTER,
            "ズーム供給用の一時フォルダを作れません",
        )?;

        let mut specs = Vec::with_capacity(layer_indices.len());
        for &layer_idx in layer_indices {
            let layer = plan.video_layers[layer_idx].clone();
            let fifo_path = fifo_dir.join(format!("zoom_layer_{layer_idx}.raw"));
            create_fifo(&fifo_path).map_err(|err| {
                let _ = fs::remove_dir_all(&fifo_dir);
                TimelineError::Export(err)
            })?;
            specs.push(SmoothZoomFifoSpec {
                layer_index: layer_idx,
                fifo_path,
                layer,
            });
        }

        Ok(Self {
            fifo_dir,
            specs,
            ffmpeg_path: ffmpeg_path.to_path_buf(),
            canvas_w: plan.width,
            canvas_h: plan.height,
            rate: plan.rational_fps(),
            custom_luts: Arc::new(plan.custom_luts.clone()),
            track_matte_sources: Arc::new(plan.track_matte_source_layers.clone()),
            model3d_renderer,
            cancel: Arc::new(AtomicBool::new(false)),
            handles: Vec::new(),
        })
    }

    pub(crate) fn fifo_path_for_layer(&self, layer_index: usize) -> Option<&Path> {
        self.specs
            .iter()
            .find(|spec| spec.layer_index == layer_index)
            .map(|spec| spec.fifo_path.as_path())
    }

    /// 各 FIFO へ単一パス Lanczos3 または 3D 描画済みフレームを流す供給スレッドを起動する。
    pub(crate) fn start_feeders(&mut self) {
        for spec in &self.specs {
            let fifo_path = spec.fifo_path.clone();
            let layer = spec.layer.clone();
            let ffmpeg_path = self.ffmpeg_path.clone();
            let canvas_w = self.canvas_w;
            let canvas_h = self.canvas_h;
            let rate = self.rate;
            let custom_luts = Arc::clone(&self.custom_luts);
            let track_matte_sources = Arc::clone(&self.track_matte_sources);
            let model3d_renderer = self.model3d_renderer.clone();
            let cancel = Arc::clone(&self.cancel);

            let handle = thread::spawn(move || {
                feed_layer_to_fifo(
                    &ffmpeg_path,
                    &fifo_path,
                    &layer,
                    canvas_w,
                    canvas_h,
                    rate,
                    &custom_luts,
                    &track_matte_sources,
                    model3d_renderer.as_deref(),
                    &cancel,
                )
            });
            self.handles.push(handle);
        }
    }

    /// FFmpeg 終了後に供給スレッドを安全に停止・回収する（未接続 FIFO によるデッドロックを防止）。
    pub(crate) fn finish(mut self, ffmpeg_succeeded: bool) -> Result<(), TimelineError> {
        self.cancel.store(true, Ordering::SeqCst);
        // FFmpeg が途中で終了して未オープンの FIFO が残った場合、O_RDWR で開いて即座にブロック解除する。
        for spec in &self.specs {
            let _ = OpenOptions::new()
                .read(true)
                .write(true)
                .open(&spec.fifo_path);
        }

        let mut first_error: Option<String> = None;
        for handle in self.handles.drain(..) {
            match handle.join() {
                Ok(Ok(())) => {}
                Ok(Err(err)) => {
                    if first_error.is_none() {
                        first_error = Some(err);
                    }
                }
                Err(_) => {
                    if first_error.is_none() {
                        first_error =
                            Some("ズーム映像の供給スレッドが異常終了しました".to_string());
                    }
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
impl Drop for SmoothZoomExportSession {
    fn drop(&mut self) {
        self.cancel.store(true, Ordering::SeqCst);
        for spec in &self.specs {
            let _ = OpenOptions::new()
                .read(true)
                .write(true)
                .open(&spec.fifo_path);
        }
        for handle in self.handles.drain(..) {
            let _ = handle.join();
        }
        let _ = fs::remove_dir_all(&self.fifo_dir);
    }
}

#[cfg(unix)]
fn create_fifo(path: &Path) -> Result<(), String> {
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
            "FIFO の作成に失敗しました: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(())
}

#[cfg(unix)]
pub(crate) fn resolve_layer_transform_with_motion_pub(
    layer: &VideoLayerPlan,
    local_ms: f64,
    canvas_w: u32,
    canvas_h: u32,
    fps: u32,
) -> ClipTransform {
    resolve_layer_transform_with_motion(layer, local_ms, canvas_w, canvas_h, fps)
}

#[cfg(unix)]
fn resolve_layer_transform_with_motion(
    layer: &VideoLayerPlan,
    local_ms: f64,
    canvas_w: u32,
    canvas_h: u32,
    fps: u32,
) -> ClipTransform {
    let mut tr =
        resolve_smooth_zoom_transform_with_fps(&layer.keyframes, &layer.transform, local_ms, fps);
    if let Some(ref hierarchy) = layer.resolved_hierarchy {
        if hierarchy.is_active() {
            let timeline_time_ms = f64::from(layer.start_ms) + local_ms;
            tr = evaluate_world_transform_at_ms(
                &tr,
                hierarchy,
                timeline_time_ms,
                canvas_w,
                canvas_h,
                fps,
            )
            .world_transform;
        }
    }
    if let Some(ref stab) = layer.stabilization {
        if stab.is_active() {
            tr = evaluate_stabilization_transform(&tr, stab, local_ms);
        }
    }
    if let Some(ref pin_data) = layer.resolved_track_pin {
        let timeline_time_ms = f64::from(layer.start_ms) + local_ms;
        let (dx_norm, dy_norm) = evaluate_track_pin_offset(
            &pin_data.source_track,
            &pin_data.pin,
            timeline_time_ms,
            pin_data.source_clip_start_ms,
        );
        tr.pan_x = (tr.pan_x + dx_norm).clamp(-2.0, 2.0);
        tr.pan_y = (tr.pan_y + dy_norm).clamp(-2.0, 2.0);
    }
    tr
}

#[cfg(unix)]
#[allow(clippy::too_many_arguments)]
fn feed_layer_to_fifo(
    ffmpeg_path: &Path,
    fifo_path: &Path,
    layer: &VideoLayerPlan,
    canvas_w: u32,
    canvas_h: u32,
    rate: RationalFps,
    custom_luts: &BTreeMap<String, CustomLutEntry>,
    track_matte_sources: &BTreeMap<String, VideoLayerPlan>,
    model3d_renderer: Option<&dyn TimelineModel3dRendererPort>,
    cancel: &AtomicBool,
) -> Result<(), String> {
    let fps = rate.nominal_int_fps().max(1);
    let fps_f = rate.as_f64();
    let frame_count = layer
        .duration_frames
        .map(|df| df.clamp(1, u64::from(u32::MAX)) as u32)
        .unwrap_or_else(|| {
            rate.duration_ms_to_frame_count(layer.duration_ms)
                .clamp(1, u64::from(u32::MAX)) as u32
        });
    let out_frame_bytes = (canvas_w as usize) * (canvas_h as usize) * 4;
    let mut out_buf = vec![0u8; out_frame_bytes];
    let mut scratch = SmoothZoomScratch::default();
    let apply_keyer = layer.has_active_keyer();
    let has_tracked_mosaic = layer.has_active_mosaic_blur();
    let has_keyframed_blur = layer.has_keyframed_blur();
    let has_track_matte = layer.has_active_track_matte();
    let apply_adv_color = layer.has_primary_color_adjustment()
        || layer.has_advanced_color_grade()
        || apply_keyer
        || has_tracked_mosaic
        || has_keyframed_blur;
    let has_animated_grain = layer
        .advanced_color
        .as_ref()
        .is_some_and(ClipAdvancedColorSpec::has_animated_grain);
    let per_frame_still_color_or_mosaic =
        (apply_adv_color && has_animated_grain) || has_tracked_mosaic || has_track_matte;
    let per_frame_still_post = per_frame_still_color_or_mosaic || has_keyframed_blur;
    let mut matte_evaluator = if let Some(ref matte_spec) = layer.track_matte {
        if matte_spec.is_active() {
            let matte_layer = track_matte_sources
                .get(matte_spec.matte_clip_id.trim())
                .cloned();
            Some(ExportTrackMatteEvaluator::prepare(
                ffmpeg_path,
                matte_spec.clone(),
                matte_layer,
                canvas_w,
                canvas_h,
                rate,
            )?)
        } else {
            None
        }
    } else {
        None
    };
    let layer_start_frame = layer
        .start_frame
        .unwrap_or_else(|| rate.time_ms_to_frame(layer.start_ms));
    let start_frame_seed = layer_start_frame.min(i32::MAX as u64) as i32;

    let is_model3d = layer.is_model3d();
    let is_image_sequence = layer.is_image_sequence();
    let default_model3d_spec = Model3dClipSpec::default();
    if is_model3d && model3d_renderer.is_none() {
        return Err("3D モデルクリップの書き出しには 3D レンダラーの接続が必要です".to_string());
    }

    // 素材の準備（静止画は 1 回だけ読み込み不透明判定も 1 回で済ませる）
    let mut still_img: Option<(RgbaImage, bool)> = None;
    let mut cached_seq_img: Option<(String, RgbaImage, bool)> = None;
    let mut video_decoder: Option<(
        Child,
        u32,
        u32,
        Vec<u8>,
        crate::shared::observability::FfmpegProcessGuard,
    )> = None;

    if is_model3d || is_image_sequence {
        // Rendered frame-by-frame via `model3d_renderer` or `ImageSequenceClipSpec`
    } else if layer.is_still_image {
        let img = crate::shared::image_io::decode_image_file(Path::new(&layer.source_path))
            .map_err(|err| {
                format!(
                    "静止画素材 '{}' を開けませんでした: {err}",
                    layer.source_path
                )
            })?
            .to_rgba8();
        let opaque = img.pixels().all(|px| px[3] == 255);
        still_img = Some((img, opaque));
    } else {
        let (src_w, src_h) =
            probe_decoded_video_dimensions(ffmpeg_path, &layer.source_path, layer.source_in_ms)?;
        let (child, ffmpeg_guard) =
            spawn_video_frame_decoder(ffmpeg_path, layer, rate, frame_count)?;
        let raw_buf = vec![0u8; (src_w as usize) * (src_h as usize) * 4];
        video_decoder = Some((child, src_w, src_h, raw_buf, ffmpeg_guard));
    }

    // FIFO を書き込み用に開く（FFmpeg が読み取り側を開くまでここで待機）
    let fifo_file = File::create(fifo_path)
        .map_err(|err| format!("ズーム映像 FIFO を開けませんでした: {err}"))?;
    if cancel.load(Ordering::SeqCst) {
        cleanup_decoder(video_decoder);
        return Ok(());
    }
    let mut writer = BufWriter::with_capacity(out_frame_bytes.min(4 * 1024 * 1024), fifo_file);

    let has_frame_effects = super::frame_renderer::has_box_frame_effects(&layer.effects);
    let mut has_video_frame = false;
    let mut last_still_tr: Option<ClipTransform> = None;
    let mut last_still_blur_key: Option<u32> = None;
    let mut still_base_buf: Vec<u8> = Vec::new();

    let stream_result = (|| -> Result<(), String> {
        if is_model3d {
            let renderer = model3d_renderer.expect("checked model3d_renderer above");
            let spec = layer.model3d.as_ref().unwrap_or(&default_model3d_spec);
            return stream_model3d_frames_to_writer(
                renderer,
                layer,
                spec,
                frame_count,
                canvas_w,
                canvas_h,
                rate,
                out_frame_bytes,
                custom_luts,
                start_frame_seed,
                apply_adv_color,
                has_animated_grain,
                &mut scratch,
                &mut out_buf,
                &mut writer,
                cancel,
            );
        }

        for frame_idx in 0..frame_count {
            if cancel.load(Ordering::SeqCst) {
                return Ok(());
            }

            let local_ms = f64::from(frame_idx) * 1_000.0 / fps_f;
            let tr = resolve_layer_transform_with_motion(layer, local_ms, canvas_w, canvas_h, fps);
            let frame_seed = start_frame_seed.saturating_add(frame_idx as i32);

            if let Some(ref seq_spec) = layer.image_sequence {
                match seq_spec.resolve_at_timeline_frame(
                    u64::from(frame_idx),
                    layer.source_in_frame,
                    layer.source_in_ms,
                    fps,
                    layer.speed,
                ) {
                    ResolvedSequenceFrame::Blank => {
                        out_buf.fill(0);
                    }
                    ResolvedSequenceFrame::ImagePath(frame_path) => {
                        let needs_load = cached_seq_img
                            .as_ref()
                            .is_none_or(|(cached_path, _, _)| cached_path != frame_path);
                        if needs_load {
                            let loaded =
                                crate::shared::image_io::decode_image_file(Path::new(frame_path))
                                    .map_err(|err| {
                                        format!(
                                        "連番PNGフレーム '{frame_path}' を開けませんでした: {err}"
                                    )
                                    })?
                                    .to_rgba8();
                            let opaque = loaded.pixels().all(|px| px[3] == 255);
                            cached_seq_img = Some((frame_path.to_string(), loaded, opaque));
                        }
                        let (_, ref img, opaque) = cached_seq_img
                            .as_ref()
                            .expect("cached_seq_img loaded above");
                        if has_frame_effects {
                            let rendered =
                                super::frame_renderer::render_box_framed_layer_onto_full_canvas(
                                    img,
                                    &tr,
                                    layer.fit_mode,
                                    &layer.effects,
                                    canvas_w,
                                    canvas_h,
                                    1.0,
                                );
                            out_buf.copy_from_slice(rendered.as_raw());
                        } else if is_identity_clip_transform(&tr)
                            && img.width() == canvas_w
                            && img.height() == canvas_h
                        {
                            out_buf.copy_from_slice(img.as_raw());
                        } else {
                            let mapping = SmoothZoomMapping::compute(
                                img.width(),
                                img.height(),
                                canvas_w,
                                canvas_h,
                                layer.fit_mode,
                                &tr,
                            );
                            if *opaque {
                                render_smooth_zoom_opaque_rgba_into(
                                    img.as_raw(),
                                    img.width(),
                                    &mapping,
                                    &mut scratch,
                                    &mut out_buf,
                                );
                            } else {
                                render_smooth_zoom_rgba_into(
                                    img.as_raw(),
                                    img.width(),
                                    &mapping,
                                    &mut scratch,
                                    &mut out_buf,
                                );
                            }
                        }
                        if let Some(ref keyer) = layer.keyer {
                            if keyer.is_active() {
                                apply_clip_keyer_rgba(&mut out_buf, canvas_w, canvas_h, keyer);
                            }
                        }
                        if apply_adv_color {
                            apply_clip_color_pipeline_rgba(
                                &mut out_buf,
                                canvas_w,
                                canvas_h,
                                &layer.adjustment,
                                layer.advanced_color.as_ref(),
                                custom_luts,
                                frame_seed,
                                false,
                            );
                        }
                        if let Some(ref track) = layer.motion_track {
                            if track.is_mosaic_blur_active() {
                                apply_tracked_mosaic_blur_rgba(
                                    &mut out_buf,
                                    canvas_w,
                                    canvas_h,
                                    track,
                                    local_ms,
                                );
                            }
                        }
                        if has_keyframed_blur {
                            let blur_sigma = layer
                                .evaluate_blur_radius_at_ms(local_ms, fps)
                                .unwrap_or(0.0);
                            if blur_sigma > 0.05 {
                                apply_gaussian_blur_rgba_in_place(
                                    &mut out_buf,
                                    canvas_w,
                                    canvas_h,
                                    blur_sigma,
                                );
                            }
                        }
                    }
                }
            } else if let Some((ref img, opaque)) = still_img {
                let transform_changed = last_still_tr.as_ref() != Some(&tr);
                if transform_changed {
                    let target_buf: &mut [u8] = if per_frame_still_post {
                        if still_base_buf.len() != out_frame_bytes {
                            still_base_buf.resize(out_frame_bytes, 0);
                        }
                        &mut still_base_buf
                    } else {
                        &mut out_buf
                    };
                    if has_frame_effects {
                        let rendered =
                            super::frame_renderer::render_box_framed_layer_onto_full_canvas(
                                img,
                                &tr,
                                layer.fit_mode,
                                &layer.effects,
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
                            layer.fit_mode,
                            &tr,
                        );
                        if opaque {
                            render_smooth_zoom_opaque_rgba_into(
                                img.as_raw(),
                                img.width(),
                                &mapping,
                                &mut scratch,
                                target_buf,
                            );
                        } else {
                            render_smooth_zoom_rgba_into(
                                img.as_raw(),
                                img.width(),
                                &mapping,
                                &mut scratch,
                                target_buf,
                            );
                        }
                    }
                    if let Some(ref keyer) = layer.keyer {
                        if keyer.is_active() {
                            apply_clip_keyer_rgba(target_buf, canvas_w, canvas_h, keyer);
                        }
                    }
                    if apply_adv_color && !has_animated_grain {
                        apply_clip_color_pipeline_rgba(
                            target_buf,
                            canvas_w,
                            canvas_h,
                            &layer.adjustment,
                            layer.advanced_color.as_ref(),
                            custom_luts,
                            frame_seed,
                            false,
                        );
                    }
                    last_still_tr = Some(tr);
                    last_still_blur_key = None;
                }
                if per_frame_still_post {
                    let blur_sigma = if has_keyframed_blur {
                        layer
                            .evaluate_blur_radius_at_ms(local_ms, fps)
                            .unwrap_or(0.0)
                    } else {
                        0.0
                    };
                    let blur_key = (blur_sigma * 10_000.0).round() as u32;
                    let can_reuse_blur_cache =
                        !per_frame_still_color_or_mosaic && last_still_blur_key == Some(blur_key);
                    if !can_reuse_blur_cache {
                        out_buf.copy_from_slice(&still_base_buf);
                        if apply_adv_color && has_animated_grain {
                            apply_clip_color_pipeline_rgba(
                                &mut out_buf,
                                canvas_w,
                                canvas_h,
                                &layer.adjustment,
                                layer.advanced_color.as_ref(),
                                custom_luts,
                                frame_seed,
                                false,
                            );
                        }
                        if let Some(ref track) = layer.motion_track {
                            if track.is_mosaic_blur_active() {
                                apply_tracked_mosaic_blur_rgba(
                                    &mut out_buf,
                                    canvas_w,
                                    canvas_h,
                                    track,
                                    local_ms,
                                );
                            }
                        }
                        if has_keyframed_blur && blur_sigma > 0.05 {
                            apply_gaussian_blur_rgba_in_place(
                                &mut out_buf,
                                canvas_w,
                                canvas_h,
                                blur_sigma,
                            );
                        }
                        if !per_frame_still_color_or_mosaic {
                            last_still_blur_key = Some(blur_key);
                        }
                    }
                }
            } else if let Some((ref mut child, src_w, src_h, ref mut raw_buf, _)) = video_decoder {
                let stdout = child
                    .stdout
                    .as_mut()
                    .ok_or_else(|| "動画デコーダの標準出力を取得できませんでした".to_string())?;
                match stdout.read_exact(raw_buf) {
                    Ok(()) => {
                        has_video_frame = true;
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::UnexpectedEof => {
                        if !has_video_frame {
                            return Err(format!(
                                "動画素材 '{}' からフレームを 1 枚も復号できませんでした",
                                layer.source_path
                            ));
                        }
                    }
                    Err(err) => {
                        return Err(format!(
                            "動画素材 '{}' の復号読み込みに失敗しました: {err}",
                            layer.source_path
                        ));
                    }
                }
                if has_frame_effects {
                    if let Some(frame_img) = RgbaImage::from_raw(src_w, src_h, raw_buf.clone()) {
                        let rendered =
                            super::frame_renderer::render_box_framed_layer_onto_full_canvas(
                                &frame_img,
                                &tr,
                                layer.fit_mode,
                                &layer.effects,
                                canvas_w,
                                canvas_h,
                                1.0,
                            );
                        out_buf.copy_from_slice(rendered.as_raw());
                    }
                } else {
                    let mapping = SmoothZoomMapping::compute(
                        src_w,
                        src_h,
                        canvas_w,
                        canvas_h,
                        layer.fit_mode,
                        &tr,
                    );
                    render_smooth_zoom_opaque_rgba_into(
                        raw_buf,
                        src_w,
                        &mapping,
                        &mut scratch,
                        &mut out_buf,
                    );
                }
                if let Some(ref keyer) = layer.keyer {
                    if keyer.is_active() {
                        apply_clip_keyer_rgba(&mut out_buf, canvas_w, canvas_h, keyer);
                    }
                }
                if apply_adv_color {
                    apply_clip_color_pipeline_rgba(
                        &mut out_buf,
                        canvas_w,
                        canvas_h,
                        &layer.adjustment,
                        layer.advanced_color.as_ref(),
                        custom_luts,
                        frame_seed,
                        false,
                    );
                }
                if let Some(ref track) = layer.motion_track {
                    if track.is_mosaic_blur_active() {
                        apply_tracked_mosaic_blur_rgba(
                            &mut out_buf,
                            canvas_w,
                            canvas_h,
                            track,
                            local_ms,
                        );
                    }
                }
                if has_keyframed_blur {
                    let blur_sigma = layer
                        .evaluate_blur_radius_at_ms(local_ms, fps)
                        .unwrap_or(0.0);
                    if blur_sigma > 0.05 {
                        apply_gaussian_blur_rgba_in_place(
                            &mut out_buf,
                            canvas_w,
                            canvas_h,
                            blur_sigma,
                        );
                    }
                }
            }

            if let Some(ref mut evaluator) = matte_evaluator {
                let timeline_frame_idx = layer_start_frame.saturating_add(u64::from(frame_idx));
                let timeline_ms = f64::from(layer.start_ms) + local_ms;
                let spec_copy = evaluator.spec().clone();
                let matte_rgba = evaluator.evaluate_at(
                    timeline_frame_idx,
                    timeline_ms,
                    canvas_w,
                    canvas_h,
                    rate,
                    custom_luts,
                    model3d_renderer,
                )?;
                apply_track_matte_rgba(
                    &mut out_buf,
                    matte_rgba,
                    canvas_w,
                    canvas_h,
                    &spec_copy,
                    1.0,
                );
            }

            if let Err(err) = writer.write_all(&out_buf) {
                if cancel.load(Ordering::SeqCst) || err.kind() == std::io::ErrorKind::BrokenPipe {
                    return Ok(());
                }
                return Err(format!("ズーム映像のパイプ書き込みに失敗しました: {err}"));
            }
        }
        let _ = writer.flush();
        Ok(())
    })();

    cleanup_decoder(video_decoder);
    stream_result
}

#[cfg(unix)]
fn apply_gaussian_blur_rgba_in_place(buf: &mut Vec<u8>, width: u32, height: u32, sigma: f64) {
    if sigma <= 0.05 {
        return;
    }
    let raw = std::mem::take(buf);
    if let Some(img) = RgbaImage::from_raw(width, height, raw) {
        let blurred = imageops::blur(&img, (sigma as f32).clamp(0.1, 50.0));
        *buf = blurred.into_raw();
    } else {
        *buf = vec![0u8; (width as usize) * (height as usize) * 4];
    }
}

#[cfg(unix)]
#[derive(PartialEq)]
struct Model3dFramePose {
    position: [f64; 3],
    rotation_deg: [f64; 3],
    scale: [f64; 3],
    camera_position: [f64; 3],
    camera_target: [f64; 3],
    camera_fov_y_deg: f64,
    camera_roll_deg: f64,
    clip_tr: ClipTransform,
    blur_sigma_key: u32,
}

#[cfg(unix)]
impl Model3dFramePose {
    fn evaluate(
        layer: &VideoLayerPlan,
        spec: &Model3dClipSpec,
        local_ms: f64,
        canvas_w: u32,
        canvas_h: u32,
        fps: u32,
    ) -> Self {
        let tr3d = spec.evaluate_transform_at_ms(local_ms);
        let cam3d = spec.evaluate_camera_at_ms(local_ms);
        let clip_tr = resolve_layer_transform_with_motion(layer, local_ms, canvas_w, canvas_h, fps);
        let blur_sigma = if layer.has_keyframed_blur() {
            layer
                .evaluate_blur_radius_at_ms(local_ms, fps)
                .unwrap_or(0.0)
        } else {
            0.0
        };
        Self {
            position: tr3d.position,
            rotation_deg: tr3d.rotation_deg,
            scale: tr3d.scale,
            camera_position: cam3d.position,
            camera_target: cam3d.target,
            camera_fov_y_deg: cam3d.fov_y_deg,
            camera_roll_deg: cam3d.roll_deg,
            clip_tr,
            blur_sigma_key: (blur_sigma * 10_000.0).round() as u32,
        }
    }
}

#[cfg(unix)]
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

/// Streams a 3D model clip into FFmpeg's FIFO pipe with:
/// 1. Exact static/hold frame deduplication (unchanged 3D pose + 2D transform renders once).
/// 2. Immediate single-frame write on frame 0 so inactive future 3D clips park on FIFO backpressure
///    instead of allocating batch buffers or competing for CPU before FFmpeg reaches their timestamp.
/// 3. Double-buffered pipelined multi-core batch rasterization for active animated 3D clips:
///    rasterizes batch N+1 across CPU cores while streaming batch N into FFmpeg's FIFO.
#[cfg(unix)]
#[allow(clippy::too_many_arguments)]
fn stream_model3d_frames_to_writer(
    renderer: &dyn TimelineModel3dRendererPort,
    layer: &VideoLayerPlan,
    spec: &Model3dClipSpec,
    frame_count: u32,
    canvas_w: u32,
    canvas_h: u32,
    rate: RationalFps,
    out_frame_bytes: usize,
    custom_luts: &BTreeMap<String, CustomLutEntry>,
    start_frame_seed: i32,
    apply_adv_color: bool,
    has_animated_grain: bool,
    scratch: &mut SmoothZoomScratch,
    out_buf: &mut [u8],
    writer: &mut BufWriter<File>,
    cancel: &AtomicBool,
) -> Result<(), String> {
    if frame_count == 0 {
        let _ = writer.flush();
        return Ok(());
    }

    let fps = rate.nominal_int_fps().max(1);
    let fps_f = rate.as_f64();
    let mut frame_idx: u32;
    let mut written_frames = 0_u32;

    // Step 1: Render and immediately stream the first unique run (starting at frame 0).
    // If the clip is completely static, this single render serves the entire clip!
    // If the clip starts later in the timeline, writing frame 0 parks this thread on the FIFO
    // until FFmpeg reaches its timestamp, using minimal memory and zero CPU while parked.
    {
        if cancel.load(Ordering::SeqCst) {
            return Ok(());
        }
        let local_ms = 0.0_f64;
        let pose0 = Model3dFramePose::evaluate(layer, spec, local_ms, canvas_w, canvas_h, fps);
        let clip_tr0 = pose0.clip_tr.clone();
        let mut repeat_count = 1_u32;
        frame_idx = 1;
        while frame_idx < frame_count {
            let next_ms = f64::from(frame_idx) * 1_000.0 / fps_f;
            if Model3dFramePose::evaluate(layer, spec, next_ms, canvas_w, canvas_h, fps) == pose0 {
                repeat_count += 1;
                frame_idx += 1;
            } else {
                break;
            }
        }

        let mut single_buf = [vec![0_u8; out_frame_bytes]];
        renderer
            .render_model3d_frame_batch_rgba_into(
                &layer.source_path,
                spec,
                &[local_ms],
                canvas_w,
                canvas_h,
                &mut single_buf,
            )
            .map_err(|err| {
                format!(
                    "3D モデル '{}' の描画に失敗しました: {err}",
                    layer.source_path
                )
            })?;

        write_model3d_rendered_run(
            &single_buf[0],
            &clip_tr0,
            f64::from(pose0.blur_sigma_key) / 10_000.0,
            repeat_count,
            layer,
            custom_luts,
            start_frame_seed.saturating_add(written_frames as i32),
            apply_adv_color,
            has_animated_grain,
            canvas_w,
            canvas_h,
            out_frame_bytes,
            scratch,
            out_buf,
            writer,
            cancel,
        )?;
        written_frames = written_frames.saturating_add(repeat_count);
    }

    if frame_idx >= frame_count {
        let _ = writer.flush();
        return Ok(());
    }

    // Step 2: Double-buffered pipelined batch streaming for remaining animated frames.
    // Producer rasterizes batch N+1 across up to 8 CPU cores while consumer pipes batch N into FFmpeg.
    let batch_limit = thread::available_parallelism()
        .map(|n| n.get().clamp(1, 8))
        .unwrap_or(1);

    struct RenderedBatch {
        bufs: Vec<Vec<u8>>,
        meta: Vec<(ClipTransform, f64, u32)>,
        unique_count: usize,
    }

    let (ready_tx, ready_rx) = std::sync::mpsc::sync_channel::<Result<RenderedBatch, String>>(1);
    let (recycle_tx, recycle_rx) = std::sync::mpsc::sync_channel::<Vec<Vec<u8>>>(2);
    // Seed 2 recyclable buffer pools (lazy-resized on first use).
    let _ = recycle_tx.send(Vec::new());
    let _ = recycle_tx.send(Vec::new());

    let mut write_result: Result<(), String> = Ok(());

    thread::scope(|scope| {
        let producer = scope.spawn(move || {
            let mut cur_idx = frame_idx;
            let mut batch_times: Vec<f64> = Vec::with_capacity(batch_limit);

            while cur_idx < frame_count {
                if cancel.load(Ordering::SeqCst) {
                    break;
                }
                let Ok(mut bufs) = recycle_rx.recv() else {
                    break;
                };
                if cancel.load(Ordering::SeqCst) {
                    break;
                }

                batch_times.clear();
                let mut meta: Vec<(ClipTransform, f64, u32)> = Vec::with_capacity(batch_limit);

                while cur_idx < frame_count && batch_times.len() < batch_limit {
                    let local_ms = f64::from(cur_idx) * 1_000.0 / fps_f;
                    let pose =
                        Model3dFramePose::evaluate(layer, spec, local_ms, canvas_w, canvas_h, fps);
                    let clip_tr = pose.clip_tr.clone();
                    let blur_sigma = f64::from(pose.blur_sigma_key) / 10_000.0;
                    let mut repeat_count = 1_u32;
                    cur_idx += 1;

                    while cur_idx < frame_count {
                        let next_ms = f64::from(cur_idx) * 1_000.0 / fps_f;
                        if Model3dFramePose::evaluate(layer, spec, next_ms, canvas_w, canvas_h, fps)
                            == pose
                        {
                            repeat_count += 1;
                            cur_idx += 1;
                        } else {
                            break;
                        }
                    }

                    batch_times.push(local_ms);
                    meta.push((clip_tr, blur_sigma, repeat_count));
                }

                let unique_count = batch_times.len();
                if bufs.len() < unique_count {
                    bufs.resize_with(unique_count, || vec![0_u8; out_frame_bytes]);
                }

                let render_res = renderer
                    .render_model3d_frame_batch_rgba_into(
                        &layer.source_path,
                        spec,
                        &batch_times,
                        canvas_w,
                        canvas_h,
                        &mut bufs[..unique_count],
                    )
                    .map_err(|err| {
                        format!(
                            "3D モデル '{}' の描画に失敗しました: {err}",
                            layer.source_path
                        )
                    });

                match render_res {
                    Ok(()) => {
                        if ready_tx
                            .send(Ok(RenderedBatch {
                                bufs,
                                meta,
                                unique_count,
                            }))
                            .is_err()
                        {
                            break;
                        }
                    }
                    Err(err) => {
                        let _ = ready_tx.send(Err(err));
                        break;
                    }
                }
            }
            drop(ready_tx);
        });

        while let Ok(batch_res) = ready_rx.recv() {
            match batch_res {
                Ok(batch) => {
                    for (slot_idx, (clip_tr, blur_sigma, repeat_count)) in
                        batch.meta.iter().take(batch.unique_count).enumerate()
                    {
                        if let Err(err) = write_model3d_rendered_run(
                            &batch.bufs[slot_idx],
                            clip_tr,
                            *blur_sigma,
                            *repeat_count,
                            layer,
                            custom_luts,
                            start_frame_seed.saturating_add(written_frames as i32),
                            apply_adv_color,
                            has_animated_grain,
                            canvas_w,
                            canvas_h,
                            out_frame_bytes,
                            scratch,
                            out_buf,
                            writer,
                            cancel,
                        ) {
                            write_result = Err(err);
                            break;
                        }
                        written_frames = written_frames.saturating_add(*repeat_count);
                        if cancel.load(Ordering::SeqCst) {
                            break;
                        }
                    }
                    if write_result.is_err() || cancel.load(Ordering::SeqCst) {
                        break;
                    }
                    let _ = recycle_tx.send(batch.bufs);
                }
                Err(err) => {
                    write_result = Err(err);
                    break;
                }
            }
        }

        drop(recycle_tx);
        drop(ready_rx);
        let _ = producer.join();
    });

    write_result?;
    let _ = writer.flush();
    Ok(())
}

#[cfg(unix)]
#[allow(clippy::too_many_arguments)]
fn write_model3d_rendered_run(
    rgba: &[u8],
    clip_tr: &ClipTransform,
    blur_sigma: f64,
    repeat_count: u32,
    layer: &VideoLayerPlan,
    custom_luts: &BTreeMap<String, CustomLutEntry>,
    run_start_frame_seed: i32,
    apply_adv_color: bool,
    has_animated_grain: bool,
    canvas_w: u32,
    canvas_h: u32,
    out_frame_bytes: usize,
    scratch: &mut SmoothZoomScratch,
    out_buf: &mut [u8],
    writer: &mut BufWriter<File>,
    cancel: &AtomicBool,
) -> Result<(), String> {
    if rgba.len() != out_frame_bytes {
        return Err(format!(
            "3D モデルフレームサイズ不一致: {} != {}",
            rgba.len(),
            out_frame_bytes
        ));
    }
    let transformed: &[u8] = if is_identity_clip_transform(clip_tr) {
        rgba
    } else {
        let mapping = SmoothZoomMapping::compute(
            canvas_w,
            canvas_h,
            canvas_w,
            canvas_h,
            layer.fit_mode,
            clip_tr,
        );
        render_smooth_zoom_rgba_into(rgba, canvas_w, &mapping, scratch, out_buf);
        out_buf
    };

    let apply_keyer = layer.has_active_keyer();
    let apply_blur = blur_sigma > 0.05;
    if apply_keyer || apply_adv_color || apply_blur {
        let mut keyed_base = transformed.to_vec();
        if let Some(ref keyer) = layer.keyer {
            if keyer.is_active() {
                apply_clip_keyer_rgba(&mut keyed_base, canvas_w, canvas_h, keyer);
            }
        }
        if has_animated_grain {
            let mut graded = vec![0u8; out_frame_bytes];
            for rep in 0..repeat_count {
                if cancel.load(Ordering::SeqCst) {
                    return Ok(());
                }
                graded.copy_from_slice(&keyed_base);
                apply_clip_color_pipeline_rgba(
                    &mut graded,
                    canvas_w,
                    canvas_h,
                    &layer.adjustment,
                    layer.advanced_color.as_ref(),
                    custom_luts,
                    run_start_frame_seed.saturating_add(rep as i32),
                    false,
                );
                if apply_blur {
                    apply_gaussian_blur_rgba_in_place(&mut graded, canvas_w, canvas_h, blur_sigma);
                }
                if let Err(err) = writer.write_all(&graded) {
                    if cancel.load(Ordering::SeqCst) || err.kind() == std::io::ErrorKind::BrokenPipe
                    {
                        return Ok(());
                    }
                    return Err(format!("ズーム映像のパイプ書き込みに失敗しました: {err}"));
                }
            }
            return Ok(());
        } else {
            if apply_adv_color {
                apply_clip_color_pipeline_rgba(
                    &mut keyed_base,
                    canvas_w,
                    canvas_h,
                    &layer.adjustment,
                    layer.advanced_color.as_ref(),
                    custom_luts,
                    run_start_frame_seed,
                    false,
                );
            }
            if apply_blur {
                apply_gaussian_blur_rgba_in_place(&mut keyed_base, canvas_w, canvas_h, blur_sigma);
            }
            for _ in 0..repeat_count {
                if cancel.load(Ordering::SeqCst) {
                    return Ok(());
                }
                if let Err(err) = writer.write_all(&keyed_base) {
                    if cancel.load(Ordering::SeqCst) || err.kind() == std::io::ErrorKind::BrokenPipe
                    {
                        return Ok(());
                    }
                    return Err(format!("ズーム映像のパイプ書き込みに失敗しました: {err}"));
                }
            }
            return Ok(());
        }
    }

    for _ in 0..repeat_count {
        if cancel.load(Ordering::SeqCst) {
            return Ok(());
        }
        if let Err(err) = writer.write_all(transformed) {
            if cancel.load(Ordering::SeqCst) || err.kind() == std::io::ErrorKind::BrokenPipe {
                return Ok(());
            }
            return Err(format!("ズーム映像のパイプ書き込みに失敗しました: {err}"));
        }
    }
    Ok(())
}

#[cfg(unix)]
pub(crate) fn cleanup_video_decoder(
    decoder: Option<(
        Child,
        u32,
        u32,
        Vec<u8>,
        crate::shared::observability::FfmpegProcessGuard,
    )>,
) {
    cleanup_decoder(decoder);
}

#[cfg(unix)]
pub(crate) fn probe_video_dimensions_for_matte(
    ffmpeg_path: &Path,
    source_path: &str,
    source_in_ms: u32,
) -> Result<(u32, u32), String> {
    probe_decoded_video_dimensions(ffmpeg_path, source_path, source_in_ms)
}

#[cfg(unix)]
pub(crate) fn spawn_video_decoder_for_matte(
    ffmpeg_path: &Path,
    layer: &VideoLayerPlan,
    rate: RationalFps,
    frame_count: u32,
) -> Result<(Child, crate::shared::observability::FfmpegProcessGuard), String> {
    spawn_video_frame_decoder(ffmpeg_path, layer, rate, frame_count)
}

#[cfg(unix)]
fn cleanup_decoder(
    decoder: Option<(
        Child,
        u32,
        u32,
        Vec<u8>,
        crate::shared::observability::FfmpegProcessGuard,
    )>,
) {
    if let Some((mut child, _, _, _, _ffmpeg_guard)) = decoder {
        let _ = child.kill();
        let _ = child.wait();
    }
}

/// FFmpeg の自動回転適用後の実際の動画サイズ `(width, height)` を 1 コマ PNG ヘッダから取得する。
#[cfg(unix)]
fn probe_decoded_video_dimensions(
    ffmpeg_path: &Path,
    source_path: &str,
    source_in_ms: u32,
) -> Result<(u32, u32), String> {
    let probe_once = |with_seek: bool| -> Option<(u32, u32)> {
        let _ffmpeg_guard = crate::shared::observability::enter_ffmpeg_process();
        let mut cmd = Command::new(ffmpeg_path);
        cmd.args(["-v", "error"]);
        if with_seek && source_in_ms > 0 {
            cmd.args(["-ss", &format!("{:.3}", f64::from(source_in_ms) / 1_000.0)]);
        }
        let out = cmd
            .args([
                "-i",
                source_path,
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
        if !out.status.success()
            || out.stdout.len() < 24
            || &out.stdout[0..8] != b"\x89PNG\r\n\x1a\n"
        {
            return None;
        }
        let w = u32::from_be_bytes([
            out.stdout[16],
            out.stdout[17],
            out.stdout[18],
            out.stdout[19],
        ]);
        let h = u32::from_be_bytes([
            out.stdout[20],
            out.stdout[21],
            out.stdout[22],
            out.stdout[23],
        ]);
        (w > 0 && h > 0).then_some((w, h))
    };

    probe_once(true)
        .or_else(|| probe_once(false))
        .ok_or_else(|| format!("動画素材 '{source_path}' の解像度を取得できませんでした"))
}

/// 動画デコーダ（スムーズズーム／トラックマット源）が使う CFR リタイムフィルタ文字列を組み立てる。
pub fn build_video_decoder_retime_filter(
    layer: &VideoLayerPlan,
    rate: RationalFps,
    frame_count: u32,
) -> String {
    if layer.duration_frames.is_some() {
        crate::features::timeline::domain::render_plan::build_video_cfr_retime_filter_frames_rational(
            rate,
            layer.speed,
            u64::from(frame_count),
        )
    } else {
        crate::features::timeline::domain::render_plan::build_video_cfr_retime_filter_rational(
            rate,
            layer.speed,
            layer.duration_ms,
        )
    }
}

#[cfg(unix)]
fn spawn_video_frame_decoder(
    ffmpeg_path: &Path,
    layer: &VideoLayerPlan,
    rate: RationalFps,
    frame_count: u32,
) -> Result<(Child, crate::shared::observability::FfmpegProcessGuard), String> {
    let dur_sec = if layer.duration_frames.is_some() {
        (f64::from(frame_count) / rate.as_f64()) + 0.05
    } else {
        f64::from(layer.duration_ms) / 1_000.0
    };
    let source_dur_sec = (dur_sec * layer.speed).max(0.1) + 0.5;
    let vf = build_video_decoder_retime_filter(layer, rate, frame_count);

    let ffmpeg_guard = crate::shared::observability::enter_ffmpeg_process();
    let mut cmd = Command::new(ffmpeg_path);
    cmd.args(["-v", "error"]);
    if layer.source_in_ms > 0 {
        cmd.args([
            "-ss",
            &format!("{:.3}", f64::from(layer.source_in_ms) / 1_000.0),
        ]);
    }
    cmd.args([
        "-t",
        &format!("{source_dur_sec:.3}"),
        "-i",
        &layer.source_path,
        "-vf",
        &vf,
        "-frames:v",
        &frame_count.to_string(),
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgba",
        "pipe:1",
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::null());

    cmd.spawn()
        .map(|child| (child, ffmpeg_guard))
        .map_err(|err| format!("動画デコーダ ffmpeg の起動に失敗しました: {err}"))
}
