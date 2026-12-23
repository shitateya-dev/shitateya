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
const PREVIEW_CACHE_HASH_SCHEMA_VERSION: &str = "shitateya-preview-cache-v2";

/// Maximum lead-in kept natively when a complex clip (transition / speed ramp / animated keyframes)
/// starts before a segment boundary; longer clips are head-trimmed via keyframe resampling so
/// every 2s segment stays fast to render.
const MAX_NATIVE_LEAD_IN_MS: u32 = 2_000;

/// Sampling step (ms) when baking long keyframed clips cleanly at a segment boundary.
const KEYFRAME_RESAMPLE_STEP_MS: u32 = 100;

/// Pure metadata + content fingerprint of a source media file on disk, collected by the adapter layer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SourceFileFingerprint {
    pub path: String,
    pub byte_len: u64,
    pub modified_unix_ms: u64,
    #[serde(default)]
    pub content_hash: String,
}

/// Pure-domain streaming 128-bit content fingerprint hasher (zero external crates / zero I/O).
/// Adapters feed file chunks into this hasher so even same-name, same-size, same-mtime overwrites
/// invalidate cached segments, still frames, and audio decodes immediately.
pub struct ContentFingerprintHasher {
    inner: StableSegmentHasher,
}

impl Default for ContentFingerprintHasher {
    fn default() -> Self {
        Self::new()
    }
}

impl ContentFingerprintHasher {
    pub fn new() -> Self {
        Self {
            inner: StableSegmentHasher::new(),
        }
    }

    pub fn update(&mut self, bytes: &[u8]) {
        self.inner.mix_raw(bytes);
    }

    pub fn update_u64(&mut self, value: u64) {
        self.inner.update_u64(value);
    }

    pub fn finish_hex(self) -> String {
        self.inner.finish_hex()
    }
}

/// Computes a deterministic 128-bit hex content fingerprint from raw bytes.
pub fn compute_content_fingerprint_hex(bytes: &[u8]) -> String {
    let mut hasher = ContentFingerprintHasher::new();
    hasher.update_u64(bytes.len() as u64);
    hasher.update(bytes);
    hasher.finish_hex()
}

/// Validates that the leading header bytes of a cached `.mp4` segment begin with a valid
/// ISO BMFF `ftyp` box (rejecting 0-byte files, text garbage, and truncated non-zero corruption).
pub fn is_valid_mp4_header_bytes(header: &[u8]) -> bool {
    if header.len() < 16 {
        return false;
    }
    let box_size = u32::from_be_bytes([header[0], header[1], header[2], header[3]]);
    let box_type = &header[4..8];
    if box_type != b"ftyp" {
        return false;
    }
    if box_size == 1 {
        let ext_size = u64::from_be_bytes([
            header[8], header[9], header[10], header[11], header[12], header[13], header[14],
            header[15],
        ]);
        ext_size >= 16
    } else {
        box_size >= 16
    }
}

/// Parses a single top-level ISO BMFF box header (`8` bytes, or `16` bytes when `size == 1`)
/// against `remaining_bytes` in the file, returning `(fourcc, total_box_size)`.
/// Rejects invalid sizes, truncated boxes exceeding `remaining_bytes`, and non-ASCII FourCCs.
pub fn parse_mp4_box_header(header: &[u8], remaining_bytes: u64) -> Option<([u8; 4], u64)> {
    if header.len() < 8 || remaining_bytes < 8 {
        return None;
    }
    let size32 = u32::from_be_bytes([header[0], header[1], header[2], header[3]]);
    let fourcc = [header[4], header[5], header[6], header[7]];
    if !fourcc.iter().all(|b| b.is_ascii_graphic() || *b == b' ')
        || fourcc.iter().all(|b| *b == b' ')
    {
        return None;
    }
    let total_size = match size32 {
        0 => remaining_bytes,
        1 => {
            if header.len() < 16 || remaining_bytes < 16 {
                return None;
            }
            let size64 = u64::from_be_bytes([
                header[8], header[9], header[10], header[11], header[12], header[13], header[14],
                header[15],
            ]);
            if size64 < 16 {
                return None;
            }
            size64
        }
        n if n >= 8 => u64::from(n),
        _ => return None,
    };
    if total_size > remaining_bytes {
        return None;
    }
    Some((fourcc, total_size))
}

/// Dependency summary listing which visual source media files overlap a single cache segment.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SegmentSourceDependency {
    pub segment_index: u32,
    pub start_ms: u32,
    pub end_ms: u32,
    pub source_paths: Vec<String>,
    pub includes_compound_clip: bool,
}

/// Diff report summarizing selective cache invalidation between a plan before and after an edit
/// or source file overwrite.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CacheInvalidationReport {
    pub total_segments: u32,
    pub invalidated_indices: Vec<u32>,
    pub reused_indices: Vec<u32>,
    pub stale_hash_count: u32,
    pub cache_hit_ratio: f64,
    pub impacted_by_source: BTreeMap<String, Vec<u32>>,
}

/// Result of verifying that no active preview segment serves a stale hash or stale frame.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CacheStalenessCheck {
    pub checked_segments: u32,
    pub stale_segment_indices: Vec<u32>,
    pub stale_frame_count: u32,
    pub is_clean: bool,
}

/// Measured playback/export performance metrics for a single pass (baseline before edit vs after).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CacheMetricsSample {
    pub label: String,
    pub display_wait_ms: f64,
    pub dropped_frames: u32,
    pub peak_memory_mb: f64,
    pub export_duration_ms: f64,
    pub cached_segment_hits: u32,
    pub rendered_segment_count: u32,
    pub total_segment_count: u32,
}

