//! 滑らかなズーム（サブピクセル補間）の純粋な業務判定と座標変換。
//!
//! プレビュー（`frame_renderer`）と書き出し（`ffmpeg_exporter`）の両方が同じ座標変換と
//! 補間時刻評価を使うことで、コマごとの座標揺れ（整数丸めジッター）と二重縮小ボケを防ぎ、
//! プレビューと書き出しの構図・外枠を一致させる。

use super::{
    fit_target_box, hold_switch_threshold_sec, resolve_segment_easing, ClipFitMode, ClipTransform,
    EasingKind, EffectKind, EffectSpec, KeyframeProperty, KeyframeSpec, SpeedRampSpec,
    StyledTransitionSpec, TransitionKind, TransitionSpec, TransitionStyle,
};

/// クリップが単一パス・サブピクセル補間（ズームおよび回転の統一レンダラ）の対象かを判定する。
///
/// 対象:
/// - ズームのキーフレームが 2 点以上あるクリップ（動的パン・静的／動的回転の併用を含む）
/// - 回転のキーフレームが 2 点以上あるクリップ、または 0.05 度超の静的回転を持つクリップ（動的パン併用を含む）
///
/// 対象外:
/// - 回転なし・ズームアニメーションなしの静的クリップ（従来の経路を保ち、変更前後で画素不変にする）
/// - クロップのアニメーション併用（動的アルファマスクを FFmpeg 側で扱うため）
/// - スピードランプ・スライド・回転／ホイップ系スタイル遷移
pub fn is_smooth_zoom_eligible(
    keyframes: &[KeyframeSpec],
    transform: &ClipTransform,
    _effects: &[EffectSpec],
    transition_in: Option<&TransitionSpec>,
    styled_transition_in: Option<&StyledTransitionSpec>,
    speed_ramp: Option<&SpeedRampSpec>,
) -> bool {
    let has_zoom_animation = count_property_keyframes(keyframes, KeyframeProperty::Zoom) >= 2;
    let has_rotation_animation =
        count_property_keyframes(keyframes, KeyframeProperty::Rotation) >= 2;
    let static_rotation = evaluate_keyframes_at_ms_f64(keyframes, KeyframeProperty::Rotation, 0.0)
        .unwrap_or(transform.rotation_deg);
    let has_static_rotation = static_rotation.abs() > 0.05;

    if !has_zoom_animation && !has_rotation_animation && !has_static_rotation {
        return false;
    }

    let animated_crop = [
        KeyframeProperty::CropX,
        KeyframeProperty::CropY,
        KeyframeProperty::CropWidth,
        KeyframeProperty::CropHeight,
    ]
    .into_iter()
    .any(|prop| count_property_keyframes(keyframes, prop) >= 2);
    if animated_crop {
        return false;
    }

    if speed_ramp.is_some() {
        return false;
    }

    if matches!(
        transition_in,
        Some(TransitionSpec {
            kind: TransitionKind::Slide,
            ..
        })
    ) {
        return false;
    }

    if let Some(styled) = styled_transition_in {
        if matches!(
            styled.style,
            TransitionStyle::WhipZoomIn | TransitionStyle::WhipZoomOut | TransitionStyle::Spin
        ) {
            return false;
        }
    }

    true
}

/// 指定プロパティのキーフレーム値を浮動小数点ミリ秒時刻 `local_time_ms` で評価する。
///
/// 整数ミリ秒丸めによる 30fps（33.333ms 刻み）の微小ジッターを避けるため、
/// 書き出し時はコマ番号から求めた厳密な `f64` 時刻を渡す。
pub fn evaluate_keyframes_at_ms_f64(
    keyframes: &[KeyframeSpec],
    property: KeyframeProperty,
    local_time_ms: f64,
) -> Option<f64> {
    evaluate_keyframes_at_ms_f64_with_fps(keyframes, property, local_time_ms, None)
}

