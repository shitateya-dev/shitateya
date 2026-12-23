//! 同じビデオトラック上で隣接するクリップ間のトランジション（クロスディゾルブ等）を
//! プレビュー静止画（`build_frame_spec` / `frame_renderer`）と FFmpeg 書き出し
//! （`render_plan`）の両方で同一の遷移区間・進捗式に揃える純粋な業務計画。

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::{StyledTransitionSpec, TransitionKind, TransitionSpec, TransitionStyle};

/// `AngledWipe` の境界ぼかし幅（正規化比率）。プレビュー描画と FFmpeg `geq` 式で共通利用する。
pub const ANGLED_WIPE_FEATHER: f64 = 0.08;
pub const WHITE_FLASH_HOLD_RATIO: f64 = 0.45;

fn normalize_zero(raw: f64) -> f64 {
    if raw == 0.0 {
        0.0
    } else {
        raw
    }
}

fn sanitize_unit_progress(raw: f64) -> f64 {
    if raw.is_finite() {
        normalize_zero(raw.clamp(0.0, 1.0))
    } else {
        0.0
    }
}

fn sanitize_angle_deg(raw: f64, fallback: f64) -> f64 {
    if raw.is_finite() {
        normalize_zero(raw)
    } else {
        fallback
    }
}

/// スライドイン切り替え（右端から定位置へ滑り込む）の水平座標（px）。
///
/// `canvas_w` は出力キャンバス幅、`base_x` は遷移完了後の通常配置 X 座標（px）、
/// `progress` は遷移進行度 `[0.0, 1.0]`。
/// `progress = 0.0` でキャンバス右端 `canvas_w`、`progress = 1.0` で `base_x` に一致する。
pub fn slide_in_x_px(canvas_w: f64, base_x: f64, progress: f64) -> f64 {
    let w = if canvas_w.is_finite() {
        normalize_zero(canvas_w)
    } else {
        0.0
    };
    let bx = if base_x.is_finite() {
        normalize_zero(base_x)
    } else {
        0.0
    };
    let p = sanitize_unit_progress(progress);
    let diff = w - bx;
    let x = if diff.is_finite() {
        w - diff * p
    } else {
        w * (1.0 - p) + bx * p
    };
    normalize_zero(x)
}

/// FFmpeg `overlay` の `x` 式として [`slide_in_x_px`] と同一の線形スライド式を返す。
///
/// 浮動小数点誤差（例: `159.99999999999994`）が `overlay` の切り捨て＋YUV420 偶数丸めで
/// 2px ズレるのを防ぐため `round(...)` で最近接整数へ丸める。
pub fn ffmpeg_slide_in_x_expr(base_x_expr: &str, start_sec: f64, duration_ms: u32) -> String {
    let trimmed_base_x = base_x_expr.trim();
    let safe_base_x = if trimmed_base_x.is_empty() {
        "0"
    } else {
        trimmed_base_x
    };
    let safe_start = if start_sec.is_finite() && start_sec.abs() >= 0.0005 {
        start_sec
    } else {
        0.0
    };
    let tr_sec = f64::from(duration_ms.max(1)) / 1_000.0;
    format!(
        "if(lt(t-{safe_start:.3},{tr_sec:.3}),round(W-(W-({safe_base_x}))*(t-{safe_start:.3})/{tr_sec:.3}),{safe_base_x})"
    )
}

/// 単色ディップ（`DipToBlack` / `DipBlack` / `WhiteFlash`）の 1 チャンネル線形補間。
///
/// `progress = 0.0` で基準色 `dip`、`progress = 1.0` で元画素 `src` に一致する。
pub fn dip_to_color_channel(dip: u8, src: u8, progress: f64) -> u8 {
    let p = sanitize_unit_progress(progress);
    (f64::from(dip) * (1.0 - p) + f64::from(src) * p)
        .round()
        .clamp(0.0, 255.0) as u8
}

/// 角度付きワイプ（`AngledWipe`）の指定画素 `(x, y)` におけるフェザー付き透過係数 `[0.0, 1.0]`。
pub fn angled_wipe_mask_alpha(
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    angle_deg: f64,
    progress: f64,
) -> f64 {
    let p = sanitize_unit_progress(progress);
    if p >= 1.0 {
        return 1.0;
    }
    if !x.is_finite() || !y.is_finite() {
        return 0.0;
    }
    let w = if width.is_finite() {
        width.max(1.0)
    } else {
        1.0
    };
    let h = if height.is_finite() {
        height.max(1.0)
    } else {
        1.0
    };
    let rad = sanitize_angle_deg(angle_deg, 45.0).to_radians();
    let cos_a = rad.cos();
    let sin_a = rad.sin();
    let span = (cos_a.abs() + sin_a.abs()).max(0.001);
    let proj = ((x / w - 0.5) * cos_a + (y / h - 0.5) * sin_a) / span + 0.5;
    if !proj.is_finite() {
        return if proj == f64::NEG_INFINITY { 1.0 } else { 0.0 };
    }
    let edge = p * (1.0 + ANGLED_WIPE_FEATHER);
    if proj <= edge - ANGLED_WIPE_FEATHER {
        return 1.0;
    }
    if proj >= edge {
        return 0.0;
    }
    sanitize_unit_progress((edge - proj) / ANGLED_WIPE_FEATHER)
}