impl CacheMetricsSample {
    pub fn cache_hit_ratio(&self) -> f64 {
        if self.total_segment_count == 0 {
            0.0
        } else {
            f64::from(self.cached_segment_hits.min(self.total_segment_count))
                / f64::from(self.total_segment_count)
        }
    }
}

/// Pre-defined performance budget thresholds evaluated against before/after cache measurements.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CacheBudgetThresholds {
    pub max_display_wait_ms: f64,
    pub max_dropped_frames: u32,
    pub max_peak_memory_mb: f64,
    pub max_export_duration_ms: f64,
    pub min_cache_hit_ratio_after_edit: f64,
    pub require_wait_improvement: bool,
}

impl CacheBudgetThresholds {
    /// Pre-defined acceptance budget for short-form timelines (~10s).
    pub fn default_short_form() -> Self {
        Self {
            max_display_wait_ms: 4_000.0,
            max_dropped_frames: 0,
            max_peak_memory_mb: 1_024.0,
            max_export_duration_ms: 10_000.0,
            min_cache_hit_ratio_after_edit: 0.50,
            require_wait_improvement: true,
        }
    }

    /// Pre-defined acceptance budget for long-form timelines (>= 60s).
    pub fn default_long_form() -> Self {
        Self {
            max_display_wait_ms: 6_000.0,
            max_dropped_frames: 1,
            max_peak_memory_mb: 1_536.0,
            max_export_duration_ms: 25_000.0,
            min_cache_hit_ratio_after_edit: 0.75,
            require_wait_improvement: true,
        }
    }
}

/// Per-metric before/after comparison verdict against the pre-defined budget.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CacheMetricVerdict {
    pub metric_key: String,
    pub label_ja: String,
    pub unit: String,
    pub before_value: f64,
    pub after_value: f64,
    pub budget_limit: f64,
    pub delta_value: f64,
    pub improvement_ratio: f64,
    pub within_budget: bool,
}