/// 指定プロパティのキーフレーム値を `fps` 整合付きで浮動小数点ミリ秒時刻 `local_time_ms` により評価する。
///
/// `EasingKind::Hold` 区間では `fps` が与えられた場合、`hold_switch_threshold_sec(k1.time_ms, fps)`
/// （切替コマとその直前コマの中点）で厳密に切り替え、24/30/60fps の整数ミリ秒丸めと
/// FFmpeg の PTS 浮動小数点時刻のあいだで 1 コマのズレも生じさせない。
pub fn evaluate_keyframes_at_ms_f64_with_fps(
    keyframes: &[KeyframeSpec],
    property: KeyframeProperty,
    local_time_ms: f64,
    fps: Option<u32>,
) -> Option<f64> {
    let mut points: Vec<&KeyframeSpec> = keyframes
        .iter()
        .filter(|kf| kf.property == property)
        .collect();
    if points.is_empty() {
        return None;
    }
    points.sort_by_key(|kf| kf.time_ms);

    let first_t = f64::from(points[0].time_ms);
    if local_time_ms.is_nan() || local_time_ms <= first_t {
        return Some(points[0].value);
    }
    let last = points[points.len() - 1];
    let last_t = f64::from(last.time_ms);
    if local_time_ms >= last_t {
        return Some(last.value);
    }

    for pair in points.windows(2) {
        let k0 = pair[0];
        let k1 = pair[1];
        let t0 = f64::from(k0.time_ms);
        let t1 = f64::from(k1.time_ms);
        let easing = resolve_segment_easing(k0.easing, k1.easing);
        if easing == EasingKind::Hold {
            let threshold_ms =
                fps.map_or(t1, |f| hold_switch_threshold_sec(k1.time_ms, f) * 1_000.0);
            if local_time_ms < threshold_ms {
                return Some(k0.value);
            }
            // Switched at or after the hold boundary; fall through to the next segment
            // (or return `last.value` if this was the final pair).
            continue;
        }
        if local_time_ms <= t1 {
            let span = t1 - t0;
            if span <= 0.0 {
                return Some(k1.value);
            }
            let raw_u = ((local_time_ms - t0) / span).clamp(0.0, 1.0);
            let eased = easing.apply(raw_u);
            return Some(k0.value + (k1.value - k0.value) * eased);
        }
    }

    Some(last.value)
}

/// クリップのキーフレームとエフェクト設定から、指定ローカル時刻 `local_time_ms` における
/// ガウスぼかし強度（0.0..=50.0）を評価する単一ソース。
///
/// - `KeyframeProperty::BlurRadius` キーフレームが 1 つもない場合は `None` を返し、
///   従来の一定強度 `EffectKind::GaussianBlur` を 100% 維持する。
/// - クリップに明示登録された `GaussianBlur` エフェクトがすべて無効（`enabled == false`）の場合は
///   `Some(0.0)` を返して無効化トグルを尊重する。
/// - それ以外は既存の補間規則（`Linear`/`EaseIn`/`EaseOut`/`EaseInOut`/`Hold`/`CubicBezier`）と
///   `fps` 整合境界で評価し `[0.0, 50.0]` へ丸める。
pub fn evaluate_blur_radius_at_ms_with_fps(
    keyframes: &[KeyframeSpec],
    effects: &[EffectSpec],
    local_time_ms: f64,
    fps: Option<u32>,
) -> Option<f64> {
    let has_blur_kfs = keyframes
        .iter()
        .any(|kf| kf.property == KeyframeProperty::BlurRadius);
    if !has_blur_kfs {
        return None;
    }
    let has_explicit_blur_effect = effects
        .iter()
        .any(|eff| eff.kind == EffectKind::GaussianBlur);
    let has_enabled_blur_effect = effects
        .iter()
        .any(|eff| eff.kind == EffectKind::GaussianBlur && eff.enabled);
    if has_explicit_blur_effect && !has_enabled_blur_effect {
        return Some(0.0);
    }
    evaluate_keyframes_at_ms_f64_with_fps(
        keyframes,
        KeyframeProperty::BlurRadius,
        local_time_ms,
        fps,
    )
    .map(|v| {
        if v.is_finite() {
            v.clamp(0.0, 50.0)
        } else {
            0.0
        }
    })
}

