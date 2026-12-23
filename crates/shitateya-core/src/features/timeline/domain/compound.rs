//! 1-level nested Compound Clip domain model, validation, editing, and evaluation flattening
//! (Issue #477 — Adobe Premiere Pro style nested sequence re-editing).
//!
//! Pure domain module: zero I/O, zero FFmpeg, zero UI dependencies.
//!
//! ## Design Invariants
//! - Only **1-level nesting** (parent timeline -> compound clip -> leaf clips) is allowed.
//!   Self-references and 2nd-level nested compound clips are rejected by domain validation.
//! - Parent proxy clips reference a [`CompoundClipDefinition`] via canonical
//!   `compound://<compound_id>` `source_path`, keeping `.sht` persistence 100% backward compatible
//!   with legacy projects (`#[serde(default, skip_serializing_if = "BTreeMap::is_empty")]`).
//! - [`TimelineSequence::expanded_for_evaluation`] flattens compound clips into a single
//!   authoritative leaf-clip [`TimelineSequence`] consumed identically by preview frame rendering,
//!   Smart Render Cache hashing/slicing, FFmpeg MP4 export, audio mixdown, and preflight checks.
//! - Optional scene setting references ([`ClipSceneSettingRefs`]: characters, location, costume)
//!   travel with each clip across nesting, `.sht` save/reopen, internal editing, undo/redo, and
//!   decomposition without requiring any setting registry to be present.

use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use super::advanced_color::ClipAdvancedColorSpec;
use super::audio_dsp::ClipAudioDspSpec;
use super::image_sequence::ImageSequenceClipSpec;
use super::keying::ClipKeyerSpec;
use super::model3d::Model3dClipSpec;
use super::motion_tracking::{ClipMotionTrackingSpec, MotionTrackPinSpec};
use super::pro_edits::{AdjustmentClip, AudioSplitEdit, SpeedRampSpec, StyledTransitionSpec};
use super::rational_time::RationalFps;
use super::visibility::is_visual_track_renderable;
use super::{
    is_still_image_path, resolve_segment_easing, validate_audio_gain_db, ClipColorAdjustment,
    ClipFitMode, ClipTransform, EasingKind, KeyframeProperty, KeyframeSpec, SubtitleCue,
    TimelineBlendMode, TimelineClip, TimelineError, TimelineSequence, TimelineTrack, TrackKind,
    MAX_AUDIO_GAIN_DB, MIN_AUDIO_GAIN_DB,
};

/// Canonical `source_path` URI prefix for compound proxy clips on a parent timeline.
pub const COMPOUND_SOURCE_PREFIX: &str = "compound://";

fn default_compound_revision() -> u32 {
    1
}

/// Returns `true` when `source_path` denotes a compound clip proxy reference (`compound://<id>`).
pub fn is_compound_source_path(source_path: &str) -> bool {
    source_path.trim().starts_with(COMPOUND_SOURCE_PREFIX)
}

/// Extracts the compound clip definition ID from a `compound://<id>` source path.
pub fn extract_compound_id(source_path: &str) -> Option<&str> {
    let trimmed = source_path.trim();
    let rest = trimmed.strip_prefix(COMPOUND_SOURCE_PREFIX)?.trim();
    (!rest.is_empty()).then_some(rest)
}

/// Optional story/production setting references attached to a single cut/clip
/// (characters, location, costume, adopted setting version, and per-usage costume override).
/// Omitted on legacy `.sht` projects.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct ClipSceneSettingRefs {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub character_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub location_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub costume_id: Option<String>,
    /// Adopted production-setting revision/version tag (e.g., `"ep1-v1"`, `"ep1-trailer-v2"`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub setting_version: Option<String>,
    /// Usage-specific costume exception (e.g., `"予告専用ジャケット"`), isolated from shared scenes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub costume_override: Option<String>,
}

impl ClipSceneSettingRefs {
    /// Trims whitespace, removes empty identifiers, and deduplicates `character_ids` in order.
    pub fn normalized(mut self) -> Self {
        let mut seen = BTreeSet::new();
        self.character_ids = self
            .character_ids
            .into_iter()
            .map(|id| id.trim().to_string())
            .filter(|id| !id.is_empty() && seen.insert(id.clone()))
            .collect();
        self.location_id = self
            .location_id
            .map(|id| id.trim().to_string())
            .filter(|id| !id.is_empty());
        self.costume_id = self
            .costume_id
            .map(|id| id.trim().to_string())
            .filter(|id| !id.is_empty());
        self.setting_version = self
            .setting_version
            .map(|ver| ver.trim().to_string())
            .filter(|ver| !ver.is_empty());
        self.costume_override = self
            .costume_override
            .map(|ovr| ovr.trim().to_string())
            .filter(|ovr| !ovr.is_empty());
        self
    }

    pub fn is_empty(&self) -> bool {
        self.character_ids.iter().all(|id| id.trim().is_empty())
            && self
                .location_id
                .as_deref()
                .is_none_or(|id| id.trim().is_empty())
            && self
                .costume_id
                .as_deref()
                .is_none_or(|id| id.trim().is_empty())
            && self
                .setting_version
                .as_deref()
                .is_none_or(|ver| ver.trim().is_empty())
            && self
                .costume_override
                .as_deref()
                .is_none_or(|ovr| ovr.trim().is_empty())
    }

    /// Merges an instance-level override onto base setting references without mutating the base.
    pub fn merge_override(&self, instance_override: &ClipSceneSettingRefs) -> Self {
        let mut merged = self.clone();
        if !instance_override.character_ids.is_empty() {
            merged.character_ids = instance_override.character_ids.clone();
        }
        if instance_override.location_id.is_some() {
            merged.location_id = instance_override.location_id.clone();
        }
        if instance_override.costume_id.is_some() {
            merged.costume_id = instance_override.costume_id.clone();
        }
        if instance_override.setting_version.is_some() {
            merged.setting_version = instance_override.setting_version.clone();
        }
        if instance_override.costume_override.is_some() {
            merged.costume_override = instance_override.costume_override.clone();
        }
        merged.normalized()
    }
}

/// Optional per-instance metadata attached to a placed compound proxy clip (usage role & episode).
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct CompoundInstanceMeta {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage_label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub episode_label: Option<String>,
}

impl CompoundInstanceMeta {
    pub fn normalized(mut self) -> Self {
        self.usage_label = self
            .usage_label
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        self.episode_label = self
            .episode_label
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        self
    }

    pub fn is_empty(&self) -> bool {
        self.usage_label
            .as_deref()
            .is_none_or(|s| s.trim().is_empty())
            && self
                .episode_label
                .as_deref()
                .is_none_or(|s| s.trim().is_empty())
    }
}

/// One placed proxy instance of a [`CompoundClipDefinition`] on the parent timeline.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CompoundClipUsage {
    pub track_id: String,
    pub clip_id: String,
    pub clip_name: String,
    pub start_ms: u32,
    pub duration_ms: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage_label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub episode_label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scene_settings: Option<ClipSceneSettingRefs>,
}

/// Impact preview returned before editing a shared compound clip (which placements and episodes
/// will receive updates vs remain isolated).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CompoundClipImpactSummary {
    pub compound_id: String,
    pub compound_name: String,
    pub is_shared: bool,
    pub usage_count: usize,
    pub affected_episodes: Vec<String>,
    pub usages: Vec<CompoundClipUsage>,
}

/// Parameters for placing a linked (shared-reference) instance of an existing compound clip.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct PlaceCompoundReferenceSpec {
    pub compound_id: String,
    pub target_track_id: String,
    pub start_ms: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clip_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage_label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub episode_label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scene_settings: Option<ClipSceneSettingRefs>,
}

/// Parameters for creating an independent (unlinked) copy of an existing compound clip and placing
/// it on the parent timeline so edits to the shared original never alter this copy.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct DuplicateCompoundIndependentSpec {
    pub source_compound_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_clip_id: Option<String>,
    pub target_track_id: String,
    pub start_ms: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub new_compound_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub new_clip_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage_label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub episode_label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scene_settings_override: Option<ClipSceneSettingRefs>,
}

/// Detects whether adding a reference `target_compound_id -> candidate_child_compound_id` would
/// introduce a direct (`A -> A`) or transitive (`A -> B -> ... -> A`) cycle across definitions.
pub fn detect_compound_cycle(
    definitions: &BTreeMap<String, CompoundClipDefinition>,
    target_compound_id: &str,
    candidate_child_compound_id: &str,
) -> Option<Vec<String>> {
    let target = target_compound_id.trim();
    let candidate = candidate_child_compound_id.trim();
    if target.is_empty() || candidate.is_empty() {
        return None;
    }
    if target == candidate {
        return Some(vec![target.to_string(), candidate.to_string()]);
    }
    let mut visited = BTreeSet::new();
    let mut parents: BTreeMap<String, String> = BTreeMap::new();
    let mut stack: Vec<String> = vec![candidate.to_string()];
    while let Some(current) = stack.pop() {
        if !visited.insert(current.clone()) {
            continue;
        }
        let Some(def) = definitions.get(&current) else {
            continue;
        };
        for track in &def.tracks {
            for clip in &track.clips {
                let Some(next_cid) = clip.compound_clip_id() else {
                    continue;
                };
                if next_cid == target {
                    let mut cycle_path = vec![target.to_string()];
                    let mut cursor = current;
                    loop {
                        cycle_path.push(cursor.clone());
                        if let Some(prev) = parents.get(&cursor) {
                            cursor = prev.clone();
                        } else {
                            break;
                        }
                    }
                    cycle_path.push(target.to_string());
                    cycle_path.reverse();
                    return Some(cycle_path);
                }
                if !visited.contains(next_cid) {
                    parents
                        .entry(next_cid.to_string())
                        .or_insert_with(|| current.clone());
                    stack.push(next_cid.to_string());
                }
            }
        }
    }
    None
}

/// Identifies a clip on a specific track for compound creation or decomposition results.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CompoundClipSelectionRef {
    pub track_id: String,
    pub clip_id: String,
}

/// Parameters for grouping selected parent clips into a 1-level compound clip.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct CreateCompoundClipSpec {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compound_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub selections: Vec<CompoundClipSelectionRef>,
}

/// Partial update applied to an individual leaf clip inside a [`CompoundClipDefinition`].
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct NestedClipPatch {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_ms: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_in_ms: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transform: Option<ClipTransform>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub adjustment: Option<ClipColorAdjustment>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub muted: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub volume_db: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audio_gain_db: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fit_mode: Option<Option<ClipFitMode>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scene_settings: Option<Option<ClipSceneSettingRefs>>,
}

/// Authoritative 1-level nested compound clip definition persisted in `.sht`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CompoundClipDefinition {
    pub id: String,
    pub name: String,
    pub duration_ms: u32,
    pub tracks: Vec<TimelineTrack>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub adjustment_clips: Vec<AdjustmentClip>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub audio_split_edits: Vec<AudioSplitEdit>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub speed_ramps: Vec<SpeedRampSpec>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub styled_transitions: Vec<StyledTransitionSpec>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub clip_blend_modes: BTreeMap<String, TimelineBlendMode>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub clip_audio_dsp: BTreeMap<String, ClipAudioDspSpec>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub clip_model3d: BTreeMap<String, Model3dClipSpec>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub clip_scene_overlays: BTreeMap<String, Vec<serde_json::Value>>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub clip_advanced_color: BTreeMap<String, ClipAdvancedColorSpec>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub clip_keyers: BTreeMap<String, ClipKeyerSpec>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub clip_motion_tracking: BTreeMap<String, ClipMotionTrackingSpec>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub clip_scene_settings: BTreeMap<String, ClipSceneSettingRefs>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub clip_image_sequences: BTreeMap<String, ImageSequenceClipSpec>,
    #[serde(default = "default_compound_revision")]
    pub revision: u32,
}