/// Structured performance benchmark comparison report (short-form / long-form).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CacheBenchmarkReport {
    pub profile: String,
    pub timeline_duration_ms: u32,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub before: CacheMetricsSample,
    pub after: CacheMetricsSample,
    pub budgets: CacheBudgetThresholds,
    pub verdicts: Vec<CacheMetricVerdict>,
    pub stale_frame_count: u32,
    pub passed: bool,
    pub summary_ja: String,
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
    } else if clamped == u32::MAX {
        clamped - 1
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

        let safe_project_id = is_safe_cache_identifier(&sequence.project_id);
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
            let media_url = (state == PreviewCacheSegmentState::Ready
                && safe_project_id
                && is_safe_cache_identifier(&hash))
            .then(|| build_preview_cache_media_url(&sequence.project_id, &hash));
            if media_url.is_some() {
                ready_count = ready_count.saturating_add(1);
            }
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

    /// Collects per-segment visual media dependencies (after compound-clip expansion) so callers
    /// and diagnostics UI can inspect exactly which segments reference each shared source file.
    pub fn collect_segment_dependencies(
        sequence: &TimelineSequence,
        segment_duration_ms: u32,
    ) -> Vec<SegmentSourceDependency> {
        let raw_rate = sequence.rational_fps();
        let compound_ranges: Vec<(u32, u32)> = collect_renderable_visual_clips(sequence)
            .into_iter()
            .filter(|entry| super::is_compound_source_path(&entry.clip.source_path))
            .map(|entry| {
                (
                    entry.clip.start_ms,
                    entry.clip.effective_end_ms_rational(raw_rate),
                )
            })
            .collect();

        let expanded = sequence.expanded_for_evaluation();
        let expanded_seq = expanded.as_ref();
        let rate = expanded_seq.rational_fps();
        let total_duration_ms = expanded_seq.total_duration_ms();
        let windows = partition_preview_segments(total_duration_ms, segment_duration_ms);
        let renderable_visuals = collect_renderable_visual_clips(expanded_seq);
        let transition_inputs: Vec<TrackClipTransitionInput<'_>> = renderable_visuals
            .iter()
            .map(|entry| TrackClipTransitionInput {
                track_id: entry.track.id.as_str(),
                clip_id: entry.clip.id.as_str(),
                start_ms: entry.clip.start_ms,
                duration_ms: entry.clip.duration_ms,
                transition_in: entry.clip.transition_in.as_ref(),
                styled_transition_in: expanded_seq.styled_transition_for_clip(&entry.clip.id),
            })
            .collect();
        let same_track_pairs = plan_same_track_transitions(&transition_inputs);

        windows
            .into_iter()
            .map(|(segment_index, start_ms, end_ms)| {
                let mut overlapping_transition_clip_ids: BTreeSet<&str> = BTreeSet::new();
                for pair in &same_track_pairs {
                    if ranges_overlap(pair.window_start_ms, pair.window_end_ms, start_ms, end_ms) {
                        overlapping_transition_clip_ids.insert(pair.outgoing_clip_id.as_str());
                        overlapping_transition_clip_ids.insert(pair.incoming_clip_id.as_str());
                    }
                }
                let mut paths = BTreeSet::new();
                for entry in &renderable_visuals {
                    let clip = entry.clip;
                    let outgoing_pair = same_track_pairs.iter().find(|pair| {
                        pair.track_id == entry.track.id && pair.outgoing_clip_id == clip.id
                    });
                    let visible_end_ms =
                        visual_clip_visible_end_ms(clip.start_ms, clip.duration_ms, outgoing_pair)
                            .max(clip.effective_end_ms_rational(rate));
                    let overlaps = ranges_overlap(clip.start_ms, visible_end_ms, start_ms, end_ms)
                        || overlapping_transition_clip_ids.contains(clip.id.as_str());
                    if overlaps {
                        if !clip.source_path.trim().is_empty() {
                            paths.insert(clip.source_path.clone());
                        }
                        if let Some(seq_spec) = expanded_seq.clip_image_sequence(&clip.id) {
                            for seq_path in seq_spec.all_referenced_paths() {
                                if !seq_path.trim().is_empty() {
                                    paths.insert(seq_path.to_string());
                                }
                            }
                        }
                        if let Some(matte) = expanded_seq.clip_track_matte(&clip.id) {
                            if matte.is_active() {
                                if let Some((_, matte_clip)) =
                                    expanded_seq.find_clip(matte.matte_clip_id.trim())
                                {
                                    if !matte_clip.source_path.trim().is_empty() {
                                        paths.insert(matte_clip.source_path.clone());
                                    }
                                    if let Some(seq_spec) =
                                        expanded_seq.clip_image_sequence(&matte_clip.id)
                                    {
                                        for seq_path in seq_spec.all_referenced_paths() {
                                            if !seq_path.trim().is_empty() {
                                                paths.insert(seq_path.to_string());
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                for tp in &expanded_seq.trim_paths {
                    if tp.enabled
                        && tp.marker.kind == TrimPathMarkerKind::Image
                        && ranges_overlap(tp.start_ms, tp.end_ms(), start_ms, end_ms)
                    {
                        if let Some(ref image_path) = tp.marker.image_path {
                            if !image_path.trim().is_empty() {
                                paths.insert(image_path.clone());
                            }
                        }
                    }
                }
                let includes_compound_clip = compound_ranges
                    .iter()
                    .any(|&(c_start, c_end)| ranges_overlap(c_start, c_end, start_ms, end_ms));

                SegmentSourceDependency {
                    segment_index,
                    start_ms,
                    end_ms,
                    source_paths: paths.into_iter().collect(),
                    includes_compound_clip,
                }
            })
            .collect()
    }

    /// Analyzes selective invalidation between `before` and `after` plans for `sequence_after`.
    /// Identifies invalidated vs reused segments and maps each changed source path to affected
    /// segment indices.
    pub fn analyze_invalidation(
        before: &PreviewCachePlan,
        after: &PreviewCachePlan,
        sequence_after: &TimelineSequence,
        changed_source_paths: &[String],
    ) -> CacheInvalidationReport {
        let before_hashes: BTreeMap<u32, &str> = before
            .segments
            .iter()
            .map(|seg| (seg.index, seg.hash.as_str()))
            .collect();

        let mut invalidated_indices = Vec::new();
        let mut reused_indices = Vec::new();
        for seg in &after.segments {
            match before_hashes.get(&seg.index) {
                Some(&prev_hash) if prev_hash == seg.hash.as_str() => {
                    reused_indices.push(seg.index);
                }
                _ => {
                    invalidated_indices.push(seg.index);
                }
            }
        }

        let dependencies =
            Self::collect_segment_dependencies(sequence_after, after.segment_duration_ms);
        let changed_set: BTreeSet<&str> = changed_source_paths.iter().map(String::as_str).collect();
        let reused_set: BTreeSet<u32> = reused_indices.iter().copied().collect();
        let mut impacted_by_source: BTreeMap<String, Vec<u32>> = BTreeMap::new();
        let mut stale_hash_count = 0_u32;

        for dep in &dependencies {
            let mut touches_changed = false;
            for src in &dep.source_paths {
                if changed_set.contains(src.as_str()) {
                    touches_changed = true;
                    impacted_by_source
                        .entry(src.clone())
                        .or_default()
                        .push(dep.segment_index);
                }
            }
            if touches_changed && reused_set.contains(&dep.segment_index) {
                stale_hash_count = stale_hash_count.saturating_add(1);
            }
        }

        let total_segments = after.segments.len() as u32;
        let cache_hit_ratio = if total_segments == 0 {
            1.0
        } else {
            (reused_indices.len() as f64) / f64::from(total_segments)
        };

        CacheInvalidationReport {
            total_segments,
            invalidated_indices,
            reused_indices,
            stale_hash_count,
            cache_hit_ratio,
            impacted_by_source,
        }
    }

    /// Verifies that every observed segment hash matches the authoritative `expected_plan`,
    /// reporting zero stale segments and zero stale frames when clean.
    pub fn verify_no_stale_segments(
        expected_plan: &PreviewCachePlan,
        observed_segment_hashes: &BTreeMap<u32, String>,
        frames_per_segment: u32,
    ) -> CacheStalenessCheck {
        let mut stale_segment_indices = Vec::new();
        let mut checked_segments = 0_u32;
        for seg in &expected_plan.segments {
            if let Some(observed) = observed_segment_hashes.get(&seg.index) {
                checked_segments = checked_segments.saturating_add(1);
                if observed != &seg.hash {
                    stale_segment_indices.push(seg.index);
                }
            }
        }
        let stale_frame_count =
            (stale_segment_indices.len() as u32).saturating_mul(frames_per_segment.max(1));
        CacheStalenessCheck {
            checked_segments,
            stale_frame_count,
            is_clean: stale_segment_indices.is_empty() && stale_frame_count == 0,
            stale_segment_indices,
        }
    }

    /// Evaluates before/after performance metrics against pre-defined [`CacheBudgetThresholds`].
    #[allow(clippy::too_many_arguments)]
    pub fn evaluate_benchmark_report(
        profile: impl Into<String>,
        timeline_duration_ms: u32,
        width: u32,
        height: u32,
        fps: u32,
        before: CacheMetricsSample,
        after: CacheMetricsSample,
        budgets: CacheBudgetThresholds,
        stale_frame_count: u32,
    ) -> CacheBenchmarkReport {
        let profile = profile.into();
        let safe_metric = |v: f64| if v.is_finite() { v } else { 0.0 };
        let safe_diff = |after_v: f64, before_v: f64| {
            let d = after_v - before_v;
            if d.is_finite() {
                d
            } else {
                0.0
            }
        };
        let safe_ratio = |before_v: f64, after_v: f64| {
            if before_v.is_finite() && after_v.is_finite() && before_v > 0.0 && after_v >= 0.0 {
                let r = (before_v - after_v) / before_v;
                if r.is_finite() {
                    r
                } else {
                    0.0
                }
            } else {
                0.0
            }
        };

        let before_wait_valid = before.display_wait_ms.is_finite() && before.display_wait_ms >= 0.0;
        let after_wait_valid = after.display_wait_ms.is_finite() && after.display_wait_ms >= 0.0;
        let max_wait_valid =
            budgets.max_display_wait_ms.is_finite() && budgets.max_display_wait_ms >= 0.0;
        let wait_improvement = safe_ratio(before.display_wait_ms, after.display_wait_ms);
        let wait_within_budget = before_wait_valid
            && after_wait_valid
            && max_wait_valid
            && after.display_wait_ms <= budgets.max_display_wait_ms
            && (!budgets.require_wait_improvement
                || before.display_wait_ms <= 0.0
                || after.display_wait_ms < before.display_wait_ms);

        let before_drops = f64::from(before.dropped_frames);
        let after_drops = f64::from(after.dropped_frames);
        let drops_within_budget = after.dropped_frames <= budgets.max_dropped_frames;

        let before_mem_valid = before.peak_memory_mb.is_finite() && before.peak_memory_mb >= 0.0;
        let after_mem_valid = after.peak_memory_mb.is_finite() && after.peak_memory_mb > 0.0;
        let max_mem_valid =
            budgets.max_peak_memory_mb.is_finite() && budgets.max_peak_memory_mb > 0.0;
        let mem_within_budget = before_mem_valid
            && after_mem_valid
            && max_mem_valid
            && after.peak_memory_mb <= budgets.max_peak_memory_mb;

        let before_export_valid =
            before.export_duration_ms.is_finite() && before.export_duration_ms >= 0.0;
        let after_export_valid =
            after.export_duration_ms.is_finite() && after.export_duration_ms > 0.0;
        let max_export_valid =
            budgets.max_export_duration_ms.is_finite() && budgets.max_export_duration_ms > 0.0;
        let export_within_budget = before_export_valid
            && after_export_valid
            && max_export_valid
            && after.export_duration_ms <= budgets.max_export_duration_ms;

        let before_hit_ratio = safe_metric(before.cache_hit_ratio());
        let after_hit_ratio = safe_metric(after.cache_hit_ratio());
        let before_hits_valid = before.cached_segment_hits <= before.total_segment_count;
        let after_hits_valid = after.cached_segment_hits <= after.total_segment_count;
        let min_hit_valid = budgets.min_cache_hit_ratio_after_edit.is_finite()
            && (0.0..=1.0).contains(&budgets.min_cache_hit_ratio_after_edit);
        let hit_ratio_within_budget = before_hits_valid
            && after_hits_valid
            && min_hit_valid
            && after_hit_ratio >= budgets.min_cache_hit_ratio_after_edit;

        let verdicts = vec![
            CacheMetricVerdict {
                metric_key: "display_wait_ms".to_string(),
                label_ja: "表示待ち時間".to_string(),
                unit: "ms".to_string(),
                before_value: safe_metric(before.display_wait_ms),
                after_value: safe_metric(after.display_wait_ms),
                budget_limit: safe_metric(budgets.max_display_wait_ms),
                delta_value: safe_diff(after.display_wait_ms, before.display_wait_ms),
                improvement_ratio: wait_improvement,
                within_budget: wait_within_budget,
            },
            CacheMetricVerdict {
                metric_key: "dropped_frames".to_string(),
                label_ja: "飛んだコマ数".to_string(),
                unit: "コマ".to_string(),
                before_value: before_drops,
                after_value: after_drops,
                budget_limit: f64::from(budgets.max_dropped_frames),
                delta_value: safe_diff(after_drops, before_drops),
                improvement_ratio: safe_ratio(before_drops, after_drops),
                within_budget: drops_within_budget,
            },
            CacheMetricVerdict {
                metric_key: "peak_memory_mb".to_string(),
                label_ja: "最大使用メモリ".to_string(),
                unit: "MB".to_string(),
                before_value: safe_metric(before.peak_memory_mb),
                after_value: safe_metric(after.peak_memory_mb),
                budget_limit: safe_metric(budgets.max_peak_memory_mb),
                delta_value: safe_diff(after.peak_memory_mb, before.peak_memory_mb),
                improvement_ratio: safe_ratio(before.peak_memory_mb, after.peak_memory_mb),
                within_budget: mem_within_budget,
            },
            CacheMetricVerdict {
                metric_key: "export_duration_ms".to_string(),
                label_ja: "納品映像書き出し時間".to_string(),
                unit: "ms".to_string(),
                before_value: safe_metric(before.export_duration_ms),
                after_value: safe_metric(after.export_duration_ms),
                budget_limit: safe_metric(budgets.max_export_duration_ms),
                delta_value: safe_diff(after.export_duration_ms, before.export_duration_ms),
                improvement_ratio: safe_ratio(before.export_duration_ms, after.export_duration_ms),
                within_budget: export_within_budget,
            },
            CacheMetricVerdict {
                metric_key: "cache_hit_ratio".to_string(),
                label_ja: "キャッシュ再利用率".to_string(),
                unit: "%".to_string(),
                before_value: before_hit_ratio * 100.0,
                after_value: after_hit_ratio * 100.0,
                budget_limit: safe_metric(budgets.min_cache_hit_ratio_after_edit * 100.0),
                delta_value: safe_diff(after_hit_ratio, before_hit_ratio) * 100.0,
                improvement_ratio: safe_diff(after_hit_ratio, before_hit_ratio),
                within_budget: hit_ratio_within_budget,
            },
        ];

        let passed = verdicts.iter().all(|v| v.within_budget) && stale_frame_count == 0;
        let summary_ja = if passed {
            format!(
                "許容範囲内（古い絵 0 コマ・待ち時間 {:.1}ms → {:.1}ms・ヒット率 {:.1}%）",
                before.display_wait_ms,
                after.display_wait_ms,
                after_hit_ratio * 100.0
            )
        } else {
            let failed_labels: Vec<&str> = verdicts
                .iter()
                .filter(|v| !v.within_budget)
                .map(|v| v.label_ja.as_str())
                .collect();
            if stale_frame_count > 0 {
                format!(
                    "要確認（古い絵 {} コマ検出 / 超過項目: {}）",
                    stale_frame_count,
                    if failed_labels.is_empty() {
                        "なし".to_string()
                    } else {
                        failed_labels.join("・")
                    }
                )
            } else {
                format!("許容範囲超過（対象: {}）", failed_labels.join("・"))
            }
        };

        CacheBenchmarkReport {
            profile,
            timeline_duration_ms,
            width,
            height,
            fps,
            before,
            after,
            budgets,
            verdicts,
            stale_frame_count,
            passed,
            summary_ja,
        }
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
                if !path.trim().is_empty() {
                    unique.insert(path.to_string());
                }
            }
        }
        if let Some(matte) = sequence.clip_track_matte(&entry.clip.id) {
            if matte.is_active() {
                if let Some((_, matte_clip)) = sequence.find_clip(matte.matte_clip_id.trim()) {
                    if !matte_clip.source_path.trim().is_empty() {
                        unique.insert(matte_clip.source_path.clone());
                    }
                    if let Some(seq_spec) = sequence.clip_image_sequence(&matte_clip.id) {
                        for path in seq_spec.all_referenced_paths() {
                            if !path.trim().is_empty() {
                                unique.insert(path.to_string());
                            }
                        }
                    }
                }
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
    let rate = sequence.rational_fps();
    let mut included_clip_ids: BTreeSet<&str> = BTreeSet::new();
    for entry in &renderable {
        let clip = entry.clip;
        let outgoing_pair = same_track_pairs
            .iter()
            .find(|pair| pair.track_id == entry.track.id && pair.outgoing_clip_id == clip.id);
        let visible_end_ms =
            visual_clip_visible_end_ms(clip.start_ms, clip.duration_ms, outgoing_pair)
                .max(clip.effective_end_ms_rational(rate));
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

                let has_image_sequence = sequence.clip_image_sequence(&clip.id).is_some();
                let can_advance_source = (!is_still_image_path(&sliced_clip.source_path)
                    || has_image_sequence)
                    && sliced_model3d.is_none();
                let raw_speed = sliced_clip.effective_speed();
                let speed = if raw_speed.is_finite() {
                    raw_speed.clamp(0.1, 8.0)
                } else {
                    1.0
                };
                if can_advance_source {
                    let source_advance = (f64::from(head_cut_ms) * speed).round().max(0.0) as u32;
                    sliced_clip.source_in_ms =
                        sliced_clip.source_in_ms.saturating_add(source_advance);
                }
                sliced_clip.start_ms = seg_start_ms;
                sliced_clip.duration_ms = target_dur_ms;
                if sliced_clip.has_frame_timing() {
                    let rate = sequence.rational_fps();
                    let seg_sf = rate.time_ms_to_frame(seg_start_ms);
                    let orig_range = clip.effective_frame_range_rational(rate);
                    let orig_sf = orig_range.map_or(seg_sf, |(sf, _)| sf);
                    let orig_end_f = orig_range.map_or(seg_sf.saturating_add(1), |(_, ef)| ef);
                    let rem_frames = orig_end_f.saturating_sub(seg_sf).max(1);
                    let target_frames = rate
                        .duration_ms_to_frame_count(target_dur_ms)
                        .min(rem_frames)
                        .max(1);
                    if can_advance_source {
                        if let Some(orig_sif) = clip.source_in_frame {
                            let head_frames = seg_sf.saturating_sub(orig_sf);
                            let src_adv_frames =
                                ((head_frames as f64) * speed).round().max(0.0) as u64;
                            sliced_clip.source_in_frame =
                                Some(orig_sif.saturating_add(src_adv_frames));
                        }
                    }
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
                    let target_frames = sequence
                        .rational_fps()
                        .duration_ms_to_frame_count(target_dur_ms)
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

    let origin_frames = sequence.rational_fps().time_ms_to_frame(origin_ms);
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

    let sliced_track_mattes: BTreeMap<String, _> = sequence
        .clip_track_mattes
        .iter()
        .filter(|(clip_id, _)| prepared_clips.contains_key(*clip_id))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();

    let mut source_fps_clip_ids: BTreeSet<String> = prepared_clips.keys().cloned().collect();
    for matte in sliced_track_mattes.values() {
        if matte.is_active() {
            source_fps_clip_ids.insert(matte.matte_clip_id.trim().to_string());
        }
    }
    let sliced_clip_source_fps = sequence
        .clip_source_fps
        .iter()
        .filter(|(clip_id, _)| source_fps_clip_ids.contains(*clip_id))
        .map(|(k, v)| (k.clone(), *v))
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
        clip_track_mattes: sliced_track_mattes,
        clip_scene_settings: BTreeMap::new(),
        clip_image_sequences: sliced_image_sequences,
        cel_timesheet: sequence.cel_timesheet.clone(),
        custom_luts: sequence.custom_luts.clone(),
        default_karaoke_subtitle: sequence.default_karaoke_subtitle.clone(),
        track_voice_cleanup: BTreeMap::new(),
        compound_definitions: BTreeMap::new(),
        compound_instance_metadata: BTreeMap::new(),
        edit_transactions: Vec::new(),
        fps_num: sequence.fps_num,
        fps_den: sequence.fps_den,
        drop_frame_timecode: sequence.drop_frame_timecode,
        clip_source_fps: sliced_clip_source_fps,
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
            let mut last_in_window_out_idx: Option<usize> = None;
            for kf in &prop_kfs {
                if kf.time_ms >= window_start_local_ms && kf.time_ms <= window_end_local_ms {
                    let mut shifted = (*kf).clone();
                    shifted.time_ms = kf.time_ms.saturating_sub(window_start_local_ms);
                    last_in_window_out_idx = Some(out.len());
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
                            if let Some(tail_idx) = last_in_window_out_idx {
                                // Preserve [prev, tail_start] easing when prev was Linear and
                                // tail_start carried the incoming easing (resolve_segment_easing).
                                if tail_idx > 0
                                    && out[tail_idx - 1].easing == EasingKind::Linear
                                    && tail_start.easing != EasingKind::Linear
                                    && tail_start.easing != EasingKind::Hold
                                {
                                    let prev_local_ms = out[tail_idx - 1].time_ms;
                                    let prev_abs_ms =
                                        window_start_local_ms.saturating_add(prev_local_ms);
                                    let mut inserted = Vec::new();
                                    let mut t_abs =
                                        prev_abs_ms.saturating_add(KEYFRAME_RESAMPLE_STEP_MS);
                                    while t_abs < tail_start.time_ms {
                                        if let Some(val) = clip.evaluate_property(prop, t_abs) {
                                            inserted.push(KeyframeSpec {
                                                id: format!("seg_kf_{prop_code}_{sample_idx}"),
                                                property: prop,
                                                time_ms: t_abs
                                                    .saturating_sub(window_start_local_ms),
                                                value: val,
                                                easing: EasingKind::Linear,
                                            });
                                            sample_idx = sample_idx.saturating_add(1);
                                        }
                                        t_abs = t_abs.saturating_add(KEYFRAME_RESAMPLE_STEP_MS);
                                    }
                                    out[tail_idx].easing = EasingKind::Linear;
                                    if !inserted.is_empty() {
                                        out.splice(tail_idx..tail_idx, inserted);
                                    }
                                } else {
                                    out[tail_idx].easing = EasingKind::Linear;
                                }
                            }
                            let mut t_abs =
                                tail_start.time_ms.saturating_add(KEYFRAME_RESAMPLE_STEP_MS);
                            while t_abs < window_end_local_ms {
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
            } else if let Some(pair) = prop_kfs.windows(2).find(|p| {
                p[0].time_ms <= window_start_local_ms && window_start_local_ms < p[1].time_ms
            }) {
                let span_easing = resolve_segment_easing(pair[0].easing, pair[1].easing);
                if span_easing != EasingKind::Hold && window_duration_ms > 0 {
                    if let Some(end_val) = clip.evaluate_property(prop, window_end_local_ms) {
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

            // Build ordered boundary keyframes inside [window_start_local_ms, window_end_local_ms].
            let mut knots: Vec<Model3dCameraKeyframeSpec> = Vec::new();
            let has_exact_start = sorted.iter().any(|kf| kf.time_ms == window_start_local_ms);
            if !has_exact_start {
                knots.push(Model3dCameraKeyframeSpec {
                    time_ms: 0,
                    position: start_eval.position,
                    target: start_eval.target,
                    fov_y_deg: start_eval.fov_y_deg,
                    roll_deg: start_eval.roll_deg,
                    easing: EasingKind::Linear,
                    hold: active_hold,
                });
            }
            for kf in &sorted {
                if kf.time_ms >= window_start_local_ms && kf.time_ms <= window_end_local_ms {
                    let mut cloned = (*kf).clone();
                    cloned.time_ms = kf.time_ms.saturating_sub(window_start_local_ms);
                    knots.push(cloned);
                }
            }

            let mut resampled: Vec<Model3dCameraKeyframeSpec> = Vec::new();
            for (idx, knot) in knots.iter().enumerate() {
                let next_t = knots
                    .get(idx + 1)
                    .map_or(window_duration_ms, |next| next.time_ms);
                if knot.hold {
                    let mut held = knot.clone();
                    held.easing = EasingKind::Linear;
                    resampled.push(held);
                    continue;
                }
                let mut cur = knot.clone();
                cur.easing = EasingKind::Linear;
                resampled.push(cur);

                // Resample smooth non-hold spans up to `next_t` (exclusive when a knot follows,
                // inclusive of `window_duration_ms` when extending to the window tail).
                let has_next_knot = idx + 1 < knots.len();
                let mut t = knot.time_ms.saturating_add(KEYFRAME_RESAMPLE_STEP_MS);
                while t < next_t {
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
                    t = t.saturating_add(KEYFRAME_RESAMPLE_STEP_MS);
                }
                if !has_next_knot && knot.time_ms < window_duration_ms {
                    let eval = spec.evaluate_camera_at_ms(f64::from(window_end_local_ms));
                    resampled.push(Model3dCameraKeyframeSpec {
                        time_ms: window_duration_ms,
                        position: eval.position,
                        target: eval.target,
                        fov_y_deg: eval.fov_y_deg,
                        roll_deg: eval.roll_deg,
                        easing: EasingKind::Linear,
                        hold: false,
                    });
                }
            }
            out.camera_keyframes = resampled;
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
    let rate = sequence.rational_fps();
    hasher.update_u32(fps);
    hasher.update_u32(rate.num);
    hasher.update_u32(rate.den);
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
    let mut overlapping_visual_clip_ids: BTreeSet<&str> = BTreeSet::new();
    for entry in renderable_visuals {
        let clip = entry.clip;
        let outgoing_pair = same_track_pairs
            .iter()
            .find(|pair| pair.track_id == entry.track.id && pair.outgoing_clip_id == clip.id);
        let visible_end_ms =
            visual_clip_visible_end_ms(clip.start_ms, clip.duration_ms, outgoing_pair)
                .max(clip.effective_end_ms_rational(rate));
        let overlaps = ranges_overlap(clip.start_ms, visible_end_ms, seg_start_ms, seg_end_ms)
            || overlapping_transition_clip_ids.contains(clip.id.as_str());
        if !overlaps {
            continue;
        }
        overlapping_visual_clip_ids.insert(clip.id.as_str());
        hasher.update_str(&entry.track.id);
        hasher.update_usize(entry.video_track_order);
        hasher.update_json(&entry.track.default_fit_mode);
        // Hash visual fields of the clip (intentionally ignoring audio-only gain/mute/fade fields
        // so tweaking audio volume never invalidates the video cache!).
        hasher.update_str(&clip.id);
        hasher.update_u32(clip.start_ms);
        hasher.update_u32(clip.duration_ms);
        hasher.update_u32(clip.source_in_ms);
        hasher.update_json(&clip.start_frame);
        hasher.update_json(&clip.duration_frames);
        hasher.update_json(&clip.source_in_frame);
        if let Some(src_fps) = sequence.clip_source_fps(&clip.id) {
            hasher.update_str("SOURCE_FPS");
            hasher.update_u32(src_fps.num);
            hasher.update_u32(src_fps.den);
        }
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
                    if !fp.content_hash.is_empty() {
                        hasher.update_str("SEQ_FP_CONTENT");
                        hasher.update_u64(fp.byte_len);
                        hasher.update_str(&fp.content_hash);
                    } else {
                        hasher.update_str("SEQ_FP_META");
                        hasher.update_str(&fp.path);
                        hasher.update_u64(fp.byte_len);
                        hasher.update_u64(fp.modified_unix_ms);
                    }
                } else {
                    hasher.update_str(seq_path);
                    hasher.update_str("NO_SEQ_FP");
                }
            }
        }
        hasher.update_json(&sequence.clip_transform_hierarchy(&clip.id));
        hasher.update_json(&sequence.resolve_clip_hierarchy(&clip.id));
        hasher.update_json(&sequence.clip_track_matte(&clip.id));
        if let Some(matte) = sequence.clip_track_matte(&clip.id) {
            if matte.is_active() {
                if let Some((matte_track, matte_clip)) =
                    sequence.find_clip(matte.matte_clip_id.trim())
                {
                    hasher.update_json(&matte_track.default_fit_mode);
                    hasher.update_json(matte_clip);
                    if let Some(src_fps) = sequence.clip_source_fps(&matte_clip.id) {
                        hasher.update_str("MATTE_SOURCE_FPS");
                        hasher.update_u32(src_fps.num);
                        hasher.update_u32(src_fps.den);
                    }
                    hasher.update_json(&sequence.styled_transition_for_clip(&matte_clip.id));
                    hasher.update_json(&sequence.speed_ramp_for_clip(&matte_clip.id));
                    hasher.update_json(&sequence.clip_blend_mode(&matte_clip.id));
                    hasher.update_json(&sequence.clip_model3d(&matte_clip.id));
                    hasher.update_json(&sequence.clip_keyer(&matte_clip.id));
                    hasher.update_json(&sequence.clip_advanced_color(&matte_clip.id));
                    hasher.update_json(&sequence.clip_motion_tracking(&matte_clip.id));
                    hasher.update_json(&sequence.resolve_track_pin_for_clip(&matte_clip.id));
                    hasher.update_json(&sequence.clip_transform_hierarchy(&matte_clip.id));
                    hasher.update_json(&sequence.resolve_clip_hierarchy(&matte_clip.id));
                    if let Some(seq_spec) = sequence.clip_image_sequence(&matte_clip.id) {
                        hasher.update_str("MATTE_IMG_SEQ");
                        hasher.update_json(seq_spec);
                        for seq_path in seq_spec.all_referenced_paths() {
                            if let Some(fp) = fingerprints.get(seq_path) {
                                if !fp.content_hash.is_empty() {
                                    hasher.update_str("MATTE_SEQ_FP_CONTENT");
                                    hasher.update_u64(fp.byte_len);
                                    hasher.update_str(&fp.content_hash);
                                } else {
                                    hasher.update_str("MATTE_SEQ_FP_META");
                                    hasher.update_str(&fp.path);
                                    hasher.update_u64(fp.byte_len);
                                    hasher.update_u64(fp.modified_unix_ms);
                                }
                            } else {
                                hasher.update_str(seq_path);
                                hasher.update_str("NO_MATTE_SEQ_FP");
                            }
                        }
                    }
                    if let Some(lut_id) = sequence
                        .clip_advanced_color(&matte_clip.id)
                        .and_then(|adv| adv.lut.as_ref())
                        .and_then(|lut| lut.selected_lut_id.as_deref())
                    {
                        hasher.update_json(&sequence.custom_luts.get(lut_id));
                    }
                    if let Some(fp) = fingerprints.get(&matte_clip.source_path) {
                        if !fp.content_hash.is_empty() {
                            hasher.update_str("MATTE_FP_CONTENT");
                            hasher.update_u64(fp.byte_len);
                            hasher.update_str(&fp.content_hash);
                        } else {
                            hasher.update_str("MATTE_FP_META");
                            hasher.update_str(&matte_clip.source_path);
                            hasher.update_str(&fp.path);
                            hasher.update_u64(fp.byte_len);
                            hasher.update_u64(fp.modified_unix_ms);
                        }
                    } else {
                        hasher.update_str("NO_MATTE_FP");
                        hasher.update_str(&matte_clip.source_path);
                    }
                }
            }
        }
        if let Some(lut_id) = sequence
            .clip_advanced_color(&clip.id)
            .and_then(|adv| adv.lut.as_ref())
            .and_then(|lut| lut.selected_lut_id.as_deref())
        {
            hasher.update_json(&sequence.custom_luts.get(lut_id));
        }
        if let Some(fp) = fingerprints.get(&clip.source_path) {
            if !fp.content_hash.is_empty() {
                // Content-addressed identity: immune to symlink/portable-path remapping on `.sht` reopen,
                // yet immediately invalidates on same-name/same-size/same-mtime overwrites.
                hasher.update_str("FP_CONTENT");
                hasher.update_u64(fp.byte_len);
                hasher.update_str(&fp.content_hash);
            } else {
                hasher.update_str("FP_META");
                hasher.update_str(&clip.source_path);
                hasher.update_str(&fp.path);
                hasher.update_u64(fp.byte_len);
                hasher.update_u64(fp.modified_unix_ms);
            }
        } else {
            hasher.update_str("NO_FP");
            hasher.update_str(&clip.source_path);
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
                    if !fp.content_hash.is_empty() {
                        hasher.update_str("MARKER_FP_CONTENT");
                        hasher.update_u64(fp.byte_len);
                        hasher.update_str(&fp.content_hash);
                    } else {
                        hasher.update_str("MARKER_FP_META");
                        hasher.update_str(&fp.path);
                        hasher.update_u64(fp.byte_len);
                        hasher.update_u64(fp.modified_unix_ms);
                    }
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
            .filter(|ov| ov.end_ms > layer.start_ms && ov.start_ms < seg_end_ms)
            .collect();
        let scoped = ParticleLayer {
            density_overrides: relevant_overrides.into_iter().cloned().collect(),
            ..layer.clone()
        };
        hasher.update_json(&scoped);
    }

    // Shared 2.5D depth camera & per-clip depth planes scoped to clips overlapping this segment.
    hasher.update_str("DEPTH_CAMERA");
    if let Some(ref cam) = sequence.depth_camera {
        if cam.enabled {
            hasher.update_json(cam);
            for (clip_id, plane) in &sequence.clip_depth_planes {
                if plane.enabled && overlapping_visual_clip_ids.contains(clip_id.as_str()) {
                    hasher.update_str(clip_id);
                    hasher.update_json(plane);
                }
            }
        }
    }

    // Renderable subtitle cues overlapping [seg_start_ms, seg_end_ms), preserving track identity & z-order.
    hasher.update_str("SUBTITLES");
    hasher.update_json(&sequence.default_karaoke_subtitle);
    let mut sub_order = 0usize;
    for track in &sequence.tracks {
        if !is_subtitle_track_renderable(track) {
            continue;
        }
        let mut cues: Vec<&SubtitleCue> = track
            .subtitle_cues
            .iter()
            .filter(|cue| ranges_overlap(cue.start_ms, cue.end_ms, seg_start_ms, seg_end_ms))
            .collect();
        if cues.is_empty() {
            continue;
        }
        hasher.update_usize(sub_order);
        hasher.update_str(&track.id);
        cues.sort_by_key(|cue| (cue.start_ms, cue.end_ms, cue.id.as_str()));
        for cue in cues {
            hasher.update_json(cue);
        }
        sub_order += 1;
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
        match serde_json::to_vec(value) {
            Ok(serialized) => self.update_bytes(&serialized),
            Err(_) => self.update_bytes(b"__JSON_SERIALIZE_ERROR__"),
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
