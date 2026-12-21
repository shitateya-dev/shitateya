//! 同じビデオトラック上で隣接するクリップ間のトランジション（クロスディゾルブ等）を
//! プレビュー静止画（`build_frame_spec` / `frame_renderer`）と FFmpeg 書き出し
//! （`render_plan`）の両方で同一の遷移区間・進捗式に揃える純粋な業務計画。

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::{StyledTransitionSpec, TransitionKind, TransitionSpec, TransitionStyle};

/// クリップの入りトランジションを、プレビューと FFmpeg の双方で解釈できる形へ正規化したもの。
#[derive(Debug, Clone, PartialEq)]
pub enum IncomingTransition {
    CrossDissolve { duration_ms: u32 },
    BlurDissolve { duration_ms: u32, blur_sigma: f64 },
    DipToColor { duration_ms: u32, color_hex: String },
    AlphaOverlay { duration_ms: u32 },
}

impl IncomingTransition {
    pub fn duration_ms(&self) -> u32 {
        match self {
            Self::CrossDissolve { duration_ms }
            | Self::BlurDissolve { duration_ms, .. }
            | Self::DipToColor { duration_ms, .. }
            | Self::AlphaOverlay { duration_ms } => *duration_ms,
        }
    }

    /// 同じトラックの直前クリップの上へ重ねて切り替える遷移（暗転を挟まない）なら `true`。
    pub fn blends_over_previous_clip(&self) -> bool {
        matches!(
            self,
            Self::CrossDissolve { .. } | Self::BlurDissolve { .. } | Self::AlphaOverlay { .. }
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
                progress: clamped_progress,
                dip_color_hex: None,
                blur_sigma: 0.0,
            },
            Self::BlurDissolve { blur_sigma, .. } => ActiveLayerTransition {
                blend_with_previous,
                progress: clamped_progress,
                dip_color_hex: None,
                blur_sigma: *blur_sigma,
            },
            Self::DipToColor { color_hex, .. } => ActiveLayerTransition {
                blend_with_previous: false,
                progress: clamped_progress,
                dip_color_hex: Some(color_hex.clone()),
                blur_sigma: 0.0,
            },
        }
    }
}

/// プレビュー 1 フレーム内のレイヤーに適用するトランジション合成指示。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ActiveLayerTransition {
    /// 直前の `ActiveFrameLayer`（同トラックの前クリップ）と線形クロスディゾルブ
    /// `(1 - progress) * outgoing + progress * incoming` を行う場合は `true`。
    pub blend_with_previous: bool,
    /// 遷移の進行度 `[0.0, 1.0]`（0.0 = 開始、1.0 = 完了）。
    pub progress: f64,
    /// 単色フェード（`DipToBlack` / `DipBlack` / `WhiteFlash`）の基準色 `#RRGGBB`。
    #[serde(default)]
    pub dip_color_hex: Option<String>,
    /// `BlurDissolve` 用の追加ガウスぼかし強度（0.0 なら追加なし）。
    #[serde(default)]
    pub blur_sigma: f64,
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
                color_hex: styled
                    .color_hex
                    .clone()
                    .unwrap_or_else(|| "#000000".to_string()),
            },
            TransitionStyle::WhiteFlash => IncomingTransition::DipToColor {
                duration_ms: dur_ms,
                color_hex: styled
                    .color_hex
                    .clone()
                    .unwrap_or_else(|| "#ffffff".to_string()),
            },
            TransitionStyle::WhipZoomIn
            | TransitionStyle::WhipZoomOut
            | TransitionStyle::Spin
            | TransitionStyle::LightLeak
            | TransitionStyle::GlitchRgb
            | TransitionStyle::FilmBurn
            | TransitionStyle::AngledWipe => IncomingTransition::AlphaOverlay {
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
        },
        TransitionKind::Slide => IncomingTransition::AlphaOverlay {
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