impl CompoundClipDefinition {
    /// Validates internal tracks, side-tables, and strictly enforces the 1-level nesting invariant
    /// (rejecting self-references and 2nd-level nested compound clips).
    pub fn validate(&self, expected_id: &str) -> Result<(), TimelineError> {
        let trimmed_id = self.id.trim();
        if trimmed_id.is_empty() || self.id != expected_id || trimmed_id != self.id {
            return Err(TimelineError::InvalidSpec(format!(
                "CompoundClipDefinition id '{}' does not match key '{expected_id}'",
                self.id
            )));
        }
        if self.name.trim().is_empty() {
            return Err(TimelineError::InvalidSpec(format!(
                "CompoundClipDefinition '{expected_id}' name must not be empty"
            )));
        }
        if self.duration_ms == 0 {
            return Err(TimelineError::InvalidSpec(format!(
                "CompoundClipDefinition '{expected_id}' duration_ms must be positive"
            )));
        }
        let mut seen_track_ids = BTreeSet::new();
        let mut seen_clip_ids = BTreeSet::new();
        for track in &self.tracks {
            let trimmed_track_id = track.id.trim();
            if trimmed_track_id.is_empty() {
                return Err(TimelineError::InvalidSpec(format!(
                    "CompoundClipDefinition '{expected_id}' contains a track with empty id"
                )));
            }
            if !seen_track_ids.insert(trimmed_track_id) {
                return Err(TimelineError::InvalidSpec(format!(
                    "Duplicate track id '{trimmed_track_id}' inside compound clip '{expected_id}'"
                )));
            }
            track.validate()?;
            for clip in &track.clips {
                if clip.is_compound_clip() {
                    let Some(nested_id) = clip.compound_clip_id() else {
                        return Err(TimelineError::InvalidSpec(format!(
                            "場面「{}」内の複合クリップ参照 '{}' は識別子が空のため反映できません",
                            self.name, clip.source_path
                        )));
                    };
                    if nested_id == expected_id {
                        return Err(TimelineError::InvalidSpec(format!(
                            "場面「{}」を自分自身の中へ入れると循環するため反映できません (1-level nesting only)",
                            self.name
                        )));
                    }
                    return Err(TimelineError::InvalidSpec(format!(
                        "場面「{}」の中へ別の複合クリップ '{}' は入れられません (1-level nesting only)",
                        self.name, nested_id
                    )));
                }
                if !seen_clip_ids.insert(clip.id.as_str()) {
                    return Err(TimelineError::InvalidSpec(format!(
                        "Duplicate clip id '{}' inside compound clip '{expected_id}'",
                        clip.id
                    )));
                }
            }
        }
        for adjustment in &self.adjustment_clips {
            adjustment.validate()?;
        }
        for split_edit in &self.audio_split_edits {
            split_edit.validate()?;
        }
        for ramp in &self.speed_ramps {
            ramp.validate()?;
        }
        for styled in &self.styled_transitions {
            styled.validate()?;
        }
        for (clip_id, dsp) in &self.clip_audio_dsp {
            let max_dur = self
                .find_clip(clip_id)
                .map_or(u32::MAX, |(_, clip)| clip.duration_ms);
            dsp.validate(max_dur)?;
        }
        for spec in self.clip_model3d.values() {
            spec.validate()?;
        }
        for spec in self.clip_advanced_color.values() {
            spec.validate()?;
        }
        for spec in self.clip_keyers.values() {
            spec.validate()?;
        }
        for spec in self.clip_motion_tracking.values() {
            spec.validate()?;
        }
        for spec in self.clip_image_sequences.values() {
            spec.validate()?;
        }
        Ok(())
    }

    pub fn find_clip(&self, clip_id: &str) -> Option<(&TimelineTrack, &TimelineClip)> {
        for track in &self.tracks {
            if let Some(clip) = track.clips.iter().find(|c| c.id == clip_id) {
                return Some((track, clip));
            }
        }
        None
    }

    pub fn clip_scene_settings(&self, clip_id: &str) -> Option<&ClipSceneSettingRefs> {
        self.clip_scene_settings.get(clip_id)
    }

    pub fn computed_duration_ms(&self, fps: u32) -> u32 {
        self.computed_duration_ms_rational(RationalFps::from_integer(fps))
    }

    pub fn computed_duration_ms_rational(&self, rate: RationalFps) -> u32 {
        let max_clip = self
            .tracks
            .iter()
            .flat_map(|t| {
                t.clips
                    .iter()
                    .map(move |c| c.effective_end_ms_rational(rate))
            })
            .max()
            .unwrap_or(0);
        let max_sub = self
            .tracks
            .iter()
            .flat_map(|t| t.subtitle_cues.iter().map(|cue| cue.end_ms))
            .max()
            .unwrap_or(0);
        let max_adj = self
            .adjustment_clips
            .iter()
            .filter(|adj| adj.enabled)
            .map(AdjustmentClip::end_ms)
            .max()
            .unwrap_or(0);
        max_clip.max(max_sub).max(max_adj)
    }
}

fn normalize_zero(value: f64) -> f64 {
    if value == 0.0 {
        0.0
    } else {
        value
    }
}

fn finite_or(value: f64, fallback: f64) -> f64 {
    if value.is_finite() {
        normalize_zero(value)
    } else {
        normalize_zero(fallback)
    }
}

fn clamp_finite_sum(a: f64, b: f64, fallback: f64, min: f64, max: f64) -> f64 {
    let sum = finite_or(a, fallback) + finite_or(b, fallback);
    let clamped = if sum.is_nan() {
        fallback.clamp(min, max)
    } else {
        sum.clamp(min, max)
    };
    normalize_zero(clamped)
}

fn clamp_finite_product(a: f64, b: f64, fallback: f64, min: f64, max: f64) -> f64 {
    let prod = finite_or(a, fallback) * finite_or(b, fallback);
    let clamped = if prod.is_nan() {
        fallback.clamp(min, max)
    } else {
        prod.clamp(min, max)
    };
    normalize_zero(clamped)
}

fn normalize_clip_transform_zero(transform: &mut ClipTransform) {
    transform.crop_x = normalize_zero(transform.crop_x);
    transform.crop_y = normalize_zero(transform.crop_y);
    transform.crop_width = normalize_zero(transform.crop_width);
    transform.crop_height = normalize_zero(transform.crop_height);
    transform.zoom = normalize_zero(transform.zoom);
    transform.pan_x = normalize_zero(transform.pan_x);
    transform.pan_y = normalize_zero(transform.pan_y);
    transform.rotation_deg = normalize_zero(transform.rotation_deg);
    transform.opacity = normalize_zero(transform.opacity);
}

fn normalize_clip_adjustment_zero(adjustment: &mut ClipColorAdjustment) {
    adjustment.exposure = normalize_zero(adjustment.exposure);
    adjustment.contrast = normalize_zero(adjustment.contrast);
    adjustment.highlights = normalize_zero(adjustment.highlights);
    adjustment.shadows = normalize_zero(adjustment.shadows);
    adjustment.saturation = normalize_zero(adjustment.saturation);
    adjustment.temperature = normalize_zero(adjustment.temperature);
    adjustment.tint = normalize_zero(adjustment.tint);
}

fn track_audio_params_finite(track: &TimelineTrack) -> bool {
    track.volume_db.is_finite() && track.gain_db.is_finite() && track.pan.is_finite()
}

/// Composes a child clip's transform with its enclosing compound proxy clip's transform.
pub fn compose_clip_transform(child: &ClipTransform, compound: &ClipTransform) -> ClipTransform {
    let child_has_x_crop = child.crop_x.is_finite()
        && child.crop_width.is_finite()
        && (child.crop_x > 0.0 || child.crop_width < 1.0);
    let child_has_y_crop = child.crop_y.is_finite()
        && child.crop_height.is_finite()
        && (child.crop_y > 0.0 || child.crop_height < 1.0);

    let raw_crop_x = if child_has_x_crop {
        child.crop_x
    } else {
        compound.crop_x
    };
    let raw_crop_width = if child_has_x_crop {
        child.crop_width
    } else {
        compound.crop_width
    };
    let raw_crop_y = if child_has_y_crop {
        child.crop_y
    } else {
        compound.crop_y
    };
    let raw_crop_height = if child_has_y_crop {
        child.crop_height
    } else {
        compound.crop_height
    };

    let crop_x = normalize_zero(finite_or(raw_crop_x, 0.0).clamp(0.0, 0.99));
    let crop_y = normalize_zero(finite_or(raw_crop_y, 0.0).clamp(0.0, 0.99));
    let crop_width =
        normalize_zero(finite_or(raw_crop_width, 1.0).clamp(0.01, (1.0 - crop_x).max(0.01)));
    let crop_height =
        normalize_zero(finite_or(raw_crop_height, 1.0).clamp(0.01, (1.0 - crop_y).max(0.01)));

    ClipTransform {
        crop_x,
        crop_y,
        crop_width,
        crop_height,
        zoom: clamp_finite_product(child.zoom, compound.zoom, 1.0, 0.1, 10.0),
        pan_x: clamp_finite_sum(child.pan_x, compound.pan_x, 0.0, -2.0, 2.0),
        pan_y: clamp_finite_sum(child.pan_y, compound.pan_y, 0.0, -2.0, 2.0),
        rotation_deg: clamp_finite_sum(
            child.rotation_deg,
            compound.rotation_deg,
            0.0,
            -3600.0,
            3600.0,
        ),
        opacity: clamp_finite_product(child.opacity, compound.opacity, 1.0, 0.0, 1.0),
    }
}

/// Composes a child clip's color adjustment with its enclosing compound proxy clip's adjustment.
pub fn compose_clip_adjustment(
    child: &ClipColorAdjustment,
    compound: &ClipColorAdjustment,
) -> ClipColorAdjustment {
    let add_unit = |a: f64, b: f64| clamp_finite_sum(a, b, 0.0, -1.0, 1.0);
    ClipColorAdjustment {
        exposure: clamp_finite_sum(child.exposure, compound.exposure, 0.0, -5.0, 5.0),
        contrast: add_unit(child.contrast, compound.contrast),
        highlights: add_unit(child.highlights, compound.highlights),
        shadows: add_unit(child.shadows, compound.shadows),
        saturation: add_unit(child.saturation, compound.saturation),
        temperature: add_unit(child.temperature, compound.temperature),
        tint: add_unit(child.tint, compound.tint),
    }
}

impl TimelineClip {
    /// Returns `true` when this clip is a parent proxy referencing a [`CompoundClipDefinition`].
    pub fn is_compound_clip(&self) -> bool {
        is_compound_source_path(&self.source_path)
    }

    /// Returns the referenced compound clip definition ID when `source_path` is `compound://<id>`.
    pub fn compound_clip_id(&self) -> Option<&str> {
        extract_compound_id(&self.source_path)
    }
}

impl TimelineSequence {
    /// Returns `true` if this sequence defines or references any compound clips.
    pub fn has_compound_clips(&self) -> bool {
        !self.compound_definitions.is_empty()
            || self
                .tracks
                .iter()
                .any(|track| track.clips.iter().any(TimelineClip::is_compound_clip))
    }

    /// Validates all compound clip definitions and parent references (rejecting direct/mutual
    /// cycles with a clear Japanese reason and enforcing 1-level nesting).
    pub fn validate_compound_clips(&self) -> Result<(), TimelineError> {
        for (id, def) in &self.compound_definitions {
            for track in &def.tracks {
                for clip in &track.clips {
                    if clip.is_compound_clip() {
                        let Some(nested_id) = clip.compound_clip_id() else {
                            return Err(TimelineError::InvalidSpec(format!(
                                "場面「{}」内の複合クリップ参照 '{}' は識別子が空のため反映できません",
                                def.name, clip.source_path
                            )));
                        };
                        return Err(self.compound_nesting_rejection_error(id, nested_id));
                    }
                }
            }
            def.validate(id)?;
        }
        for track in &self.tracks {
            for clip in &track.clips {
                if clip.is_compound_clip() {
                    let Some(cid) = clip.compound_clip_id() else {
                        return Err(TimelineError::InvalidSpec(format!(
                            "Compound clip reference '{}' on clip '{}' (track '{}') has an empty id",
                            clip.source_path, clip.id, track.id
                        )));
                    };
                    if !self.compound_definitions.contains_key(cid) {
                        return Err(TimelineError::InvalidSpec(format!(
                            "Compound clip '{cid}' referenced by clip '{}' on track '{}' does not exist",
                            clip.id, track.id
                        )));
                    }
                }
            }
        }
        Ok(())
    }

    fn compound_nesting_rejection_error(
        &self,
        target_compound_id: &str,
        candidate_child_compound_id: &str,
    ) -> TimelineError {
        let target_name = self
            .compound_definitions
            .get(target_compound_id)
            .map_or(target_compound_id, |d| d.name.as_str());
        let child_name = self
            .compound_definitions
            .get(candidate_child_compound_id)
            .map_or(candidate_child_compound_id, |d| d.name.as_str());
        if target_compound_id == candidate_child_compound_id {
            TimelineError::InvalidSpec(format!(
                "場面「{target_name}」を自分自身の中へ入れると循環するため反映できません (1-level nesting only)"
            ))
        } else if detect_compound_cycle(
            &self.compound_definitions,
            target_compound_id,
            candidate_child_compound_id,
        )
        .is_some()
        {
            TimelineError::InvalidSpec(format!(
                "場面「{target_name}」と場面「{child_name}」が循環参照になるため反映できません (1-level nesting only)"
            ))
        } else {
            TimelineError::InvalidSpec(format!(
                "場面「{target_name}」の中へ別の場面「{child_name}」は入れられません (1-level nesting only)"
            ))
        }
    }