/// 滑らかなズーム対象クリップの、指定時刻 `local_time_ms` における変換パラメータを解決する。
pub fn resolve_smooth_zoom_transform(
    keyframes: &[KeyframeSpec],
    base: &ClipTransform,
    local_time_ms: f64,
) -> ClipTransform {
    resolve_smooth_zoom_transform_inner(keyframes, base, local_time_ms, None)
}

/// 出力フレームレート `fps` を考慮して、指定時刻 `local_time_ms` の変換パラメータを解決する。
pub fn resolve_smooth_zoom_transform_with_fps(
    keyframes: &[KeyframeSpec],
    base: &ClipTransform,
    local_time_ms: f64,
    fps: u32,
) -> ClipTransform {
    resolve_smooth_zoom_transform_inner(keyframes, base, local_time_ms, Some(fps))
}

fn resolve_smooth_zoom_transform_inner(
    keyframes: &[KeyframeSpec],
    base: &ClipTransform,
    local_time_ms: f64,
    fps: Option<u32>,
) -> ClipTransform {
    let mut out = base.clone();
    if let Some(v) =
        evaluate_keyframes_at_ms_f64_with_fps(keyframes, KeyframeProperty::PanX, local_time_ms, fps)
    {
        if v.is_finite() {
            out.pan_x = v;
        }
    }
    if let Some(v) =
        evaluate_keyframes_at_ms_f64_with_fps(keyframes, KeyframeProperty::PanY, local_time_ms, fps)
    {
        if v.is_finite() {
            out.pan_y = v;
        }
    }
    if let Some(v) =
        evaluate_keyframes_at_ms_f64_with_fps(keyframes, KeyframeProperty::Zoom, local_time_ms, fps)
    {
        if v.is_finite() {
            out.zoom = v.clamp(0.1, 10.0);
        }
    }
    if let Some(v) = evaluate_keyframes_at_ms_f64_with_fps(
        keyframes,
        KeyframeProperty::Rotation,
        local_time_ms,
        fps,
    ) {
        if v.is_finite() {
            out.rotation_deg = v;
        }
    }
    if let Some(v) = evaluate_keyframes_at_ms_f64_with_fps(
        keyframes,
        KeyframeProperty::Opacity,
        local_time_ms,
        fps,
    ) {
        if v.is_finite() {
            out.opacity = v.clamp(0.0, 1.0);
        }
    }
    if let Some(v) = evaluate_keyframes_at_ms_f64_with_fps(
        keyframes,
        KeyframeProperty::CropX,
        local_time_ms,
        fps,
    ) {
        if v.is_finite() {
            out.crop_x = v.clamp(0.0, 0.99);
        }
    }
    if let Some(v) = evaluate_keyframes_at_ms_f64_with_fps(
        keyframes,
        KeyframeProperty::CropY,
        local_time_ms,
        fps,
    ) {
        if v.is_finite() {
            out.crop_y = v.clamp(0.0, 0.99);
        }
    }
    if let Some(v) = evaluate_keyframes_at_ms_f64_with_fps(
        keyframes,
        KeyframeProperty::CropWidth,
        local_time_ms,
        fps,
    ) {
        if v.is_finite() {
            out.crop_width = v.clamp(0.01, (1.0 - out.crop_x).max(0.01));
        }
    }
    if let Some(v) = evaluate_keyframes_at_ms_f64_with_fps(
        keyframes,
        KeyframeProperty::CropHeight,
        local_time_ms,
        fps,
    ) {
        if v.is_finite() {
            out.crop_height = v.clamp(0.01, (1.0 - out.crop_y).max(0.01));
        }
    }
    out
}

/// クリップの長さとフレームレートから書き出しコマ数を求める。
pub fn smooth_zoom_frame_count(duration_ms: u32, fps: u32) -> u32 {
    ((f64::from(duration_ms) * f64::from(fps.max(1))) / 1_000.0)
        .round()
        .max(1.0) as u32
}

