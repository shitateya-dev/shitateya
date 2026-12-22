//! Pure-domain Smart Render Cache planner, deterministic segment content hasher,
//! and timeline segment slicer for real-time 30fps preview playback (Issue #416).
//!
//! Zero I/O or external crate dependencies: source file metadata is supplied as
//! pure [`SourceFileFingerprint`] records from the adapter layer.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use super::model3d::{
    is_model3d_path, Model3dCameraKeyframeSpec, Model3dClipSpec, Model3dTransformKeyframeSpec,
};
use super::transitions::{
    plan_same_track_transitions, resolve_incoming_transition, SameTrackTransitionPair,
    TrackClipTransitionInput,
};
use super::visibility::{
    collect_renderable_visual_clips, is_subtitle_track_renderable, is_visual_track_renderable,
    visual_clip_visible_end_ms,
};
use super::{
    is_still_image_path, resolve_segment_easing, AdjustmentClip, EasingKind, KeyframeProperty,
    KeyframeSpec, ParticleDensityOverride, ParticleLayer, SubtitleCue, TimelineClip,
    TimelineSequence, TimelineTrack, TrackKind, TrimPathMarkerKind, TrimPathOverlay,
};

/// Default fixed segment window duration in milliseconds (2.0 seconds).
pub const PREVIEW_CACHE_SEGMENT_DURATION_MS: u32 = 2_000;

/// Default maximum disk budget for per-project preview cache files (512 MiB).
pub const DEFAULT_PREVIEW_CACHE_MAX_BYTES: u64 = 512 * 1024 * 1024;

/// Schema version baked into segment hashes so rendering improvements invalidate old segments cleanly.
const PREVIEW_CACHE_HASH_SCHEMA_VERSION: &str = "shitateya-preview-cache-v1";

/// Maximum lead-in kept natively when a complex clip (transition / speed ramp / animated keyframes)
/// starts before a segment boundary; longer clips are head-trimmed via keyframe resampling so
/// every 2s segment stays fast to render.
const MAX_NATIVE_LEAD_IN_MS: u32 = 2_000;

/// Sampling step (ms) when baking long keyframed clips cleanly at a segment boundary.
const KEYFRAME_RESAMPLE_STEP_MS: u32 = 100;

/// Pure metadata fingerprint of a source media file on disk, collected by the adapter layer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SourceFileFingerprint {
    pub path: String,
    pub byte_len: u64,
    pub modified_unix_ms: u64,
}

/// Preview cache resolution scale preset.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PreviewCacheScale {
    #[default]
    Full,
    Half,
    Quarter,
}

impl PreviewCacheScale {
    pub fn parse_key(raw: Option<&str>) -> Self {
        match raw.map(str::trim).map(str::to_ascii_lowercase).as_deref() {
            Some("half" | "1/2") => Self::Half,
            Some("quarter" | "1/4") => Self::Quarter,
            _ => Self::Full,
        }
    }

    pub fn as_key(self) -> &'static str {
        match self {
            Self::Full => "full",
            Self::Half => "half",
            Self::Quarter => "quarter",
        }
    }
}

/// Lifecycle state of a single 2-second preview cache segment.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PreviewCacheSegmentState {
    Pending,
    Rendering,
    Ready,
    Error,
}

/// Status of one fixed-window preview cache segment.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PreviewCacheSegmentStatus {
    pub index: u32,
    pub start_ms: u32,
    pub end_ms: u32,
    pub hash: String,
    pub state: PreviewCacheSegmentState,
    pub media_url: Option<String>,
}

/// Complete smart render cache plan for a timeline sequence at a target preview resolution.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PreviewCachePlan {
    pub project_id: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub segment_duration_ms: u32,
    pub total_duration_ms: u32,
    pub ready_count: u32,
    pub total_count: u32,
    pub segments: Vec<PreviewCacheSegmentStatus>,
}

/// Pure slice result ready for [`super::TimelineRenderPlan::from_sequence_for_preview_segment`].
#[derive(Debug, Clone)]
pub struct SlicedPreviewSegment {
    pub sequence: TimelineSequence,
    pub local_range_start_ms: u32,
    pub local_range_end_ms: u32,
}

/// Resolves even H.264-compatible (`yuv420p`) preview cache dimensions for a project canvas.
///
/// - `Full` caps the long edge at `960px` (`1080x1920 -> 540x960`, `1920x1080 -> 960x540`).
/// - `Half` caps the long edge at `640px` (`1080x1920 -> 360x640`, `1920x1080 -> 640x360`).
/// - `Quarter` caps the long edge at `480px` (`1080x1920 -> 270x480`, `1920x1080 -> 480x270`).
pub fn resolve_preview_cache_dimensions(
    project_width: u32,
    project_height: u32,
    scale: PreviewCacheScale,
) -> (u32, u32) {
    let src_w = project_width.max(64);
    let src_h = project_height.max(64);
    let max_long_edge = match scale {
        PreviewCacheScale::Full => 960_u32,
        PreviewCacheScale::Half => 640_u32,
        PreviewCacheScale::Quarter => 480_u32,
    };
    let long_edge = src_w.max(src_h);
    let (raw_w, raw_h) = if long_edge <= max_long_edge {
        (src_w, src_h)
    } else {
        let ratio = f64::from(max_long_edge) / f64::from(long_edge);
        (
            (f64::from(src_w) * ratio).round() as u32,
            (f64::from(src_h) * ratio).round() as u32,
        )
    };
    (make_even_dimension(raw_w), make_even_dimension(raw_h))
}

fn make_even_dimension(px: u32) -> u32 {
    let clamped = px.max(64);
    if clamped.is_multiple_of(2) {
        clamped
    } else {
        clamped.saturating_add(1)
    }
}

/// Partitions `[0, total_duration_ms)` into fixed `segment_duration_ms` windows,
/// clamping the last segment to exact `total_duration_ms`.
pub fn partition_preview_segments(
    total_duration_ms: u32,
    segment_duration_ms: u32,
) -> Vec<(u32, u32, u32)> {
    if total_duration_ms == 0 {
        return Vec::new();
    }
    let step = segment_duration_ms.max(250);
    let mut windows = Vec::new();
    let mut index = 0_u32;
    let mut start = 0_u32;
    while start < total_duration_ms {
        let end = start.saturating_add(step).min(total_duration_ms);
        windows.push((index, start, end));
        index = index.saturating_add(1);
        start = end;
    }
    windows
}