    /// Sets or clears per-instance usage/episode metadata for a compound proxy clip.
    pub fn set_compound_instance_metadata(
        &mut self,
        clip_id: &str,
        meta: Option<CompoundInstanceMeta>,
    ) -> Result<(), TimelineError> {
        let found = self
            .find_clip(clip_id)
            .is_some_and(|(_, clip)| clip.is_compound_clip());
        if !found {
            return Err(TimelineError::ClipNotFound(clip_id.to_string()));
        }
        match meta.map(CompoundInstanceMeta::normalized) {
            Some(clean) if !clean.is_empty() => {
                self.compound_instance_metadata
                    .insert(clip_id.to_string(), clean);
            }
            _ => {
                self.compound_instance_metadata.remove(clip_id);
            }
        }
        Ok(())
    }

    /// Returns an impact summary listing every parent-timeline placement and affected episode
    /// referencing `compound_id`, so editors can verify where edits will propagate before editing.
    pub fn inspect_compound_usages(
        &self,
        compound_id: &str,
    ) -> Result<CompoundClipImpactSummary, TimelineError> {
        let def = self
            .compound_definitions
            .get(compound_id)
            .ok_or_else(|| TimelineError::ClipNotFound(compound_id.to_string()))?;
        let mut usages = Vec::new();
        let mut episodes = Vec::new();
        let mut seen_episodes = BTreeSet::new();

        for track in &self.tracks {
            for clip in &track.clips {
                if clip.compound_clip_id() != Some(compound_id) {
                    continue;
                }
                let meta = self.compound_instance_metadata.get(&clip.id);
                let episode_label = meta.and_then(|m| m.episode_label.clone());
                if let Some(ref ep) = episode_label {
                    if seen_episodes.insert(ep.clone()) {
                        episodes.push(ep.clone());
                    }
                }
                usages.push(CompoundClipUsage {
                    track_id: track.id.clone(),
                    clip_id: clip.id.clone(),
                    clip_name: clip.name.clone(),
                    start_ms: clip.start_ms,
                    duration_ms: clip.duration_ms,
                    usage_label: meta.and_then(|m| m.usage_label.clone()),
                    episode_label,
                    scene_settings: self.clip_scene_settings.get(&clip.id).cloned(),
                });
            }
        }
        usages.sort_by_key(|u| (u.start_ms, u.clip_id.clone()));
        let usage_count = usages.len();
        Ok(CompoundClipImpactSummary {
            compound_id: def.id.clone(),
            compound_name: def.name.clone(),
            is_shared: usage_count > 1,
            usage_count,
            affected_episodes: episodes,
            usages,
        })
    }

    /// Places a new linked (shared-reference) proxy instance pointing to an existing
    /// [`CompoundClipDefinition`]. Subsequent edits to that definition automatically update all
    /// linked instances across the timeline.
    pub fn place_compound_clip_reference(
        &mut self,
        spec: PlaceCompoundReferenceSpec,
    ) -> Result<TimelineClip, TimelineError> {
        self.validate_compound_clips()?;
        let compound_id = spec.compound_id.trim();
        let def = self
            .compound_definitions
            .get(compound_id)
            .cloned()
            .ok_or_else(|| TimelineError::ClipNotFound(compound_id.to_string()))?;

        let target_track_idx =
            self.validate_proxy_host_track(&spec.target_track_id, spec.start_ms, def.duration_ms)?;
        let clip_id = self.resolve_new_proxy_clip_id(spec.clip_id.as_deref(), compound_id)?;
        let clip_name = spec
            .name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| def.name.clone());

        let proxy = build_compound_proxy_clip(
            clip_id.clone(),
            clip_name,
            compound_id,
            spec.start_ms,
            def.duration_ms,
        );
        proxy.validate()?;
        self.tracks[target_track_idx].clips.push(proxy.clone());
        self.tracks[target_track_idx].sort_clips();

