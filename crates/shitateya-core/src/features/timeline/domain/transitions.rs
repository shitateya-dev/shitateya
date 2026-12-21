//! 同じビデオトラック上で隣接するクリップ間のトランジション（クロスディゾルブ等）を
//! プレビュー静止画（`build_frame_spec` / `frame_renderer`）と FFmpeg 書き出し
//! （`render_plan`）の両方で同一の遷移区間・進捗式に揃える純粋な業務計画。

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::{StyledTransitionSpec, TransitionKind, TransitionSpec, TransitionStyle};

/// `AngledWipe` の境界ぼかし幅（正規化比率）。プレビュー描画と FFmpeg `geq` 式で共通利用する。
pub const ANGLED_WIPE_FEATHER: f64 = 0.08;
pub const WHITE_FLASH_HOLD_RATIO: f64 = 0.45;

/// スライドイン切り替え（右端から定位置へ滑り込む）の水平座標（px）。
///
/// `canvas_w` は出力キャンバス幅、`base_x` は遷移完了後の通常配置 X 座標（px）、
/// `progress` は遷移進行度 `[0.0, 1.0]`。
/// `progress = 0.0` でキャンバス右端 `canvas_w`、`progress = 1.0` で `base_x` に一致する。
pub fn slide_in_x_px(canvas_w: f64, base_x: f64, progress: f64) -> f64 {
    let p = progress.clamp(0.0, 1.0);
    canvas_w - (canvas_w - base_x) * p
}

/// FFmpeg `overlay` の `x` 式として [`slide_in_x_px`] と同一の線形スライド式を返す。
///
/// 浮動小数点誤差（例: `159.99999999999994`）が `overlay` の切り捨て＋YUV420 偶数丸めで
/// 2px ズレるのを防ぐため `round(...)` で最近接整数へ丸める。
pub fn ffmpeg_slide_in_x_expr(base_x_expr: &str, start_sec: f64, duration_ms: u32) -> String {
    let tr_sec = f64::from(duration_ms.max(1)) / 1_000.0;
    format!(
        "if(lt(t-{start_sec:.3},{tr_sec:.3}),round(W-(W-({base_x_expr}))*(t-{start_sec:.3})/{tr_sec:.3}),{base_x_expr})"
    )
}

/// 単色ディップ（`DipToBlack` / `DipBlack` / `WhiteFlash`）の 1 チャンネル線形補間。
///
/// `progress = 0.0` で基準色 `dip`、`progress = 1.0` で元画素 `src` に一致する。
pub fn dip_to_color_channel(dip: u8, src: u8, progress: f64) -> u8 {
    let p = progress.clamp(0.0, 1.0);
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
    let p = progress.clamp(0.0, 1.0);
    if p >= 1.0 {
        return 1.0;
    }
    let rad = angle_deg.to_radians();
    let cos_a = rad.cos();
    let sin_a = rad.sin();
    let span = (cos_a.abs() + sin_a.abs()).max(0.001);
    let proj =
        ((x / width.max(1.0) - 0.5) * cos_a + (y / height.max(1.0) - 0.5) * sin_a) / span + 0.5;
    ((p * (1.0 + ANGLED_WIPE_FEATHER) - proj) / ANGLED_WIPE_FEATHER).clamp(0.0, 1.0)
}

/// FFmpeg `alphaextract,geq` 用の角度付きワイプ透過式を返す（[`angled_wipe_mask_alpha`] と同一式）。
pub fn ffmpeg_angled_wipe_alpha_expr(tr_sec: f64, angle_deg: f64) -> String {
    let rad = angle_deg.to_radians();
    let cos_a = rad.cos();
    let sin_a = rad.sin();
    let span = (cos_a.abs() + sin_a.abs()).max(0.001);
    format!(
        "if(gte(T,{tr_sec:.3}),lum(X,Y),lum(X,Y)*min(1,max(0,(T/{tr_sec:.3}*(1+{ANGLED_WIPE_FEATHER:.3})-(((X/W-0.5)*({cos_a:.5})+(Y/H-0.5)*({sin_a:.5}))/{span:.5}+0.5))/{ANGLED_WIPE_FEATHER:.3})))"
    )
}

