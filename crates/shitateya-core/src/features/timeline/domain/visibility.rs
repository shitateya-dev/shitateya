//! タイムライン上で「どの映像クリップ（および字幕トラック）を描画対象にするか」を決める唯一の正本。
//!
//! 確認用静止画（[`TimelineSequence::build_frame_spec`]）と
//! FFmpeg 動画書き出し計画（[`super::render_plan::TimelineRenderPlan::from_sequence`]）の双方が
//! 必ずこのモジュールを経由して描画対象トラック・クリップ・重なり順・遷移重複区間を決定する。
//! フロントエンドの確認画面（`src/features/timeline/playbackEngine.ts` の
//! `resolveVisibleVisualClipsAt`）も同じ規則を写し、3 経路の食い違いを防ぐ。
//!
//! ## 描画対象の決まり
//! 1. **映像トラック**: `track.kind == TrackKind::Video && track.visible && !track.muted`
//!    - 映像トラック単位の `muted` は映像も隠す。
//!    - 音声トラックおよび字幕トラックは映像クリップの対象外。
//! 2. **映像クリップ**: 描画対象映像トラック上にあり、`duration_ms > 0` かつ `source_path` が空でないこと。
//!    - **`clip.muted` は音だけを消す指定であり、映像を隠さない（Issue #60）**。
//! 3. **時刻 `time_ms` の表示区間**: 半開区間 `[start_ms, end_ms)`。
//!    - ただし、同一トラック上で直前クリップの上へ重なって切り替わるトランジション
//!      （[`super::transitions::IncomingTransition::blends_over_previous_clip`] が真のもの）の
//!      遷移区間 `[window_start_ms, window_end_ms)` 内では直前クリップも末尾保持して同時に映し、
//!      必ず `[前クリップ, 次クリップ]` の順で返す。
//! 4. **重なり順（奥→手前）**:
//!    - トラックは `sequence.tracks` の出現順（`v1` → `v2` → `v3` ...、先頭が最も奥）。
//!    - 同一トラック内は `(clip.start_ms, clip.id)` 昇順。

use super::rational_time::RationalFps;
use super::transitions::{
    plan_same_track_transitions, resolve_incoming_transition, ActiveLayerTransition,
    SameTrackTransitionPair, TrackClipTransitionInput,
};
use super::{TimelineClip, TimelineSequence, TimelineTrack, TrackKind};

/// 描画対象となる全映像クリップ（書き出し計画・遷移計画の入力）の参照。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RenderableVisualClipRef<'a> {
    pub track: &'a TimelineTrack,
    pub clip: &'a TimelineClip,
    /// 描画対象ビデオトラック間の奥→手前インデックス（0 が最下段）。
    pub video_track_order: usize,
}

/// 指定時刻 `time_ms` に画面へ映る映像クリップの参照。
#[derive(Debug, Clone, PartialEq)]
pub struct VisibleVisualClipRef<'a> {
    pub track: &'a TimelineTrack,
    pub clip: &'a TimelineClip,
    /// 描画対象ビデオトラック間の奥→手前インデックス（0 が最下段）。
    pub video_track_order: usize,
    /// その時刻で進行中のトランジション合成指示（遷移区間の外では `None`）。
    pub transition: Option<ActiveLayerTransition>,
}

/// トラックが映像合成の描画対象かを判定する唯一の正本。
///
/// 映像トラック（`TrackKind::Video`）かつ表示中（`visible == true`）かつ
/// トラック単位でミュートされていない（`muted == false`）場合のみ `true` を返す。
pub fn is_visual_track_renderable(track: &TimelineTrack) -> bool {
    track.kind == TrackKind::Video && track.visible && !track.muted
}

/// クリップが映像合成の描画対象かを判定する唯一の正本。
///
/// **`clip.muted` は音だけを消す指定であり、映像を隠さない（Issue #60）**。
pub fn is_visual_clip_renderable(track: &TimelineTrack, clip: &TimelineClip) -> bool {
    is_visual_track_renderable(track) && clip.duration_ms > 0 && !clip.source_path.trim().is_empty()
}

/// トラックが字幕描画・書き出しの対象かを判定する唯一の正本。
pub fn is_subtitle_track_renderable(track: &TimelineTrack) -> bool {
    track.kind == TrackKind::Subtitle && track.visible && !track.muted
}

/// 映像クリップの表示終了時刻（ミリ秒・半開区間の上端）を返す。
///
/// 同一トラック上で次のクリップへ重なって切り替わるトランジションの「前クリップ」である場合、
/// 遷移区間終了 `pair.window_end_ms` まで末尾フレームを延長して表示する。
pub fn visual_clip_visible_end_ms(
    start_ms: u32,
    duration_ms: u32,
    outgoing_pair: Option<&SameTrackTransitionPair>,
) -> u32 {
    let base_end = start_ms.saturating_add(duration_ms);
    outgoing_pair.map_or(base_end, |pair| base_end.max(pair.window_end_ms))
}