        let meta = CompoundInstanceMeta {
            usage_label: spec.usage_label,
            episode_label: spec.episode_label,
        }
        .normalized();
        if !meta.is_empty() {
            self.compound_instance_metadata
                .insert(clip_id.clone(), meta);
        }
        if let Some(settings) = spec.scene_settings.map(ClipSceneSettingRefs::normalized) {
            if !settings.is_empty() {
                self.clip_scene_settings.insert(clip_id, settings);
            }
        }
        self.validate_compound_clips()?;
        Ok(proxy)
    }

    /// Deep-clones an existing [`CompoundClipDefinition`] into a brand-new independent definition
    /// (with fresh remapped internal clip IDs and inherited setting version / costume overrides)
    /// and places it onto `target_track_id` at `start_ms`. Edits to the original shared scene
    /// never affect the independent copy.
    pub fn duplicate_compound_clip_independent(
        &mut self,
        spec: DuplicateCompoundIndependentSpec,
    ) -> Result<(CompoundClipDefinition, TimelineClip), TimelineError> {
        self.validate_compound_clips()?;
        let source_compound_id = spec.source_compound_id.trim();
        let source_def = self
            .compound_definitions
            .get(source_compound_id)
            .cloned()
            .ok_or_else(|| TimelineError::ClipNotFound(source_compound_id.to_string()))?;

        let target_track_idx = self.validate_proxy_host_track(
            &spec.target_track_id,
            spec.start_ms,
            source_def.duration_ms,
        )?;

        let new_compound_id = self.resolve_new_compound_id(spec.new_compound_id.as_deref())?;
        let new_name = spec
            .name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| format!("{} (独立コピー)", source_def.name));

        let inherited_proxy_settings = spec
            .source_clip_id
            .as_deref()
            .and_then(|cid| self.clip_scene_settings.get(cid).cloned());
        let effective_proxy_settings = merge_optional_scene_settings(
            inherited_proxy_settings.as_ref(),
            spec.scene_settings_override.as_ref(),
        );

        let cloned_def = self.clone_compound_definition_independent(
            &source_def,
            &new_compound_id,
            &new_name,
            spec.scene_settings_override.as_ref(),
        );
        cloned_def.validate(&new_compound_id)?;

        let new_clip_id =
            self.resolve_new_proxy_clip_id(spec.new_clip_id.as_deref(), &new_compound_id)?;
        let proxy = build_compound_proxy_clip(
            new_clip_id.clone(),
            new_name,
            &new_compound_id,
            spec.start_ms,
            cloned_def.duration_ms,
        );
        proxy.validate()?;

        self.compound_definitions
            .insert(new_compound_id.clone(), cloned_def.clone());
        self.tracks[target_track_idx].clips.push(proxy.clone());
        self.tracks[target_track_idx].sort_clips();

        let meta = CompoundInstanceMeta {
            usage_label: spec.usage_label,
            episode_label: spec.episode_label,
        }
        .normalized();
        if !meta.is_empty() {
            self.compound_instance_metadata
                .insert(new_clip_id.clone(), meta);
        }
        if let Some(settings) = effective_proxy_settings {
            if !settings.is_empty() {
                self.clip_scene_settings.insert(new_clip_id, settings);
            }
        }
        self.validate_compound_clips()?;
        Ok((cloned_def, proxy))
    }

    /// Detaches ("Make Unique") a single placed proxy clip from its shared
    /// [`CompoundClipDefinition`] so it gets its own independent definition while inheriting all
    /// adopted setting versions and costume overrides. Other linked instances keep referencing
    /// the original shared definition.
    pub fn unlink_compound_clip_instance(
        &mut self,
        track_id: &str,
        clip_id: &str,
        new_name: Option<String>,
    ) -> Result<CompoundClipDefinition, TimelineError> {
        self.validate_compound_clips()?;
        let (track_idx, clip_idx) = self.find_compound_proxy_indices(track_id, clip_id)?;
        let proxy = self.tracks[track_idx].clips[clip_idx].clone();
        let source_compound_id = proxy
            .compound_clip_id()
            .ok_or_else(|| {
                TimelineError::InvalidSpec(format!("Clip '{}' is not a compound clip", proxy.id))
            })?
            .to_string();
        let source_def = self
            .compound_definitions
            .get(&source_compound_id)
            .cloned()
            .ok_or_else(|| TimelineError::ClipNotFound(source_compound_id.clone()))?;

        let usage_count = self.count_compound_usages(&source_compound_id);
        let resolved_name = new_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        if usage_count <= 1 {
            if let Some(name) = resolved_name {
                if let Some(def) = self.compound_definitions.get_mut(&source_compound_id) {
                    def.name = name.clone();
                    def.revision = def.revision.saturating_add(1);
                }
                self.tracks[track_idx].clips[clip_idx].name = name;
            }
            return self
                .compound_definitions
                .get(&source_compound_id)
                .cloned()
                .ok_or(TimelineError::ClipNotFound(source_compound_id));
        }

        let new_compound_id = self.next_unique_compound_id();
        let target_name = resolved_name.unwrap_or_else(|| format!("{} (独立化)", source_def.name));
        let instance_settings = self.clip_scene_settings.get(&proxy.id).cloned();
        let detached_def = self.clone_compound_definition_independent(
            &source_def,
            &new_compound_id,
            &target_name,
            instance_settings.as_ref(),
        );
        detached_def.validate(&new_compound_id)?;

        self.compound_definitions
            .insert(new_compound_id.clone(), detached_def.clone());
        let target_proxy = &mut self.tracks[track_idx].clips[clip_idx];
        target_proxy.source_path = format!("{COMPOUND_SOURCE_PREFIX}{new_compound_id}");
        target_proxy.name = target_name;

        self.validate_compound_clips()?;
        Ok(detached_def)
    }

    /// Inserts a clip into an existing [`CompoundClipDefinition`], rejecting any self-reference,
    /// mutual cycle, or 2nd-level compound nesting BEFORE mutating state so the timeline stays
    /// in its last valid editable state.
    pub fn insert_clip_into_compound(
        &mut self,
        compound_id: &str,
        track_id: &str,
        clip: TimelineClip,
    ) -> Result<(), TimelineError> {
        if !self.compound_definitions.contains_key(compound_id) {
            return Err(TimelineError::ClipNotFound(compound_id.to_string()));
        }
        if clip.is_compound_clip() {
            if let Some(nested_cid) = clip.compound_clip_id() {
                return Err(self.compound_nesting_rejection_error(compound_id, nested_cid));
            }
            return Err(TimelineError::InvalidSpec(format!(
                "場面の中へ識別子が空の複合クリップ参照 '{}' は入れられません",
                clip.source_path
            )));
        }
        clip.validate()?;
        if self.clip_id_exists_anywhere(&clip.id) {
            return Err(TimelineError::InvalidSpec(format!(
                "Clip id '{}' already exists in timeline",
                clip.id
            )));
        }

        let rate = self.rational_fps();
        let mut candidate_def = self
            .compound_definitions
            .get(compound_id)
            .cloned()
            .ok_or_else(|| TimelineError::ClipNotFound(compound_id.to_string()))?;
        let old_def_duration = candidate_def.duration_ms;

        if let Some(track) = candidate_def.tracks.iter_mut().find(|t| t.id == track_id) {
            if track.kind == TrackKind::Subtitle {
                return Err(TimelineError::InvalidSpec(format!(
                    "Cannot insert media clip into subtitle track '{track_id}'"
                )));
            }
            track.clips.push(clip);
            track.sort_clips();
        } else {
            return Err(TimelineError::TrackNotFound(track_id.to_string()));
        }

        let next_def_duration = candidate_def.computed_duration_ms_rational(rate).max(1);
        candidate_def.duration_ms = next_def_duration;
        candidate_def.revision = candidate_def.revision.saturating_add(1);
        candidate_def.validate(compound_id)?;
        self.compound_definitions
            .insert(compound_id.to_string(), candidate_def);
        self.sync_untrimmed_proxy_durations(compound_id, old_def_duration, next_def_duration);
        Ok(())
    }

    /// Inserts or updates a subtitle cue inside a [`CompoundClipDefinition`], creating a nested
    /// subtitle track when absent and propagating the update to all linked proxy instances.
    pub fn upsert_compound_nested_subtitle_cue(
        &mut self,
        compound_id: &str,
        track_id: &str,
        cue: SubtitleCue,
    ) -> Result<(), TimelineError> {
        cue.validate()?;
        let trimmed_track_id = track_id.trim();
        if trimmed_track_id.is_empty() {
            return Err(TimelineError::InvalidSpec(
                "Nested subtitle track_id must not be empty".to_string(),
            ));
        }

        let rate = self.rational_fps();
        let mut candidate_def = self
            .compound_definitions
            .get(compound_id)
            .cloned()
            .ok_or_else(|| TimelineError::ClipNotFound(compound_id.to_string()))?;
        let old_def_duration = candidate_def.duration_ms;

        if let Some(track) = candidate_def
            .tracks
            .iter_mut()
            .find(|t| t.id == trimmed_track_id)
        {
            if track.kind != TrackKind::Subtitle {
                return Err(TimelineError::InvalidSpec(format!(
                    "Track '{trimmed_track_id}' inside compound '{compound_id}' is not a subtitle track"
                )));
            }
            if let Some(existing) = track.subtitle_cues.iter_mut().find(|c| c.id == cue.id) {
                *existing = cue;
            } else {
                track.subtitle_cues.push(cue);
            }
            track
                .subtitle_cues
                .sort_by_key(|c| (c.start_ms, c.end_ms, c.id.clone()));
        } else {
            candidate_def.tracks.push(TimelineTrack {
                id: trimmed_track_id.to_string(),
                name: "Nested Subtitles".to_string(),
                kind: TrackKind::Subtitle,
                muted: false,
                solo: false,
                visible: true,
                volume_db: 0.0,
                gain_db: 0.0,
                pan: 0.0,
                clips: Vec::new(),
                subtitle_cues: vec![cue],
                default_fit_mode: None,
                default_subtitle_style: None,
            });
        }

        let next_def_duration = candidate_def.computed_duration_ms_rational(rate).max(1);
        candidate_def.duration_ms = next_def_duration;
        candidate_def.revision = candidate_def.revision.saturating_add(1);
        candidate_def.validate(compound_id)?;
        self.compound_definitions
            .insert(compound_id.to_string(), candidate_def);
        self.sync_untrimmed_proxy_durations(compound_id, old_def_duration, next_def_duration);
        Ok(())
    }

    /// Returns a clip's scene setting references (searching parent clips and nested compound clips).
    pub fn clip_scene_settings_for(&self, clip_id: &str) -> Option<&ClipSceneSettingRefs> {
        if let Some(refs) = self.clip_scene_settings.get(clip_id) {
            return Some(refs);
        }
        self.compound_definitions
            .values()
            .find_map(|def| def.clip_scene_settings.get(clip_id))
    }

    /// Sets or clears optional scene setting references (characters, location, costume) on a clip
    /// located either on the parent timeline or inside a compound clip.
    pub fn set_clip_scene_settings(
        &mut self,
        clip_id: &str,
        settings: Option<ClipSceneSettingRefs>,
    ) -> Result<(), TimelineError> {
        let normalized = settings.map(ClipSceneSettingRefs::normalized);
        if self.find_clip(clip_id).is_some() {
            match normalized {
                Some(refs) if !refs.is_empty() => {
                    self.clip_scene_settings.insert(clip_id.to_string(), refs);
                }
                _ => {
                    self.clip_scene_settings.remove(clip_id);
                }
            }
            return Ok(());
        }
        for def in self.compound_definitions.values_mut() {
            if def.find_clip(clip_id).is_some() {
                match normalized {
                    Some(refs) if !refs.is_empty() => {
                        def.clip_scene_settings.insert(clip_id.to_string(), refs);
                    }
                    _ => {
                        def.clip_scene_settings.remove(clip_id);
                    }
                }
                def.revision = def.revision.saturating_add(1);
                return Ok(());
            }
        }
        Err(TimelineError::ClipNotFound(clip_id.to_string()))
    }

    /// Groups the selected parent-timeline clips into a 1-level [`CompoundClipDefinition`],
    /// preserving surrounding clips, audio timing, total duration, and per-clip scene settings.
    pub fn create_compound_clip(
        &mut self,
        spec: CreateCompoundClipSpec,
    ) -> Result<CompoundClipDefinition, TimelineError> {
        self.validate_compound_clips()?;
        if spec.selections.is_empty() {
            return Err(TimelineError::InvalidSpec(
                "At least one clip must be selected to create a compound clip".to_string(),
            ));
        }

        let mut selection_keys: BTreeSet<(String, String)> = BTreeSet::new();
        for sel in &spec.selections {
            let tid = sel.track_id.trim();
            let cid = sel.clip_id.trim();
            if tid.is_empty() || cid.is_empty() {
                return Err(TimelineError::InvalidSpec(
                    "Compound clip selection track_id and clip_id must not be empty".to_string(),
                ));
            }
            selection_keys.insert((tid.to_string(), cid.to_string()));
        }

        let mut matched: Vec<(usize, TimelineClip)> = Vec::new();
        let mut found_keys: BTreeSet<(String, String)> = BTreeSet::new();
        for (track_idx, track) in self.tracks.iter().enumerate() {
            for clip in &track.clips {
                let key = (track.id.clone(), clip.id.clone());
                if selection_keys.contains(&key) {
                    if track.kind == TrackKind::Subtitle {
                        return Err(TimelineError::InvalidSpec(format!(
                            "Cannot include subtitle track '{}' in a compound clip",
                            track.id
                        )));
                    }
                    if clip.is_compound_clip() {
                        return Err(TimelineError::InvalidSpec(format!(
                            "Cannot nest compound clip '{}' inside another compound clip (only 1-level nesting is supported)",
                            clip.id
                        )));
                    }
                    found_keys.insert(key);
                    matched.push((track_idx, clip.clone()));
                }
            }
        }

        if found_keys.len() != selection_keys.len() {
            let missing: Vec<String> = selection_keys
                .difference(&found_keys)
                .map(|(t, c)| format!("{t}/{c}"))
                .collect();
            return Err(TimelineError::ClipNotFound(missing.join(", ")));
        }

        let rate = self.rational_fps();
        let min_start_ms = matched
            .iter()
            .map(|(_, clip)| clip.start_ms)
            .min()
            .unwrap_or(0);
        let max_end_ms = matched
            .iter()
            .map(|(_, clip)| clip.effective_end_ms_rational(rate))
            .max()
            .unwrap_or(min_start_ms.saturating_add(1));
        let duration_ms = max_end_ms.saturating_sub(min_start_ms).max(1);

        let selected_clip_ids: BTreeSet<String> =
            matched.iter().map(|(_, c)| c.id.clone()).collect();

        // Pick a host track (preferring the lowest selected Video track) that has no unselected
        // clip overlapping [min_start_ms, max_end_ms), guaranteeing surrounding clips never move.
        let mut candidate_track_indices: Vec<usize> = matched
            .iter()
            .filter(|(idx, _)| self.tracks[*idx].kind == TrackKind::Video)
            .map(|(idx, _)| *idx)
            .collect();
        if candidate_track_indices.is_empty() {
            candidate_track_indices = matched.iter().map(|(idx, _)| *idx).collect();
        }
        candidate_track_indices.sort_unstable();
        candidate_track_indices.dedup();

        let host_track_idx = candidate_track_indices
            .into_iter()
            .find(|&idx| {
                !self.tracks[idx].clips.iter().any(|existing| {
                    !selected_clip_ids.contains(&existing.id)
                        && existing.start_ms < max_end_ms
                        && min_start_ms < existing.effective_end_ms_rational(rate)
                })
            })
            .ok_or_else(|| {
                TimelineError::InvalidSpec(
                    "Unselected clip overlaps the compound clip range on every candidate host track"
                        .to_string(),
                )
            })?;

        let compound_id = match spec
            .compound_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(explicit) => {
                if self.compound_definitions.contains_key(explicit)
                    || self.clip_id_exists_anywhere(explicit)
                    || is_compound_source_path(explicit)
                {
                    return Err(TimelineError::InvalidSpec(format!(
                        "Compound clip id already exists or is invalid: {explicit}"
                    )));
                }
                explicit.to_string()
            }
            None => self.next_unique_compound_id(),
        };

        let compound_name = spec
            .name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| format!("複合クリップ {}", self.compound_definitions.len() + 1));

        let min_start_frame = rate.time_ms_to_frame(min_start_ms);
        let mut nested_tracks: Vec<TimelineTrack> = Vec::new();
        for (track_idx, track) in self.tracks.iter().enumerate() {
            let mut nested_clips: Vec<TimelineClip> = matched
                .iter()
                .filter(|(idx, _)| *idx == track_idx)
                .map(|(_, clip)| {
                    let mut relative = clip.clone();
                    relative.start_ms = relative.start_ms.saturating_sub(min_start_ms);
                    if let Some(sf) = relative.start_frame {
                        relative.start_frame = Some(sf.saturating_sub(min_start_frame));
                    }
                    relative
                })
                .collect();
            if nested_clips.is_empty() {
                continue;
            }
            let mut cloned_track = track.clone();
            cloned_track.clips.clear();
            cloned_track.subtitle_cues.clear();
            nested_clips.sort_by_key(|c| (c.start_ms, c.start_frame.unwrap_or(0), c.id.clone()));
            cloned_track.clips = nested_clips;
            nested_tracks.push(cloned_track);
        }

        // Move per-clip side-table entries (including scene settings) into the compound definition.
        let mut def = CompoundClipDefinition {
            id: compound_id.clone(),
            name: compound_name.clone(),
            duration_ms,
            tracks: nested_tracks,
            adjustment_clips: Vec::new(),
            audio_split_edits: Vec::new(),
            speed_ramps: Vec::new(),
            styled_transitions: Vec::new(),
            clip_blend_modes: BTreeMap::new(),
            clip_audio_dsp: BTreeMap::new(),
            clip_model3d: BTreeMap::new(),
            clip_scene_overlays: BTreeMap::new(),
            clip_advanced_color: BTreeMap::new(),
            clip_keyers: BTreeMap::new(),
            clip_motion_tracking: BTreeMap::new(),
            clip_scene_settings: BTreeMap::new(),
            clip_image_sequences: BTreeMap::new(),
            revision: 1,
        };

        for cid in &selected_clip_ids {
            if let Some(v) = self.clip_blend_modes.get(cid).copied() {
                def.clip_blend_modes.insert(cid.clone(), v);
            }
            if let Some(v) = self.clip_audio_dsp.get(cid).cloned() {
                def.clip_audio_dsp.insert(cid.clone(), v);
            }
            if let Some(v) = self.clip_model3d.get(cid).cloned() {
                def.clip_model3d.insert(cid.clone(), v);
            }
            if let Some(v) = self.clip_scene_overlays.get(cid).cloned() {
                def.clip_scene_overlays.insert(cid.clone(), v);
            }
            if let Some(v) = self.clip_advanced_color.get(cid).cloned() {
                def.clip_advanced_color.insert(cid.clone(), v);
            }
            if let Some(v) = self.clip_keyers.get(cid).cloned() {
                def.clip_keyers.insert(cid.clone(), v);
            }
            if let Some(v) = self.clip_motion_tracking.get(cid).cloned() {
                def.clip_motion_tracking.insert(cid.clone(), v);
            }
            if let Some(v) = self.clip_scene_settings.get(cid).cloned() {
                def.clip_scene_settings.insert(cid.clone(), v);
            }
            if let Some(v) = self.clip_image_sequences.get(cid).cloned() {
                def.clip_image_sequences.insert(cid.clone(), v);
            }
        }

        def.audio_split_edits = self
            .audio_split_edits
            .iter()
            .filter(|edit| selected_clip_ids.contains(&edit.clip_id))
            .cloned()
            .collect();
        def.speed_ramps = self
            .speed_ramps
            .iter()
            .filter(|ramp| selected_clip_ids.contains(&ramp.clip_id))
            .cloned()
            .collect();
        def.styled_transitions = self
            .styled_transitions
            .iter()
            .filter(|tr| selected_clip_ids.contains(&tr.clip_id))
            .cloned()
            .collect();

        let proxy_clip = TimelineClip {
            id: compound_id.clone(),
            name: compound_name,
            source_path: format!("{COMPOUND_SOURCE_PREFIX}{compound_id}"),
            start_ms: min_start_ms,
            duration_ms,
            source_in_ms: 0,
            transform: ClipTransform::default(),
            adjustment: ClipColorAdjustment::default(),
            transition_in: None,
            keyframes: Vec::new(),
            effects: Vec::new(),
            volume_db: 0.0,
            audio_gain_db: 0.0,
            fade_in_ms: 0,
            fade_out_ms: 0,
            muted: false,
            fit_mode: None,
            start_frame: None,
            duration_frames: None,
            source_in_frame: None,
        };
        def.validate(&compound_id)?;
        proxy_clip.validate()?;

        // Commit state mutations only after both definition and proxy validations succeed.
        for cid in &selected_clip_ids {
            self.clip_blend_modes.remove(cid);
            self.clip_audio_dsp.remove(cid);
            self.clip_model3d.remove(cid);
            self.clip_scene_overlays.remove(cid);
            self.clip_advanced_color.remove(cid);
            self.clip_keyers.remove(cid);
            self.clip_motion_tracking.remove(cid);
            self.clip_scene_settings.remove(cid);
            self.clip_image_sequences.remove(cid);
        }
        self.audio_split_edits
            .retain(|edit| !selected_clip_ids.contains(&edit.clip_id));
        self.speed_ramps
            .retain(|ramp| !selected_clip_ids.contains(&ramp.clip_id));
        self.styled_transitions
            .retain(|tr| !selected_clip_ids.contains(&tr.clip_id));
        for track in &mut self.tracks {
            track
                .clips
                .retain(|clip| !selection_keys.contains(&(track.id.clone(), clip.id.clone())));
        }
        self.tracks[host_track_idx].clips.push(proxy_clip);
        self.tracks[host_track_idx].sort_clips();
        self.compound_definitions
            .insert(compound_id.clone(), def.clone());
        self.validate_compound_clips()?;
        Ok(def)
    }

    /// Updates a single leaf clip inside a compound clip definition (e.g., swapping a logo PNG's
    /// `source_path`, adjusting transform/color/mute, or trimming its internal duration).
    pub fn update_compound_nested_clip(
        &mut self,
        compound_id: &str,
        track_id: &str,
        clip_id: &str,
        patch: NestedClipPatch,
    ) -> Result<(), TimelineError> {
        if let Some(ref next_path) = patch.source_path {
            let trimmed = next_path.trim();
            if trimmed.is_empty() {
                return Err(TimelineError::InvalidSpec(
                    "Nested clip source_path must not be empty".to_string(),
                ));
            }
            if let Some(nested_cid) = extract_compound_id(trimmed) {
                return Err(self.compound_nesting_rejection_error(compound_id, nested_cid));
            }
            if is_compound_source_path(trimmed) {
                return Err(TimelineError::InvalidSpec(
                    "場面の中へ複合クリップ参照は入れられません (1-level nesting only)".to_string(),
                ));
            }
        }
        if let Some(vol) = patch.volume_db {
            validate_audio_gain_db("Clip volume_db", vol)?;
        }
        if let Some(gain) = patch.audio_gain_db {
            validate_audio_gain_db("Clip audio_gain_db", gain)?;
        }

        let rate = self.rational_fps();
        let mut candidate_def = self
            .compound_definitions
            .get(compound_id)
            .cloned()
            .ok_or_else(|| TimelineError::ClipNotFound(compound_id.to_string()))?;

        let old_def_duration = candidate_def.duration_ms;

        let track = candidate_def
            .tracks
            .iter_mut()
            .find(|t| t.id == track_id)
            .ok_or_else(|| TimelineError::TrackNotFound(track_id.to_string()))?;
        let clip_idx = track
            .clips
            .iter()
            .position(|c| c.id == clip_id)
            .ok_or_else(|| TimelineError::ClipNotFound(clip_id.to_string()))?;

        let mut candidate = track.clips[clip_idx].clone();
        if let Some(name) = patch.name {
            let trimmed = name.trim();
            if trimmed.is_empty() {
                return Err(TimelineError::InvalidSpec(
                    "Nested clip name must not be empty".to_string(),
                ));
            }
            candidate.name = trimmed.to_string();
        }
        if let Some(source_path) = patch.source_path {
            candidate.source_path = source_path.trim().to_string();
        }
        if let Some(start_ms) = patch.start_ms {
            candidate.start_ms = start_ms;
            if candidate.has_frame_timing() {
                candidate.start_frame = Some(rate.time_ms_to_frame(start_ms));
            }
        }
        if let Some(duration_ms) = patch.duration_ms {
            if duration_ms == 0 {
                return Err(TimelineError::InvalidSpec(
                    "Nested clip duration_ms must be positive".to_string(),
                ));
            }
            candidate.duration_ms = duration_ms;
            if candidate.has_frame_timing() {
                candidate.duration_frames =
                    Some(rate.duration_ms_to_frame_count(duration_ms).max(1));
            }
        }
        if let Some(source_in_ms) = patch.source_in_ms {
            candidate.source_in_ms = source_in_ms;
        }
        if let Some(transform) = patch.transform {
            transform.validate()?;
            candidate.transform = transform;
            normalize_clip_transform_zero(&mut candidate.transform);
        }
        if let Some(adjustment) = patch.adjustment {
            adjustment.validate()?;
            candidate.adjustment = adjustment;
            normalize_clip_adjustment_zero(&mut candidate.adjustment);
        }
        if let Some(muted) = patch.muted {
            candidate.muted = muted;
        }
        if let Some(volume_db) = patch.volume_db {
            candidate.volume_db = normalize_zero(volume_db);
        }
        if let Some(audio_gain_db) = patch.audio_gain_db {
            candidate.audio_gain_db = normalize_zero(audio_gain_db);
        }
        if let Some(fit_mode) = patch.fit_mode {
            candidate.fit_mode = fit_mode;
        }
        candidate.validate()?;
        track.clips[clip_idx] = candidate;
        track.sort_clips();

        if let Some(scene_settings_opt) = patch.scene_settings {
            match scene_settings_opt.map(ClipSceneSettingRefs::normalized) {
                Some(refs) if !refs.is_empty() => {
                    candidate_def
                        .clip_scene_settings
                        .insert(clip_id.to_string(), refs);
                }
                _ => {
                    candidate_def.clip_scene_settings.remove(clip_id);
                }
            }
        }

        let next_def_duration = candidate_def.computed_duration_ms_rational(rate).max(1);
        candidate_def.duration_ms = next_def_duration;
        candidate_def.revision = candidate_def.revision.saturating_add(1);
        candidate_def.validate(compound_id)?;
        self.compound_definitions
            .insert(compound_id.to_string(), candidate_def);

        self.sync_untrimmed_proxy_durations(compound_id, old_def_duration, next_def_duration);
        Ok(())
    }

    /// Expands (decomposes) a compound proxy clip on the parent timeline back into its
    /// individual clips and tracks, preserving clip IDs and `ClipSceneSettingRefs`.
    pub fn decompose_compound_clip(
        &mut self,
        track_id: &str,
        clip_id: &str,
    ) -> Result<Vec<CompoundClipSelectionRef>, TimelineError> {
        let (host_track_idx, host_clip_idx) =
            self.find_compound_proxy_indices(track_id, clip_id)?;
        let proxy = self.tracks[host_track_idx].clips[host_clip_idx].clone();
        let compound_id = proxy
            .compound_clip_id()
            .ok_or_else(|| {
                TimelineError::InvalidSpec(format!("Clip '{}' is not a compound clip", proxy.id))
            })?
            .to_string();
        let def = self
            .compound_definitions
            .get(&compound_id)
            .cloned()
            .ok_or_else(|| TimelineError::ClipNotFound(compound_id.clone()))?;
        // Validate the definition before removing the parent proxy clip so corrupted definitions
        // (nested compound clips, duplicate track IDs, invalid side-tables) fail non-destructively.
        def.validate(&compound_id)?;

        // Remove the proxy clip from its host track and clear its instance metadata.
        self.tracks[host_track_idx].clips.remove(host_clip_idx);
        self.compound_instance_metadata.remove(&proxy.id);
        let proxy_scene_override = self.clip_scene_settings.remove(&proxy.id);

        let rate = self.rational_fps();
        let proxy_start_frame = proxy
            .start_frame
            .unwrap_or_else(|| rate.time_ms_to_frame(proxy.start_ms));
        let win_start = u64::from(proxy.source_in_ms);
        let win_end = win_start + u64::from(proxy.duration_ms);
        let is_untrimmed_default_proxy = win_start == 0
            && proxy.duration_ms >= def.duration_ms
            && proxy.transform == ClipTransform::default()
            && proxy.adjustment == ClipColorAdjustment::default()
            && !proxy.muted
            && proxy.volume_db == 0.0
            && proxy.audio_gain_db == 0.0
            && proxy.fit_mode.is_none();
        let proxy_audio_gain_db = clamp_finite_sum(
            proxy.volume_db,
            proxy.audio_gain_db,
            0.0,
            MIN_AUDIO_GAIN_DB,
            MAX_AUDIO_GAIN_DB,
        );

        let mut restored_refs = Vec::new();
        let mut id_map: BTreeMap<String, String> = BTreeMap::new();
        let mut used_cue_ids: BTreeSet<String> = self
            .tracks
            .iter()
            .flat_map(|t| t.subtitle_cues.iter().map(|c| c.id.clone()))
            .collect();
        let mut used_adj_ids: BTreeSet<String> =
            self.adjustment_clips.iter().map(|a| a.id.clone()).collect();

        for nested_track in &def.tracks {
            let target_track_idx = match self.tracks.iter().position(|t| t.id == nested_track.id) {
                Some(idx) => idx,
                None => {
                    let mut created = nested_track.clone();
                    created.clips.clear();
                    created.subtitle_cues.clear();
                    if created.kind == TrackKind::Video {
                        let insert_pos = self
                            .tracks
                            .iter()
                            .rposition(|t| t.kind == TrackKind::Video)
                            .map_or(0, |pos| pos + 1);
                        self.tracks.insert(insert_pos, created);
                        insert_pos
                    } else {
                        self.tracks.push(created);
                        self.tracks.len() - 1
                    }
                }
            };

            let target_track_id = self.tracks[target_track_idx].id.clone();
            for child in &nested_track.clips {
                let mut restored = if is_untrimmed_default_proxy {
                    let mut c = child.clone();
                    c.start_ms = proxy.start_ms.saturating_add(child.start_ms);
                    if let Some(sf) = child.start_frame {
                        c.start_frame = Some(proxy_start_frame.saturating_add(sf));
                        c.sync_ms_from_frames_rational(rate);
                    }
                    normalize_clip_transform_zero(&mut c.transform);
                    normalize_clip_adjustment_zero(&mut c.adjustment);
                    c.volume_db = normalize_zero(c.volume_db);
                    c.audio_gain_db = normalize_zero(c.audio_gain_db);
                    c
                } else {
                    let Some(c) = build_flattened_leaf_clip(
                        &proxy,
                        child,
                        win_start,
                        win_end,
                        proxy_start_frame,
                        proxy_audio_gain_db,
                        rate,
                    ) else {
                        continue;
                    };
                    c
                };
                let restored_id = if self.clip_id_exists(&child.id) {
                    self.next_unique_split_clip_id(&child.id)
                } else {
                    child.id.clone()
                };
                restored.id = restored_id.clone();
                id_map.insert(child.id.clone(), restored_id.clone());

                restored_refs.push(CompoundClipSelectionRef {
                    track_id: target_track_id.clone(),
                    clip_id: restored_id,
                });
                self.tracks[target_track_idx].clips.push(restored);
            }
            self.tracks[target_track_idx].sort_clips();

            if !nested_track.subtitle_cues.is_empty() {
                for cue in &nested_track.subtitle_cues {
                    let cue_start = u64::from(cue.start_ms);
                    let cue_end = u64::from(cue.end_ms);
                    if cue_end <= win_start || cue_start >= win_end {
                        continue;
                    }
                    let clamped_s = cue_start.max(win_start);
                    let clamped_e = cue_end.min(win_end);
                    if clamped_e <= clamped_s {
                        continue;
                    }
                    let mut restored_cue = cue.clone();
                    restored_cue.id = allocate_unique_id(&used_cue_ids, &cue.id);
                    used_cue_ids.insert(restored_cue.id.clone());
                    let rel_s = u32::try_from(clamped_s - win_start).unwrap_or(u32::MAX);
                    let rel_e = u32::try_from(clamped_e - win_start).unwrap_or(u32::MAX);
                    restored_cue.start_ms = proxy.start_ms.saturating_add(rel_s);
                    restored_cue.end_ms = proxy.start_ms.saturating_add(rel_e);
                    self.tracks[target_track_idx]
                        .subtitle_cues
                        .push(restored_cue);
                }
                self.tracks[target_track_idx]
                    .subtitle_cues
                    .sort_by_key(|c| (c.start_ms, c.end_ms, c.id.clone()));
            }
        }

        for adj in &def.adjustment_clips {
            let adj_start = u64::from(adj.start_ms);
            let adj_end = adj_start + u64::from(adj.duration_ms);
            if adj_end <= win_start || adj_start >= win_end {
                continue;
            }
            let clamped_s = adj_start.max(win_start);
            let clamped_e = adj_end.min(win_end);
            if clamped_e <= clamped_s {
                continue;
            }
            let mut restored_adj = adj.clone();
            restored_adj.id = allocate_unique_id(&used_adj_ids, &adj.id);
            used_adj_ids.insert(restored_adj.id.clone());
            let rel_s = u32::try_from(clamped_s - win_start).unwrap_or(u32::MAX);
            let dur = u32::try_from(clamped_e - clamped_s)
                .unwrap_or(u32::MAX)
                .max(1);
            restored_adj.start_ms = proxy.start_ms.saturating_add(rel_s);
            restored_adj.duration_ms = dur;
            self.adjustment_clips.push(restored_adj);
        }
        self.adjustment_clips
            .sort_by_key(|item| (item.start_ms, item.id.clone()));

        // Restore per-clip side-table entries (including scene settings) into the parent sequence.
        for (old_id, new_id) in &id_map {
            if let Some(v) = def.clip_blend_modes.get(old_id).copied() {
                self.clip_blend_modes.insert(new_id.clone(), v);
            }
            if let Some(v) = def.clip_audio_dsp.get(old_id).cloned() {
                self.clip_audio_dsp.insert(new_id.clone(), v);
            }
            if let Some(v) = def.clip_model3d.get(old_id).cloned() {
                self.clip_model3d.insert(new_id.clone(), v);
            }
            if let Some(v) = def.clip_scene_overlays.get(old_id).cloned() {
                self.clip_scene_overlays.insert(new_id.clone(), v);
            }
            if let Some(v) = def.clip_advanced_color.get(old_id).cloned() {
                self.clip_advanced_color.insert(new_id.clone(), v);
            }
            if let Some(v) = def.clip_keyers.get(old_id).cloned() {
                self.clip_keyers.insert(new_id.clone(), v);
            }
            if let Some(v) = def.clip_motion_tracking.get(old_id).cloned() {
                self.clip_motion_tracking.insert(new_id.clone(), v);
            }
            if let Some(v) = def.clip_image_sequences.get(old_id).cloned() {
                self.clip_image_sequences.insert(new_id.clone(), v);
            }
            if let Some(v) = def.clip_scene_settings.get(old_id).cloned() {
                let merged = proxy_scene_override
                    .as_ref()
                    .map_or(v.clone(), |ovr| v.merge_override(ovr));
                self.clip_scene_settings.insert(new_id.clone(), merged);
            } else if let Some(ref ovr) = proxy_scene_override {
                if !ovr.is_empty() {
                    self.clip_scene_settings.insert(new_id.clone(), ovr.clone());
                }
            }
        }
        for mut edit in def.audio_split_edits {
            if let Some(new_id) = id_map.get(&edit.clip_id) {
                edit.clip_id = new_id.clone();
                self.audio_split_edits.push(edit);
            }
        }
        for mut ramp in def.speed_ramps {
            if let Some(new_id) = id_map.get(&ramp.clip_id) {
                ramp.clip_id = new_id.clone();
                self.speed_ramps.push(ramp);
            }
        }
        for mut tr in def.styled_transitions {
            if let Some(new_id) = id_map.get(&tr.clip_id) {
                tr.clip_id = new_id.clone();
                self.styled_transitions.push(tr);
            }
        }

        self.prune_unused_compound_definition(&compound_id);
        Ok(restored_refs)
    }

    pub(crate) fn prune_unused_compound_definition(&mut self, compound_id: &str) {
        let still_referenced = self.tracks.iter().any(|t| {
            t.clips
                .iter()
                .any(|c| c.compound_clip_id() == Some(compound_id))
        });
        if !still_referenced {
            self.compound_definitions.remove(compound_id);
        }
    }

    /// Returns a borrowed view when no compound clips exist (zero overhead), or an owned
    /// flattened leaf-clip [`TimelineSequence`] where every compound proxy clip has been expanded
    /// into its constituent video, overlay, audio, and subtitle elements in exact z-order and timing.
    pub fn expanded_for_evaluation(&self) -> Cow<'_, TimelineSequence> {
        if !self.has_compound_clips() {
            Cow::Borrowed(self)
        } else {
            Cow::Owned(self.flatten_compound_clips())
        }
    }

    /// Flattens all 1-level compound proxy clips into concrete leaf clips on a single sequence
    /// suitable for preview frame rendering, Smart Render Cache hashing/slicing, FFmpeg MP4
    /// export, audio mixdown, and preflight asset inspection.
    pub fn flatten_compound_clips(&self) -> TimelineSequence {
        let mut flat = TimelineSequence {
            project_id: self.project_id.clone(),
            width: self.width,
            height: self.height,
            fps: self.fps,
            active_mix_preset: self.active_mix_preset,
            tracks: Vec::with_capacity(self.tracks.len() + self.compound_definitions.len() * 2),
            ducking_rules: self.ducking_rules.clone(),
            adjustment_clips: self.adjustment_clips.clone(),
            trim_paths: self.trim_paths.clone(),
            particle_layers: self.particle_layers.clone(),
            depth_camera: self.depth_camera.clone(),
            clip_depth_planes: self.clip_depth_planes.clone(),
            audio_split_edits: self.audio_split_edits.clone(),
            speed_ramps: self.speed_ramps.clone(),
            styled_transitions: self.styled_transitions.clone(),
            markers: self.markers.clone(),
            clip_blend_modes: self.clip_blend_modes.clone(),
            clip_audio_dsp: self.clip_audio_dsp.clone(),
            clip_model3d: self.clip_model3d.clone(),
            clip_scene_overlays: self.clip_scene_overlays.clone(),
            clip_advanced_color: self.clip_advanced_color.clone(),
            clip_keyers: self.clip_keyers.clone(),
            clip_motion_tracking: self.clip_motion_tracking.clone(),
            clip_transform_hierarchy: self.clip_transform_hierarchy.clone(),
            clip_track_mattes: self.clip_track_mattes.clone(),
            clip_scene_settings: self.clip_scene_settings.clone(),
            clip_image_sequences: self.clip_image_sequences.clone(),
            cel_timesheet: self.cel_timesheet.clone(),
            custom_luts: self.custom_luts.clone(),
            default_karaoke_subtitle: self.default_karaoke_subtitle.clone(),
            track_voice_cleanup: self.track_voice_cleanup.clone(),
            compound_definitions: BTreeMap::new(),
            compound_instance_metadata: BTreeMap::new(),
            edit_transactions: Vec::new(),
            fps_num: self.fps_num,
            fps_den: self.fps_den,
            drop_frame_timecode: self.drop_frame_timecode,
            clip_source_fps: self.clip_source_fps.clone(),
            revision: self.revision,
        };

        let mut extra_audio_tracks: Vec<(String, TimelineTrack)> = Vec::new();
        let mut extra_subtitle_tracks: Vec<TimelineTrack> = Vec::new();

        for parent_track in &self.tracks {
            let mut base_track = parent_track.clone();
            let mut host_proxies: Vec<&TimelineClip> = Vec::new();
            base_track.clips.clear();
            for clip in &parent_track.clips {
                if clip.is_compound_clip() {
                    host_proxies.push(clip);
                } else {
                    base_track.clips.push(clip.clone());
                }
            }

            let base_track_idx = flat.tracks.len();
            flat.tracks.push(base_track);

            if host_proxies.is_empty() {
                continue;
            }

            let mut injected_video_tracks: Vec<TimelineTrack> = Vec::new();

            for host in host_proxies {
                let Some(compound_id) = host.compound_clip_id() else {
                    continue;
                };
                let Some(def) = self.compound_definitions.get(compound_id) else {
                    continue;
                };

                let win_start = u64::from(host.source_in_ms);
                let win_end = win_start + u64::from(host.duration_ms);
                let rate = self.rational_fps();
                let host_start_frame = host
                    .start_frame
                    .unwrap_or_else(|| rate.time_ms_to_frame(host.start_ms));
                let host_audio_gain_db = clamp_finite_sum(
                    host.volume_db,
                    host.audio_gain_db,
                    0.0,
                    MIN_AUDIO_GAIN_DB,
                    MAX_AUDIO_GAIN_DB,
                );
                let host_pin = self
                    .resolve_track_pin_for_clip(&host.id)
                    .map(|resolved| resolved.pin);
                let parent_visual_ok = is_visual_track_renderable(parent_track);
                let mut first_video_handled = false;

                for (nested_idx, nested_track) in def.tracks.iter().enumerate() {
                    let mut expanded_clips = Vec::new();
                    for child in &nested_track.clips {
                        if child.is_compound_clip() {
                            continue;
                        }
                        let Some(flat_clip) = build_flattened_leaf_clip(
                            host,
                            child,
                            win_start,
                            win_end,
                            host_start_frame,
                            host_audio_gain_db,
                            rate,
                        ) else {
                            continue;
                        };
                        copy_nested_side_tables(
                            &mut flat,
                            def,
                            &child.id,
                            &flat_clip.id,
                            self.clip_scene_settings.get(&host.id),
                            host_pin.as_ref(),
                        );
                        expanded_clips.push(flat_clip);
                    }

                    let mut expanded_cues = Vec::new();
                    for cue in &nested_track.subtitle_cues {
                        let cue_start = u64::from(cue.start_ms);
                        let cue_end = u64::from(cue.end_ms);
                        if cue_end <= win_start || cue_start >= win_end {
                            continue;
                        }
                        let clamped_s = cue_start.max(win_start);
                        let clamped_e = cue_end.min(win_end);
                        if clamped_e <= clamped_s {
                            continue;
                        }
                        let mut shifted_cue = cue.clone();
                        shifted_cue.id = format!("__cmp__{}__{}", host.id, cue.id);
                        let rel_s = u32::try_from(clamped_s - win_start).unwrap_or(u32::MAX);
                        let rel_e = u32::try_from(clamped_e - win_start).unwrap_or(u32::MAX);
                        shifted_cue.start_ms = host.start_ms.saturating_add(rel_s);
                        shifted_cue.end_ms = host.start_ms.saturating_add(rel_e);
                        expanded_cues.push(shifted_cue);
                    }

                    match nested_track.kind {
                        TrackKind::Video => {
                            if expanded_clips.is_empty() {
                                continue;
                            }
                            let visible = parent_visual_ok && nested_track.visible;
                            let muted = parent_track.muted || nested_track.muted;
                            let can_merge_into_base = !first_video_handled
                                && parent_track.kind == TrackKind::Video
                                && visible
                                && !muted
                                && nested_track.solo == parent_track.solo
                                && track_audio_params_finite(parent_track)
                                && track_audio_params_finite(nested_track)
                                && (nested_track.volume_db - parent_track.volume_db).abs() < 1e-6
                                && (nested_track.gain_db - parent_track.gain_db).abs() < 1e-6
                                && (nested_track.pan - parent_track.pan).abs() < 1e-6
                                && nested_track.default_fit_mode == parent_track.default_fit_mode
                                && expanded_clips.iter().all(|c| {
                                    !flat.tracks[base_track_idx].has_overlap(
                                        c.start_ms,
                                        c.duration_ms,
                                        None,
                                    )
                                });
                            first_video_handled = true;

                            if can_merge_into_base {
                                flat.tracks[base_track_idx].clips.extend(expanded_clips);
                                flat.tracks[base_track_idx].sort_clips();
                            } else {
                                let mut synth = nested_track.clone();
                                synth.id = format!(
                                    "__cmp_trk__{}_{}_{}",
                                    host.id, nested_idx, nested_track.id
                                );
                                synth.visible = visible;
                                synth.muted = muted;
                                synth.solo = parent_track.solo || nested_track.solo;
                                synth.volume_db = normalize_zero(
                                    finite_or(nested_track.volume_db, 0.0)
                                        .clamp(MIN_AUDIO_GAIN_DB, MAX_AUDIO_GAIN_DB),
                                );
                                synth.gain_db = normalize_zero(
                                    finite_or(nested_track.gain_db, 0.0)
                                        .clamp(MIN_AUDIO_GAIN_DB, MAX_AUDIO_GAIN_DB),
                                );
                                synth.pan = normalize_zero(
                                    finite_or(nested_track.pan, 0.0).clamp(-1.0, 1.0),
                                );
                                synth.clips = expanded_clips;
                                synth.subtitle_cues.clear();
                                synth.sort_clips();
                                injected_video_tracks.push(synth);
                            }
                        }
                        TrackKind::AudioBgm | TrackKind::AudioAmbient | TrackKind::AudioSfx => {
                            if expanded_clips.is_empty() {
                                continue;
                            }
                            let mut synth = nested_track.clone();
                            synth.id = format!(
                                "__cmp_trk__{}_{}_{}",
                                host.id, nested_idx, nested_track.id
                            );
                            synth.muted = parent_track.muted || host.muted || nested_track.muted;
                            synth.solo = parent_track.solo || nested_track.solo;
                            synth.volume_db = clamp_finite_sum(
                                nested_track.volume_db,
                                parent_track.volume_db,
                                0.0,
                                MIN_AUDIO_GAIN_DB,
                                MAX_AUDIO_GAIN_DB,
                            );
                            synth.gain_db = clamp_finite_sum(
                                nested_track.gain_db,
                                parent_track.gain_db,
                                0.0,
                                MIN_AUDIO_GAIN_DB,
                                MAX_AUDIO_GAIN_DB,
                            );
                            synth.pan =
                                normalize_zero(finite_or(nested_track.pan, 0.0).clamp(-1.0, 1.0));
                            synth.clips = expanded_clips;
                            synth.subtitle_cues.clear();
                            synth.sort_clips();
                            extra_audio_tracks.push((nested_track.id.clone(), synth));
                        }
                        TrackKind::Subtitle => {
                            if expanded_cues.is_empty() {
                                continue;
                            }
                            let mut synth = nested_track.clone();
                            synth.id = format!(
                                "__cmp_trk__{}_{}_{}",
                                host.id, nested_idx, nested_track.id
                            );
                            synth.visible = parent_visual_ok && nested_track.visible;
                            synth.muted = parent_track.muted || nested_track.muted;
                            synth.clips.clear();
                            synth.subtitle_cues = expanded_cues;
                            extra_subtitle_tracks.push(synth);
                        }
                    }
                }

                // Shift any adjustment clips embedded inside the compound definition.
                for adj in &def.adjustment_clips {
                    let adj_start = u64::from(adj.start_ms);
                    let adj_end = adj_start + u64::from(adj.duration_ms);
                    if adj_end <= win_start || adj_start >= win_end {
                        continue;
                    }
                    let clamped_s = adj_start.max(win_start);
                    let clamped_e = adj_end.min(win_end);
                    if clamped_e <= clamped_s {
                        continue;
                    }
                    let mut shifted = adj.clone();
                    shifted.id = format!("__cmp__{}__{}", host.id, adj.id);
                    let rel_s = u32::try_from(clamped_s - win_start).unwrap_or(u32::MAX);
                    let dur = u32::try_from(clamped_e - clamped_s)
                        .unwrap_or(u32::MAX)
                        .max(1);
                    shifted.start_ms = host.start_ms.saturating_add(rel_s);
                    shifted.duration_ms = dur;
                    flat.adjustment_clips.push(shifted);
                }
            }

            flat.tracks.extend(injected_video_tracks);
        }

        // Merge non-overlapping nested audio tracks into matching parent audio tracks when
        // possible (preserving ducking rules / voice cleanup), otherwise append synthetic tracks.
        for (orig_track_id, audio_track) in extra_audio_tracks {
            let merged_into = flat.tracks.iter_mut().find(|existing| {
                existing.kind == audio_track.kind
                    && existing.muted == audio_track.muted
                    && existing.solo == audio_track.solo
                    && track_audio_params_finite(existing)
                    && track_audio_params_finite(&audio_track)
                    && (existing.volume_db - audio_track.volume_db).abs() < 1e-6
                    && (existing.gain_db - audio_track.gain_db).abs() < 1e-6
                    && (existing.pan - audio_track.pan).abs() < 1e-6
                    && existing.id == orig_track_id
                    && audio_track
                        .clips
                        .iter()
                        .all(|c| !existing.has_overlap(c.start_ms, c.duration_ms, None))
            });
            if let Some(target) = merged_into {
                target.clips.extend(audio_track.clips);
                target.sort_clips();
            } else {
                flat.tracks.push(audio_track);
            }
        }
        flat.tracks.extend(extra_subtitle_tracks);
        flat.adjustment_clips
            .sort_by_key(|item| (item.start_ms, item.id.clone()));
        flat
    }

    fn find_compound_proxy_indices(
        &self,
        track_id: &str,
        clip_id: &str,
    ) -> Result<(usize, usize), TimelineError> {
        let trimmed_track = track_id.trim();
        if !trimmed_track.is_empty() {
            let track_idx = self
                .tracks
                .iter()
                .position(|t| t.id == trimmed_track)
                .ok_or_else(|| TimelineError::TrackNotFound(trimmed_track.to_string()))?;
            let clip_idx = self.tracks[track_idx]
                .clips
                .iter()
                .position(|c| c.id == clip_id)
                .or_else(|| {
                    self.tracks[track_idx]
                        .clips
                        .iter()
                        .position(|c| c.compound_clip_id() == Some(clip_id))
                })
                .ok_or_else(|| TimelineError::ClipNotFound(clip_id.to_string()))?;
            return Ok((track_idx, clip_idx));
        }

        for (track_idx, track) in self.tracks.iter().enumerate() {
            if let Some(clip_idx) = track.clips.iter().position(|c| c.id == clip_id) {
                return Ok((track_idx, clip_idx));
            }
        }
        for (track_idx, track) in self.tracks.iter().enumerate() {
            if let Some(clip_idx) = track
                .clips
                .iter()
                .position(|c| c.compound_clip_id() == Some(clip_id))
            {
                return Ok((track_idx, clip_idx));
            }
        }
        Err(TimelineError::ClipNotFound(clip_id.to_string()))
    }

    fn count_compound_usages(&self, compound_id: &str) -> usize {
        self.tracks
            .iter()
            .flat_map(|t| t.clips.iter())
            .filter(|c| c.compound_clip_id() == Some(compound_id))
            .count()
    }

    fn sync_untrimmed_proxy_durations(
        &mut self,
        compound_id: &str,
        old_def_duration: u32,
        next_def_duration: u32,
    ) {
        if next_def_duration == old_def_duration {
            return;
        }
        let rate = self.rational_fps();
        for parent_track in &mut self.tracks {
            let mut updates: Vec<(usize, u32)> = Vec::new();
            for (idx, clip) in parent_track.clips.iter().enumerate() {
                if clip.compound_clip_id() == Some(compound_id)
                    && clip.duration_ms == old_def_duration
                {
                    let safe = next_def_duration < old_def_duration
                        || !parent_track.has_overlap(
                            clip.start_ms,
                            next_def_duration,
                            Some(&clip.id),
                        );
                    if safe {
                        updates.push((idx, next_def_duration));
                    }
                }
            }
            for (idx, dur) in updates {
                let clip = &mut parent_track.clips[idx];
                clip.duration_ms = dur;
                if clip.duration_frames.is_some() {
                    clip.duration_frames = Some(rate.duration_ms_to_frame_count(dur).max(1));
                }
            }
        }
    }

    fn clip_id_exists_anywhere(&self, clip_id: &str) -> bool {
        self.clip_id_exists(clip_id)
            || self
                .compound_definitions
                .values()
                .any(|def| def.find_clip(clip_id).is_some())
    }

    fn validate_proxy_host_track(
        &self,
        target_track_id: &str,
        start_ms: u32,
        duration_ms: u32,
    ) -> Result<usize, TimelineError> {
        let trimmed = target_track_id.trim();
        let idx = self
            .tracks
            .iter()
            .position(|t| t.id == trimmed)
            .ok_or_else(|| TimelineError::TrackNotFound(trimmed.to_string()))?;
        if self.tracks[idx].kind != TrackKind::Video {
            return Err(TimelineError::InvalidSpec(format!(
                "Track '{trimmed}' must be a Video track to place a compound clip"
            )));
        }
        if self.tracks[idx].has_overlap(start_ms, duration_ms, None) {
            return Err(TimelineError::InvalidSpec(format!(
                "トラック '{trimmed}' の指定位置 ({start_ms}ms) には既存クリップが重なっているため配置できません"
            )));
        }
        Ok(idx)
    }

    fn resolve_new_compound_id(&self, requested: Option<&str>) -> Result<String, TimelineError> {
        match requested.map(str::trim).filter(|s| !s.is_empty()) {
            Some(explicit) => {
                if self.compound_definitions.contains_key(explicit)
                    || self.clip_id_exists_anywhere(explicit)
                    || is_compound_source_path(explicit)
                {
                    return Err(TimelineError::InvalidSpec(format!(
                        "Compound clip id already exists or is invalid: {explicit}"
                    )));
                }
                Ok(explicit.to_string())
            }
            None => Ok(self.next_unique_compound_id()),
        }
    }

    fn resolve_new_proxy_clip_id(
        &self,
        requested: Option<&str>,
        base_id: &str,
    ) -> Result<String, TimelineError> {
        match requested.map(str::trim).filter(|s| !s.is_empty()) {
            Some(explicit) => {
                if self.clip_id_exists_anywhere(explicit) {
                    return Err(TimelineError::InvalidSpec(format!(
                        "Proxy clip id already exists: {explicit}"
                    )));
                }
                Ok(explicit.to_string())
            }
            None => {
                let mut idx = 1u32;
                loop {
                    let candidate = format!("{base_id}_ref_{idx}");
                    if !self.clip_id_exists_anywhere(&candidate) {
                        return Ok(candidate);
                    }
                    idx += 1;
                }
            }
        }
    }

    fn clone_compound_definition_independent(
        &self,
        source_def: &CompoundClipDefinition,
        new_compound_id: &str,
        new_name: &str,
        scene_override: Option<&ClipSceneSettingRefs>,
    ) -> CompoundClipDefinition {
        let mut used_ids: BTreeSet<String> = self
            .tracks
            .iter()
            .flat_map(|t| t.clips.iter().map(|c| c.id.clone()))
            .collect();
        for def in self.compound_definitions.values() {
            for t in &def.tracks {
                for c in &t.clips {
                    used_ids.insert(c.id.clone());
                }
            }
        }

        let mut id_map: BTreeMap<String, String> = BTreeMap::new();
        let mut cloned_tracks = Vec::with_capacity(source_def.tracks.len());
        for track in &source_def.tracks {
            let mut next_track = track.clone();
            for clip in &mut next_track.clips {
                let old_id = clip.id.clone();
                let new_id = allocate_unique_id(&used_ids, &format!("{old_id}_{new_compound_id}"));
                used_ids.insert(new_id.clone());
                id_map.insert(old_id, new_id.clone());
                clip.id = new_id;
            }
            for cue in &mut next_track.subtitle_cues {
                cue.id = format!("{}_{new_compound_id}", cue.id);
            }
            cloned_tracks.push(next_track);
        }

        let mut def = CompoundClipDefinition {
            id: new_compound_id.to_string(),
            name: new_name.to_string(),
            duration_ms: source_def.duration_ms,
            tracks: cloned_tracks,
            adjustment_clips: source_def
                .adjustment_clips
                .iter()
                .map(|adj| {
                    let mut cloned = adj.clone();
                    cloned.id = format!("{}_{new_compound_id}", adj.id);
                    cloned
                })
                .collect(),
            audio_split_edits: source_def
                .audio_split_edits
                .iter()
                .filter_map(|edit| {
                    let mut cloned = edit.clone();
                    cloned.clip_id = id_map.get(&edit.clip_id)?.clone();
                    Some(cloned)
                })
                .collect(),
            speed_ramps: source_def
                .speed_ramps
                .iter()
                .filter_map(|ramp| {
                    let mut cloned = ramp.clone();
                    cloned.clip_id = id_map.get(&ramp.clip_id)?.clone();
                    Some(cloned)
                })
                .collect(),
            styled_transitions: source_def
                .styled_transitions
                .iter()
                .filter_map(|tr| {
                    let mut cloned = tr.clone();
                    cloned.clip_id = id_map.get(&tr.clip_id)?.clone();
                    Some(cloned)
                })
                .collect(),
            clip_blend_modes: BTreeMap::new(),
            clip_audio_dsp: BTreeMap::new(),
            clip_model3d: BTreeMap::new(),
            clip_scene_overlays: BTreeMap::new(),
            clip_advanced_color: BTreeMap::new(),
            clip_keyers: BTreeMap::new(),
            clip_motion_tracking: BTreeMap::new(),
            clip_scene_settings: BTreeMap::new(),
            clip_image_sequences: BTreeMap::new(),
            revision: 1,
        };

        for (old_id, new_id) in &id_map {
            if let Some(&v) = source_def.clip_blend_modes.get(old_id) {
                def.clip_blend_modes.insert(new_id.clone(), v);
            }
            if let Some(v) = source_def.clip_audio_dsp.get(old_id) {
                def.clip_audio_dsp.insert(new_id.clone(), v.clone());
            }
            if let Some(v) = source_def.clip_model3d.get(old_id) {
                def.clip_model3d.insert(new_id.clone(), v.clone());
            }
            if let Some(v) = source_def.clip_scene_overlays.get(old_id) {
                def.clip_scene_overlays.insert(new_id.clone(), v.clone());
            }
            if let Some(v) = source_def.clip_advanced_color.get(old_id) {
                def.clip_advanced_color.insert(new_id.clone(), v.clone());
            }
            if let Some(v) = source_def.clip_keyers.get(old_id) {
                def.clip_keyers.insert(new_id.clone(), v.clone());
            }
            if let Some(v) = source_def.clip_motion_tracking.get(old_id) {
                def.clip_motion_tracking.insert(new_id.clone(), v.clone());
            }
            if let Some(v) = source_def.clip_image_sequences.get(old_id) {
                def.clip_image_sequences.insert(new_id.clone(), v.clone());
            }
            if let Some(v) = source_def.clip_scene_settings.get(old_id) {
                let merged = scene_override.map_or_else(|| v.clone(), |ovr| v.merge_override(ovr));
                if !merged.is_empty() {
                    def.clip_scene_settings.insert(new_id.clone(), merged);
                }
            }
        }
        def
    }

    fn next_unique_compound_id(&self) -> String {
        let mut idx = 1u32;
        loop {
            let candidate = format!("compound_{idx}");
            if !self.compound_definitions.contains_key(&candidate)
                && !self.clip_id_exists_anywhere(&candidate)
            {
                return candidate;
            }
            idx += 1;
        }
    }
}