/// Builds the custom protocol URI for a cached preview segment MP4.
pub fn build_preview_cache_media_url(project_id: &str, hash: &str) -> String {
    format!("shitateya-media://localhost/preview-cache/{project_id}/{hash}.mp4")
}

/// Validates that a preview cache path component (`project_id` or `hash`) contains
/// only safe ASCII identifier characters and cannot escape directories.
pub fn is_safe_cache_identifier(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Pure-domain Smart Render Cache planner.
pub struct PreviewCachePlanner;

impl PreviewCachePlanner {
    /// Plans fixed-window preview cache segments and computes a deterministic content hash
    /// for every segment from ONLY the timeline elements overlapping `[start_ms, end_ms)`.
    pub fn build_plan<F>(
        sequence: &TimelineSequence,
        width: u32,
        height: u32,
        background_hex: Option<&str>,
        segment_duration_ms: u32,
        fingerprints: &BTreeMap<String, SourceFileFingerprint>,
        mut resolve_state: F,
    ) -> PreviewCachePlan
    where
        F: FnMut(&str) -> PreviewCacheSegmentState,
    {
        let expanded = sequence.expanded_for_evaluation();
        let sequence = expanded.as_ref();
        let total_duration_ms = sequence.total_duration_ms();
        let fps = sequence.fps.max(1);
        let windows = partition_preview_segments(total_duration_ms, segment_duration_ms);
        let renderable_visuals = collect_renderable_visual_clips(sequence);
        let transition_inputs: Vec<TrackClipTransitionInput<'_>> = renderable_visuals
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

        let all_video_track_ids: Vec<&str> = sequence
            .tracks
            .iter()
            .filter(|t| t.kind == TrackKind::Video)
            .map(|t| t.id.as_str())
            .collect();
        let visible_video_track_ids: Vec<&str> = sequence
            .tracks
            .iter()
            .filter(|t| is_visual_track_renderable(t))
            .map(|t| t.id.as_str())
            .collect();

        let mut segments = Vec::with_capacity(windows.len());
        let mut ready_count = 0_u32;

        for (index, start_ms, end_ms) in windows {
            let hash = compute_segment_content_hash(
                sequence,
                &renderable_visuals,
                &same_track_pairs,
                &all_video_track_ids,
                &visible_video_track_ids,
                width,
                height,
                fps,
                background_hex,
                start_ms,
                end_ms,
                fingerprints,
            );
            let state = resolve_state(&hash);
            if state == PreviewCacheSegmentState::Ready {
                ready_count = ready_count.saturating_add(1);
            }
            let media_url = (state == PreviewCacheSegmentState::Ready)
                .then(|| build_preview_cache_media_url(&sequence.project_id, &hash));
            segments.push(PreviewCacheSegmentStatus {
                index,
                start_ms,
                end_ms,
                hash,
                state,
                media_url,
            });
        }

        let total_count = segments.len() as u32;
        PreviewCachePlan {
            project_id: sequence.project_id.clone(),
            width,
            height,
            fps,
            segment_duration_ms: segment_duration_ms.max(250),
            total_duration_ms,
            ready_count,
            total_count,
            segments,
        }
    }

    /// Returns indices of segments that still need rendering (`Pending` or `Error`),
    /// ordered from the segment covering `priority_ms` forward and then wrapping around.
    pub fn prioritize_dirty_indices(plan: &PreviewCachePlan, priority_ms: u32) -> Vec<usize> {
        let len = plan.segments.len();
        if len == 0 {
            return Vec::new();
        }
        let start_idx = plan
            .segments
            .iter()
            .position(|seg| priority_ms >= seg.start_ms && priority_ms < seg.end_ms)
            .unwrap_or_else(|| {
                if priority_ms >= plan.total_duration_ms {
                    len.saturating_sub(1)
                } else {
                    0
                }
            });

        let mut order = Vec::with_capacity(len);
        for offset in 0..len {
            let idx = (start_idx + offset) % len;
            let state = plan.segments[idx].state;
            if state == PreviewCacheSegmentState::Pending
                || state == PreviewCacheSegmentState::Error
            {
                order.push(idx);
            }
        }
        order
    }
}

/// Collects all unique media source paths referenced by visual clips in `sequence`.
pub fn collect_visual_source_paths(sequence: &TimelineSequence) -> Vec<String> {
    let expanded = sequence.expanded_for_evaluation();
    let sequence = expanded.as_ref();
    let mut unique = BTreeSet::new();
    for entry in collect_renderable_visual_clips(sequence) {
        if !entry.clip.source_path.trim().is_empty() {
            unique.insert(entry.clip.source_path.clone());
        }
        if let Some(seq_spec) = sequence.clip_image_sequence(&entry.clip.id) {
            for path in seq_spec.all_referenced_paths() {
                unique.insert(path.to_string());
            }
        }
    }
    for tp in &sequence.trim_paths {
        if tp.enabled && tp.marker.kind == TrimPathMarkerKind::Image {
            if let Some(ref path) = tp.marker.image_path {
                if !path.trim().is_empty() {
                    unique.insert(path.clone());
                }
            }
        }
    }
    unique.into_iter().collect()
}

/// Slices `sequence` down to ONLY the visual clips, transitions, adjustment clips,
/// 3D clip motion specs, and subtitles needed to render `[seg_start_ms, seg_end_ms)`,
/// shifting timestamps near zero so FFmpeg decodes only that 2-second window.
pub fn slice_sequence_for_preview_segment(
    sequence: &TimelineSequence,
    seg_start_ms: u32,
    seg_end_ms: u32,
) -> SlicedPreviewSegment {
    let expanded = sequence.expanded_for_evaluation();
    let sequence = expanded.as_ref();
    let clamped_end = seg_end_ms.max(seg_start_ms.saturating_add(1));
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

    // 1. Identify overlapping clip IDs (including outgoing clips paired with overlapping transitions).
    let mut included_clip_ids: BTreeSet<&str> = BTreeSet::new();
    for entry in &renderable {
        let clip = entry.clip;
        let outgoing_pair = same_track_pairs
            .iter()
            .find(|pair| pair.track_id == entry.track.id && pair.outgoing_clip_id == clip.id);
        let visible_end_ms =
            visual_clip_visible_end_ms(clip.start_ms, clip.duration_ms, outgoing_pair);
        if ranges_overlap(clip.start_ms, visible_end_ms, seg_start_ms, clamped_end) {
            included_clip_ids.insert(clip.id.as_str());
        }
    }
    for pair in &same_track_pairs {
        if ranges_overlap(
            pair.window_start_ms,
            pair.window_end_ms,
            seg_start_ms,
            clamped_end,
        ) {
            included_clip_ids.insert(pair.outgoing_clip_id.as_str());
            included_clip_ids.insert(pair.incoming_clip_id.as_str());
        }
    }

    // 2. Prepare trimmed copies of included clips (and updated model3d specs) in timeline space.
    let mut prepared_clips: BTreeMap<String, TimelineClip> = BTreeMap::new();
    let mut prepared_model3d: BTreeMap<String, Model3dClipSpec> = BTreeMap::new();
    let mut dropped_styled_transitions: BTreeSet<String> = BTreeSet::new();
    let mut earliest_start_ms = seg_start_ms;

    for entry in &renderable {
        let clip = entry.clip;
        if !included_clip_ids.contains(clip.id.as_str()) {
            continue;
        }
        let outgoing_pair = same_track_pairs
            .iter()
            .find(|pair| pair.track_id == entry.track.id && pair.outgoing_clip_id == clip.id);
        let incoming_pair = same_track_pairs
            .iter()
            .find(|pair| pair.track_id == entry.track.id && pair.incoming_clip_id == clip.id);
        let styled_tr = sequence.styled_transition_for_clip(&clip.id);
        let speed_ramp = sequence.speed_ramp_for_clip(&clip.id);
        let model3d = sequence
            .clip_model3d(&clip.id)
            .cloned()
            .or_else(|| is_model3d_path(&clip.source_path).then(Model3dClipSpec::default));

        let incoming_transition =
            resolve_incoming_transition(clip.duration_ms, clip.transition_in.as_ref(), styled_tr);
        let incoming_transition_end_ms = incoming_transition
            .map(|tr| clip.start_ms.saturating_add(tr.duration_ms()))
            .unwrap_or(clip.start_ms);
        let transition_active_in_segment = incoming_pair.is_some_and(|pair| {
            ranges_overlap(
                pair.window_start_ms,
                pair.window_end_ms,
                seg_start_ms,
                clamped_end,
            )
        }) || (incoming_transition_end_ms > seg_start_ms
            && clip.start_ms < clamped_end);

        let is_outgoing_for_active_transition = outgoing_pair.is_some_and(|pair| {
            ranges_overlap(
                pair.window_start_ms,
                pair.window_end_ms,
                seg_start_ms,
                clamped_end,
            )
        });

        let mut sliced_clip = clip.clone();
        let mut sliced_model3d = model3d;

        // Head-trim whenever the clip starts before `seg_start_ms` and can be safely trimmed
        // without corrupting a speed ramp or active transition boundary.
        if sliced_clip.start_ms < seg_start_ms && speed_ramp.is_none() {
            let head_cut_ms = seg_start_ms.saturating_sub(sliced_clip.start_ms);
            let has_animated_kfs = has_animated_keyframes(&sliced_clip.keyframes);
            let can_head_trim_directly = !transition_active_in_segment
                && !is_outgoing_for_active_transition
                && (head_cut_ms > MAX_NATIVE_LEAD_IN_MS
                    || (!has_animated_kfs && sliced_model3d.is_none()));

            if can_head_trim_directly && head_cut_ms < sliced_clip.duration_ms {
                let remaining_dur_ms = sliced_clip.duration_ms.saturating_sub(head_cut_ms);
                let tail_window_ms = clamped_end.saturating_sub(seg_start_ms);
                let target_dur_ms = remaining_dur_ms
                    .min(tail_window_ms.saturating_add(120))
                    .max(1);

                if has_animated_kfs {
                    sliced_clip.keyframes =
                        resample_clip_keyframes(&sliced_clip, head_cut_ms, target_dur_ms);
                } else if !sliced_clip.keyframes.is_empty() {
                    sliced_clip.keyframes = sliced_clip
                        .keyframes
                        .iter()
                        .map(|kf| KeyframeSpec {
                            time_ms: kf.time_ms.saturating_sub(head_cut_ms),
                            ..kf.clone()
                        })
                        .collect();
                }

                if let Some(ref spec3d) = sliced_model3d {
                    sliced_model3d =
                        Some(resample_model3d_spec(spec3d, head_cut_ms, target_dur_ms));
                }

                if !is_still_image_path(&sliced_clip.source_path) && sliced_model3d.is_none() {
                    let speed = sliced_clip.effective_speed();
                    let source_advance = (f64::from(head_cut_ms) * speed).round().max(0.0) as u32;
                    sliced_clip.source_in_ms =
                        sliced_clip.source_in_ms.saturating_add(source_advance);
                }
                sliced_clip.start_ms = seg_start_ms;
                sliced_clip.duration_ms = target_dur_ms;
                if sliced_clip.has_frame_timing() {
                    let seg_sf =
                        TimelineSequence::frame_index_for_time_ms(seg_start_ms, sequence.fps);
                    let orig_end_f = sliced_clip
                        .effective_frame_range(sequence.fps)
                        .map_or(seg_sf + 1, |(_, ef)| ef);
                    let rem_frames = orig_end_f.saturating_sub(seg_sf).max(1);
                    let target_frames =
                        TimelineSequence::frame_count_for_duration_ms(target_dur_ms, sequence.fps)
                            .min(rem_frames)
                            .max(1);
                    sliced_clip.start_frame = Some(seg_sf);
                    sliced_clip.duration_frames = Some(target_frames);
                }
                sliced_clip.transition_in = None;
                dropped_styled_transitions.insert(sliced_clip.id.clone());
            }
        }

        // Tail-clamp clips that run far past `seg_end_ms` (keeping keyframes intact via resampling
        // if needed so FFmpeg never decodes 40 seconds of unused footage).
        let max_tail_end_ms = clamped_end.saturating_add(120);
        if sliced_clip.end_ms() > max_tail_end_ms
            && speed_ramp.is_none()
            && !is_outgoing_for_active_transition
        {
            let target_dur_ms = max_tail_end_ms.saturating_sub(sliced_clip.start_ms).max(1);
            if target_dur_ms < sliced_clip.duration_ms {
                if has_animated_keyframes(&sliced_clip.keyframes) {
                    sliced_clip.keyframes = resample_clip_keyframes(&sliced_clip, 0, target_dur_ms);
                }
                if let Some(ref spec3d) = sliced_model3d {
                    sliced_model3d = Some(resample_model3d_spec(spec3d, 0, target_dur_ms));
                }
                sliced_clip.duration_ms = target_dur_ms;
                if sliced_clip.has_frame_timing() {
                    let target_frames =
                        TimelineSequence::frame_count_for_duration_ms(target_dur_ms, sequence.fps)
                            .max(1);
                    sliced_clip.duration_frames = Some(target_frames);
                }
            }
        }

        earliest_start_ms = earliest_start_ms.min(sliced_clip.start_ms);
        if let Some(spec3d) = sliced_model3d {
            prepared_model3d.insert(sliced_clip.id.clone(), spec3d);
        }
        prepared_clips.insert(sliced_clip.id.clone(), sliced_clip);
    }

    // Preserve exact trim path draw start origin when an enabled trim path overlaps this segment.
    for tp in &sequence.trim_paths {
        if tp.enabled && ranges_overlap(tp.start_ms, tp.end_ms(), seg_start_ms, clamped_end) {
            earliest_start_ms = earliest_start_ms.min(tp.start_ms);
        }
    }

    // Preserve exact deterministic particle phase & override timing across cached 2s segments.
    for layer in &sequence.particle_layers {
        if layer.enabled
            && ranges_overlap(layer.start_ms, layer.end_ms(), seg_start_ms, clamped_end)
        {
            earliest_start_ms = earliest_start_ms.min(layer.start_ms);
        }
    }

    // 3. Determine shifted local origin so `local_range_start_ms` is close to 0.
    let origin_ms = earliest_start_ms.min(seg_start_ms);
    let local_range_start_ms = seg_start_ms.saturating_sub(origin_ms);
    let local_range_end_ms = clamped_end.saturating_sub(origin_ms);

    let origin_frames = TimelineSequence::frame_index_for_time_ms(origin_ms, sequence.fps);
    // 4. Rebuild tracks (ONLY Video & Subtitle tracks -> video-only MP4, no audio decoding!).
    let mut sliced_tracks: Vec<TimelineTrack> = Vec::new();
    for track in &sequence.tracks {
        match track.kind {
            TrackKind::Video => {
                let mut new_track = track.clone();
                new_track.subtitle_cues.clear();
                new_track.clips = track
                    .clips
                    .iter()
                    .filter_map(|clip| {
                        let mut c = prepared_clips.get(&clip.id)?.clone();
                        c.start_ms = c.start_ms.saturating_sub(origin_ms);
                        if let Some(sf) = c.start_frame {
                            c.start_frame = Some(sf.saturating_sub(origin_frames));
                        }
                        Some(c)
                    })
                    .collect();
                sliced_tracks.push(new_track);
            }
            TrackKind::Subtitle if is_subtitle_track_renderable(track) => {
                let mut new_track = track.clone();
                new_track.clips.clear();
                new_track.subtitle_cues = track
                    .subtitle_cues
                    .iter()
                    .filter(|cue| {
                        ranges_overlap(cue.start_ms, cue.end_ms, seg_start_ms, clamped_end)
                    })
                    .map(|cue| shift_subtitle_cue(cue, origin_ms, clamped_end))
                    .collect();
                sliced_tracks.push(new_track);
            }
            _ => {}
        }
    }

    let sliced_adjustments: Vec<AdjustmentClip> = sequence
        .adjustment_clips
        .iter()
        .filter(|adj| {
            adj.enabled
                && !adj.is_neutral()
                && ranges_overlap(
                    adj.start_ms,
                    adj.start_ms.saturating_add(adj.duration_ms),
                    seg_start_ms,
                    clamped_end,
                )
        })
        .map(|adj| {
            let adj_end = adj.start_ms.saturating_add(adj.duration_ms);
            let clamped_adj_start = adj.start_ms.max(origin_ms);
            let clamped_adj_end = adj_end.min(clamped_end);
            AdjustmentClip {
                start_ms: clamped_adj_start.saturating_sub(origin_ms),
                duration_ms: clamped_adj_end.saturating_sub(clamped_adj_start).max(1),
                ..adj.clone()
            }
        })
        .collect();

    let sliced_trim_paths: Vec<TrimPathOverlay> = sequence
        .trim_paths
        .iter()
        .filter(|tp| {
            tp.enabled && ranges_overlap(tp.start_ms, tp.end_ms(), seg_start_ms, clamped_end)
        })
        .map(|tp| TrimPathOverlay {
            start_ms: tp.start_ms.saturating_sub(origin_ms),
            ..tp.clone()
        })
        .collect();

    let sliced_particle_layers: Vec<ParticleLayer> = sequence
        .particle_layers
        .iter()
        .filter(|layer| {
            layer.enabled
                && ranges_overlap(layer.start_ms, layer.end_ms(), seg_start_ms, clamped_end)
        })
        .map(|layer| ParticleLayer {
            start_ms: layer.start_ms.saturating_sub(origin_ms),
            density_overrides: layer
                .density_overrides
                .iter()
                .filter_map(|ov| {
                    if ov.end_ms <= origin_ms {
                        return None;
                    }
                    let start_ms = ov.start_ms.saturating_sub(origin_ms);
                    let end_ms = ov.end_ms.saturating_sub(origin_ms);
                    (end_ms > start_ms).then(|| ParticleDensityOverride {
                        id: ov.id.clone(),
                        start_ms,
                        end_ms,
                        density: ov.density,
                    })
                })
                .collect(),
            ..layer.clone()
        })
        .collect();

    let sliced_speed_ramps = sequence
        .speed_ramps
        .iter()
        .filter(|r| prepared_clips.contains_key(&r.clip_id))
        .cloned()
        .collect();

    let sliced_styled_transitions = sequence
        .styled_transitions
        .iter()
        .filter(|tr| {
            prepared_clips.contains_key(&tr.clip_id)
                && !dropped_styled_transitions.contains(&tr.clip_id)
        })
        .cloned()
        .collect();

    let sliced_blend_modes = sequence
        .clip_blend_modes
        .iter()
        .filter(|(clip_id, _)| prepared_clips.contains_key(*clip_id))
        .map(|(k, v)| (k.clone(), *v))
        .collect();

    let sliced_advanced_color = sequence
        .clip_advanced_color
        .iter()
        .filter(|(clip_id, _)| prepared_clips.contains_key(*clip_id))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();

    let sliced_keyers = sequence
        .clip_keyers
        .iter()
        .filter(|(clip_id, _)| prepared_clips.contains_key(*clip_id))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();

    let sliced_depth_planes = sequence
        .clip_depth_planes
        .iter()
        .filter(|(clip_id, _)| prepared_clips.contains_key(*clip_id))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();

    let sliced_image_sequences = sequence
        .clip_image_sequences
        .iter()
        .filter(|(clip_id, _)| prepared_clips.contains_key(*clip_id))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();

    let sliced_depth_camera = sequence
        .depth_camera
        .as_ref()
        .filter(|cam| cam.enabled)
        .map(|cam| cam.slice_for_window(origin_ms, clamped_end));
    let mut motion_tracking_clip_ids: BTreeSet<String> = prepared_clips.keys().cloned().collect();
    for clip_id in prepared_clips.keys() {
        if let Some(resolved) = sequence.resolve_track_pin_for_clip(clip_id) {
            motion_tracking_clip_ids.insert(resolved.pin.source_clip_id);
        }
    }
    let sliced_motion_tracking = sequence
        .clip_motion_tracking
        .iter()
        .filter(|(clip_id, _)| motion_tracking_clip_ids.contains(*clip_id))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();

    let mut hierarchy_clip_ids: BTreeSet<String> = prepared_clips.keys().cloned().collect();
    for clip_id in prepared_clips.keys() {
        if let Some(resolved) = sequence.resolve_clip_hierarchy(clip_id) {
            for anc in resolved.ancestors {
                hierarchy_clip_ids.insert(anc.clip_id);
            }
        }
    }
    let sliced_transform_hierarchy = sequence
        .clip_transform_hierarchy
        .iter()
        .filter(|(clip_id, _)| hierarchy_clip_ids.contains(*clip_id))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();

    let sliced_seq = TimelineSequence {
        project_id: sequence.project_id.clone(),
        width: sequence.width,
        height: sequence.height,
        fps: sequence.fps,
        active_mix_preset: sequence.active_mix_preset,
        tracks: sliced_tracks,
        ducking_rules: Vec::new(),
        adjustment_clips: sliced_adjustments,
        trim_paths: sliced_trim_paths,
        particle_layers: sliced_particle_layers,
        depth_camera: sliced_depth_camera,
        clip_depth_planes: sliced_depth_planes,
        audio_split_edits: Vec::new(),
        speed_ramps: sliced_speed_ramps,
        styled_transitions: sliced_styled_transitions,
        markers: Vec::new(),
        clip_blend_modes: sliced_blend_modes,
        clip_audio_dsp: BTreeMap::new(),
        clip_model3d: prepared_model3d,
        clip_scene_overlays: BTreeMap::new(),
        clip_advanced_color: sliced_advanced_color,
        clip_keyers: sliced_keyers,
        clip_motion_tracking: sliced_motion_tracking,
        clip_transform_hierarchy: sliced_transform_hierarchy,
        clip_scene_settings: BTreeMap::new(),
        clip_image_sequences: sliced_image_sequences,
        custom_luts: sequence.custom_luts.clone(),
        default_karaoke_subtitle: sequence.default_karaoke_subtitle.clone(),
        track_voice_cleanup: BTreeMap::new(),
        compound_definitions: BTreeMap::new(),
        compound_instance_metadata: BTreeMap::new(),
        revision: sequence.revision,
    };

    SlicedPreviewSegment {
        sequence: sliced_seq,
        local_range_start_ms,
        local_range_end_ms,
    }
}

fn shift_subtitle_cue(cue: &SubtitleCue, origin_ms: u32, seg_end_ms: u32) -> SubtitleCue {
    // Preserve exact cue start/end relative to `origin_ms` when `cue.start_ms >= origin_ms`
    // so entrance/exit animations match full export. If the cue started before `origin_ms`,
    // clamp start to 0 (keeping animation static once already visible).
    let mut shifted = cue.clone();
    let clamped_start = cue.start_ms.max(origin_ms);
    let clamped_end = cue.end_ms.min(seg_end_ms.saturating_add(50));
    shifted.start_ms = clamped_start.saturating_sub(origin_ms);
    shifted.end_ms = clamped_end
        .saturating_sub(origin_ms)
        .max(shifted.start_ms.saturating_add(1));
    shifted
}

fn has_animated_keyframes(keyframes: &[KeyframeSpec]) -> bool {
    let mut counts: BTreeMap<u8, usize> = BTreeMap::new();
    for kf in keyframes {
        let key = keyframe_property_discriminant(kf.property);
        let entry = counts.entry(key).or_insert(0);
        *entry += 1;
        if *entry >= 2 {
            return true;
        }
    }
    false
}

fn keyframe_property_discriminant(prop: KeyframeProperty) -> u8 {
    match prop {
        KeyframeProperty::PanX => 0,
        KeyframeProperty::PanY => 1,
        KeyframeProperty::Zoom => 2,
        KeyframeProperty::Rotation => 3,
        KeyframeProperty::Opacity => 4,
        KeyframeProperty::CropX => 5,
        KeyframeProperty::CropY => 6,
        KeyframeProperty::CropWidth => 7,
        KeyframeProperty::CropHeight => 8,
        KeyframeProperty::BlurRadius => 9,
    }
}

fn resample_clip_keyframes(
    clip: &TimelineClip,
    window_start_local_ms: u32,
    window_duration_ms: u32,
) -> Vec<KeyframeSpec> {
    let props = [
        KeyframeProperty::PanX,
        KeyframeProperty::PanY,
        KeyframeProperty::Zoom,
        KeyframeProperty::Rotation,
        KeyframeProperty::Opacity,
        KeyframeProperty::CropX,
        KeyframeProperty::CropY,
        KeyframeProperty::CropWidth,
        KeyframeProperty::CropHeight,
        KeyframeProperty::BlurRadius,
    ];
    let window_end_local_ms = window_start_local_ms.saturating_add(window_duration_ms);
    let mut out = Vec::new();
    for prop in props {
        let mut prop_kfs: Vec<&KeyframeSpec> = clip
            .keyframes
            .iter()
            .filter(|kf| kf.property == prop)
            .collect();
        if prop_kfs.is_empty() {
            continue;
        }
        prop_kfs.sort_by_key(|kf| kf.time_ms);
        if prop_kfs.len() == 1 {
            if let Some(val) = clip.evaluate_property(prop, window_start_local_ms) {
                out.push(KeyframeSpec {
                    id: format!("seg_kf_{}_0", keyframe_property_discriminant(prop)),
                    property: prop,
                    time_ms: 0,
                    value: val,
                    easing: EasingKind::Linear,
                });
            }
            continue;
        }

        // Preserve exact Hold boundaries instead of smearing them across 100ms linear samples.
        if prop_kfs.iter().any(|kf| kf.easing == EasingKind::Hold) {
            let prop_code = keyframe_property_discriminant(prop);
            let mut sample_idx = 0_u32;
            let has_exact_start = prop_kfs
                .iter()
                .any(|kf| kf.time_ms == window_start_local_ms);
            if !has_exact_start {
                if let Some(start_val) = clip.evaluate_property(prop, window_start_local_ms) {
                    let enclosing_pair = prop_kfs.windows(2).find(|p| {
                        p[0].time_ms <= window_start_local_ms
                            && window_start_local_ms < p[1].time_ms
                    });
                    let start_easing = enclosing_pair.map_or(EasingKind::Linear, |p| {
                        resolve_segment_easing(p[0].easing, p[1].easing)
                    });
                    out.push(KeyframeSpec {
                        id: format!("seg_kf_{prop_code}_{sample_idx}"),
                        property: prop,
                        time_ms: 0,
                        value: start_val,
                        easing: if start_easing == EasingKind::Hold {
                            EasingKind::Hold
                        } else {
                            EasingKind::Linear
                        },
                    });
                    sample_idx = sample_idx.saturating_add(1);
                    if let Some(pair) = enclosing_pair {
                        if start_easing != EasingKind::Hold {
                            let seg_end = pair[1].time_ms.min(window_end_local_ms);
                            let mut t_abs =
                                window_start_local_ms.saturating_add(KEYFRAME_RESAMPLE_STEP_MS);
                            while t_abs < seg_end {
                                if let Some(val) = clip.evaluate_property(prop, t_abs) {
                                    out.push(KeyframeSpec {
                                        id: format!("seg_kf_{prop_code}_{sample_idx}"),
                                        property: prop,
                                        time_ms: t_abs.saturating_sub(window_start_local_ms),
                                        value: val,
                                        easing: EasingKind::Linear,
                                    });
                                    sample_idx = sample_idx.saturating_add(1);
                                }
                                t_abs = t_abs.saturating_add(KEYFRAME_RESAMPLE_STEP_MS);
                            }
                        }
                    }
                }
            }

            let mut last_in_window: Option<&KeyframeSpec> = None;
            for kf in &prop_kfs {
                if kf.time_ms >= window_start_local_ms && kf.time_ms <= window_end_local_ms {
                    let mut shifted = (*kf).clone();
                    shifted.time_ms = kf.time_ms.saturating_sub(window_start_local_ms);
                    out.push(shifted);
                    last_in_window = Some(kf);
                }
            }

            if let Some(tail_start) = last_in_window {
                if tail_start.time_ms < window_end_local_ms {
                    if let Some(next_after) =
                        prop_kfs.iter().find(|kf| kf.time_ms > window_end_local_ms)
                    {
                        let tail_easing =
                            resolve_segment_easing(tail_start.easing, next_after.easing);
                        if tail_easing != EasingKind::Hold {
                            if let Some(end_val) = clip.evaluate_property(prop, window_end_local_ms)
                            {
                                out.push(KeyframeSpec {
                                    id: format!("seg_kf_{prop_code}_{sample_idx}"),
                                    property: prop,
                                    time_ms: window_duration_ms,
                                    value: end_val,
                                    easing: EasingKind::Linear,
                                });
                            }
                        }
                    }
                }
            }
            continue;
        }

        let mut t = 0_u32;
        let mut sample_idx = 0_u32;
        loop {
            let src_t = window_start_local_ms.saturating_add(t);
            if let Some(val) = clip.evaluate_property(prop, src_t) {
                out.push(KeyframeSpec {
                    id: format!(
                        "seg_kf_{}_{sample_idx}",
                        keyframe_property_discriminant(prop)
                    ),
                    property: prop,
                    time_ms: t,
                    value: val,
                    easing: EasingKind::Linear,
                });
            }
            if t >= window_duration_ms {
                break;
            }
            t = t
                .saturating_add(KEYFRAME_RESAMPLE_STEP_MS)
                .min(window_duration_ms);
            sample_idx = sample_idx.saturating_add(1);
        }
    }
    out
}

fn resample_model3d_spec(
    spec: &Model3dClipSpec,
    window_start_local_ms: u32,
    window_duration_ms: u32,
) -> Model3dClipSpec {
    let mut out = spec.clone();
    if !spec.transform_keyframes.is_empty() {
        let mut resampled = Vec::new();
        let mut t = 0_u32;
        loop {
            let src_t = f64::from(window_start_local_ms.saturating_add(t));
            let eval = spec.evaluate_transform_at_ms(src_t);
            resampled.push(Model3dTransformKeyframeSpec {
                time_ms: t,
                position: eval.position,
                rotation_deg: eval.rotation_deg,
                scale: eval.scale,
                easing: EasingKind::Linear,
            });
            if t >= window_duration_ms {
                break;
            }
            t = t
                .saturating_add(KEYFRAME_RESAMPLE_STEP_MS)
                .min(window_duration_ms);
        }
        out.transform_keyframes = resampled;
    }
    if !spec.camera_keyframes.is_empty() {
        if spec.camera_keyframes.iter().any(|kf| kf.hold) {
            let mut sorted: Vec<&Model3dCameraKeyframeSpec> =
                spec.camera_keyframes.iter().collect();
            sorted.sort_by_key(|kf| kf.time_ms);
            let window_end_local_ms = window_start_local_ms.saturating_add(window_duration_ms);
            let start_eval = spec.evaluate_camera_at_ms(f64::from(window_start_local_ms));
            let active_hold = sorted
                .iter()
                .rev()
                .find(|kf| kf.time_ms <= window_start_local_ms)
                .is_some_and(|kf| kf.hold);
            let mut shifted = Vec::new();
            let has_exact_start = sorted.iter().any(|kf| kf.time_ms == window_start_local_ms);
            if !has_exact_start {
                shifted.push(Model3dCameraKeyframeSpec {
                    time_ms: 0,
                    position: start_eval.position,
                    target: start_eval.target,
                    fov_y_deg: start_eval.fov_y_deg,
                    roll_deg: start_eval.roll_deg,
                    easing: EasingKind::Linear,
                    hold: active_hold,
                });
            }
            for kf in sorted {
                if kf.time_ms >= window_start_local_ms && kf.time_ms <= window_end_local_ms {
                    let mut cloned = kf.clone();
                    cloned.time_ms = kf.time_ms.saturating_sub(window_start_local_ms);
                    shifted.push(cloned);
                }
            }
            out.camera_keyframes = shifted;
        } else {
            let mut resampled = Vec::new();
            let mut t = 0_u32;
            loop {
                let src_t = f64::from(window_start_local_ms.saturating_add(t));
                let eval = spec.evaluate_camera_at_ms(src_t);
                resampled.push(Model3dCameraKeyframeSpec {
                    time_ms: t,
                    position: eval.position,
                    target: eval.target,
                    fov_y_deg: eval.fov_y_deg,
                    roll_deg: eval.roll_deg,
                    easing: EasingKind::Linear,
                    hold: false,
                });
                if t >= window_duration_ms {
                    break;
                }
                t = t
                    .saturating_add(KEYFRAME_RESAMPLE_STEP_MS)
                    .min(window_duration_ms);
            }
            out.camera_keyframes = resampled;
        }
    }
    out
}

fn ranges_overlap(a_start: u32, a_end: u32, b_start: u32, b_end: u32) -> bool {
    a_start < b_end && a_end > b_start
}

#[allow(clippy::too_many_arguments)]
fn compute_segment_content_hash(
    sequence: &TimelineSequence,
    renderable_visuals: &[super::visibility::RenderableVisualClipRef<'_>],
    same_track_pairs: &[SameTrackTransitionPair],
    all_video_track_ids: &[&str],
    visible_video_track_ids: &[&str],
    width: u32,
    height: u32,
    fps: u32,
    background_hex: Option<&str>,
    seg_start_ms: u32,
    seg_end_ms: u32,
    fingerprints: &BTreeMap<String, SourceFileFingerprint>,
) -> String {
    let mut hasher = StableSegmentHasher::new();
    hasher.update_str(PREVIEW_CACHE_HASH_SCHEMA_VERSION);
    hasher.update_u32(width);
    hasher.update_u32(height);
    hasher.update_u32(fps);
    hasher.update_str(background_hex.unwrap_or("#141518"));
    hasher.update_u32(seg_start_ms);
    hasher.update_u32(seg_end_ms);

    // Track ordering context affects adjustment clip targeting.
    hasher.update_usize(all_video_track_ids.len());
    for id in all_video_track_ids {
        hasher.update_str(id);
    }
    hasher.update_usize(visible_video_track_ids.len());
    for id in visible_video_track_ids {
        hasher.update_str(id);
    }

    // Visual clips overlapping [seg_start_ms, seg_end_ms) or paired in a transition overlapping it.
    let mut overlapping_transition_clip_ids: BTreeSet<&str> = BTreeSet::new();
    for pair in same_track_pairs {
        if ranges_overlap(
            pair.window_start_ms,
            pair.window_end_ms,
            seg_start_ms,
            seg_end_ms,
        ) {
            overlapping_transition_clip_ids.insert(pair.outgoing_clip_id.as_str());
            overlapping_transition_clip_ids.insert(pair.incoming_clip_id.as_str());
        }
    }

    hasher.update_str("VISUAL_CLIPS");
    for entry in renderable_visuals {
        let clip = entry.clip;
        let outgoing_pair = same_track_pairs
            .iter()
            .find(|pair| pair.track_id == entry.track.id && pair.outgoing_clip_id == clip.id);
        let visible_end_ms =
            visual_clip_visible_end_ms(clip.start_ms, clip.duration_ms, outgoing_pair);
        let overlaps = ranges_overlap(clip.start_ms, visible_end_ms, seg_start_ms, seg_end_ms)
            || overlapping_transition_clip_ids.contains(clip.id.as_str());
        if !overlaps {
            continue;
        }
        hasher.update_str(&entry.track.id);
        hasher.update_usize(entry.video_track_order);
        hasher.update_json(&entry.track.default_fit_mode);
        // Hash visual fields of the clip (intentionally ignoring audio-only gain/mute/fade fields
        // so tweaking audio volume never invalidates the video cache!).
        hasher.update_str(&clip.id);
        hasher.update_str(&clip.source_path);
        hasher.update_u32(clip.start_ms);
        hasher.update_u32(clip.duration_ms);
        hasher.update_u32(clip.source_in_ms);
        hasher.update_json(&clip.start_frame);
        hasher.update_json(&clip.duration_frames);
        hasher.update_json(&clip.source_in_frame);
        hasher.update_json(&clip.transform);
        hasher.update_json(&clip.adjustment);
        hasher.update_json(&clip.transition_in);
        hasher.update_json(&clip.keyframes);
        hasher.update_json(&clip.effects);
        hasher.update_json(&clip.fit_mode);
        hasher.update_json(&sequence.styled_transition_for_clip(&clip.id));
        hasher.update_json(&sequence.speed_ramp_for_clip(&clip.id));
        hasher.update_json(&sequence.clip_blend_mode(&clip.id));
        hasher.update_json(&sequence.clip_model3d(&clip.id));
        hasher.update_json(&sequence.clip_advanced_color(&clip.id));
        hasher.update_json(&sequence.clip_keyer(&clip.id));
        hasher.update_json(&sequence.clip_motion_tracking(&clip.id));
        hasher.update_json(&sequence.resolve_track_pin_for_clip(&clip.id));
        if let Some(seq_spec) = sequence.clip_image_sequence(&clip.id) {
            hasher.update_str("IMG_SEQ");
            hasher.update_json(seq_spec);
            for seq_path in seq_spec.all_referenced_paths() {
                if let Some(fp) = fingerprints.get(seq_path) {
                    hasher.update_str(&fp.path);
                    hasher.update_u64(fp.byte_len);
                    hasher.update_u64(fp.modified_unix_ms);
                } else {
                    hasher.update_str(seq_path);
                    hasher.update_str("NO_SEQ_FP");
                }
            }
        }
        hasher.update_json(&sequence.clip_transform_hierarchy(&clip.id));
        hasher.update_json(&sequence.resolve_clip_hierarchy(&clip.id));
        if let Some(lut_id) = sequence
            .clip_advanced_color(&clip.id)
            .and_then(|adv| adv.lut.as_ref())
            .and_then(|lut| lut.selected_lut_id.as_deref())
        {
            hasher.update_json(&sequence.custom_luts.get(lut_id));
        }
        if let Some(fp) = fingerprints.get(&clip.source_path) {
            hasher.update_str(&fp.path);
            hasher.update_u64(fp.byte_len);
            hasher.update_u64(fp.modified_unix_ms);
        } else {
            hasher.update_str("NO_FP");
        }
    }

    // Enabled non-neutral adjustment clips overlapping [seg_start_ms, seg_end_ms).
    hasher.update_str("ADJUSTMENTS");
    for adj in &sequence.adjustment_clips {
        if !adj.enabled || adj.is_neutral() {
            continue;
        }
        let adj_end = adj.start_ms.saturating_add(adj.duration_ms);
        if ranges_overlap(adj.start_ms, adj_end, seg_start_ms, seg_end_ms) {
            hasher.update_json(adj);
        }
    }

    // Enabled trim path overlays overlapping [seg_start_ms, seg_end_ms) + marker image fingerprints.
    hasher.update_str("TRIM_PATHS");
    let mut trim_paths: Vec<&TrimPathOverlay> = sequence
        .trim_paths
        .iter()
        .filter(|tp| {
            tp.enabled && ranges_overlap(tp.start_ms, tp.end_ms(), seg_start_ms, seg_end_ms)
        })
        .collect();
    trim_paths.sort_by_key(|tp| (tp.start_ms, tp.id.as_str()));
    for tp in trim_paths {
        hasher.update_json(tp);
        if tp.marker.kind == TrimPathMarkerKind::Image {
            if let Some(ref path) = tp.marker.image_path {
                if let Some(fp) = fingerprints.get(path) {
                    hasher.update_str(&fp.path);
                    hasher.update_u64(fp.byte_len);
                    hasher.update_u64(fp.modified_unix_ms);
                } else {
                    hasher.update_str("NO_MARKER_FP");
                }
            }
        }
    }

    // Enabled particle layers overlapping [seg_start_ms, seg_end_ms).
    hasher.update_str("PARTICLE_LAYERS");
    let mut particle_layers: Vec<&ParticleLayer> = sequence
        .particle_layers
        .iter()
        .filter(|layer| {
            layer.enabled
                && ranges_overlap(layer.start_ms, layer.end_ms(), seg_start_ms, seg_end_ms)
        })
        .collect();
    particle_layers.sort_by_key(|layer| (layer.start_ms, layer.id.as_str()));
    for layer in particle_layers {
        let relevant_overrides: Vec<&ParticleDensityOverride> = layer
            .density_overrides
            .iter()
            .filter(|ov| ranges_overlap(ov.start_ms, ov.end_ms, seg_start_ms, seg_end_ms))
            .collect();
        let scoped = ParticleLayer {
            density_overrides: relevant_overrides.into_iter().cloned().collect(),
            ..layer.clone()
        };
        hasher.update_json(&scoped);
    }

    // Shared 2.5D depth camera & per-clip depth planes (invalidate cache whenever camera/focus/Z changes).
    hasher.update_str("DEPTH_CAMERA");
    if let Some(ref cam) = sequence.depth_camera {
        if cam.enabled {
            hasher.update_json(cam);
            for (clip_id, plane) in &sequence.clip_depth_planes {
                if plane.enabled {
                    hasher.update_str(clip_id);
                    hasher.update_json(plane);
                }
            }
        }
    }

    // Renderable subtitle cues overlapping [seg_start_ms, seg_end_ms).
    hasher.update_str("SUBTITLES");
    hasher.update_json(&sequence.default_karaoke_subtitle);
    let mut cues: Vec<&SubtitleCue> = sequence
        .tracks
        .iter()
        .filter(|track| is_subtitle_track_renderable(track))
        .flat_map(|track| track.subtitle_cues.iter())
        .filter(|cue| ranges_overlap(cue.start_ms, cue.end_ms, seg_start_ms, seg_end_ms))
        .collect();
    cues.sort_by_key(|cue| (cue.start_ms, cue.end_ms, cue.id.as_str()));
    for cue in cues {
        hasher.update_json(cue);
    }

    hasher.finish_hex()
}

/// Deterministic, platform-independent 128-bit content hasher (dual-lane FNV-1a + SplitMix64
/// avalanche) producing a compact 32-character lowercase hex digest with zero external crates.
struct StableSegmentHasher {
    lane_a: u64,
    lane_b: u64,
}

impl StableSegmentHasher {
    fn new() -> Self {
        Self {
            lane_a: 0xcbf2_9ce4_8422_2325,
            lane_b: 0xaf63_dc4c_8601_ec8c,
        }
    }

    fn update_bytes(&mut self, bytes: &[u8]) {
        // Length-prefix every field to eliminate boundary collisions.
        let len_bytes = (bytes.len() as u64).to_le_bytes();
        self.mix_raw(&len_bytes);
        self.mix_raw(bytes);
    }

    fn mix_raw(&mut self, bytes: &[u8]) {
        for &b in bytes {
            self.lane_a ^= u64::from(b);
            self.lane_a = self.lane_a.wrapping_mul(0x0000_0100_0000_01b3);
            self.lane_b = self
                .lane_b
                .wrapping_add(u64::from(b).wrapping_mul(0x9e37_79b9_7f4a_7c15));
            self.lane_b = self
                .lane_b
                .rotate_left(17)
                .wrapping_mul(0xbf58_476d_1ce4_e5b9);
        }
    }

    fn update_str(&mut self, value: &str) {
        self.update_bytes(value.as_bytes());
    }

    fn update_u32(&mut self, value: u32) {
        self.update_bytes(&value.to_le_bytes());
    }

    fn update_u64(&mut self, value: u64) {
        self.update_bytes(&value.to_le_bytes());
    }

    fn update_usize(&mut self, value: usize) {
        self.update_u64(value as u64);
    }

    fn update_json<T: Serialize>(&mut self, value: &T) {
        if let Ok(serialized) = serde_json::to_vec(value) {
            self.update_bytes(&serialized);
        }
    }

    fn finish_hex(self) -> String {
        let a = splitmix64(self.lane_a ^ self.lane_b.rotate_left(29));
        let b = splitmix64(self.lane_b ^ a.rotate_right(19));
        format!("{a:016x}{b:016x}")
    }
}

fn splitmix64(mut x: u64) -> u64 {
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    x ^ (x >> 31)
}