/// 出力キャンバス座標から元素材座標への連続アフィン対応と、クリップ外枠の厳密な浮動小数点範囲。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SmoothZoomMapping {
    pub src_crop_x: u32,
    pub src_crop_y: u32,
    pub src_crop_w: u32,
    pub src_crop_h: u32,
    pub canvas_w: u32,
    pub canvas_h: u32,
    pub scale: f64,
    pub center_x: f64,
    pub center_y: f64,
    pub rotation_deg: f64,
    pub cos_r: f64,
    pub sin_r: f64,
    pub half_w: f64,
    pub half_h: f64,
    pub box_left: f64,
    pub box_top: f64,
    pub box_right: f64,
    pub box_bottom: f64,
    pub dst_x0: u32,
    pub dst_y0: u32,
    pub dst_x1: u32,
    pub dst_y1: u32,
}

impl SmoothZoomMapping {
    /// 元素材サイズ `(src_w, src_h)` と出力キャンバス `(canvas_w, canvas_h)` から連続対応を構築する。
    pub fn compute(
        src_w: u32,
        src_h: u32,
        canvas_w: u32,
        canvas_h: u32,
        fit_mode: ClipFitMode,
        transform: &ClipTransform,
    ) -> Self {
        let has_crop = transform.crop_x > 1e-4
            || transform.crop_y > 1e-4
            || transform.crop_width < 0.999_9
            || transform.crop_height < 0.999_9;
        let is_cover_slot_crop = fit_mode == ClipFitMode::Cover && has_crop;
        let (src_crop_x, src_crop_y, src_crop_w, src_crop_h) = if has_crop && !is_cover_slot_crop {
            let cx =
                ((f64::from(src_w) * transform.crop_x).round() as u32).min(src_w.saturating_sub(1));
            let cy =
                ((f64::from(src_h) * transform.crop_y).round() as u32).min(src_h.saturating_sub(1));
            let cw = ((f64::from(src_w) * transform.crop_width).round().max(1.0) as u32)
                .min(src_w.saturating_sub(cx))
                .max(1);
            let ch = ((f64::from(src_h) * transform.crop_height).round().max(1.0) as u32)
                .min(src_h.saturating_sub(cy))
                .max(1);
            (cx, cy, cw, ch)
        } else {
            (0, 0, src_w.max(1), src_h.max(1))
        };

        let cw = f64::from(canvas_w.max(1));
        let ch = f64::from(canvas_h.max(1));
        let sw = f64::from(src_crop_w.max(1));
        let sh = f64::from(src_crop_h.max(1));
        let zoom = transform.zoom.clamp(0.01, 20.0);
        let rotation_deg = transform.rotation_deg;
        let is_rotated = rotation_deg.abs() > 1e-4;
        let (cos_r, sin_r) = if is_rotated {
            let rad = rotation_deg.to_radians();
            (rad.cos(), rad.sin())
        } else {
            (1.0, 0.0)
        };
        let slot_w_ratio = if is_cover_slot_crop {
            transform.crop_width.clamp(0.01, 1.0)
        } else {
            1.0
        };
        let slot_h_ratio = if is_cover_slot_crop {
            transform.crop_height.clamp(0.01, 1.0)
        } else {
            1.0
        };

        let (scale, half_w, half_h) = if !is_rotated {
            let target_w = cw * zoom * slot_w_ratio;
            let target_h = ch * zoom * slot_h_ratio;
            let scale_x = target_w / sw;
            let scale_y = target_h / sh;
            let scale = match fit_mode {
                ClipFitMode::Cover => scale_x.max(scale_y),
                ClipFitMode::Contain => scale_x.min(scale_y),
            }
            .clamp(1e-4, 64.0);
            let (hw, hh) = match fit_mode {
                ClipFitMode::Cover => (target_w * 0.5, target_h * 0.5),
                ClipFitMode::Contain => (sw * scale * 0.5, sh * scale * 0.5),
            };
            (scale, hw, hh)
        } else {
            let (base_box_w, base_box_h) =
                fit_target_box(fit_mode, canvas_w, canvas_h, zoom, rotation_deg);
            let target_box_w = base_box_w * slot_w_ratio;
            let target_box_h = base_box_h * slot_h_ratio;
            let scale_x = target_box_w / sw;
            let scale_y = target_box_h / sh;
            let scale = match fit_mode {
                ClipFitMode::Cover => scale_x.max(scale_y),
                ClipFitMode::Contain => scale_x.min(scale_y),
            }
            .clamp(1e-4, 64.0);
            let (hw, hh) = match fit_mode {
                ClipFitMode::Cover => (target_box_w * 0.5, target_box_h * 0.5),
                ClipFitMode::Contain => (sw * scale * 0.5, sh * scale * 0.5),
            };
            (scale, hw, hh)
        };

        let center_x = cw * (0.5 + transform.pan_x);
        let center_y = ch * (0.5 + transform.pan_y);

        let (bound_half_w, bound_half_h) = if is_rotated {
            (
                half_w * cos_r.abs() + half_h * sin_r.abs(),
                half_w * sin_r.abs() + half_h * cos_r.abs(),
            )
        } else {
            (half_w, half_h)
        };

        let box_left = center_x - bound_half_w;
        let box_right = center_x + bound_half_w;
        let box_top = center_y - bound_half_h;
        let box_bottom = center_y + bound_half_h;

        let dst_x0 = (box_left.floor() as i64).clamp(0, i64::from(canvas_w)) as u32;
        let dst_x1 = (box_right.ceil() as i64).clamp(i64::from(dst_x0), i64::from(canvas_w)) as u32;
        let dst_y0 = (box_top.floor() as i64).clamp(0, i64::from(canvas_h)) as u32;
        let dst_y1 =
            (box_bottom.ceil() as i64).clamp(i64::from(dst_y0), i64::from(canvas_h)) as u32;

        Self {
            src_crop_x,
            src_crop_y,
            src_crop_w,
            src_crop_h,
            canvas_w,
            canvas_h,
            scale,
            center_x,
            center_y,
            rotation_deg,
            cos_r,
            sin_r,
            half_w,
            half_h,
            box_left,
            box_top,
            box_right,
            box_bottom,
            dst_x0,
            dst_y0,
            dst_x1,
            dst_y1,
        }
    }