/// FFmpeg `alphaextract,geq` 用の角度付きワイプ透過式を返す（[`angled_wipe_mask_alpha`] と同一式）。
pub fn ffmpeg_angled_wipe_alpha_expr(tr_sec: f64, angle_deg: f64) -> String {
    let safe_tr_sec = if tr_sec.is_finite() {
        tr_sec.max(0.001)
    } else {
        0.04
    };
    let rad = sanitize_angle_deg(angle_deg, 45.0).to_radians();
    let cos_a = rad.cos();
    let sin_a = rad.sin();
    let span = (cos_a.abs() + sin_a.abs()).max(0.001);
    format!(
        "if(gte(T,{safe_tr_sec:.3}),lum(X,Y),lum(X,Y)*min(1,max(0,(T/{safe_tr_sec:.3}*(1+{ANGLED_WIPE_FEATHER:.3})-(((X/W-0.5)*({cos_a:.5})+(Y/H-0.5)*({sin_a:.5}))/{span:.5}+0.5))/{ANGLED_WIPE_FEATHER:.3})))"
    )
}

fn normalize_dip_hex(raw: Option<&str>, fallback: &str) -> String {
    let trimmed = raw.unwrap_or(fallback).trim();
    let hex = trimmed.strip_prefix('#').unwrap_or(trimmed);
    if hex.len() == 6 && hex.chars().all(|c| c.is_ascii_hexdigit()) {
        format!("#{hex}")
    } else {
        fallback.to_string()
    }
}

/// Converts a `#RRGGBB` tint color into normalized FFmpeg `colorbalance` RGB offsets.
pub fn hex_to_colorbalance_deltas(raw_hex: &str, strength: f64) -> (f64, f64, f64) {
    if !strength.is_finite() {
        return (0.0, 0.0, 0.0);
    }
    let norm = normalize_dip_hex(Some(raw_hex), "#ffb347");
    let hex = norm.trim_start_matches('#');
    let r = f64::from(u8::from_str_radix(&hex[0..2], 16).unwrap_or(255)) / 255.0;
    let g = f64::from(u8::from_str_radix(&hex[2..4], 16).unwrap_or(179)) / 255.0;
    let b = f64::from(u8::from_str_radix(&hex[4..6], 16).unwrap_or(71)) / 255.0;
    let rs = normalize_zero(((r - 0.5) * 2.0 * strength).clamp(-0.9, 0.9));
    let gs = normalize_zero(((g - 0.5) * 2.0 * strength).clamp(-0.9, 0.9));
    let bs = normalize_zero(((b - 0.5) * 2.0 * strength).clamp(-0.9, 0.9));
    (rs, gs, bs)
}

/// FFmpeg とプレビューで共有するスタイル遷移の有効時間（秒）。
pub fn styled_transition_duration_sec(duration_ms: u32) -> f64 {
    (f64::from(duration_ms) / 1_000.0).max(0.04)
}

/// FFmpeg とプレビューで共有するスタイル遷移の入りフェード時間（秒）。
pub fn styled_transition_fade_duration_sec(tr_sec: f64) -> f64 {
    if !tr_sec.is_finite() {
        return 0.04;
    }
    (tr_sec * 0.45).max(0.04)
}

/// `WhipZoomIn` / `WhipZoomOut` / `Spin` のブラー強度（`gblur` の `sigma`）。
pub fn styled_motion_blur_sigma(intensity: f64) -> f64 {
    (2.0 + 10.0 * sanitize_unit_progress(intensity)).clamp(1.0, 20.0)
}

/// `WhipZoomIn` / `WhipZoomOut` の最大ズーム増分。
pub fn whip_zoom_amount(intensity: f64) -> f64 {
    (0.35 + 1.05 * sanitize_unit_progress(intensity)).clamp(0.2, 2.5)
}