fn normalize_dip_hex(raw: Option<&str>, fallback: &str) -> String {
    let trimmed = raw.unwrap_or(fallback).trim().trim_start_matches('#');
    if trimmed.len() == 6 && trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
        format!("#{trimmed}")
    } else {
        fallback.to_string()
    }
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
    AlphaOverlay {
        duration_ms: u32,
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
            | Self::AlphaOverlay { duration_ms } => *duration_ms,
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
                | Self::AlphaOverlay { .. }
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

    /// プレビュー 1 フレーム描画用の遷移合成指示へ変換する。
    pub fn to_preview_transition(
        &self,
        progress: f64,
        blend_with_previous: bool,
    ) -> ActiveLayerTransition {
        let clamped_progress = progress.clamp(0.0, 1.0);
        match self {
            Self::CrossDissolve { .. } | Self::AlphaOverlay { .. } => ActiveLayerTransition {
                blend_with_previous,
                mode: PreviewTransitionMode::CrossDissolve,
                progress: clamped_progress,
                dip_color_hex: None,
                blur_sigma: 0.0,
                wipe_angle_deg: 0.0,
            },
            Self::BlurDissolve { blur_sigma, .. } => ActiveLayerTransition {
                blend_with_previous,
                mode: PreviewTransitionMode::CrossDissolve,
                progress: clamped_progress,
                dip_color_hex: None,
                blur_sigma: *blur_sigma,
                wipe_angle_deg: 0.0,
            },
            Self::DipToColor {
                color_hex,
                hold_ratio,
                ..
            } => {
                let effective_progress = if *hold_ratio <= 0.0 {
                    clamped_progress
                } else {
                    ((clamped_progress - hold_ratio) / (1.0 - hold_ratio)).clamp(0.0, 1.0)
                };
                ActiveLayerTransition {
                    blend_with_previous: false,
                    mode: PreviewTransitionMode::DipToColor,
                    progress: effective_progress,
                    dip_color_hex: Some(color_hex.clone()),
                    blur_sigma: 0.0,
                    wipe_angle_deg: 0.0,
                }
            }
            Self::SlideInFromRight { .. } => ActiveLayerTransition {
                blend_with_previous,
                mode: PreviewTransitionMode::SlideInFromRight,
                progress: clamped_progress,
                dip_color_hex: None,
                blur_sigma: 0.0,
                wipe_angle_deg: 0.0,
            },
            Self::AngledWipe { angle_deg, .. } => ActiveLayerTransition {
                blend_with_previous,
                mode: PreviewTransitionMode::AngledWipe,
                progress: clamped_progress,
                dip_color_hex: None,
                blur_sigma: 0.0,
                wipe_angle_deg: *angle_deg,
            },
        }
    }
}

/// プレビュー 1 フレーム内のレイヤーに適用するトランジション合成指示。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ActiveLayerTransition {
    /// 直前の `ActiveFrameLayer`（同トラックの前クリップ）とペアで遷移合成する場合は `true`。
    pub blend_with_previous: bool,
    /// 遷移の合成方式（クロスディゾルブ／単色ディップ／右からのスライド／角度付きワイプ）。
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
        return Some(match styled.style {
            TransitionStyle::CrossDissolve => IncomingTransition::CrossDissolve {
                duration_ms: dur_ms,
            },
            TransitionStyle::BlurDissolve => {
                let intensity = styled.intensity.clamp(0.0, 1.0);
                let blur_sigma = (3.0 + 18.0 * intensity).clamp(1.0, 35.0);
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
                angle_deg: styled.angle_deg.unwrap_or(45.0),
            },
            TransitionStyle::WhipZoomIn
            | TransitionStyle::WhipZoomOut
            | TransitionStyle::Spin
            | TransitionStyle::LightLeak
            | TransitionStyle::GlitchRgb
            | TransitionStyle::FilmBurn => IncomingTransition::AlphaOverlay {
                duration_ms: dur_ms,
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
                prev.start_ms < incoming.start_ms && prev.end_ms() >= incoming.start_ms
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