fn allocate_unique_id(used: &BTreeSet<String>, base: &str) -> String {
    if !used.contains(base) {
        return base.to_string();
    }
    let mut idx = 2u32;
    loop {
        let candidate = format!("{base}_{idx}");
        if !used.contains(&candidate) {
            return candidate;
        }
        idx += 1;
    }
}

fn merge_optional_scene_settings(
    base: Option<&ClipSceneSettingRefs>,
    override_refs: Option<&ClipSceneSettingRefs>,
) -> Option<ClipSceneSettingRefs> {
    match (base, override_refs) {
        (Some(b), Some(o)) => {
            let merged = b.merge_override(o);
            (!merged.is_empty()).then_some(merged)
        }
        (Some(b), None) => {
            let clean = b.clone().normalized();
            (!clean.is_empty()).then_some(clean)
        }
        (None, Some(o)) => {
            let clean = o.clone().normalized();
            (!clean.is_empty()).then_some(clean)
        }
        (None, None) => None,
    }
}

fn build_compound_proxy_clip(
    clip_id: String,
    name: String,
    compound_id: &str,
    start_ms: u32,
    duration_ms: u32,
) -> TimelineClip {
    TimelineClip {
        id: clip_id,
        name,
        source_path: format!("{COMPOUND_SOURCE_PREFIX}{compound_id}"),
        start_ms,
        duration_ms,
        source_in_ms: 0,
        transform: ClipTransform::default(),
        adjustment: ClipColorAdjustment::default(),
        transition_in: None,
        keyframes: Vec::new(),
        effects: Vec::new(),
        volume_db: 0.0,
        audio_gain_db: 0.0,
        fade_in_ms: 0,
        fade_out_ms: 0,
        muted: false,
        fit_mode: None,
        start_frame: None,
        duration_frames: None,
        source_in_frame: None,
    }
}