/// `WhipZoomIn` の指定局所時刻における倍率（FFmpeg `zoompan` 式と同一）。
pub fn whip_zoom_in_factor(local_time_ms: u32, duration_ms: u32, fps: u32, intensity: f64) -> f64 {
    let tr_sec = styled_transition_duration_sec(duration_ms);
    let fps_f = f64::from(fps.max(1));
    let tr_frames = (tr_sec * fps_f).round().max(2.0) as u64;
    let half_frames = (tr_frames / 2).max(1);
    let on = ((f64::from(local_time_ms) / 1_000.0) * fps_f)
        .round()
        .max(0.0) as u64;
    let amt = whip_zoom_amount(intensity);
    if on < half_frames {
        let u = on as f64 / half_frames as f64;
        1.0 + amt * u * u
    } else if on < tr_frames {
        let u = 1.0 - (on - half_frames) as f64 / half_frames as f64;
        1.0 + amt * u * u
    } else {
        1.0
    }
}

/// `WhipZoomOut` の指定局所時刻における倍率（FFmpeg `zoompan` 式と同一）。
pub fn whip_zoom_out_factor(local_time_ms: u32, duration_ms: u32, fps: u32, intensity: f64) -> f64 {
    let tr_sec = styled_transition_duration_sec(duration_ms);
    let fps_f = f64::from(fps.max(1));
    let tr_frames = (tr_sec * fps_f).round().max(2.0) as u64;
    let on = ((f64::from(local_time_ms) / 1_000.0) * fps_f)
        .round()
        .max(0.0) as u64;
    let amt = whip_zoom_amount(intensity);
    if on < tr_frames {
        let u = 1.0 - on as f64 / tr_frames as f64;
        1.0 + amt * u * u
    } else {
        1.0
    }
}

/// `Spin` の指定局所時刻における回転角（ラジアン、FFmpeg `rotate` 式と同一）。
pub fn spin_angle_rad_at(local_time_ms: u32, duration_ms: u32, angle_deg: f64) -> f64 {
    let tr_sec = styled_transition_duration_sec(duration_ms);
    let t_sec = f64::from(local_time_ms) / 1_000.0;
    if t_sec < tr_sec {
        let u = 1.0 - t_sec / tr_sec;
        sanitize_angle_deg(angle_deg, 0.0).to_radians() * u * u
    } else {
        0.0
    }
}

/// `GlitchRgb` の水平・垂直チャンネルシフト量（px、FFmpeg `rgbashift` と同一）。
pub fn glitch_rgb_shifts(intensity: f64) -> (i32, i32) {
    let shift = ((4.0 + 14.0 * sanitize_unit_progress(intensity)).round() as i32).clamp(2, 48);
    let vshift = (shift / 3).max(1);
    (shift, vshift)
}

/// `FilmBurn` のフィルム粒子強度（FFmpeg `noise=alls=...` とプレビュー決定的粒子の共通基準）。
pub fn film_burn_grain_strength(intensity: f64) -> u32 {
    ((2.0 + 4.0 * sanitize_unit_progress(intensity)).round() as u32).clamp(2, 6)
}

/// プレビュー 1 フレーム合成時のトランジション方式。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PreviewTransitionMode {
    #[default]
    CrossDissolve,
    DipToColor,
    SlideInFromRight,
    AngledWipe,
    WhipZoomIn,
    WhipZoomOut,
    Spin,
    LightLeak,
    GlitchRgb,
    FilmBurn,
}

/// 指定時刻で評価済みのスタイル切替演出パラメータ（プレビュー描画と FFmpeg の同一曲線）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum StyledPreviewTransitionEffect {
    WhipZoom {
        zoom: f64,
        blur_sigma: f64,
        fade_alpha: f64,
    },
    Spin {
        rotation_rad: f64,
        blur_sigma: f64,
        fade_alpha: f64,
    },
    LightLeak {
        brightness: f64,
        saturation: f64,
        colorbalance_rs: f64,
        colorbalance_gs: f64,
        colorbalance_bs: f64,
        colorbalance_rh: f64,
        bloom_blur_sigma: f64,
        fade_alpha: f64,
    },
    GlitchRgb {
        shift_x: i32,
        shift_y: i32,
        fade_alpha: f64,
    },
    FilmBurn {
        brightness: f64,
        contrast: f64,
        saturation: f64,
        colorbalance_rs: f64,
        colorbalance_gs: f64,
        colorbalance_bs: f64,
        colorbalance_rh: f64,
        #[serde(default)]
        grain_strength: u32,
        vignette_angle: f64,
        fade_alpha: f64,
    },
}

impl StyledPreviewTransitionEffect {
    pub fn fade_alpha(&self) -> f64 {
        match *self {
            Self::WhipZoom { fade_alpha, .. }
            | Self::Spin { fade_alpha, .. }
            | Self::LightLeak { fade_alpha, .. }
            | Self::GlitchRgb { fade_alpha, .. }
            | Self::FilmBurn { fade_alpha, .. } => sanitize_unit_progress(fade_alpha),
        }
    }
}