    #[inline]
    pub fn is_rotated(&self) -> bool {
        self.rotation_deg.abs() > 1e-4
    }

    /// 出力キャンバスの端座標 `dst_edge_x`（画素 `dx` の中心は `dx + 0.5`）を
    /// クロップ後素材内の連続座標 `[0, src_crop_w]` へ写す。
    #[inline]
    pub fn dst_to_src_x(&self, dst_edge_x: f64) -> f64 {
        f64::from(self.src_crop_w) * 0.5 + (dst_edge_x - self.center_x) / self.scale
    }

    /// 出力キャンバスの端座標 `dst_edge_y`（画素 `dy` の中心は `dy + 0.5`）を
    /// クロップ後素材内の連続座標 `[0, src_crop_h]` へ写す。
    #[inline]
    pub fn dst_to_src_y(&self, dst_edge_y: f64) -> f64 {
        f64::from(self.src_crop_h) * 0.5 + (dst_edge_y - self.center_y) / self.scale
    }

    /// 画素 `dx`（区間 `[dx, dx + 1]`）がクリップ外枠と重なる水平被覆率 `[0.0, 1.0]`。
    #[inline]
    pub fn pixel_coverage_x(&self, dx: u32) -> f64 {
        let p0 = f64::from(dx);
        let p1 = p0 + 1.0;
        (p1.min(self.box_right) - p0.max(self.box_left)).clamp(0.0, 1.0)
    }

    /// 画素 `dy`（区間 `[dy, dy + 1]`）がクリップ外枠と重なる垂直被覆率 `[0.0, 1.0]`。
    #[inline]
    pub fn pixel_coverage_y(&self, dy: u32) -> f64 {
        let p0 = f64::from(dy);
        let p1 = p0 + 1.0;
        (p1.min(self.box_bottom) - p0.max(self.box_top)).clamp(0.0, 1.0)
    }
}

fn count_property_keyframes(keyframes: &[KeyframeSpec], property: KeyframeProperty) -> usize {
    keyframes
        .iter()
        .filter(|kf| kf.property == property)
        .count()
}