/// シーケンス内の全描画対象映像クリップを、奥→手前の正規順で収集する。
///
/// - 描画対象トラックは `sequence.tracks` の出現順（`v1` → `v2` → `v3` ...）。
/// - 同一トラック内のクリップは `(clip.start_ms, clip.id)` 昇順で決定的に整列する。
/// - `video_track_order` は描画対象ビデオトラックごとに 0 から連番で割り振る。
pub fn collect_renderable_visual_clips(
    sequence: &TimelineSequence,
) -> Vec<RenderableVisualClipRef<'_>> {
    let mut clips = Vec::new();
    let mut video_track_order = 0usize;

    for track in &sequence.tracks {
        if !is_visual_track_renderable(track) {
            continue;
        }
        let mut sorted: Vec<&TimelineClip> = track
            .clips
            .iter()
            .filter(|clip| is_visual_clip_renderable(track, clip))
            .collect();
        sorted.sort_by_key(|clip| (clip.start_ms, clip.id.as_str()));

        for clip in sorted {
            clips.push(RenderableVisualClipRef {
                track,
                clip,
                video_track_order,
            });
        }
        video_track_order += 1;
    }

    clips
}

/// クリップが指定コマ番号 `frame_index`（および対応時刻 `time_ms`）で表示区間内かを判定する唯一の正本。
///
/// - 映像のコマ指定（`start_frame` / `duration_frames`）を持つクリップは、
///   純粋な整数フレーム半開区間 `[start_frame, start_frame + duration_frames)` で判定する。
/// - コマ指定を持たない旧形式のクリップは、従来どおりミリ秒半開区間 `[start_ms, end_ms)` で判定する。
pub fn clip_is_active_at_frame(
    clip: &TimelineClip,
    frame_index: u64,
    time_ms: u32,
    fps: u32,
) -> bool {
    clip_is_active_at_frame_rational(clip, frame_index, time_ms, RationalFps::from_integer(fps))
}

pub fn clip_is_active_at_frame_rational(
    clip: &TimelineClip,
    frame_index: u64,
    time_ms: u32,
    rate: RationalFps,
) -> bool {
    if let Some((start_frame, end_frame)) = clip.effective_frame_range_rational(rate) {
        frame_index >= start_frame && frame_index < end_frame
    } else {
        time_ms >= clip.start_ms && time_ms < clip.end_ms()
    }
}

/// 非表示の事前確認に使う、実際の表示コマでの不透明度。
/// 変化点の前後だけを調べ、長い静止区間をコマごとに走査しない。
pub(crate) fn preflight_opacity(
    clip: &TimelineClip,
    timeline: &TimelineSequence,
    threshold: f64,
) -> f64 {
    use super::{evaluate_keyframes_at_ms_f64_with_fps, KeyframeProperty};
    let base = clip.transform.opacity;
    let mut keys: Vec<_> = clip
        .keyframes
        .iter()
        .filter(|k| k.property == KeyframeProperty::Opacity)
        .cloned()
        .collect();
    if !base.is_finite() || keys.is_empty() {
        return base;
    }
    keys.sort_by_key(|k| k.time_ms);
    if keys.iter().all(|k| k.value == keys[0].value) {
        return keys[0].value;
    }
    let rate = timeline.rational_fps();
    let exact = clip.effective_frame_range_rational(rate);
    let first = exact.map_or_else(|| rate.time_ms_to_frame(clip.start_ms), |(start, _)| start);
    let end = exact.map_or_else(|| rate.time_ms_to_frame(clip.end_ms()), |(_, end)| end);
    let tracking = timeline.clip_motion_tracking(&clip.id);
    let precise = clip.has_hold_keyframe()
        || timeline.resolve_clip_hierarchy(&clip.id).is_some()
        || tracking
            .and_then(|mt| mt.stabilization.as_ref())
            .is_some_and(|s| s.is_active())
        || tracking
            .and_then(|mt| mt.motion_track.as_ref())
            .is_some_and(|t| t.is_mosaic_blur_active())
        || timeline.resolve_track_pin_for_clip(&clip.id).is_some();
    let candidates = std::iter::once(first).chain(std::iter::once(end)).chain(
        keys.iter()
            .map(|k| first.saturating_add(rate.time_ms_to_frame(k.time_ms))),
    );
    let mut peak = 0.0_f64;
    for center in candidates {
        for frame in center.saturating_sub(1)..=center.saturating_add(1) {
            let time = rate.frame_to_time_ms(frame);
            if !clip_is_active_at_frame_rational(clip, frame, time, rate) {
                continue;
            }
            let local = frame.saturating_sub(first);
            let ms = if precise {
                rate.frame_to_seconds_f64(local) * 1000.0
            } else if exact.is_some() {
                f64::from(rate.frame_to_time_ms(local))
            } else {
                f64::from(time.saturating_sub(clip.start_ms))
            };
            // 補間に使う前後の2点を選ぶ。候補コマごとに全キーを集め直さない。
            let next = keys.partition_point(|key| f64::from(key.time_ms) < ms);
            let adjacent = &keys[next.saturating_sub(1)..(next + 1).min(keys.len())];
            let opacity = evaluate_keyframes_at_ms_f64_with_fps(
                adjacent,
                KeyframeProperty::Opacity,
                ms,
                precise.then_some(timeline.fps),
            )
            .unwrap_or(base);
            if !opacity.is_finite() || opacity > threshold {
                return opacity;
            }
            peak = peak.max(opacity);
        }
    }
    peak
}