/// クリップの入りトランジションを、プレビューと FFmpeg の双方で解釈できる形へ正規化したもの。
#[derive(Debug, Clone, PartialEq)]
pub enum IncomingTransition {
    CrossDissolve {
        duration_ms: u32,
    },
    BlurDissolve {
        duration_ms: u32,
        blur_sigma: f64,
    },
    DipToColor {
        duration_ms: u32,
        color_hex: String,
        hold_ratio: f64,
    },
    SlideInFromRight {
        duration_ms: u32,
    },
    AngledWipe {
        duration_ms: u32,
        angle_deg: f64,
    },
    WhipZoomIn {
        duration_ms: u32,
        intensity: f64,
    },
    WhipZoomOut {
        duration_ms: u32,
        intensity: f64,
    },
    Spin {
        duration_ms: u32,
        intensity: f64,
        angle_deg: f64,
    },
    LightLeak {
        duration_ms: u32,
        intensity: f64,
        color_hex: String,
    },
    GlitchRgb {
        duration_ms: u32,
        intensity: f64,
    },
    FilmBurn {
        duration_ms: u32,
        intensity: f64,
        color_hex: String,
    },
}

impl IncomingTransition {
    pub fn duration_ms(&self) -> u32 {
        match self {
            Self::CrossDissolve { duration_ms }
            | Self::BlurDissolve { duration_ms, .. }
            | Self::DipToColor { duration_ms, .. }
            | Self::SlideInFromRight { duration_ms }
            | Self::AngledWipe { duration_ms, .. }
            | Self::WhipZoomIn { duration_ms, .. }
            | Self::WhipZoomOut { duration_ms, .. }
            | Self::Spin { duration_ms, .. }
            | Self::LightLeak { duration_ms, .. }
            | Self::GlitchRgb { duration_ms, .. }
            | Self::FilmBurn { duration_ms, .. } => *duration_ms,
        }
    }

    /// 同じトラックの直前クリップの上へ重ねて切り替える遷移（暗転を挟まない）なら `true`。
    pub fn blends_over_previous_clip(&self) -> bool {
        matches!(
            self,
            Self::CrossDissolve { .. }
                | Self::BlurDissolve { .. }
                | Self::SlideInFromRight { .. }
                | Self::AngledWipe { .. }
                | Self::WhipZoomIn { .. }
                | Self::WhipZoomOut { .. }
                | Self::Spin { .. }
                | Self::LightLeak { .. }
                | Self::GlitchRgb { .. }
                | Self::FilmBurn { .. }
        )
    }

    /// 最下段トラック（`track_order == 0`）でサイズ違い素材（`Contain` 等）の余白まで
    /// 滑らかに溶け合わせるため、黒背景キャンバスへ載せてからアルファ遷移すべきなら `true`。
    pub fn uses_full_canvas_dissolve_backdrop(&self) -> bool {
        matches!(self, Self::CrossDissolve { .. } | Self::BlurDissolve { .. })
    }

    /// クリップ内の局所時刻 `local_time_ms` における進行度 `[0.0, 1.0]`。
    /// 遷移区間の外（`local_time_ms >= duration_ms`）では `None`。
    pub fn progress_at(&self, local_time_ms: u32) -> Option<f64> {
        let dur = self.duration_ms();
        if dur == 0 || local_time_ms >= dur {
            return None;
        }
        Some((f64::from(local_time_ms) / f64::from(dur)).clamp(0.0, 1.0))
    }

    /// プレビュー 1 フレーム描画用の遷移合成指示へ変換する（既定 30fps 換算）。
    pub fn to_preview_transition(
        &self,
        progress: f64,
        blend_with_previous: bool,
    ) -> ActiveLayerTransition {
        let safe_progress = sanitize_unit_progress(progress);
        let local_time_ms = (safe_progress * f64::from(self.duration_ms())).round() as u32;
        self.to_preview_transition_at(safe_progress, local_time_ms, 30, blend_with_previous)
    }