fn build_flattened_leaf_clip(
    host: &TimelineClip,
    child: &TimelineClip,
    win_start: u64,
    win_end: u64,
    host_start_frame: u64,
    host_audio_gain_db: f64,
    rate: RationalFps,
) -> Option<TimelineClip> {
    let child_start = u64::from(child.start_ms);
    let child_end = child_start + u64::from(child.duration_ms);
    if child_end <= win_start || child_start >= win_end {
        return None;
    }
    let clamped_start = child_start.max(win_start);
    let clamped_end = child_end.min(win_end);
    let visible_dur_u64 = clamped_end.saturating_sub(clamped_start);
    if visible_dur_u64 == 0 {
        return None;
    }
    let visible_dur = u32::try_from(visible_dur_u64).unwrap_or(u32::MAX);
    let head_cut_u64 = clamped_start.saturating_sub(child_start);
    let head_cut = u32::try_from(head_cut_u64).unwrap_or(u32::MAX);
    let rel_start = u32::try_from(clamped_start.saturating_sub(win_start)).unwrap_or(u32::MAX);
    let abs_start_ms = host.start_ms.saturating_add(rel_start);

    let source_in_ms = if head_cut > 0 && !is_still_image_path(&child.source_path) {
        let raw_speed = child.effective_speed();
        let safe_speed = if raw_speed.is_finite() {
            raw_speed.clamp(0.1, 8.0)
        } else {
            1.0
        };
        let advance = (f64::from(head_cut) * safe_speed)
            .round()
            .clamp(0.0, f64::from(u32::MAX)) as u32;
        child.source_in_ms.saturating_add(advance)
    } else {
        child.source_in_ms
    };

    let keyframes: Vec<KeyframeSpec> = if head_cut > 0 {
        trim_keyframes_for_head_cut(child, head_cut)
    } else {
        child.keyframes.clone()
    };

    let (start_frame, duration_frames, source_in_frame) = if child.has_frame_timing()
        && head_cut_u64 == 0
        && clamped_end == child_end
        && win_start == 0
    {
        let child_sf = child
            .start_frame
            .unwrap_or_else(|| rate.time_ms_to_frame(child.start_ms));
        let child_df = child
            .duration_frames
            .unwrap_or_else(|| rate.duration_ms_to_frame_count(child.duration_ms))
            .max(1);
        (
            Some(host_start_frame.saturating_add(child_sf)),
            Some(child_df),
            child.source_in_frame,
        )
    } else {
        (None, None, None)
    };

    let fade_in_ms = if head_cut > 0 {
        0
    } else {
        child.fade_in_ms.min(visible_dur)
    };
    let fade_out_ms = if clamped_end < child_end {
        0
    } else {
        child
            .fade_out_ms
            .min(visible_dur.saturating_sub(fade_in_ms))
    };

    Some(TimelineClip {
        id: format!("__cmp__{}__{}", host.id, child.id),
        name: child.name.clone(),
        source_path: child.source_path.clone(),
        start_ms: abs_start_ms,
        duration_ms: visible_dur,
        source_in_ms,
        transform: compose_clip_transform(&child.transform, &host.transform),
        adjustment: compose_clip_adjustment(&child.adjustment, &host.adjustment),
        transition_in: if head_cut == 0 {
            child.transition_in.clone()
        } else {
            None
        },
        keyframes,
        effects: child.effects.clone(),
        volume_db: normalize_zero(
            finite_or(child.volume_db, 0.0).clamp(MIN_AUDIO_GAIN_DB, MAX_AUDIO_GAIN_DB),
        ),
        audio_gain_db: clamp_finite_sum(
            child.audio_gain_db,
            host_audio_gain_db,
            0.0,
            MIN_AUDIO_GAIN_DB,
            MAX_AUDIO_GAIN_DB,
        ),
        fade_in_ms,
        fade_out_ms,
        muted: child.muted || host.muted,
        fit_mode: child.fit_mode.or(host.fit_mode),
        start_frame,
        duration_frames,
        source_in_frame,
    })
}

