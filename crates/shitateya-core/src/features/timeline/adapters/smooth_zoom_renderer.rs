//! 単一パス分離型サブピクセル Lanczos3 リサンプラと、FFmpeg 書き出し向けストリーミング供給器。
//!
//! プレビュー（`frame_renderer`）と MP4 書き出し（`ffmpeg_exporter`）の両方から同じ
//! [`render_smooth_zoom_frame_into`] を呼ぶことで、整数丸めによる座標揺れと多段縮小ボケを解消し、
//! プレビューと書き出しの画質・構図を一致させる。

use std::fs::{self, File, OpenOptions};
use std::io::{BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};

use image::RgbaImage;

use crate::features::timeline::domain::{
    resolve_smooth_zoom_transform, smooth_zoom_frame_count, SmoothZoomMapping, TimelineError,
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
    fps: u32,
    cancel: Arc<AtomicBool>,
    handles: Vec<JoinHandle<Result<(), String>>>,
}

#[cfg(unix)]
impl SmoothZoomExportSession {
    /// 滑らかなズーム対象レイヤーごとに名前付きパイプ（FIFO）を作成する。
    pub(crate) fn prepare(
        ffmpeg_path: &Path,
        plan: &TimelineRenderPlan,
        layer_indices: &[usize],
    ) -> Result<Self, TimelineError> {
        let seq = FIFO_SESSION_COUNTER.fetch_add(1, Ordering::Relaxed);
        let pid = std::process::id();
        let fifo_dir = std::env::temp_dir().join(format!("shitateya_smooth_zoom_fifo_{pid}_{seq}"));
        fs::create_dir_all(&fifo_dir).map_err(|err| {
            TimelineError::Export(format!("ズーム供給用の一時フォルダを作れません: {err}"))
        })?;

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
            fps: plan.fps,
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

    /// 各 FIFO へ単一パス Lanczos3 描画済みフレームを流す供給スレッドを起動する。
    pub(crate) fn start_feeders(&mut self) {
        for spec in &self.specs {
            let fifo_path = spec.fifo_path.clone();
            let layer = spec.layer.clone();
            let ffmpeg_path = self.ffmpeg_path.clone();
            let canvas_w = self.canvas_w;
            let canvas_h = self.canvas_h;
            let fps = self.fps;
            let cancel = Arc::clone(&self.cancel);

            let handle = thread::spawn(move || {
                feed_layer_to_fifo(
                    &ffmpeg_path,
                    &fifo_path,
                    &layer,
                    canvas_w,
                    canvas_h,
                    fps,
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
fn feed_layer_to_fifo(
    ffmpeg_path: &Path,
    fifo_path: &Path,
    layer: &VideoLayerPlan,
    canvas_w: u32,
    canvas_h: u32,
    fps: u32,
    cancel: &AtomicBool,
) -> Result<(), String> {
    let frame_count = smooth_zoom_frame_count(layer.duration_ms, fps);
    let out_frame_bytes = (canvas_w as usize) * (canvas_h as usize) * 4;
    let mut out_buf = vec![0u8; out_frame_bytes];
    let mut scratch = SmoothZoomScratch::default();

    // 素材の準備（静止画は 1 回だけ読み込み不透明判定も 1 回で済ませる）
    let mut still_img: Option<(RgbaImage, bool)> = None;
    let mut video_decoder: Option<(Child, u32, u32, Vec<u8>)> = None;

    if layer.is_still_image {
        let img = image::open(&layer.source_path)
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
        let child = spawn_video_frame_decoder(ffmpeg_path, layer, fps, frame_count)?;
        let raw_buf = vec![0u8; (src_w as usize) * (src_h as usize) * 4];
        video_decoder = Some((child, src_w, src_h, raw_buf));
    }

    // FIFO を書き込み用に開く（FFmpeg が読み取り側を開くまでここで待機）
    let fifo_file = File::create(fifo_path)
        .map_err(|err| format!("ズーム映像 FIFO を開けませんでした: {err}"))?;
    if cancel.load(Ordering::SeqCst) {
        cleanup_decoder(video_decoder);
        return Ok(());
    }
    let mut writer = BufWriter::with_capacity(out_frame_bytes.min(4 * 1024 * 1024), fifo_file);

    let mut has_video_frame = false;

    let stream_result = (|| -> Result<(), String> {
        for frame_idx in 0..frame_count {
            if cancel.load(Ordering::SeqCst) {
                return Ok(());
            }

            let local_ms = f64::from(frame_idx) * 1_000.0 / f64::from(fps.max(1));
            let tr = resolve_smooth_zoom_transform(&layer.keyframes, &layer.transform, local_ms);

            if let Some((ref img, opaque)) = still_img {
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
            } else if let Some((ref mut child, src_w, src_h, ref mut raw_buf)) = video_decoder {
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
fn cleanup_decoder(decoder: Option<(Child, u32, u32, Vec<u8>)>) {
    if let Some((mut child, _, _, _)) = decoder {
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

#[cfg(unix)]
fn spawn_video_frame_decoder(
    ffmpeg_path: &Path,
    layer: &VideoLayerPlan,
    fps: u32,
    frame_count: u32,
) -> Result<Child, String> {
    let dur_sec = f64::from(layer.duration_ms) / 1_000.0;
    let source_dur_sec = (dur_sec * layer.speed).max(0.1) + 0.5;
    let mut vf = format!("fps={fps},setpts=(PTS-STARTPTS)");
    if (layer.speed - 1.0).abs() > 1e-3 {
        vf.push_str(&format!("/{:.4}", layer.speed));
    }
    vf.push_str(&format!(",trim=duration={dur_sec:.3}"));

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
        .map_err(|err| format!("動画デコーダ ffmpeg の起動に失敗しました: {err}"))
}