    /// クリップ局所時刻 `local_time_ms` とシーケンス `fps` を用いて、
    /// FFmpeg 書き出し側と一致する遷移合成指示へ変換する。
    pub fn to_preview_transition_at(
        &self,
        progress: f64,
        local_time_ms: u32,
        fps: u32,
        blend_with_previous: bool,
    ) -> ActiveLayerTransition {
        let clamped_progress = sanitize_unit_progress(progress);
        match self {
            Self::CrossDissolve { .. } => ActiveLayerTransition {
                blend_with_previous,
                mode: PreviewTransitionMode::CrossDissolve,
                progress: clamped_progress,
                dip_color_hex: None,
                blur_sigma: 0.0,
                wipe_angle_deg: 0.0,
                styled_effect: None,
            },
            Self::BlurDissolve { blur_sigma, .. } => ActiveLayerTransition {
                blend_with_previous,
                mode: PreviewTransitionMode::CrossDissolve,
                progress: clamped_progress,
                dip_color_hex: None,
                blur_sigma: if blur_sigma.is_finite() {
                    blur_sigma.max(0.0)
                } else {
                    0.0
                },
                wipe_angle_deg: 0.0,
                styled_effect: None,
            },
            Self::DipToColor {
                color_hex,
                hold_ratio,
                ..
            } => {
                let safe_hold = if hold_ratio.is_finite() {
                    *hold_ratio
                } else {
                    0.0
                };
                let effective_progress = if safe_hold <= 0.0 {
                    clamped_progress
                } else if safe_hold >= 1.0 {
                    if clamped_progress >= 1.0 {
                        1.0
                    } else {
                        0.0
                    }
                } else {
                    sanitize_unit_progress((clamped_progress - safe_hold) / (1.0 - safe_hold))
                };
                ActiveLayerTransition {
                    blend_with_previous: false,
                    mode: PreviewTransitionMode::DipToColor,
                    progress: effective_progress,
                    dip_color_hex: Some(color_hex.clone()),
                    blur_sigma: 0.0,
                    wipe_angle_deg: 0.0,
                    styled_effect: None,
                }
            }
            Self::SlideInFromRight { .. } => ActiveLayerTransition {
                blend_with_previous,
                mode: PreviewTransitionMode::SlideInFromRight,
                progress: clamped_progress,
                dip_color_hex: None,
                blur_sigma: 0.0,
                wipe_angle_deg: 0.0,
                styled_effect: None,
            },
            Self::AngledWipe { angle_deg, .. } => ActiveLayerTransition {
                blend_with_previous,
                mode: PreviewTransitionMode::AngledWipe,
                progress: clamped_progress,
                dip_color_hex: None,
                blur_sigma: 0.0,
                wipe_angle_deg: sanitize_angle_deg(*angle_deg, 45.0),
                styled_effect: None,
            },
            Self::WhipZoomIn {
                duration_ms,
                intensity,
            } => {
                let tr_sec = styled_transition_duration_sec(*duration_ms);
                let fade_d = styled_transition_fade_duration_sec(tr_sec);
                let t_sec = f64::from(local_time_ms) / 1_000.0;
                let fade_alpha = (t_sec / fade_d).clamp(0.0, 1.0);
                let zoom = whip_zoom_in_factor(local_time_ms, *duration_ms, fps, *intensity);
                let blur_sigma = styled_motion_blur_sigma(*intensity);
                ActiveLayerTransition {
                    blend_with_previous,
                    mode: PreviewTransitionMode::WhipZoomIn,
                    progress: clamped_progress,
                    dip_color_hex: None,
                    blur_sigma: 0.0,
                    wipe_angle_deg: 0.0,
                    styled_effect: Some(StyledPreviewTransitionEffect::WhipZoom {
                        zoom,
                        blur_sigma,
                        fade_alpha,
                    }),
                }
            }
            Self::WhipZoomOut {
                duration_ms,
                intensity,
            } => {
                let tr_sec = styled_transition_duration_sec(*duration_ms);
                let fade_d = styled_transition_fade_duration_sec(tr_sec);
                let t_sec = f64::from(local_time_ms) / 1_000.0;
                let fade_alpha = (t_sec / fade_d).clamp(0.0, 1.0);
                let zoom = whip_zoom_out_factor(local_time_ms, *duration_ms, fps, *intensity);
                let blur_sigma = styled_motion_blur_sigma(*intensity);
                ActiveLayerTransition {
                    blend_with_previous,
                    mode: PreviewTransitionMode::WhipZoomOut,
                    progress: clamped_progress,
                    dip_color_hex: None,
                    blur_sigma: 0.0,
                    wipe_angle_deg: 0.0,
                    styled_effect: Some(StyledPreviewTransitionEffect::WhipZoom {
                        zoom,
                        blur_sigma,
                        fade_alpha,
                    }),
                }
            }
            Self::Spin {
                duration_ms,
                intensity,
                angle_deg,
            } => {
                let tr_sec = styled_transition_duration_sec(*duration_ms);
                let fade_d = styled_transition_fade_duration_sec(tr_sec);
                let t_sec = f64::from(local_time_ms) / 1_000.0;
                let fade_alpha = (t_sec / fade_d).clamp(0.0, 1.0);
                let rotation_rad = spin_angle_rad_at(local_time_ms, *duration_ms, *angle_deg);
                let blur_sigma = styled_motion_blur_sigma(*intensity);
                ActiveLayerTransition {
                    blend_with_previous,
                    mode: PreviewTransitionMode::Spin,
                    progress: clamped_progress,
                    dip_color_hex: None,
                    blur_sigma: 0.0,
                    wipe_angle_deg: 0.0,
                    styled_effect: Some(StyledPreviewTransitionEffect::Spin {
                        rotation_rad,
                        blur_sigma,
                        fade_alpha,
                    }),
                }
            }
            Self::LightLeak {
                duration_ms,
                intensity,
                color_hex,
            } => {
                let tr_sec = styled_transition_duration_sec(*duration_ms);
                let fade_d = styled_transition_fade_duration_sec(tr_sec);
                let t_sec = f64::from(local_time_ms) / 1_000.0;
                let fade_alpha = (t_sec / fade_d).clamp(0.0, 1.0);
                let clamped_i = sanitize_unit_progress(*intensity);
                let (rs, gs, bs) =
                    hex_to_colorbalance_deltas(color_hex, (0.45 * clamped_i).clamp(0.1, 0.7));
                let brightness = (0.22 * clamped_i).clamp(0.05, 0.45);
                let saturation = (1.0 + 0.30 * clamped_i).clamp(1.0, 2.0);
                let bloom = (2.0 + 6.0 * clamped_i).clamp(1.0, 12.0);
                let peak = (tr_sec * 0.65).max(0.04);
                let bloom_blur_sigma = if t_sec < peak { bloom } else { 0.0 };
                ActiveLayerTransition {
                    blend_with_previous,
                    mode: PreviewTransitionMode::LightLeak,
                    progress: clamped_progress,
                    dip_color_hex: None,
                    blur_sigma: 0.0,
                    wipe_angle_deg: 0.0,
                    styled_effect: Some(StyledPreviewTransitionEffect::LightLeak {
                        brightness,
                        saturation,
                        colorbalance_rs: rs,
                        colorbalance_gs: gs,
                        colorbalance_bs: bs,
                        colorbalance_rh: rs,
                        bloom_blur_sigma,
                        fade_alpha,
                    }),
                }
            }
            Self::GlitchRgb {
                duration_ms,
                intensity,
            } => {
                let tr_sec = styled_transition_duration_sec(*duration_ms);
                let fade_d = styled_transition_fade_duration_sec(tr_sec);
                let t_sec = f64::from(local_time_ms) / 1_000.0;
                let fade_alpha = (t_sec / fade_d).clamp(0.0, 1.0);
                let (shift_x, shift_y) = glitch_rgb_shifts(*intensity);
                ActiveLayerTransition {
                    blend_with_previous,
                    mode: PreviewTransitionMode::GlitchRgb,
                    progress: clamped_progress,
                    dip_color_hex: None,
                    blur_sigma: 0.0,
                    wipe_angle_deg: 0.0,
                    styled_effect: Some(StyledPreviewTransitionEffect::GlitchRgb {
                        shift_x,
                        shift_y,
                        fade_alpha,
                    }),
                }
            }
            Self::FilmBurn {
                duration_ms,
                intensity,
                color_hex,
            } => {
                let tr_sec = styled_transition_duration_sec(*duration_ms);
                let fade_d = styled_transition_fade_duration_sec(tr_sec);
                let t_sec = f64::from(local_time_ms) / 1_000.0;
                let fade_alpha = (t_sec / fade_d).clamp(0.0, 1.0);
                let clamped_i = sanitize_unit_progress(*intensity);
                let (rs, gs, bs) =
                    hex_to_colorbalance_deltas(color_hex, (0.55 * clamped_i).clamp(0.15, 0.8));
                let brightness = (0.28 * clamped_i).clamp(0.06, 0.55);
                let contrast = (1.0 + 0.25 * clamped_i).clamp(1.0, 1.8);
                let saturation = (1.0 + 0.35 * clamped_i).clamp(1.0, 2.0);
                let grain_strength = film_burn_grain_strength(clamped_i);
                let vignette_angle = (0.5 + 0.7 * clamped_i).clamp(0.3, 1.4);
                ActiveLayerTransition {
                    blend_with_previous,
                    mode: PreviewTransitionMode::FilmBurn,
                    progress: clamped_progress,
                    dip_color_hex: None,
                    blur_sigma: 0.0,
                    wipe_angle_deg: 0.0,
                    styled_effect: Some(StyledPreviewTransitionEffect::FilmBurn {
                        brightness,
                        contrast,
                        saturation,
                        colorbalance_rs: rs,
                        colorbalance_gs: gs,
                        colorbalance_bs: bs,
                        colorbalance_rh: rs,
                        grain_strength,
                        vignette_angle,
                        fade_alpha,
                    }),
                }
            }
        }
    }
}