fn copy_nested_side_tables(
    flat: &mut TimelineSequence,
    def: &CompoundClipDefinition,
    child_id: &str,
    flat_clip_id: &str,
    host_scene_override: Option<&ClipSceneSettingRefs>,
    host_pin: Option<&MotionTrackPinSpec>,
) {
    if let Some(&blend) = def.clip_blend_modes.get(child_id) {
        flat.clip_blend_modes
            .insert(flat_clip_id.to_string(), blend);
    }
    if let Some(dsp) = def.clip_audio_dsp.get(child_id) {
        flat.clip_audio_dsp
            .insert(flat_clip_id.to_string(), dsp.clone());
    }
    if let Some(m3d) = def.clip_model3d.get(child_id) {
        flat.clip_model3d
            .insert(flat_clip_id.to_string(), m3d.clone());
    }
    if let Some(overlays) = def.clip_scene_overlays.get(child_id) {
        flat.clip_scene_overlays
            .insert(flat_clip_id.to_string(), overlays.clone());
    }
    if let Some(color) = def.clip_advanced_color.get(child_id) {
        flat.clip_advanced_color
            .insert(flat_clip_id.to_string(), color.clone());
    }
    if let Some(keyer) = def.clip_keyers.get(child_id) {
        flat.clip_keyers
            .insert(flat_clip_id.to_string(), keyer.clone());
    }
    if let Some(mt) = def.clip_motion_tracking.get(child_id) {
        flat.clip_motion_tracking
            .insert(flat_clip_id.to_string(), mt.clone());
    }
    if let Some(seq_spec) = def.clip_image_sequences.get(child_id) {
        flat.clip_image_sequences
            .insert(flat_clip_id.to_string(), seq_spec.clone());
    }
    if let Some(pin) = host_pin {
        let entry = flat
            .clip_motion_tracking
            .entry(flat_clip_id.to_string())
            .or_default();
        if entry.pin.is_none() {
            entry.pin = Some(pin.clone());
        }
    }
    if let Some(settings) = def.clip_scene_settings.get(child_id) {
        let merged = host_scene_override
            .map_or_else(|| settings.clone(), |ovr| settings.merge_override(ovr));
        flat.clip_scene_settings
            .insert(flat_clip_id.to_string(), merged);
    } else if let Some(ovr) = host_scene_override {
        if !ovr.is_empty() {
            flat.clip_scene_settings
                .insert(flat_clip_id.to_string(), ovr.clone());
        }
    }
    for edit in &def.audio_split_edits {
        if edit.clip_id == child_id {
            let mut cloned = edit.clone();
            cloned.clip_id = flat_clip_id.to_string();
            flat.audio_split_edits.push(cloned);
        }
    }
    for ramp in &def.speed_ramps {
        if ramp.clip_id == child_id {
            let mut cloned = ramp.clone();
            cloned.clip_id = flat_clip_id.to_string();
            flat.speed_ramps.push(cloned);
        }
    }
    for tr in &def.styled_transitions {
        if tr.clip_id == child_id {
            let mut cloned = tr.clone();
            cloned.clip_id = flat_clip_id.to_string();
            flat.styled_transitions.push(cloned);
        }
    }
}