/// タイムライン時刻 `time_ms` に画面へ映るすべての映像クリップを、
/// 奥→手前の正規合成順で解決する唯一の正本。
///
/// - コマ指定を持つ映像クリップは整数フレーム半開区間 `[start_frame, start_frame + duration_frames)` で判定する。
/// - 旧形式（時刻ミリ秒指定のみ）の映像クリップは半開区間 `[start_ms, end_ms)` で判定する。
/// - 同一トラック上で重なり遷移が進行中の区間では、前クリップを直前に挿入し
///   `[前クリップ, 次クリップ]` の順で返す。
pub fn resolve_visible_visual_clips_at(
    sequence: &TimelineSequence,
    time_ms: u32,
) -> Vec<VisibleVisualClipRef<'_>> {
    let frame_index = sequence.rational_fps().time_ms_to_frame(time_ms);
    resolve_visible_visual_clips_at_frame(sequence, frame_index, time_ms)
}

/// 指定コマ番号 `frame_index`（0 始まり）と対応時刻 `time_ms` に画面へ映るすべての映像クリップを、
/// 奥→手前の正規合成順で解決する唯一の正本。
pub fn resolve_visible_visual_clips_at_frame(
    sequence: &TimelineSequence,
    frame_index: u64,
    time_ms: u32,
) -> Vec<VisibleVisualClipRef<'_>> {
    let renderable = collect_renderable_visual_clips(sequence);
    let transition_inputs: Vec<TrackClipTransitionInput<'_>> = renderable
        .iter()
        .map(|entry| TrackClipTransitionInput {
            track_id: entry.track.id.as_str(),
            clip_id: entry.clip.id.as_str(),
            start_ms: entry.clip.start_ms,
            duration_ms: entry.clip.duration_ms,
            transition_in: entry.clip.transition_in.as_ref(),
            styled_transition_in: sequence.styled_transition_for_clip(&entry.clip.id),
        })
        .collect();
    let same_track_pairs = plan_same_track_transitions(&transition_inputs);

    let mut visible = Vec::new();
    for entry in &renderable {
        let clip = entry.clip;
        // このクリップが現在進行中の同トラック遷移の「前クリップ」なら、
        // 次クリップの直前にペアとして出力するため単独出力をスキップする。
        let paired_as_outgoing_now = same_track_pairs.iter().any(|pair| {
            pair.track_id == entry.track.id
                && pair.outgoing_clip_id == clip.id
                && pair.progress_at(time_ms).is_some()
        });
        if paired_as_outgoing_now {
            continue;
        }

        if !clip_is_active_at_frame_rational(clip, frame_index, time_ms, sequence.rational_fps()) {
            continue;
        }

        let active_pair = same_track_pairs.iter().find_map(|pair| {
            (pair.track_id == entry.track.id && pair.incoming_clip_id == clip.id)
                .then(|| pair.progress_at(time_ms).map(|progress| (pair, progress)))
                .flatten()
        });

        if let Some((pair, progress)) = active_pair {
            if let Some(outgoing_entry) = renderable.iter().find(|candidate| {
                candidate.track.id == entry.track.id && candidate.clip.id == pair.outgoing_clip_id
            }) {
                visible.push(VisibleVisualClipRef {
                    track: outgoing_entry.track,
                    clip: outgoing_entry.clip,
                    video_track_order: outgoing_entry.video_track_order,
                    transition: None,
                });
            }
            let local_time_ms = time_ms.saturating_sub(pair.window_start_ms);
            let incoming_transition =
                pair.kind
                    .to_preview_transition_at(progress, local_time_ms, sequence.fps, true);
            visible.push(VisibleVisualClipRef {
                track: entry.track,
                clip,
                video_track_order: entry.video_track_order,
                transition: Some(incoming_transition),
            });
        } else {
            let local_time_ms = time_ms.saturating_sub(clip.start_ms);
            let standalone_transition = resolve_incoming_transition(
                clip.duration_ms,
                clip.transition_in.as_ref(),
                sequence.styled_transition_for_clip(&clip.id),
            )
            .and_then(|tr| {
                tr.progress_at(local_time_ms).map(|progress| {
                    tr.to_preview_transition_at(progress, local_time_ms, sequence.fps, false)
                })
            });
            visible.push(VisibleVisualClipRef {
                track: entry.track,
                clip,
                video_track_order: entry.video_track_order,
                transition: standalone_transition,
            });
        }
    }

    visible
}