/// プレビュー 1 フレーム内のレイヤーに適用するトランジション合成指示。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ActiveLayerTransition {
    /// 直前の `ActiveFrameLayer`（同トラックの前クリップ）とペアで遷移合成する場合は `true`。
    pub blend_with_previous: bool,
    /// 遷移の合成方式（クロスディゾルブ／単色ディップ／右からのスライド／角度付きワイプ／スタイル演出）。
    #[serde(default)]
    pub mode: PreviewTransitionMode,
    /// 遷移の進行度 `[0.0, 1.0]`（0.0 = 開始、1.0 = 完了）。
    pub progress: f64,
    /// 単色フェード（`DipToBlack` / `DipBlack` / `WhiteFlash`）の基準色 `#RRGGBB`。
    #[serde(default)]
    pub dip_color_hex: Option<String>,
    /// `BlurDissolve` 用の追加ガウスぼかし強度（0.0 なら追加なし）。
    #[serde(default)]
    pub blur_sigma: f64,
    /// `AngledWipe` 用のワイプ角度（度）。
    #[serde(default)]
    pub wipe_angle_deg: f64,
    /// 急拡大・急縮小・回転・光漏れ・色ずれ・フィルム焼けの評価済み演出パラメータ。
    #[serde(default)]
    pub styled_effect: Option<StyledPreviewTransitionEffect>,
}