fn trim_keyframes_for_head_cut(child: &TimelineClip, head_cut: u32) -> Vec<KeyframeSpec> {
    if child.keyframes.is_empty() {
        return Vec::new();
    }
    let mut grouped: BTreeMap<u8, (KeyframeProperty, Vec<&KeyframeSpec>)> = BTreeMap::new();
    for kf in &child.keyframes {
        let code = match kf.property {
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
        };
        grouped
            .entry(code)
            .or_insert_with(|| (kf.property, Vec::new()))
            .1
            .push(kf);
    }

    let mut out = Vec::with_capacity(child.keyframes.len());
    for (code, (prop, mut kfs)) in grouped {
        kfs.sort_by_key(|kf| kf.time_ms);
        let has_exact_cut = kfs.iter().any(|kf| kf.time_ms == head_cut);
        let has_before_cut = kfs.iter().any(|kf| kf.time_ms < head_cut);
        if !has_exact_cut && has_before_cut {
            if let Some(val) = child.evaluate_property(prop, head_cut) {
                let start_easing = kfs
                    .windows(2)
                    .find(|pair| pair[0].time_ms <= head_cut && head_cut < pair[1].time_ms)
                    .map_or(EasingKind::Linear, |pair| {
                        let resolved = resolve_segment_easing(pair[0].easing, pair[1].easing);
                        if resolved == EasingKind::Hold {
                            EasingKind::Hold
                        } else {
                            EasingKind::Linear
                        }
                    });
                out.push(KeyframeSpec {
                    id: format!("__cmp_cut_{code}_0"),
                    property: prop,
                    time_ms: 0,
                    value: val,
                    easing: start_easing,
                });
            }
        }
        for kf in kfs {
            if kf.time_ms >= head_cut {
                out.push(KeyframeSpec {
                    time_ms: kf.time_ms.saturating_sub(head_cut),
                    ..kf.clone()
                });
            }
        }
    }
    out
}