/// 同じビデオトラック上で隣接（または重なり）する 2 クリップ間の遷移区間。
#[derive(Debug, Clone, PartialEq)]
pub struct SameTrackTransitionPair {
    pub track_id: String,
    pub outgoing_clip_id: String,
    pub incoming_clip_id: String,
    pub window_start_ms: u32,
    pub window_end_ms: u32,
    /// 遷移区間の終端まで前クリップの最終コマを保持すべき延長時間（ミリ秒）。
    /// 前クリップが既に `window_end_ms` まで続いている場合は `0`。
    pub outgoing_hold_ms: u32,
    pub kind: IncomingTransition,
}

impl SameTrackTransitionPair {
    /// タイムライン時刻 `time_ms` がこの遷移区間内なら進行度 `[0.0, 1.0]` を返す。
    pub fn progress_at(&self, time_ms: u32) -> Option<f64> {
        if time_ms < self.window_start_ms || time_ms >= self.window_end_ms {
            return None;
        }
        let span = self.window_end_ms.saturating_sub(self.window_start_ms);
        if span == 0 {
            return None;
        }
        let elapsed = time_ms.saturating_sub(self.window_start_ms);
        Some((f64::from(elapsed) / f64::from(span)).clamp(0.0, 1.0))
    }
}

/// 同トラック遷移計画へ渡すクリップ 1 件分の最小情報。
#[derive(Debug, Clone, Copy)]
pub struct TrackClipTransitionInput<'a> {
    pub track_id: &'a str,
    pub clip_id: &'a str,
    pub start_ms: u32,
    pub duration_ms: u32,
    pub transition_in: Option<&'a TransitionSpec>,
    pub styled_transition_in: Option<&'a StyledTransitionSpec>,
}

impl TrackClipTransitionInput<'_> {
    fn end_ms(&self) -> u32 {
        self.start_ms.saturating_add(self.duration_ms)
    }
}

/// クリップに設定された `styled_transition_in`（優先）または `transition_in` を正規化する。
pub fn resolve_incoming_transition(
    clip_duration_ms: u32,
    transition_in: Option<&TransitionSpec>,
    styled_transition_in: Option<&StyledTransitionSpec>,
) -> Option<IncomingTransition> {
    if clip_duration_ms == 0 {
        return None;
    }

    if let Some(styled) = styled_transition_in {
        let dur_ms = styled.duration_ms.min(clip_duration_ms);
        if dur_ms == 0 {
            return None;
        }
        let safe_intensity = sanitize_unit_progress(styled.intensity);
        return Some(match styled.style {
            TransitionStyle::CrossDissolve => IncomingTransition::CrossDissolve {
                duration_ms: dur_ms,
            },
            TransitionStyle::BlurDissolve => {
                let blur_sigma = (3.0 + 18.0 * safe_intensity).clamp(1.0, 35.0);
                IncomingTransition::BlurDissolve {
                    duration_ms: dur_ms,
                    blur_sigma,
                }
            }
            TransitionStyle::DipBlack => IncomingTransition::DipToColor {
                duration_ms: dur_ms,
                color_hex: normalize_dip_hex(styled.color_hex.as_deref(), "#000000"),
                hold_ratio: 0.0,
            },
            TransitionStyle::WhiteFlash => IncomingTransition::DipToColor {
                duration_ms: dur_ms,
                color_hex: normalize_dip_hex(styled.color_hex.as_deref(), "#ffffff"),
                hold_ratio: WHITE_FLASH_HOLD_RATIO,
            },
            TransitionStyle::AngledWipe => IncomingTransition::AngledWipe {
                duration_ms: dur_ms,
                angle_deg: styled.angle_deg.filter(|a| a.is_finite()).unwrap_or(45.0),
            },
            TransitionStyle::WhipZoomIn => IncomingTransition::WhipZoomIn {
                duration_ms: dur_ms,
                intensity: safe_intensity,
            },
            TransitionStyle::WhipZoomOut => IncomingTransition::WhipZoomOut {
                duration_ms: dur_ms,
                intensity: safe_intensity,
            },
            TransitionStyle::Spin => IncomingTransition::Spin {
                duration_ms: dur_ms,
                intensity: safe_intensity,
                angle_deg: styled.angle_deg.filter(|a| a.is_finite()).unwrap_or(180.0),
            },
            TransitionStyle::LightLeak => IncomingTransition::LightLeak {
                duration_ms: dur_ms,
                intensity: safe_intensity,
                color_hex: normalize_dip_hex(styled.color_hex.as_deref(), "#ffb347"),
            },
            TransitionStyle::GlitchRgb => IncomingTransition::GlitchRgb {
                duration_ms: dur_ms,
                intensity: safe_intensity,
            },
            TransitionStyle::FilmBurn => IncomingTransition::FilmBurn {
                duration_ms: dur_ms,
                intensity: safe_intensity,
                color_hex: normalize_dip_hex(styled.color_hex.as_deref(), "#ff5e1a"),
            },
        });
    }

    let tr = transition_in?;
    let dur_ms = tr.duration_ms.min(clip_duration_ms);
    if dur_ms == 0 {
        return None;
    }
    Some(match tr.kind {
        TransitionKind::CrossDissolve | TransitionKind::Fade => IncomingTransition::CrossDissolve {
            duration_ms: dur_ms,
        },
        TransitionKind::DipToBlack => IncomingTransition::DipToColor {
            duration_ms: dur_ms,
            color_hex: "#000000".to_string(),
            hold_ratio: 0.0,
        },
        TransitionKind::Slide => IncomingTransition::SlideInFromRight {
            duration_ms: dur_ms,
        },
    })
}

/// ビデオクリップ群から、同じトラック上で隣接（または重なり）しつつ
/// 前クリップの上へ溶け合うトランジションのペアをすべて抽出する。
///
/// - クリップ間に隙間（`outgoing.end_ms() < incoming.start_ms`）がある場合は
///   黒画面からのフェードインとなるためペアにしない。
/// - `DipToBlack` / `DipBlack` / `WhiteFlash` のように意図的な単色ディップもペアにしない。
pub fn plan_same_track_transitions(
    clips: &[TrackClipTransitionInput<'_>],
) -> Vec<SameTrackTransitionPair> {
    let mut by_track: BTreeMap<&str, Vec<TrackClipTransitionInput<'_>>> = BTreeMap::new();
    for clip in clips {
        if clip.track_id.trim().is_empty() || clip.clip_id.trim().is_empty() {
            continue;
        }
        by_track.entry(clip.track_id).or_default().push(*clip);
    }

    let mut pairs = Vec::new();
    for (track_id, mut track_clips) in by_track {
        track_clips.sort_by_key(|c| (c.start_ms, c.clip_id));

        for idx in 1..track_clips.len() {
            let incoming = track_clips[idx];
            let Some(kind) = resolve_incoming_transition(
                incoming.duration_ms,
                incoming.transition_in,
                incoming.styled_transition_in,
            ) else {
                continue;
            };
            if !kind.blends_over_previous_clip() {
                continue;
            }

            let Some(outgoing) = track_clips[..idx].iter().rev().find(|prev| {
                prev.clip_id.trim() != incoming.clip_id.trim()
                    && prev.start_ms < incoming.start_ms
                    && prev.end_ms() >= incoming.start_ms
            }) else {
                continue;
            };

            let window_start_ms = incoming.start_ms;
            let window_end_ms = incoming.start_ms.saturating_add(kind.duration_ms());
            if window_end_ms <= window_start_ms {
                continue;
            }

            let outgoing_hold_ms = window_end_ms.saturating_sub(outgoing.end_ms());
            pairs.push(SameTrackTransitionPair {
                track_id: track_id.to_string(),
                outgoing_clip_id: outgoing.clip_id.to_string(),
                incoming_clip_id: incoming.clip_id.to_string(),
                window_start_ms,
                window_end_ms,
                outgoing_hold_ms,
                kind,
            });
        }
    }

    pairs
}
