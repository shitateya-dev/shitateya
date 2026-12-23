//! Pure-domain 2D motion tracking, handheld video stabilization, and tracked
//! mosaic/blur pixel processing.
//!
//! Zero external I/O, FFmpeg, image crate, or UI dependencies — shared directly by
//! timeline preview (`frame_renderer`), MP4 export (`smooth_zoom_renderer`), and
//! real decoded-frame motion analysis (`motion_analyzer`) so preview and exported
//! video match bit-for-bit.

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

use super::{ClipTransform, TimelineError};

fn default_true() -> bool {
    true
}

fn default_one() -> f64 {
    1.0
}

fn default_stab_strength() -> f64 {
    65.0
}

fn default_max_zoom() -> f64 {
    1.25
}

fn default_ref_width() -> u32 {
    1920
}

fn default_ref_height() -> u32 {
    1080
}

fn default_mosaic_scale() -> f64 {
    1.15
}

fn default_blur_radius() -> f64 {
    14.0
}

fn default_mosaic_block() -> u32 {
    12
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StabilizationMode {
    #[default]
    Perspective,
    Translation,
    CameraLock,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StabilizationSmoothingKernel {
    #[default]
    Gaussian,
    MovingAverage,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CameraMotionSampleSpec {
    pub frame_index: u32,
    pub time_ms: f64,
    /// Cumulative horizontal scene displacement in reference pixels (`ref_width`).
    pub x: f64,
    /// Cumulative vertical scene displacement in reference pixels (`ref_height`).
    pub y: f64,
    #[serde(default)]
    pub rotation_deg: f64,
}

impl CameraMotionSampleSpec {
    pub fn validate(&self) -> Result<(), TimelineError> {
        if !self.time_ms.is_finite() || self.time_ms < 0.0 {
            return Err(TimelineError::InvalidSpec(
                "CameraMotionSampleSpec time_ms must be finite and non-negative".to_string(),
            ));
        }
        if !self.x.is_finite() || !self.y.is_finite() || !self.rotation_deg.is_finite() {
            return Err(TimelineError::InvalidSpec(
                "CameraMotionSampleSpec coordinates and rotation must be finite".to_string(),
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ClipStabilizationSpec {
    pub enabled: bool,
    pub mode: StabilizationMode,
    pub smoothing_kernel: StabilizationSmoothingKernel,
    pub strength: f64,
    pub camera_lock: bool,
    pub auto_crop: bool,
    pub max_zoom: f64,
    pub ref_width: u32,
    pub ref_height: u32,
    pub samples: Vec<CameraMotionSampleSpec>,
    pub applied_zoom: f64,
    pub required_zoom: f64,
    pub bypassed: bool,
}

impl Default for ClipStabilizationSpec {
    fn default() -> Self {
        Self {
            enabled: false,
            mode: StabilizationMode::Perspective,
            smoothing_kernel: StabilizationSmoothingKernel::Gaussian,
            strength: default_stab_strength(),
            camera_lock: false,
            auto_crop: default_true(),
            max_zoom: default_max_zoom(),
            ref_width: default_ref_width(),
            ref_height: default_ref_height(),
            samples: Vec::new(),
            applied_zoom: default_one(),
            required_zoom: default_one(),
            bypassed: false,
        }
    }
}

impl ClipStabilizationSpec {
    pub fn is_active(&self) -> bool {
        self.enabled && !self.bypassed && !self.samples.is_empty()
    }

    pub fn validate(&self) -> Result<(), TimelineError> {
        if !self.strength.is_finite() || !(0.0..=100.0).contains(&self.strength) {
            return Err(TimelineError::InvalidSpec(
                "ClipStabilizationSpec strength must be within [0.0, 100.0]".to_string(),
            ));
        }
        if !self.max_zoom.is_finite() || !(1.0..=2.5).contains(&self.max_zoom) {
            return Err(TimelineError::InvalidSpec(
                "ClipStabilizationSpec max_zoom must be within [1.0, 2.5]".to_string(),
            ));
        }
        if self.ref_width < 16 || self.ref_height < 16 {
            return Err(TimelineError::InvalidSpec(
                "ClipStabilizationSpec ref_width and ref_height must be at least 16".to_string(),
            ));
        }
        if !self.applied_zoom.is_finite()
            || !self.required_zoom.is_finite()
            || self.applied_zoom < 1.0
            || self.required_zoom < 1.0
        {
            return Err(TimelineError::InvalidSpec(
                "ClipStabilizationSpec zoom metrics must be finite and at least 1.0".to_string(),
            ));
        }
        for sample in &self.samples {
            sample.validate()?;
        }
        Ok(())
    }

    pub fn recompute_zoom_metrics(&mut self) {
        let plan = compute_stabilization_offsets(self);
        self.required_zoom = plan.required_zoom;
        self.applied_zoom = plan.applied_zoom;
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct TrackingRegionSpec {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Default for TrackingRegionSpec {
    fn default() -> Self {
        Self {
            x: 12.0,
            y: 10.0,
            width: 64.0,
            height: 64.0,
        }
    }
}

impl TrackingRegionSpec {
    pub fn validate(&self) -> Result<(), TimelineError> {
        if !self.x.is_finite()
            || !self.y.is_finite()
            || !self.width.is_finite()
            || !self.height.is_finite()
        {
            return Err(TimelineError::InvalidSpec(
                "TrackingRegionSpec coordinates must be finite".to_string(),
            ));
        }
        if self.width < 2.0 || self.height < 2.0 {
            return Err(TimelineError::InvalidSpec(
                "TrackingRegionSpec width and height must be at least 2 px".to_string(),
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TrackPointSpec {
    pub frame_index: u32,
    pub time_ms: f64,
    pub x: f64,
    pub y: f64,
    pub center_x: f64,
    pub center_y: f64,
    pub dx: f64,
    pub dy: f64,
    #[serde(default = "default_one")]
    pub confidence: f64,
    #[serde(default)]
    pub lost: bool,
}

impl TrackPointSpec {
    pub fn validate(&self) -> Result<(), TimelineError> {
        if !self.time_ms.is_finite()
            || self.time_ms < 0.0
            || !self.x.is_finite()
            || !self.y.is_finite()
            || !self.center_x.is_finite()
            || !self.center_y.is_finite()
            || !self.dx.is_finite()
            || !self.dy.is_finite()
            || !self.confidence.is_finite()
        {
            return Err(TimelineError::InvalidSpec(
                "TrackPointSpec numeric fields must be finite".to_string(),
            ));
        }
        if !(0.0..=1.0).contains(&self.confidence) {
            return Err(TimelineError::InvalidSpec(
                "TrackPointSpec confidence must be within [0.0, 1.0]".to_string(),
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TrackingFollowTargetKind {
    Caption,
    #[default]
    MosaicBlur,
    StickerImage,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct MotionTrackAttachmentSpec {
    pub target_kind: TrackingFollowTargetKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_clip_id: Option<String>,
    pub offset_x: f64,
    pub offset_y: f64,
    pub scale_multiplier: f64,
    pub blur_radius_px: f64,
    pub mosaic_block_px: u32,
    pub lock_x: bool,
    pub lock_y: bool,
}

impl Default for MotionTrackAttachmentSpec {
    fn default() -> Self {
        Self {
            target_kind: TrackingFollowTargetKind::MosaicBlur,
            target_clip_id: None,
            offset_x: 0.0,
            offset_y: 0.0,
            scale_multiplier: default_mosaic_scale(),
            blur_radius_px: default_blur_radius(),
            mosaic_block_px: default_mosaic_block(),
            lock_x: false,
            lock_y: false,
        }
    }
}

impl MotionTrackAttachmentSpec {
    pub fn validate(&self) -> Result<(), TimelineError> {
        if !self.offset_x.is_finite()
            || !self.offset_y.is_finite()
            || !self.scale_multiplier.is_finite()
            || !self.blur_radius_px.is_finite()
        {
            return Err(TimelineError::InvalidSpec(
                "MotionTrackAttachmentSpec numeric fields must be finite".to_string(),
            ));
        }
        if !(0.2..=4.0).contains(&self.scale_multiplier) {
            return Err(TimelineError::InvalidSpec(
                "MotionTrackAttachmentSpec scale_multiplier must be within [0.2, 4.0]".to_string(),
            ));
        }
        if !(0.0..=80.0).contains(&self.blur_radius_px) {
            return Err(TimelineError::InvalidSpec(
                "MotionTrackAttachmentSpec blur_radius_px must be within [0.0, 80.0]".to_string(),
            ));
        }
        if !(2..=64).contains(&self.mosaic_block_px) {
            return Err(TimelineError::InvalidSpec(
                "MotionTrackAttachmentSpec mosaic_block_px must be within [2, 64]".to_string(),
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MotionTrackOverrideMode {
    /// Adds `(offset_x, offset_y)` on top of the automatic tracking point inside `[start_ms, end_ms]`.
    #[default]
    RelativeOffset,
    /// Replaces the tracked displacement `(dx, dy)` inside `[start_ms, end_ms]` with `(offset_x, offset_y)`.
    AbsoluteOffset,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MotionTrackOverrideKeyframeSpec {
    pub time_ms: f64,
    pub offset_x: f64,
    pub offset_y: f64,
}

impl MotionTrackOverrideKeyframeSpec {
    pub fn validate(&self, start_ms: f64, end_ms: f64) -> Result<(), TimelineError> {
        if !self.time_ms.is_finite() || !self.offset_x.is_finite() || !self.offset_y.is_finite() {
            return Err(TimelineError::InvalidSpec(
                "MotionTrackOverrideKeyframeSpec numeric fields must be finite".to_string(),
            ));
        }
        if self.time_ms < start_ms - 1e-6 || self.time_ms > end_ms + 1e-6 {
            return Err(TimelineError::InvalidSpec(format!(
                "MotionTrackOverrideKeyframeSpec time_ms ({}) must lie within [{start_ms}, {end_ms}]",
                self.time_ms
            )));
        }
        Ok(())
    }
}

/// Independent non-destructive manual override span layered on top of immutable automatic
/// tracking samples (`ClipMotionTrackSpec::points`). Strictly zero outside `[start_ms, end_ms]`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct MotionTrackManualOverrideSpec {
    pub id: String,
    pub start_ms: f64,
    pub end_ms: f64,
    pub offset_x: f64,
    pub offset_y: f64,
    pub mode: MotionTrackOverrideMode,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub keyframes: Vec<MotionTrackOverrideKeyframeSpec>,
    #[serde(default)]
    pub feather_ms: f64,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub label: String,
}

impl Default for MotionTrackManualOverrideSpec {
    fn default() -> Self {
        Self {
            id: String::new(),
            start_ms: 0.0,
            end_ms: 0.0,
            offset_x: 0.0,
            offset_y: 0.0,
            mode: MotionTrackOverrideMode::RelativeOffset,
            keyframes: Vec::new(),
            feather_ms: 0.0,
            enabled: true,
            label: String::new(),
        }
    }
}

impl MotionTrackManualOverrideSpec {
    pub fn validate(&self) -> Result<(), TimelineError> {
        if self.id.trim().is_empty() {
            return Err(TimelineError::InvalidSpec(
                "MotionTrackManualOverrideSpec id must not be empty".to_string(),
            ));
        }
        if !self.start_ms.is_finite()
            || !self.end_ms.is_finite()
            || !self.offset_x.is_finite()
            || !self.offset_y.is_finite()
            || !self.feather_ms.is_finite()
        {
            return Err(TimelineError::InvalidSpec(
                "MotionTrackManualOverrideSpec numeric fields must be finite".to_string(),
            ));
        }
        if self.start_ms < 0.0 || self.end_ms < self.start_ms {
            return Err(TimelineError::InvalidSpec(format!(
                "MotionTrackManualOverrideSpec requires 0 <= start_ms <= end_ms (got [{}, {}])",
                self.start_ms, self.end_ms
            )));
        }
        if self.feather_ms < 0.0 {
            return Err(TimelineError::InvalidSpec(
                "MotionTrackManualOverrideSpec feather_ms must be non-negative".to_string(),
            ));
        }
        for kf in &self.keyframes {
            kf.validate(self.start_ms, self.end_ms)?;
        }
        Ok(())
    }

    /// Evaluates `(offset_x, offset_y, weight)` at `local_time_ms`.
    /// Returns `None` whenever disabled, non-finite, or strictly outside `[start_ms, end_ms]`.
    pub fn evaluate_at(&self, local_time_ms: f64) -> Option<(f64, f64, f64)> {
        if !self.enabled
            || !local_time_ms.is_finite()
            || !self.start_ms.is_finite()
            || !self.end_ms.is_finite()
            || !self.feather_ms.is_finite()
            || self.start_ms < 0.0
            || self.end_ms < self.start_ms
            || self.feather_ms < 0.0
            || local_time_ms < self.start_ms
            || local_time_ms > self.end_ms
        {
            return None;
        }
        let weight = if self.feather_ms <= 1e-6 {
            1.0
        } else {
            let half_span = (self.end_ms - self.start_ms).max(0.0) * 0.5;
            let eff_feather = self.feather_ms.min(half_span);
            if eff_feather <= 1e-6 {
                1.0
            } else {
                let w_in = ((local_time_ms - self.start_ms) / eff_feather).clamp(0.0, 1.0);
                let w_out = ((self.end_ms - local_time_ms) / eff_feather).clamp(0.0, 1.0);
                w_in.min(w_out)
            }
        };
        let (ox, oy) = if self.keyframes.is_empty() {
            (self.offset_x, self.offset_y)
        } else {
            interpolate_override_keyframes(&self.keyframes, local_time_ms)?
        };
        if !ox.is_finite() || !oy.is_finite() || !weight.is_finite() {
            return None;
        }
        Some((
            normalize_zero(ox),
            normalize_zero(oy),
            normalize_zero(weight),
        ))
    }
}

fn normalize_zero(value: f64) -> f64 {
    if value == 0.0 {
        0.0
    } else {
        value
    }
}

fn lerp_finite(a: f64, b: f64, u: f64) -> f64 {
    let safe_a = if a.is_finite() {
        normalize_zero(a)
    } else {
        0.0
    };
    let safe_b = if b.is_finite() {
        normalize_zero(b)
    } else {
        0.0
    };
    if !u.is_finite() {
        return safe_a;
    }
    let t = u.clamp(0.0, 1.0);
    if t == 0.0 {
        return safe_a;
    }
    if t == 1.0 {
        return safe_b;
    }
    if safe_a == safe_b {
        return safe_a;
    }
    let val = safe_a * (1.0 - t) + safe_b * t;
    if val.is_finite() {
        normalize_zero(val)
    } else {
        safe_a
    }
}

fn interpolate_override_keyframes(
    keyframes: &[MotionTrackOverrideKeyframeSpec],
    local_time_ms: f64,
) -> Option<(f64, f64)> {
    let mut prev: Option<&MotionTrackOverrideKeyframeSpec> = None;
    let mut next: Option<&MotionTrackOverrideKeyframeSpec> = None;
    let mut min_kf: Option<&MotionTrackOverrideKeyframeSpec> = None;
    for kf in keyframes {
        if !kf.time_ms.is_finite() || !kf.offset_x.is_finite() || !kf.offset_y.is_finite() {
            continue;
        }
        if min_kf.is_none_or(|m| kf.time_ms < m.time_ms) {
            min_kf = Some(kf);
        }
        if kf.time_ms <= local_time_ms && prev.is_none_or(|p| kf.time_ms >= p.time_ms) {
            prev = Some(kf);
        }
        if kf.time_ms >= local_time_ms && next.is_none_or(|n| kf.time_ms <= n.time_ms) {
            next = Some(kf);
        }
    }
    let (ox, oy) = match (prev, next) {
        (Some(a), Some(b)) => {
            let span = b.time_ms - a.time_ms;
            if !span.is_finite() || span <= 1e-9 {
                (a.offset_x, a.offset_y)
            } else {
                let u = ((local_time_ms - a.time_ms) / span).clamp(0.0, 1.0);
                (
                    lerp_finite(a.offset_x, b.offset_x, u),
                    lerp_finite(a.offset_y, b.offset_y, u),
                )
            }
        }
        (None, Some(first)) => (first.offset_x, first.offset_y),
        (Some(last), None) => (last.offset_x, last.offset_y),
        (None, None) => {
            let m = min_kf?;
            (m.offset_x, m.offset_y)
        }
    };
    (ox.is_finite() && oy.is_finite()).then_some((normalize_zero(ox), normalize_zero(oy)))
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ClipMotionTrackSpec {
    pub enabled: bool,
    pub region: TrackingRegionSpec,
    pub ref_width: u32,
    pub ref_height: u32,
    pub points: Vec<TrackPointSpec>,
    pub attachment: MotionTrackAttachmentSpec,
    pub bypassed: bool,
    /// Non-destructive manual override intervals evaluated on top of `points`.
    /// Omitted when empty for 100% backward compatibility with legacy `.sht` files.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub manual_overrides: Vec<MotionTrackManualOverrideSpec>,
}

impl Default for ClipMotionTrackSpec {
    fn default() -> Self {
        Self {
            enabled: false,
            region: TrackingRegionSpec::default(),
            ref_width: default_ref_width(),
            ref_height: default_ref_height(),
            points: Vec::new(),
            attachment: MotionTrackAttachmentSpec::default(),
            bypassed: false,
            manual_overrides: Vec::new(),
        }
    }
}

impl ClipMotionTrackSpec {
    pub fn is_active(&self) -> bool {
        self.enabled && !self.bypassed && !self.points.is_empty()
    }

    pub fn is_mosaic_blur_active(&self) -> bool {
        self.is_active() && self.attachment.target_kind == TrackingFollowTargetKind::MosaicBlur
    }

    pub fn has_active_manual_overrides(&self) -> bool {
        self.manual_overrides.iter().any(|ov| ov.enabled)
    }

    /// Inserts or replaces a manual override without modifying automatic tracking `points`.
    pub fn upsert_manual_override(
        &mut self,
        override_spec: MotionTrackManualOverrideSpec,
    ) -> Result<(), TimelineError> {
        override_spec.validate()?;
        if let Some(existing) = self
            .manual_overrides
            .iter_mut()
            .find(|ov| ov.id == override_spec.id)
        {
            *existing = override_spec;
        } else {
            self.manual_overrides.push(override_spec);
        }
        self.manual_overrides.sort_by(|a, b| {
            a.start_ms
                .total_cmp(&b.start_ms)
                .then_with(|| a.end_ms.total_cmp(&b.end_ms))
                .then_with(|| a.id.cmp(&b.id))
        });
        Ok(())
    }

    /// Removes a single manual override by ID without modifying automatic tracking `points`.
    pub fn remove_manual_override(&mut self, override_id: &str) -> bool {
        let before = self.manual_overrides.len();
        self.manual_overrides.retain(|ov| ov.id != override_id);
        self.manual_overrides.len() != before
    }

    /// Clears all manual overrides so evaluation immediately reverts to original `points`.
    pub fn clear_manual_overrides(&mut self) {
        self.manual_overrides.clear();
    }

    pub fn validate(&self) -> Result<(), TimelineError> {
        self.region.validate()?;
        if self.ref_width < 16 || self.ref_height < 16 {
            return Err(TimelineError::InvalidSpec(
                "ClipMotionTrackSpec ref_width and ref_height must be at least 16".to_string(),
            ));
        }
        self.attachment.validate()?;
        for pt in &self.points {
            pt.validate()?;
        }
        let mut seen_override_ids = BTreeSet::new();
        for ov in &self.manual_overrides {
            ov.validate()?;
            if !seen_override_ids.insert(ov.id.trim()) {
                return Err(TimelineError::InvalidSpec(format!(
                    "Duplicate manual override id '{}' in ClipMotionTrackSpec",
                    ov.id.trim()
                )));
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct MotionTrackPinSpec {
    pub source_clip_id: String,
    pub offset_x: f64,
    pub offset_y: f64,
    pub lock_x: bool,
    pub lock_y: bool,
}

impl Default for MotionTrackPinSpec {
    fn default() -> Self {
        Self {
            source_clip_id: String::new(),
            offset_x: 0.0,
            offset_y: 0.0,
            lock_x: false,
            lock_y: false,
        }
    }
}

impl MotionTrackPinSpec {
    pub fn validate(&self) -> Result<(), TimelineError> {
        if self.source_clip_id.trim().is_empty() {
            return Err(TimelineError::InvalidSpec(
                "MotionTrackPinSpec source_clip_id must not be empty".to_string(),
            ));
        }
        if !self.offset_x.is_finite() || !self.offset_y.is_finite() {
            return Err(TimelineError::InvalidSpec(
                "MotionTrackPinSpec offsets must be finite".to_string(),
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct ClipMotionTrackingSpec {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stabilization: Option<ClipStabilizationSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub motion_track: Option<ClipMotionTrackSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pin: Option<MotionTrackPinSpec>,
}

impl ClipMotionTrackingSpec {
    pub fn is_empty(&self) -> bool {
        self.stabilization.is_none() && self.motion_track.is_none() && self.pin.is_none()
    }

    pub fn has_active_stabilization(&self) -> bool {
        self.stabilization
            .as_ref()
            .is_some_and(ClipStabilizationSpec::is_active)
    }

    pub fn has_active_mosaic_blur(&self) -> bool {
        self.motion_track
            .as_ref()
            .is_some_and(ClipMotionTrackSpec::is_mosaic_blur_active)
    }

    pub fn has_active_effect(&self) -> bool {
        self.has_active_stabilization() || self.has_active_mosaic_blur() || self.pin.is_some()
    }

    pub fn validate(&self) -> Result<(), TimelineError> {
        if let Some(ref stab) = self.stabilization {
            stab.validate()?;
        }
        if let Some(ref track) = self.motion_track {
            track.validate()?;
        }
        if let Some(ref pin) = self.pin {
            pin.validate()?;
        }
        Ok(())
    }
}

/// Self-contained resolved pin carried on preview `ActiveFrameLayer` and export `VideoLayerPlan`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ResolvedTrackPin {
    pub source_clip_start_ms: u32,
    pub source_track: ClipMotionTrackSpec,
    pub pin: MotionTrackPinSpec,
}

#[derive(Debug, Clone, PartialEq)]
pub struct StabilizationAnalysisOptions {
    pub mode: StabilizationMode,
    pub smoothing_kernel: StabilizationSmoothingKernel,
    pub strength: f64,
    pub camera_lock: bool,
    pub auto_crop: bool,
    pub max_zoom: f64,
}

impl Default for StabilizationAnalysisOptions {
    fn default() -> Self {
        Self {
            mode: StabilizationMode::Perspective,
            smoothing_kernel: StabilizationSmoothingKernel::Gaussian,
            strength: default_stab_strength(),
            camera_lock: false,
            auto_crop: true,
            max_zoom: default_max_zoom(),
        }
    }
}

impl StabilizationAnalysisOptions {
    pub fn validate(&self) -> Result<(), TimelineError> {
        if !self.strength.is_finite() || !(0.0..=100.0).contains(&self.strength) {
            return Err(TimelineError::InvalidSpec(
                "StabilizationAnalysisOptions strength must be within [0.0, 100.0]".to_string(),
            ));
        }
        if !self.max_zoom.is_finite() || !(1.0..=2.5).contains(&self.max_zoom) {
            return Err(TimelineError::InvalidSpec(
                "StabilizationAnalysisOptions max_zoom must be within [1.0, 2.5]".to_string(),
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct MotionTrackAnalysisOptions {
    pub region: TrackingRegionSpec,
    pub ref_width: u32,
    pub ref_height: u32,
    pub search_radius: u32,
    pub attachment: Option<MotionTrackAttachmentSpec>,
}

impl MotionTrackAnalysisOptions {
    pub fn validate(&self) -> Result<(), TimelineError> {
        self.region.validate()?;
        if self.ref_width < 16 || self.ref_height < 16 {
            return Err(TimelineError::InvalidSpec(
                "MotionTrackAnalysisOptions ref_width and ref_height must be at least 16"
                    .to_string(),
            ));
        }
        if let Some(ref att) = self.attachment {
            att.validate()?;
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct StabilizationFrameOffset {
    pub frame_index: u32,
    pub time_ms: f64,
    pub raw_x: f64,
    pub raw_y: f64,
    pub smooth_x: f64,
    pub smooth_y: f64,
    pub correction_x: f64,
    pub correction_y: f64,
    pub raw_rotation_deg: f64,
    pub smooth_rotation_deg: f64,
    pub correction_rotation_deg: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct StabilizationOffsetPlan {
    pub offsets: Vec<StabilizationFrameOffset>,
    pub required_zoom: f64,
    pub applied_zoom: f64,
    pub max_correction_x: f64,
    pub max_correction_y: f64,
    pub max_correction_rotation_deg: f64,
    pub raw_variance: f64,
    pub stabilized_variance: f64,
    pub variance_reduction_percent: f64,
}

/// Borrowed RGBA8 video frame passed into pure-domain motion analyzers.
#[derive(Debug, Clone, Copy)]
pub struct AnalysisRgbaFrame<'a> {
    pub width: u32,
    pub height: u32,
    pub time_ms: f64,
    pub rgba: &'a [u8],
}

fn round_to(value: f64, digits: i32) -> f64 {
    if !value.is_finite() {
        return 0.0;
    }
    let factor = 10_f64.powi(digits);
    let rounded = (value * factor).round() / factor;
    if rounded.is_finite() {
        normalize_zero(rounded)
    } else {
        normalize_zero(value)
    }
}

fn round_up_to(value: f64, digits: i32) -> f64 {
    if !value.is_finite() {
        return 1.0;
    }
    let factor = 10_f64.powi(digits);
    let rounded = (value * factor).ceil() / factor;
    if rounded.is_finite() {
        normalize_zero(rounded)
    } else {
        normalize_zero(value)
    }
}

fn reflect_index(index: isize, len: usize) -> usize {
    if len <= 1 {
        return 0;
    }
    let max_i = (len - 1) as isize;
    let mut i = index;
    while i < 0 || i > max_i {
        if i < 0 {
            i = -i;
        }
        if i > max_i {
            i = 2 * max_i - i;
        }
    }
    i as usize
}

fn build_smoothing_weights(radius: usize, kernel: StabilizationSmoothingKernel) -> Vec<f64> {
    let size = radius * 2 + 1;
    if kernel == StabilizationSmoothingKernel::MovingAverage {
        return vec![1.0 / (size as f64); size];
    }
    let sigma = (radius as f64 * 0.55).max(0.75);
    let inv_two_sigma_sq = 1.0 / (2.0 * sigma * sigma);
    let mut weights = Vec::with_capacity(size);
    let mut sum = 0.0;
    for offset in -(radius as isize)..=(radius as isize) {
        let d = offset as f64;
        let g = (-(d * d) * inv_two_sigma_sq).exp();
        weights.push(g);
        sum += g;
    }
    if sum > 0.0 {
        for w in &mut weights {
            *w /= sum;
        }
    }
    weights
}

fn smooth_series_1d(
    values: &[f64],
    radius: usize,
    kernel: StabilizationSmoothingKernel,
) -> Vec<f64> {
    let n = values.len();
    if n <= 1 || radius == 0 {
        return values.iter().copied().map(normalize_zero).collect();
    }
    let weights = build_smoothing_weights(radius, kernel);
    let r = radius as isize;
    let mut out = Vec::with_capacity(n);
    for (i, &fallback) in values.iter().enumerate() {
        let mut acc = 0.0;
        for k in -r..=r {
            let sample_idx = reflect_index(i as isize + k, n);
            acc += values[sample_idx] * weights[(k + r) as usize];
        }
        out.push(if acc.is_finite() {
            normalize_zero(acc)
        } else {
            normalize_zero(fallback)
        });
    }
    out
}

fn compute_detrended_variance_1d(values: &[f64]) -> f64 {
    let n = values.len();
    if n <= 1 {
        return 0.0;
    }
    let nf = n as f64;
    let mean_t = (nf - 1.0) * 0.5;
    let mean_y = values.iter().copied().fold(0.0_f64, |acc, v| acc + v / nf);
    if !mean_y.is_finite() {
        return 0.0;
    }
    let mut cov = 0.0;
    let mut var_t = 0.0;
    for (i, &y) in values.iter().enumerate() {
        let dt = i as f64 - mean_t;
        cov += dt * (y - mean_y);
        var_t += dt * dt;
    }
    let slope = if var_t > 1e-9 && cov.is_finite() {
        cov / var_t
    } else {
        0.0
    };
    let intercept = mean_y - slope * mean_t;
    let mut residual_sq = 0.0;
    for (i, &y) in values.iter().enumerate() {
        let err = y - (intercept + slope * (i as f64));
        residual_sq += err * err;
    }
    let variance = residual_sq / nf;
    if variance.is_finite() {
        normalize_zero(variance)
    } else {
        0.0
    }
}

/// Computes the minimum uniform zoom factor `>= 1.0` needed so that stabilization shifts
/// up to `(max_shift_x, max_shift_y)` and rotation `max_rotation_deg` leave 0 black border pixels.
pub fn compute_required_auto_crop_zoom(
    frame_width: u32,
    frame_height: u32,
    max_shift_x: f64,
    max_shift_y: f64,
    max_rotation_deg: f64,
) -> f64 {
    let safe_w = f64::from(frame_width.max(16));
    let safe_h = f64::from(frame_height.max(16));
    let shift_x = if max_shift_x.is_finite() {
        max_shift_x.abs()
    } else {
        0.0
    };
    let shift_y = if max_shift_y.is_finite() {
        max_shift_y.abs()
    } else {
        0.0
    };
    let rot_deg = if max_rotation_deg.is_finite() {
        max_rotation_deg.abs()
    } else {
        0.0
    };

    // Add 1.0 px safety padding when shift is non-trivial so Lanczos3 boundary coverage
    // stays 100% opaque at every edge pixel.
    let pad_x = if shift_x > 1e-4 { 1.0 } else { 0.0 };
    let pad_y = if shift_y > 1e-4 { 1.0 } else { 0.0 };
    let clamped_x = (shift_x + pad_x).min(safe_w * 0.42);
    let clamped_y = (shift_y + pad_y).min(safe_h * 0.42);

    let zoom_x = safe_w / (safe_w - 2.0 * clamped_x).max(1.0);
    let zoom_y = safe_h / (safe_h - 2.0 * clamped_y).max(1.0);
    let mut zoom = 1.0_f64.max(zoom_x).max(zoom_y);

    let abs_rad = rot_deg.to_radians();
    if abs_rad > 1e-5 {
        let cos_a = abs_rad.cos().abs();
        let sin_a = abs_rad.sin().abs();
        let rot_zoom_w = cos_a + (safe_h / safe_w) * sin_a;
        let rot_zoom_h = cos_a + (safe_w / safe_h) * sin_a;
        zoom *= 1.0_f64.max(rot_zoom_w).max(rot_zoom_h);
    }

    if !zoom.is_finite() || zoom < 1.0 {
        1.0
    } else {
        round_up_to(zoom, 4)
    }
}

fn sanitize_ordered_motion_samples(
    samples: &[CameraMotionSampleSpec],
) -> Vec<CameraMotionSampleSpec> {
    let mut indexed: Vec<(usize, CameraMotionSampleSpec)> = samples
        .iter()
        .enumerate()
        .map(|(i, s)| (i, s.clone()))
        .collect();
    let needs_sort = indexed.windows(2).any(|w| {
        let ta = w[0].1.time_ms;
        let tb = w[1].1.time_ms;
        !ta.is_finite()
            || !tb.is_finite()
            || ta < 0.0
            || tb < 0.0
            || ta > tb
            || (ta == tb && w[0].1.frame_index > w[1].1.frame_index)
    });
    if needs_sort {
        indexed.sort_by(|a, b| {
            let ta = if a.1.time_ms.is_finite() && a.1.time_ms >= 0.0 {
                a.1.time_ms
            } else {
                f64::INFINITY
            };
            let tb = if b.1.time_ms.is_finite() && b.1.time_ms >= 0.0 {
                b.1.time_ms
            } else {
                f64::INFINITY
            };
            ta.total_cmp(&tb)
                .then_with(|| a.1.frame_index.cmp(&b.1.frame_index))
                .then_with(|| a.0.cmp(&b.0))
        });
    }

    let mut last_time = 0.0_f64;
    let mut last_x = 0.0_f64;
    let mut last_y = 0.0_f64;
    let mut last_rot = 0.0_f64;
    indexed
        .into_iter()
        .map(|(_, mut s)| {
            if s.time_ms.is_finite() && s.time_ms >= 0.0 {
                last_time = normalize_zero(s.time_ms);
                s.time_ms = last_time;
            } else {
                s.time_ms = last_time;
            }
            if s.x.is_finite() {
                last_x = normalize_zero(s.x);
                s.x = last_x;
            } else {
                s.x = last_x;
            }
            if s.y.is_finite() {
                last_y = normalize_zero(s.y);
                s.y = last_y;
            } else {
                s.y = last_y;
            }
            if s.rotation_deg.is_finite() {
                last_rot = normalize_zero(s.rotation_deg);
                s.rotation_deg = last_rot;
            } else {
                s.rotation_deg = last_rot;
            }
            s
        })
        .collect()
}

/// Computes smoothed camera trajectory, per-frame stabilization corrections, and auto-crop zoom.
pub fn compute_stabilization_offsets(spec: &ClipStabilizationSpec) -> StabilizationOffsetPlan {
    if spec.samples.is_empty() {
        return StabilizationOffsetPlan {
            offsets: Vec::new(),
            required_zoom: 1.0,
            applied_zoom: 1.0,
            max_correction_x: 0.0,
            max_correction_y: 0.0,
            max_correction_rotation_deg: 0.0,
            raw_variance: 0.0,
            stabilized_variance: 0.0,
            variance_reduction_percent: 0.0,
        };
    }

    let ordered_samples = sanitize_ordered_motion_samples(&spec.samples);
    let raw_xs: Vec<f64> = ordered_samples.iter().map(|s| s.x).collect();
    let raw_ys: Vec<f64> = ordered_samples.iter().map(|s| s.y).collect();
    let raw_rots: Vec<f64> = ordered_samples.iter().map(|s| s.rotation_deg).collect();

    let effective_lock = spec.camera_lock || spec.mode == StabilizationMode::CameraLock;
    let strength_ratio = if spec.enabled && !spec.bypassed && spec.strength.is_finite() {
        (spec.strength / 100.0).clamp(0.0, 1.0)
    } else {
        0.0
    };

    let (smooth_xs, smooth_ys, smooth_rots) =
        if !spec.enabled || spec.bypassed || (strength_ratio <= 0.0 && !effective_lock) {
            (raw_xs.clone(), raw_ys.clone(), raw_rots.clone())
        } else if effective_lock {
            let n = raw_xs.len() as f64;
            let mean_x = {
                let m = raw_xs.iter().copied().fold(0.0_f64, |acc, v| acc + v / n);
                if m.is_finite() {
                    m
                } else {
                    0.0
                }
            };
            let mean_y = {
                let m = raw_ys.iter().copied().fold(0.0_f64, |acc, v| acc + v / n);
                if m.is_finite() {
                    m
                } else {
                    0.0
                }
            };
            let mean_rot = {
                let m = raw_rots.iter().copied().fold(0.0_f64, |acc, v| acc + v / n);
                if m.is_finite() {
                    m
                } else {
                    0.0
                }
            };
            let lock_blend = strength_ratio.max(0.95);
            let sx = raw_xs
                .iter()
                .map(|&v| {
                    let s = lerp_finite(v, mean_x, lock_blend);
                    if s.is_finite() {
                        s
                    } else {
                        v
                    }
                })
                .collect();
            let sy = raw_ys
                .iter()
                .map(|&v| {
                    let s = lerp_finite(v, mean_y, lock_blend);
                    if s.is_finite() {
                        s
                    } else {
                        v
                    }
                })
                .collect();
            let sr = if spec.mode == StabilizationMode::Translation {
                raw_rots.clone()
            } else {
                raw_rots
                    .iter()
                    .map(|&v| {
                        let s = lerp_finite(v, mean_rot, lock_blend);
                        if s.is_finite() {
                            s
                        } else {
                            v
                        }
                    })
                    .collect()
            };
            (sx, sy, sr)
        } else {
            let max_radius = ((ordered_samples.len() as f64 * 0.45).floor() as usize).clamp(2, 24);
            let radius = (1.0 + strength_ratio * ((max_radius - 1) as f64))
                .round()
                .max(1.0) as usize;
            let filtered_x = smooth_series_1d(&raw_xs, radius, spec.smoothing_kernel);
            let filtered_y = smooth_series_1d(&raw_ys, radius, spec.smoothing_kernel);
            let filtered_rot = smooth_series_1d(&raw_rots, radius, spec.smoothing_kernel);

            let second_radius = ((radius as f64) * 0.65).round().max(1.0) as usize;
            let (target_x, target_y, target_rot) = if strength_ratio >= 0.45 {
                (
                    smooth_series_1d(&filtered_x, second_radius, spec.smoothing_kernel),
                    smooth_series_1d(&filtered_y, second_radius, spec.smoothing_kernel),
                    smooth_series_1d(&filtered_rot, second_radius, spec.smoothing_kernel),
                )
            } else {
                (filtered_x, filtered_y, filtered_rot)
            };

            let blend = strength_ratio.powf(0.45);
            let sx = raw_xs
                .iter()
                .zip(target_x.iter())
                .map(|(&r, &t)| {
                    if !t.is_finite() {
                        return r;
                    }
                    let s = lerp_finite(r, t, blend);
                    if s.is_finite() {
                        s
                    } else {
                        r
                    }
                })
                .collect();
            let sy = raw_ys
                .iter()
                .zip(target_y.iter())
                .map(|(&r, &t)| {
                    if !t.is_finite() {
                        return r;
                    }
                    let s = lerp_finite(r, t, blend);
                    if s.is_finite() {
                        s
                    } else {
                        r
                    }
                })
                .collect();
            let sr = if spec.mode == StabilizationMode::Translation {
                raw_rots.clone()
            } else {
                raw_rots
                    .iter()
                    .zip(target_rot.iter())
                    .map(|(&r, &t)| {
                        if !t.is_finite() {
                            return r;
                        }
                        let s = lerp_finite(r, t, blend);
                        if s.is_finite() {
                            s
                        } else {
                            r
                        }
                    })
                    .collect()
            };
            (sx, sy, sr)
        };

    let mut max_corr_x = 0.0_f64;
    let mut max_corr_y = 0.0_f64;
    let mut max_corr_rot = 0.0_f64;
    let mut offsets = Vec::with_capacity(ordered_samples.len());

    for (i, sample) in ordered_samples.iter().enumerate() {
        let corr_x = {
            let d = smooth_xs[i] - raw_xs[i];
            if d.is_finite() {
                normalize_zero(d)
            } else {
                0.0
            }
        };
        let corr_y = {
            let d = smooth_ys[i] - raw_ys[i];
            if d.is_finite() {
                normalize_zero(d)
            } else {
                0.0
            }
        };
        let corr_rot = {
            let d = smooth_rots[i] - raw_rots[i];
            if d.is_finite() {
                normalize_zero(d)
            } else {
                0.0
            }
        };
        max_corr_x = max_corr_x.max(corr_x.abs());
        max_corr_y = max_corr_y.max(corr_y.abs());
        max_corr_rot = max_corr_rot.max(corr_rot.abs());

        offsets.push(StabilizationFrameOffset {
            frame_index: sample.frame_index,
            time_ms: normalize_zero(sample.time_ms),
            raw_x: normalize_zero(raw_xs[i]),
            raw_y: normalize_zero(raw_ys[i]),
            smooth_x: normalize_zero(smooth_xs[i]),
            smooth_y: normalize_zero(smooth_ys[i]),
            correction_x: corr_x,
            correction_y: corr_y,
            raw_rotation_deg: normalize_zero(raw_rots[i]),
            smooth_rotation_deg: normalize_zero(smooth_rots[i]),
            correction_rotation_deg: corr_rot,
        });
    }

    let raw_variance = {
        let v = compute_detrended_variance_1d(&raw_xs) + compute_detrended_variance_1d(&raw_ys);
        if v.is_finite() {
            v
        } else {
            0.0
        }
    };
    let stabilized_variance = {
        let v =
            compute_detrended_variance_1d(&smooth_xs) + compute_detrended_variance_1d(&smooth_ys);
        if v.is_finite() {
            v
        } else {
            0.0
        }
    };
    let variance_reduction_percent = if raw_variance > 1e-9 {
        round_to(
            ((1.0 - stabilized_variance / raw_variance) * 100.0).clamp(0.0, 100.0),
            2,
        )
    } else {
        0.0
    };

    let required_zoom = compute_required_auto_crop_zoom(
        spec.ref_width,
        spec.ref_height,
        max_corr_x,
        max_corr_y,
        if spec.mode == StabilizationMode::Translation {
            0.0
        } else {
            max_corr_rot
        },
    );
    let safe_max_zoom = if spec.max_zoom.is_finite() {
        spec.max_zoom.clamp(1.0, 2.5)
    } else {
        1.0
    };
    let applied_zoom = if spec.auto_crop && spec.is_active() {
        round_to(safe_max_zoom.min(required_zoom), 4)
    } else {
        1.0
    };

    StabilizationOffsetPlan {
        offsets,
        required_zoom,
        applied_zoom,
        max_correction_x: round_to(max_corr_x, 3),
        max_correction_y: round_to(max_corr_y, 3),
        max_correction_rotation_deg: round_to(max_corr_rot, 3),
        raw_variance: round_to(raw_variance, 4),
        stabilized_variance: round_to(stabilized_variance, 4),
        variance_reduction_percent,
    }
}

fn expected_rgba_len(width: u32, height: u32) -> Option<usize> {
    (width as usize)
        .checked_mul(height as usize)?
        .checked_mul(4)
}

fn interpolate_stabilization_correction(
    offsets: &[StabilizationFrameOffset],
    local_time_ms: f64,
) -> (f64, f64, f64) {
    if offsets.is_empty() || !local_time_ms.is_finite() {
        return (0.0, 0.0, 0.0);
    }
    let first = offsets[0];
    if offsets.len() == 1 || local_time_ms <= first.time_ms {
        return (
            first.correction_x,
            first.correction_y,
            first.correction_rotation_deg,
        );
    }
    let last = offsets[offsets.len() - 1];
    if local_time_ms >= last.time_ms {
        return (
            last.correction_x,
            last.correction_y,
            last.correction_rotation_deg,
        );
    }
    // Binary search for bracketing pair
    let idx = offsets.partition_point(|o| o.time_ms < local_time_ms);
    if idx == 0 {
        return (
            first.correction_x,
            first.correction_y,
            first.correction_rotation_deg,
        );
    }
    let a = offsets[idx - 1];
    let b = offsets[idx];
    let span = b.time_ms - a.time_ms;
    if !span.is_finite() || span <= 1e-9 {
        return (b.correction_x, b.correction_y, b.correction_rotation_deg);
    }
    let u = ((local_time_ms - a.time_ms) / span).clamp(0.0, 1.0);
    (
        lerp_finite(a.correction_x, b.correction_x, u),
        lerp_finite(a.correction_y, b.correction_y, u),
        lerp_finite(a.correction_rotation_deg, b.correction_rotation_deg, u),
    )
}

/// Composes stabilization pan, rotation, and auto-crop zoom onto `base` at `local_time_ms`.
///
/// Because `SmoothZoomMapping` scales source displacements by `zoom` in output coordinates,
/// multiplying the normalized shift by `applied_zoom` cancels camera shake 1:1 while
/// `compute_required_auto_crop_zoom` guarantees 0 black edge pixels.
pub fn evaluate_stabilization_transform(
    base: &ClipTransform,
    spec: &ClipStabilizationSpec,
    local_time_ms: f64,
) -> ClipTransform {
    let mut out = base.clone();
    out.crop_x = if out.crop_x.is_finite() {
        normalize_zero(out.crop_x.clamp(0.0, 0.99))
    } else {
        0.0
    };
    out.crop_y = if out.crop_y.is_finite() {
        normalize_zero(out.crop_y.clamp(0.0, 0.99))
    } else {
        0.0
    };
    out.crop_width = if out.crop_width.is_finite() {
        normalize_zero(out.crop_width.clamp(0.01, (1.0 - out.crop_x).max(0.01)))
    } else {
        (1.0 - out.crop_x).max(0.01)
    };
    out.crop_height = if out.crop_height.is_finite() {
        normalize_zero(out.crop_height.clamp(0.01, (1.0 - out.crop_y).max(0.01)))
    } else {
        (1.0 - out.crop_y).max(0.01)
    };
    out.opacity = if out.opacity.is_finite() {
        normalize_zero(out.opacity.clamp(0.0, 1.0))
    } else {
        1.0
    };
    out.zoom = if out.zoom.is_finite() {
        normalize_zero(out.zoom.clamp(0.1, 10.0))
    } else {
        1.0
    };
    out.pan_x = if out.pan_x.is_finite() {
        normalize_zero(out.pan_x.clamp(-2.0, 2.0))
    } else {
        0.0
    };
    out.pan_y = if out.pan_y.is_finite() {
        normalize_zero(out.pan_y.clamp(-2.0, 2.0))
    } else {
        0.0
    };
    out.rotation_deg = if out.rotation_deg.is_finite() {
        normalize_zero(out.rotation_deg.clamp(-3600.0, 3600.0))
    } else {
        0.0
    };
    if !spec.is_active() || !local_time_ms.is_finite() {
        return out;
    }
    let plan = compute_stabilization_offsets(spec);
    if plan.offsets.is_empty() {
        return out;
    }
    let (mut corr_x, mut corr_y, corr_rot) =
        interpolate_stabilization_correction(&plan.offsets, local_time_ms);

    let ref_w = f64::from(spec.ref_width.max(16));
    let ref_h = f64::from(spec.ref_height.max(16));
    let applied_zoom = if plan.applied_zoom.is_finite() {
        plan.applied_zoom.max(1.0)
    } else {
        1.0
    };

    if spec.auto_crop && applied_zoom > 1.0 {
        // Keep shift strictly within the zoomed frame's border-free envelope even if max_zoom caps required_zoom.
        let max_safe_x = ((0.5 - 0.5 / applied_zoom) * ref_w - 0.5).max(0.0);
        let max_safe_y = ((0.5 - 0.5 / applied_zoom) * ref_h - 0.5).max(0.0);
        corr_x = corr_x.clamp(-max_safe_x, max_safe_x);
        corr_y = corr_y.clamp(-max_safe_y, max_safe_y);
    }

    let next_zoom = out.zoom * applied_zoom;
    out.zoom = if next_zoom.is_finite() {
        normalize_zero(next_zoom.clamp(0.1, 10.0))
    } else {
        1.0
    };
    let next_pan_x = out.pan_x + (corr_x / ref_w) * out.zoom;
    let next_pan_y = out.pan_y + (corr_y / ref_h) * out.zoom;
    out.pan_x = if next_pan_x.is_finite() {
        normalize_zero(next_pan_x.clamp(-2.0, 2.0))
    } else {
        0.0
    };
    out.pan_y = if next_pan_y.is_finite() {
        normalize_zero(next_pan_y.clamp(-2.0, 2.0))
    } else {
        0.0
    };
    let next_rot = out.rotation_deg + corr_rot;
    out.rotation_deg = if next_rot.is_finite() {
        normalize_zero(next_rot.clamp(-3600.0, 3600.0))
    } else {
        0.0
    };
    out
}

fn is_valid_track_point(pt: &TrackPointSpec) -> bool {
    pt.time_ms.is_finite()
        && pt.time_ms >= 0.0
        && pt.x.is_finite()
        && pt.y.is_finite()
        && pt.center_x.is_finite()
        && pt.center_y.is_finite()
        && pt.dx.is_finite()
        && pt.dy.is_finite()
        && pt.confidence.is_finite()
}

fn earliest_valid_track_point(points: &[TrackPointSpec]) -> Option<&TrackPointSpec> {
    points
        .iter()
        .enumerate()
        .filter(|(_, pt)| is_valid_track_point(pt))
        .min_by(|(ia, a), (ib, b)| {
            a.time_ms
                .total_cmp(&b.time_ms)
                .then_with(|| a.frame_index.cmp(&b.frame_index))
                .then_with(|| ia.cmp(ib))
        })
        .map(|(_, pt)| pt)
}

fn interpolate_track_point_pair(
    a: &TrackPointSpec,
    b: &TrackPointSpec,
    local_time_ms: f64,
) -> TrackPointSpec {
    let span = b.time_ms - a.time_ms;
    if !span.is_finite() || span <= 1e-9 {
        return a.clone();
    }
    let u = ((local_time_ms - a.time_ms) / span).clamp(0.0, 1.0);
    TrackPointSpec {
        frame_index: a.frame_index,
        time_ms: local_time_ms,
        x: lerp_finite(a.x, b.x, u),
        y: lerp_finite(a.y, b.y, u),
        center_x: lerp_finite(a.center_x, b.center_x, u),
        center_y: lerp_finite(a.center_y, b.center_y, u),
        dx: lerp_finite(a.dx, b.dx, u),
        dy: lerp_finite(a.dy, b.dy, u),
        confidence: lerp_finite(a.confidence, b.confidence, u),
        lost: a.lost && b.lost,
    }
}

fn interpolate_track_point(
    points: &[TrackPointSpec],
    local_time_ms: f64,
) -> Option<TrackPointSpec> {
    if points.is_empty() || !local_time_ms.is_finite() {
        return None;
    }

    let is_clean_sorted = points.iter().all(is_valid_track_point)
        && points.windows(2).all(|w| {
            w[0].time_ms < w[1].time_ms
                || (w[0].time_ms == w[1].time_ms && w[0].frame_index <= w[1].frame_index)
        });

    let owned_sorted: Vec<&TrackPointSpec>;
    let lookup_ok = if is_clean_sorted {
        None
    } else {
        let mut valid: Vec<(usize, &TrackPointSpec)> = points
            .iter()
            .enumerate()
            .filter(|(_, pt)| is_valid_track_point(pt))
            .collect();
        if valid.is_empty() {
            return None;
        }
        valid.sort_by(|(ia, a), (ib, b)| {
            a.time_ms
                .total_cmp(&b.time_ms)
                .then_with(|| a.frame_index.cmp(&b.frame_index))
                .then_with(|| ia.cmp(ib))
        });
        owned_sorted = valid.into_iter().map(|(_, pt)| pt).collect();
        Some(&owned_sorted)
    };

    if let Some(sorted) = lookup_ok {
        let first = sorted[0];
        if sorted.len() == 1 || local_time_ms <= first.time_ms {
            return Some(first.clone());
        }
        let last = sorted[sorted.len() - 1];
        if local_time_ms >= last.time_ms {
            return Some(last.clone());
        }
        let idx = sorted.partition_point(|pt| pt.time_ms < local_time_ms);
        if idx == 0 {
            return Some(first.clone());
        }
        return Some(interpolate_track_point_pair(
            sorted[idx - 1],
            sorted[idx],
            local_time_ms,
        ));
    }

    let first = &points[0];
    if points.len() == 1 || local_time_ms <= first.time_ms {
        return Some(first.clone());
    }
    let last = &points[points.len() - 1];
    if local_time_ms >= last.time_ms {
        return Some(last.clone());
    }
    let idx = points.partition_point(|pt| pt.time_ms < local_time_ms);
    if idx == 0 {
        return Some(first.clone());
    }
    Some(interpolate_track_point_pair(
        &points[idx - 1],
        &points[idx],
        local_time_ms,
    ))
}

/// Single authoritative evaluation function combining immutable automatic tracking samples
/// (`track.points`) with the independent non-destructive `track.manual_overrides` layer.
///
/// Outside every active override's `[start_ms, end_ms]` interval, returns the exact raw
/// automatic tracking point untouched. Shared identically by Preview PNG (`frame_renderer`),
/// real FFmpeg MP4 export (`smooth_zoom_renderer`), and tracked mosaic/blur rendering.
pub fn evaluate_tracked_position_with_overrides(
    track: &ClipMotionTrackSpec,
    local_time_ms: f64,
) -> Option<TrackPointSpec> {
    let mut pt = interpolate_track_point(&track.points, local_time_ms)?;
    pt.time_ms = normalize_zero(pt.time_ms);
    pt.x = normalize_zero(pt.x);
    pt.y = normalize_zero(pt.y);
    pt.center_x = normalize_zero(pt.center_x);
    pt.center_y = normalize_zero(pt.center_y);
    pt.dx = normalize_zero(pt.dx);
    pt.dy = normalize_zero(pt.dy);
    pt.confidence = normalize_zero(pt.confidence);
    if track.manual_overrides.is_empty() {
        return Some(pt);
    }
    for ov in &track.manual_overrides {
        let Some((ov_x, ov_y, weight)) = ov.evaluate_at(local_time_ms) else {
            continue;
        };
        if weight <= 0.0 {
            continue;
        }
        let (delta_x, delta_y) = match ov.mode {
            MotionTrackOverrideMode::RelativeOffset => (ov_x * weight, ov_y * weight),
            MotionTrackOverrideMode::AbsoluteOffset => {
                let target_dx = lerp_finite(pt.dx, ov_x, weight);
                let target_dy = lerp_finite(pt.dy, ov_y, weight);
                (target_dx - pt.dx, target_dy - pt.dy)
            }
        };
        if !delta_x.is_finite() || !delta_y.is_finite() {
            continue;
        }
        let next_dx = pt.dx + delta_x;
        let next_dy = pt.dy + delta_y;
        let next_x = pt.x + delta_x;
        let next_y = pt.y + delta_y;
        let next_cx = pt.center_x + delta_x;
        let next_cy = pt.center_y + delta_y;
        if !next_dx.is_finite()
            || !next_dy.is_finite()
            || !next_x.is_finite()
            || !next_y.is_finite()
            || !next_cx.is_finite()
            || !next_cy.is_finite()
        {
            continue;
        }
        pt.dx = normalize_zero(next_dx);
        pt.dy = normalize_zero(next_dy);
        pt.x = normalize_zero(next_x);
        pt.y = normalize_zero(next_y);
        pt.center_x = normalize_zero(next_cx);
        pt.center_y = normalize_zero(next_cy);
        pt.lost = false;
    }
    Some(pt)
}

/// Evaluates normalized `(dx_norm, dy_norm)` pan delta for a clip pinned to `source_track`.
pub fn evaluate_track_pin_offset(
    source_track: &ClipMotionTrackSpec,
    pin: &MotionTrackPinSpec,
    timeline_time_ms: f64,
    source_clip_start_ms: u32,
) -> (f64, f64) {
    if !source_track.is_active() || !timeline_time_ms.is_finite() {
        return (0.0, 0.0);
    }
    let source_local_ms = (timeline_time_ms - f64::from(source_clip_start_ms)).max(0.0);
    let Some(pt) = evaluate_tracked_position_with_overrides(source_track, source_local_ms) else {
        return (0.0, 0.0);
    };
    let ref_w = f64::from(source_track.ref_width.max(16));
    let ref_h = f64::from(source_track.ref_height.max(16));
    let off_x = if pin.offset_x.is_finite() {
        pin.offset_x
    } else {
        0.0
    };
    let off_y = if pin.offset_y.is_finite() {
        pin.offset_y
    } else {
        0.0
    };
    let base_dx = if pin.lock_x || !pt.dx.is_finite() {
        0.0
    } else {
        pt.dx
    };
    let base_dy = if pin.lock_y || !pt.dy.is_finite() {
        0.0
    } else {
        pt.dy
    };
    let pixel_dx = base_dx + off_x;
    let pixel_dy = base_dy + off_y;
    let nx = if pixel_dx.is_finite() {
        normalize_zero((pixel_dx / ref_w).clamp(-2.0, 2.0))
    } else {
        0.0
    };
    let ny = if pixel_dy.is_finite() {
        normalize_zero((pixel_dy / ref_h).clamp(-2.0, 2.0))
    } else {
        0.0
    };
    (nx, ny)
}

/// Applies real pixel block-mosaic (or separable box blur when `mosaic_block_px <= 2`)
/// inside the interpolated tracked bounding box on an RGBA8 frame slice.
pub fn apply_tracked_mosaic_blur_rgba(
    rgba: &mut [u8],
    width: u32,
    height: u32,
    track: &ClipMotionTrackSpec,
    local_time_ms: f64,
) {
    if !track.is_mosaic_blur_active() || width == 0 || height == 0 || !local_time_ms.is_finite() {
        return;
    }
    let Some(expected_len) = expected_rgba_len(width, height) else {
        return;
    };
    if rgba.len() < expected_len {
        return;
    }
    let att = &track.attachment;
    if !track.region.width.is_finite()
        || !track.region.height.is_finite()
        || track.region.width <= 0.0
        || track.region.height <= 0.0
        || !att.offset_x.is_finite()
        || !att.offset_y.is_finite()
        || !att.scale_multiplier.is_finite()
        || !att.blur_radius_px.is_finite()
    {
        return;
    }
    let Some(pt) = evaluate_tracked_position_with_overrides(track, local_time_ms) else {
        return;
    };
    let Some(first) = earliest_valid_track_point(&track.points) else {
        return;
    };
    let ref_w = f64::from(track.ref_width.max(16));
    let ref_h = f64::from(track.ref_height.max(16));

    let tracked_cx = if att.lock_x {
        first.center_x
    } else {
        pt.center_x
    } + att.offset_x;
    let tracked_cy = if att.lock_y {
        first.center_y
    } else {
        pt.center_y
    } + att.offset_y;
    if !tracked_cx.is_finite() || !tracked_cy.is_finite() {
        return;
    }

    let scale_mult = att.scale_multiplier.clamp(0.2, 4.0);
    let box_w_ref = (track.region.width * scale_mult).max(2.0);
    let box_h_ref = (track.region.height * scale_mult).max(2.0);
    if !box_w_ref.is_finite() || !box_h_ref.is_finite() {
        return;
    }

    let sx = f64::from(width) / ref_w;
    let sy = f64::from(height) / ref_h;

    let cx = tracked_cx * sx;
    let cy = tracked_cy * sy;
    let bw = box_w_ref * sx;
    let bh = box_h_ref * sy;
    if !cx.is_finite() || !cy.is_finite() || !bw.is_finite() || !bh.is_finite() {
        return;
    }

    let left = cx - bw * 0.5;
    let right = cx + bw * 0.5;
    let top = cy - bh * 0.5;
    let bottom = cy + bh * 0.5;
    if !left.is_finite() || !right.is_finite() || !top.is_finite() || !bottom.is_finite() {
        return;
    }

    let x0 = (left.floor() as i64).clamp(0, i64::from(width)) as usize;
    let y0 = (top.floor() as i64).clamp(0, i64::from(height)) as usize;
    let x1 = (right.ceil() as i64).clamp(x0 as i64, i64::from(width)) as usize;
    let y1 = (bottom.ceil() as i64).clamp(y0 as i64, i64::from(height)) as usize;

    if x1 <= x0 || y1 <= y0 {
        return;
    }

    let w_usize = width as usize;
    let scale = sx.min(sy).max(0.1);

    if att.mosaic_block_px >= 3 {
        let block = ((f64::from(att.mosaic_block_px) * scale).round() as usize).clamp(2, 128);
        let mut by = y0;
        while by < y1 {
            let by_end = (by + block).min(y1);
            let mut bx = x0;
            while bx < x1 {
                let bx_end = (bx + block).min(x1);
                let mut sum_r = 0_u64;
                let mut sum_g = 0_u64;
                let mut sum_b = 0_u64;
                let mut sum_a = 0_u64;
                let mut count = 0_u64;
                for y in by..by_end {
                    let row_base = y * w_usize * 4;
                    for x in bx..bx_end {
                        let idx = row_base + x * 4;
                        sum_r += u64::from(rgba[idx]);
                        sum_g += u64::from(rgba[idx + 1]);
                        sum_b += u64::from(rgba[idx + 2]);
                        sum_a += u64::from(rgba[idx + 3]);
                        count += 1;
                    }
                }
                if let Some(avg_r) = sum_r.checked_div(count) {
                    let avg_r = avg_r as u8;
                    let avg_g = (sum_g / count) as u8;
                    let avg_b = (sum_b / count) as u8;
                    let avg_a = (sum_a / count) as u8;
                    for y in by..by_end {
                        let row_base = y * w_usize * 4;
                        for x in bx..bx_end {
                            let idx = row_base + x * 4;
                            rgba[idx] = avg_r;
                            rgba[idx + 1] = avg_g;
                            rgba[idx + 2] = avg_b;
                            rgba[idx + 3] = avg_a;
                        }
                    }
                }
                bx = bx_end;
            }
            by = by_end;
        }
    } else if att.blur_radius_px > 0.5 {
        let radius = ((att.blur_radius_px * scale).round() as usize).clamp(1, 32);
        apply_region_box_blur_rgba(rgba, w_usize, x0, y0, x1, y1, radius);
        apply_region_box_blur_rgba(rgba, w_usize, x0, y0, x1, y1, radius);
    }
}

fn apply_region_box_blur_rgba(
    rgba: &mut [u8],
    stride_px: usize,
    x0: usize,
    y0: usize,
    x1: usize,
    y1: usize,
    radius: usize,
) {
    let rw = x1 - x0;
    let rh = y1 - y0;
    if rw == 0 || rh == 0 || radius == 0 {
        return;
    }
    let mut temp = vec![0_u8; rw * rh * 4];
    // Horizontal pass into temp
    for ly in 0..rh {
        let sy = y0 + ly;
        let src_row = sy * stride_px * 4;
        let dst_row = ly * rw * 4;
        for lx in 0..rw {
            let kx0 = lx.saturating_sub(radius);
            let kx1 = (lx + radius + 1).min(rw);
            let mut sr = 0_u32;
            let mut sg = 0_u32;
            let mut sb = 0_u32;
            let mut sa = 0_u32;
            for kx in kx0..kx1 {
                let idx = src_row + (x0 + kx) * 4;
                sr += u32::from(rgba[idx]);
                sg += u32::from(rgba[idx + 1]);
                sb += u32::from(rgba[idx + 2]);
                sa += u32::from(rgba[idx + 3]);
            }
            let cnt = (kx1 - kx0) as u32;
            let out_idx = dst_row + lx * 4;
            temp[out_idx] = (sr / cnt) as u8;
            temp[out_idx + 1] = (sg / cnt) as u8;
            temp[out_idx + 2] = (sb / cnt) as u8;
            temp[out_idx + 3] = (sa / cnt) as u8;
        }
    }
    // Vertical pass back into rgba
    for ly in 0..rh {
        let ky0 = ly.saturating_sub(radius);
        let ky1 = (ly + radius + 1).min(rh);
        let cnt = (ky1 - ky0) as u32;
        let dst_row = (y0 + ly) * stride_px * 4;
        for lx in 0..rw {
            let mut sr = 0_u32;
            let mut sg = 0_u32;
            let mut sb = 0_u32;
            let mut sa = 0_u32;
            for ky in ky0..ky1 {
                let idx = (ky * rw + lx) * 4;
                sr += u32::from(temp[idx]);
                sg += u32::from(temp[idx + 1]);
                sb += u32::from(temp[idx + 2]);
                sa += u32::from(temp[idx + 3]);
            }
            let out_idx = dst_row + (x0 + lx) * 4;
            rgba[out_idx] = (sr / cnt) as u8;
            rgba[out_idx + 1] = (sg / cnt) as u8;
            rgba[out_idx + 2] = (sb / cnt) as u8;
            rgba[out_idx + 3] = (sa / cnt) as u8;
        }
    }
}

fn rgba_to_rgb(rgba: &[u8], width: usize, height: usize) -> Vec<u8> {
    let mut rgb = Vec::with_capacity(width * height * 3);
    for px in rgba.as_chunks::<4>().0.iter().take(width * height) {
        rgb.push(px[0]);
        rgb.push(px[1]);
        rgb.push(px[2]);
    }
    rgb
}

fn downsample_rgb_2x(src: &[u8], w: usize, h: usize) -> (Vec<u8>, usize, usize) {
    let dw = (w / 2).max(1);
    let dh = (h / 2).max(1);
    let mut dst = Vec::with_capacity(dw * dh * 3);
    for y in 0..dh {
        let sy = (y * 2).min(h - 1);
        let sy1 = (sy + 1).min(h - 1);
        for x in 0..dw {
            let sx = (x * 2).min(w - 1);
            let sx1 = (sx + 1).min(w - 1);
            let i00 = (sy * w + sx) * 3;
            let i01 = (sy * w + sx1) * 3;
            let i10 = (sy1 * w + sx) * 3;
            let i11 = (sy1 * w + sx1) * 3;
            for ch in 0..3 {
                let sum = u32::from(src[i00 + ch])
                    + u32::from(src[i01 + ch])
                    + u32::from(src[i10 + ch])
                    + u32::from(src[i11 + ch]);
                dst.push(((sum + 2) >> 2) as u8);
            }
        }
    }
    (dst, dw, dh)
}

#[allow(clippy::too_many_arguments)]
fn patch_sad_rgb(
    prev: &[u8],
    curr: &[u8],
    w: usize,
    px: usize,
    py: usize,
    pw: usize,
    ph: usize,
    dx: isize,
    dy: isize,
) -> u64 {
    let mut sad = 0_u64;
    for row in 0..ph {
        let p_off = ((py + row) * w + px) * 3;
        let c_off = (((py + row) as isize + dy) as usize * w + (px as isize + dx) as usize) * 3;
        for col in 0..(pw * 3) {
            sad += u64::from(prev[p_off + col].abs_diff(curr[c_off + col]));
        }
    }
    sad
}

fn parabolic_subpixel_min(left: f64, center: f64, right: f64) -> f64 {
    if !left.is_finite() || !center.is_finite() || !right.is_finite() {
        return 0.0;
    }
    let denom = left - 2.0 * center + right;
    if !denom.is_finite() || denom <= 1e-9 {
        return 0.0;
    }
    let offset = 0.5 * (left - right) / denom;
    if offset.is_finite() {
        normalize_zero(offset.clamp(-0.5, 0.5))
    } else {
        0.0
    }
}

fn parabolic_subpixel_max(left: f64, center: f64, right: f64) -> f64 {
    if !left.is_finite() || !center.is_finite() || !right.is_finite() {
        return 0.0;
    }
    let denom = left - 2.0 * center + right;
    if !denom.is_finite() || denom >= -1e-9 {
        return 0.0;
    }
    let offset = 0.5 * (left - right) / denom;
    if offset.is_finite() {
        normalize_zero(offset.clamp(-0.5, 0.5))
    } else {
        0.0
    }
}

fn sanitize_time_ms(t: f64, fallback: f64) -> f64 {
    if t.is_finite() && t >= 0.0 {
        normalize_zero(t)
    } else {
        normalize_zero(fallback)
    }
}

/// Estimates cumulative inter-frame camera scene displacement `(x, y)` across a sequence
/// of RGBA frames using a 3-level coarse-to-fine multi-patch SAD block matcher with
/// median outlier rejection and subpixel parabolic refinement.
pub fn estimate_camera_motion_across_rgba_frames(
    frames: &[AnalysisRgbaFrame<'_>],
) -> Vec<CameraMotionSampleSpec> {
    if frames.is_empty() {
        return Vec::new();
    }
    let Some(expected_len) = expected_rgba_len(frames[0].width, frames[0].height) else {
        return Vec::new();
    };
    if frames[0].rgba.len() < expected_len {
        return Vec::new();
    }
    let w = frames[0].width as usize;
    let h = frames[0].height as usize;
    if w == 0 || h == 0 {
        return Vec::new();
    }
    if w < 16 || h < 16 {
        let mut last_t = 0.0_f64;
        return frames
            .iter()
            .enumerate()
            .map(|(i, f)| {
                last_t = sanitize_time_ms(f.time_ms, last_t);
                CameraMotionSampleSpec {
                    frame_index: u32::try_from(i).unwrap_or(u32::MAX),
                    time_ms: last_t,
                    x: 0.0,
                    y: 0.0,
                    rotation_deg: 0.0,
                }
            })
            .collect();
    }

    let max_shift = (w.min(h) / 5).clamp(8, 36) as isize;
    let use_pyramid = w >= 120 && h >= 80;

    let mut last_time_ms = sanitize_time_ms(frames[0].time_ms, 0.0);
    let mut samples = Vec::with_capacity(frames.len());
    samples.push(CameraMotionSampleSpec {
        frame_index: 0,
        time_ms: last_time_ms,
        x: 0.0,
        y: 0.0,
        rotation_deg: 0.0,
    });

    let mut prev_l0 = rgba_to_rgb(frames[0].rgba, w, h);
    let (mut prev_l1, w1, h1) = if use_pyramid {
        downsample_rgb_2x(&prev_l0, w, h)
    } else {
        (Vec::new(), 0, 0)
    };
    let (mut prev_l2, w2, h2) = if use_pyramid {
        downsample_rgb_2x(&prev_l1, w1, h1)
    } else {
        (Vec::new(), 0, 0)
    };

    let mut cum_x = 0.0_f64;
    let mut cum_y = 0.0_f64;

    // Build interior patch grid safe against `max_shift` on all 4 sides.
    let margin = (max_shift as usize) + 2;
    let inner_w = w.saturating_sub(margin * 2);
    let inner_h = h.saturating_sub(margin * 2);
    let mut patches: Vec<(usize, usize, usize, usize)> = Vec::new();
    if inner_w >= 24 && inner_h >= 24 {
        let cols = if inner_w >= 96 { 3 } else { 2 };
        let rows = if inner_h >= 64 { 2 } else { 1 };
        let pw = (inner_w / cols).max(8);
        let ph = (inner_h / rows).max(8);
        for r in 0..rows {
            for c in 0..cols {
                patches.push((margin + c * pw, margin + r * ph, pw, ph));
            }
        }
    } else if inner_w >= 8 && inner_h >= 8 {
        patches.push((margin, margin, inner_w, inner_h));
    }

    for (idx, frame) in frames.iter().enumerate().skip(1) {
        last_time_ms = sanitize_time_ms(frame.time_ms, last_time_ms);
        if frame.width as usize != w
            || frame.height as usize != h
            || frame.rgba.len() < expected_len
        {
            samples.push(CameraMotionSampleSpec {
                frame_index: u32::try_from(idx).unwrap_or(u32::MAX),
                time_ms: last_time_ms,
                x: round_to(cum_x, 3),
                y: round_to(cum_y, 3),
                rotation_deg: 0.0,
            });
            continue;
        }
        let curr_l0 = rgba_to_rgb(frame.rgba, w, h);
        let (curr_l1, _, _) = if use_pyramid {
            downsample_rgb_2x(&curr_l0, w, h)
        } else {
            (Vec::new(), 0, 0)
        };
        let (curr_l2, _, _) = if use_pyramid {
            downsample_rgb_2x(&curr_l1, w1, h1)
        } else {
            (Vec::new(), 0, 0)
        };

        let mut dxs: Vec<f64> = Vec::with_capacity(patches.len());
        let mut dys: Vec<f64> = Vec::with_capacity(patches.len());

        // Global coarse consensus at Level 2 (4x downsampled RGB) prevents small patches from
        // aliasing onto repeating textures while still staying fast in debug builds.
        let (global_bx2, global_by2) = if use_pyramid {
            let s2 = (max_shift / 4).max(2);
            let m2 = (s2 as usize) + 1;
            let gw2 = w2.saturating_sub(m2 * 2);
            let gh2 = h2.saturating_sub(m2 * 2);
            let mut bx2 = 0_isize;
            let mut by2 = 0_isize;
            if gw2 >= 6 && gh2 >= 6 {
                let mut best_cost = u64::MAX;
                let tie_weight = ((gw2 * gh2) as u64).max(1);
                for dy in -s2..=s2 {
                    for dx in -s2..=s2 {
                        let sad = patch_sad_rgb(&prev_l2, &curr_l2, w2, m2, m2, gw2, gh2, dx, dy);
                        let cost = sad.saturating_add(
                            (dx.unsigned_abs() as u64 + dy.unsigned_abs() as u64) * tie_weight,
                        );
                        if cost < best_cost {
                            best_cost = cost;
                            bx2 = dx;
                            by2 = dy;
                        }
                    }
                }
            }
            (bx2, by2)
        } else {
            (0, 0)
        };

        for &(px, py, pw, ph) in &patches {
            // Skip flat untextured patches unless none are textured (inspect all RGB channels).
            let mut min_r = 255_u8;
            let mut max_r = 0_u8;
            let mut min_g = 255_u8;
            let mut max_g = 0_u8;
            let mut min_b = 255_u8;
            let mut max_b = 0_u8;
            for r in (0..ph).step_by(2) {
                let row_off = ((py + r) * w + px) * 3;
                for c in (0..pw).step_by(2) {
                    let base = row_off + c * 3;
                    let rv = prev_l0[base];
                    let gv = prev_l0[base + 1];
                    let bv = prev_l0[base + 2];
                    min_r = min_r.min(rv);
                    max_r = max_r.max(rv);
                    min_g = min_g.min(gv);
                    max_g = max_g.max(gv);
                    min_b = min_b.min(bv);
                    max_b = max_b.max(bv);
                }
            }
            let max_range = max_r
                .saturating_sub(min_r)
                .max(max_g.saturating_sub(min_g))
                .max(max_b.saturating_sub(min_b));
            if max_range < 6 {
                continue;
            }

            let (best_dx, best_dy) = if use_pyramid {
                // Level 1 refine (2x downsampled) around global coarse consensus
                let s1_max = (max_shift / 2).max(2);
                let px1 = px / 2;
                let py1 = py / 2;
                let pw1 = (pw / 2)
                    .max(6)
                    .min(w1.saturating_sub(px1 + s1_max as usize + 1));
                let ph1 = (ph / 2)
                    .max(6)
                    .min(h1.saturating_sub(py1 + s1_max as usize + 1));
                let mut bx1 = global_bx2 * 2;
                let mut by1 = global_by2 * 2;
                if pw1 >= 4 && ph1 >= 4 && px1 >= s1_max as usize && py1 >= s1_max as usize {
                    let mut best_sad = u64::MAX;
                    let cx1 = bx1;
                    let cy1 = by1;
                    for dy in (cy1 - 2).max(-s1_max)..=(cy1 + 2).min(s1_max) {
                        for dx in (cx1 - 2).max(-s1_max)..=(cx1 + 2).min(s1_max) {
                            let sad =
                                patch_sad_rgb(&prev_l1, &curr_l1, w1, px1, py1, pw1, ph1, dx, dy);
                            if sad < best_sad {
                                best_sad = sad;
                                bx1 = dx;
                                by1 = dy;
                            }
                        }
                    }
                }
                // Level 0 fine search (full analysis resolution)
                let cx0 = bx1 * 2;
                let cy0 = by1 * 2;
                let mut bx0 = cx0.clamp(-max_shift, max_shift);
                let mut by0 = cy0.clamp(-max_shift, max_shift);
                let mut best_sad = u64::MAX;
                for dy in (cy0 - 2).max(-max_shift)..=(cy0 + 2).min(max_shift) {
                    for dx in (cx0 - 2).max(-max_shift)..=(cx0 + 2).min(max_shift) {
                        let sad = patch_sad_rgb(&prev_l0, &curr_l0, w, px, py, pw, ph, dx, dy);
                        if sad < best_sad {
                            best_sad = sad;
                            bx0 = dx;
                            by0 = dy;
                        }
                    }
                }
                (bx0, by0)
            } else {
                let mut bx0 = 0_isize;
                let mut by0 = 0_isize;
                let mut best_sad = u64::MAX;
                for dy in -max_shift..=max_shift {
                    for dx in -max_shift..=max_shift {
                        let sad = patch_sad_rgb(&prev_l0, &curr_l0, w, px, py, pw, ph, dx, dy);
                        if sad < best_sad {
                            best_sad = sad;
                            bx0 = dx;
                            by0 = dy;
                        }
                    }
                }
                (bx0, by0)
            };

            let sub_x = if best_dx > -max_shift && best_dx < max_shift {
                let l = patch_sad_rgb(&prev_l0, &curr_l0, w, px, py, pw, ph, best_dx - 1, best_dy)
                    as f64;
                let c =
                    patch_sad_rgb(&prev_l0, &curr_l0, w, px, py, pw, ph, best_dx, best_dy) as f64;
                let r = patch_sad_rgb(&prev_l0, &curr_l0, w, px, py, pw, ph, best_dx + 1, best_dy)
                    as f64;
                parabolic_subpixel_min(l, c, r)
            } else {
                0.0
            };
            let sub_y = if best_dy > -max_shift && best_dy < max_shift {
                let l = patch_sad_rgb(&prev_l0, &curr_l0, w, px, py, pw, ph, best_dx, best_dy - 1)
                    as f64;
                let c =
                    patch_sad_rgb(&prev_l0, &curr_l0, w, px, py, pw, ph, best_dx, best_dy) as f64;
                let r = patch_sad_rgb(&prev_l0, &curr_l0, w, px, py, pw, ph, best_dx, best_dy + 1)
                    as f64;
                parabolic_subpixel_min(l, c, r)
            } else {
                0.0
            };

            dxs.push(best_dx as f64 + sub_x);
            dys.push(best_dy as f64 + sub_y);
        }

        if !dxs.is_empty() {
            dxs.sort_by(|a, b| a.total_cmp(b));
            dys.sort_by(|a, b| a.total_cmp(b));
            let mid = dxs.len() / 2;
            let step_x = if dxs.len().is_multiple_of(2) {
                0.5 * (dxs[mid - 1] + dxs[mid])
            } else {
                dxs[mid]
            };
            let step_y = if dys.len().is_multiple_of(2) {
                0.5 * (dys[mid - 1] + dys[mid])
            } else {
                dys[mid]
            };
            cum_x += step_x;
            cum_y += step_y;
        }

        samples.push(CameraMotionSampleSpec {
            frame_index: u32::try_from(idx).unwrap_or(u32::MAX),
            time_ms: last_time_ms,
            x: round_to(cum_x, 3),
            y: round_to(cum_y, 3),
            rotation_deg: 0.0,
        });

        prev_l0 = curr_l0;
        prev_l1 = curr_l1;
        prev_l2 = curr_l2;
    }

    samples
}

struct RgbTemplate {
    width: usize,
    height: usize,
    rgb: Vec<f32>,
    mean: f64,
    energy: f64,
}

impl RgbTemplate {
    fn extract(rgba: &[u8], frame_w: usize, rx: usize, ry: usize, rw: usize, rh: usize) -> Self {
        let count = rw * rh * 3;
        let mut rgb = Vec::with_capacity(count);
        let mut sum = 0.0_f64;
        for py in 0..rh {
            let row = (ry + py) * frame_w;
            for px in 0..rw {
                let idx = (row + rx + px) * 4;
                let r = f32::from(rgba[idx]);
                let g = f32::from(rgba[idx + 1]);
                let b = f32::from(rgba[idx + 2]);
                rgb.push(r);
                rgb.push(g);
                rgb.push(b);
                sum += f64::from(r) + f64::from(g) + f64::from(b);
            }
        }
        let mean = if count > 0 { sum / (count as f64) } else { 0.0 };
        let mut energy = 0.0_f64;
        for &v in &rgb {
            let d = f64::from(v) - mean;
            energy += d * d;
        }
        Self {
            width: rw,
            height: rh,
            rgb,
            mean,
            energy,
        }
    }

    /// Evaluates hybrid SAD + NCC score in `[0.0, 1.0]` (higher is better).
    fn score_at(&self, rgba: &[u8], frame_w: usize, cx: usize, cy: usize) -> f64 {
        let count = (self.width * self.height * 3) as f64;
        if count <= 0.0 {
            return 0.0;
        }
        let mut abs_diff = 0.0_f64;
        let mut sum_cand = 0.0_f64;
        let mut sum_cand_sq = 0.0_f64;
        let mut dot_tc = 0.0_f64;
        let mut t_idx = 0;

        for py in 0..self.height {
            let row = (cy + py) * frame_w;
            for px in 0..self.width {
                let s_idx = (row + cx + px) * 4;
                for ch in 0..3 {
                    let tv = f64::from(self.rgb[t_idx]);
                    let cv = f64::from(rgba[s_idx + ch]);
                    abs_diff += (tv - cv).abs();
                    sum_cand += cv;
                    sum_cand_sq += cv * cv;
                    dot_tc += tv * cv;
                    t_idx += 1;
                }
            }
        }

        let sad_norm = (abs_diff / (count * 255.0)).clamp(0.0, 1.0);
        let sad_score = 1.0 - sad_norm;
        let cand_mean = sum_cand / count;
        let cand_energy = (sum_cand_sq - count * cand_mean * cand_mean).max(0.0);
        let ncc_score = if self.energy > 1e-4 && cand_energy > 1e-4 {
            let cov = dot_tc - count * self.mean * cand_mean;
            let denom = (self.energy * cand_energy).sqrt();
            if denom.is_finite() && denom > 1e-12 {
                let ncc = (cov / denom).clamp(-1.0, 1.0);
                if ncc.is_finite() {
                    0.5 * (ncc + 1.0)
                } else {
                    sad_score
                }
            } else {
                sad_score
            }
        } else {
            sad_score
        };

        let score = 0.55 * ncc_score + 0.45 * sad_score;
        if score.is_finite() {
            score.clamp(0.0, 1.0)
        } else {
            0.0
        }
    }
}

/// Tracks a 2D template region forward across RGBA frames using hybrid SAD+NCC matching
/// with coarse-to-fine search and parabolic subpixel refinement.
pub fn track_region_across_rgba_frames(
    frames: &[AnalysisRgbaFrame<'_>],
    initial_region: TrackingRegionSpec,
    search_radius: u32,
) -> Vec<TrackPointSpec> {
    if frames.is_empty()
        || !initial_region.x.is_finite()
        || !initial_region.y.is_finite()
        || !initial_region.width.is_finite()
        || !initial_region.height.is_finite()
        || initial_region.width <= 0.0
        || initial_region.height <= 0.0
    {
        return Vec::new();
    }
    let Some(expected_len) = expected_rgba_len(frames[0].width, frames[0].height) else {
        return Vec::new();
    };
    if frames[0].rgba.len() < expected_len {
        return Vec::new();
    }
    let w = frames[0].width as usize;
    let h = frames[0].height as usize;
    if w < 4 || h < 4 {
        return Vec::new();
    }
    let wf = w as f64;
    let hf = h as f64;
    if initial_region.x >= wf
        || initial_region.y >= hf
        || initial_region.x + initial_region.width <= 0.0
        || initial_region.y + initial_region.height <= 0.0
    {
        return Vec::new();
    }
    let rw = (initial_region.width.round() as usize).clamp(4, w);
    let rh = (initial_region.height.round() as usize).clamp(4, h);
    let start_x = (initial_region.x.round() as isize).clamp(0, (w - rw) as isize) as usize;
    let start_y = (initial_region.y.round() as isize).clamp(0, (h - rh) as isize) as usize;

    let template = RgbTemplate::extract(frames[0].rgba, w, start_x, start_y, rw, rh);
    let radius = (search_radius.clamp(6, 80)) as isize;
    let max_x = (w - rw) as isize;
    let max_y = (h - rh) as isize;
    let ref_x = start_x as f64;
    let ref_y = start_y as f64;
    let half_w = rw as f64 * 0.5;
    let half_h = rh as f64 * 0.5;

    let mut last_time_ms = sanitize_time_ms(frames[0].time_ms, 0.0);
    let mut points = Vec::with_capacity(frames.len());
    points.push(TrackPointSpec {
        frame_index: 0,
        time_ms: last_time_ms,
        x: ref_x,
        y: ref_y,
        center_x: ref_x + half_w,
        center_y: ref_y + half_h,
        dx: 0.0,
        dy: 0.0,
        confidence: 1.0,
        lost: false,
    });

    let mut cur_x = start_x as isize;
    let mut cur_y = start_y as isize;
    let mut vel_x = 0.0_f64;
    let mut vel_y = 0.0_f64;

    for (idx, frame) in frames.iter().enumerate().skip(1) {
        if frame.width as usize != w
            || frame.height as usize != h
            || frame.rgba.len() < expected_len
        {
            continue;
        }
        let pred_x = ((cur_x as f64) + vel_x).round() as isize;
        let pred_y = ((cur_y as f64) + vel_y).round() as isize;
        let min_sx = (pred_x - radius).max(0);
        let max_sx = (pred_x + radius).min(max_x);
        let min_sy = (pred_y - radius).max(0);
        let max_sy = (pred_y + radius).min(max_y);

        // Coarse stride-2 pass when search radius is wide, then exact stride-1 local refinement.
        let (mut best_x, mut best_y, mut best_score) = (cur_x, cur_y, -1.0_f64);
        let coarse_step = if radius > 12 { 2 } else { 1 };
        let mut sy = min_sy;
        while sy <= max_sy {
            let mut sx = min_sx;
            while sx <= max_sx {
                let score = template.score_at(frame.rgba, w, sx as usize, sy as usize);
                if score > best_score {
                    best_score = score;
                    best_x = sx;
                    best_y = sy;
                }
                sx += coarse_step;
            }
            sy += coarse_step;
        }

        if coarse_step > 1 {
            let rx0 = (best_x - 2).max(min_sx);
            let rx1 = (best_x + 2).min(max_sx);
            let ry0 = (best_y - 2).max(min_sy);
            let ry1 = (best_y + 2).min(max_sy);
            for sy_f in ry0..=ry1 {
                for sx_f in rx0..=rx1 {
                    let score = template.score_at(frame.rgba, w, sx_f as usize, sy_f as usize);
                    if score > best_score {
                        best_score = score;
                        best_x = sx_f;
                        best_y = sy_f;
                    }
                }
            }
        }

        let sub_x = if best_x > 0 && best_x < max_x {
            let l = template.score_at(frame.rgba, w, (best_x - 1) as usize, best_y as usize);
            let r = template.score_at(frame.rgba, w, (best_x + 1) as usize, best_y as usize);
            parabolic_subpixel_max(l, best_score, r)
        } else {
            0.0
        };
        let sub_y = if best_y > 0 && best_y < max_y {
            let l = template.score_at(frame.rgba, w, best_x as usize, (best_y - 1) as usize);
            let r = template.score_at(frame.rgba, w, best_x as usize, (best_y + 1) as usize);
            parabolic_subpixel_max(l, best_score, r)
        } else {
            0.0
        };

        let refined_x = (best_x as f64 + sub_x).clamp(0.0, max_x as f64);
        let refined_y = (best_y as f64 + sub_y).clamp(0.0, max_y as f64);
        let confidence = best_score.clamp(0.0, 1.0);
        let lost = confidence < 0.35;

        if !lost {
            vel_x = 0.6 * (refined_x - cur_x as f64) + 0.4 * vel_x;
            vel_y = 0.6 * (refined_y - cur_y as f64) + 0.4 * vel_y;
            cur_x = best_x;
            cur_y = best_y;
        }

        last_time_ms = sanitize_time_ms(frame.time_ms, last_time_ms);
        points.push(TrackPointSpec {
            frame_index: u32::try_from(idx).unwrap_or(u32::MAX),
            time_ms: last_time_ms,
            x: round_to(refined_x, 3),
            y: round_to(refined_y, 3),
            center_x: round_to(refined_x + half_w, 3),
            center_y: round_to(refined_y + half_h, 3),
            dx: round_to(refined_x - ref_x, 3),
            dy: round_to(refined_y - ref_y, 3),
            confidence: round_to(confidence, 4),
            lost,
        });
    }

    points
}

#[cfg(test)]
mod tests {
    use super::*;

    fn is_neg_zero(v: f64) -> bool {
        v.to_bits() == (-0.0_f64).to_bits()
    }

    #[test]
    fn parabolic_subpixel_guards_nan_inf_flat_and_neg_zero() {
        for bad in [
            (f64::NAN, 1.0, 1.0),
            (1.0, f64::NAN, 1.0),
            (1.0, 1.0, f64::NAN),
            (f64::INFINITY, 1.0, 1.0),
            (1.0, f64::NEG_INFINITY, 1.0),
            (1.0, 1.0, 1.0),
            (1.0, 2.0, 1.0),
        ] {
            let mn = parabolic_subpixel_min(bad.0, bad.1, bad.2);
            let mx = parabolic_subpixel_max(bad.0, bad.1, bad.2);
            assert!(mn.is_finite() && (-0.5..=0.5).contains(&mn) && !is_neg_zero(mn));
            assert!(mx.is_finite() && (-0.5..=0.5).contains(&mx) && !is_neg_zero(mx));
        }
        assert!((parabolic_subpixel_min(2.0, 1.0, 2.0) - 0.0).abs() < 1e-12);
        assert!(!is_neg_zero(parabolic_subpixel_min(2.0, 1.0, 2.0)));
        assert!(!is_neg_zero(parabolic_subpixel_max(1.0, 2.0, 1.0)));
        assert!(parabolic_subpixel_min(3.0, 1.0, 1.5) > 0.0);
        assert!(parabolic_subpixel_max(1.0, 3.0, 2.5) > 0.0);
    }

    #[test]
    fn round_and_lerp_helpers_preserve_huge_finite_values_and_normalize_zero() {
        assert_eq!(round_to(1e305, 4), 1e305);
        assert_eq!(round_up_to(1e305, 4), 1e305);
        assert_eq!(round_to(f64::NAN, 3), 0.0);
        assert_eq!(round_to(f64::INFINITY, 3), 0.0);
        assert_eq!(round_up_to(f64::NAN, 3), 1.0);
        assert_eq!(round_up_to(f64::NEG_INFINITY, 3), 1.0);
        assert!(!is_neg_zero(round_to(-0.00001, 3)));
        assert!(!is_neg_zero(round_to(-0.0, 3)));
        assert!(!is_neg_zero(round_up_to(-0.0, 4)));

        assert_eq!(lerp_finite(10.0, 20.0, 0.0), 10.0);
        assert_eq!(lerp_finite(10.0, 20.0, 1.0), 20.0);
        assert_eq!(lerp_finite(10.0, 20.0, -5.0), 10.0);
        assert_eq!(lerp_finite(10.0, 20.0, 5.0), 20.0);
        assert_eq!(lerp_finite(10.0, 10.0, 0.3), 10.0);
        assert_eq!(lerp_finite(-1e308, 1e308, 0.25), -0.5e308);
        assert_eq!(lerp_finite(f64::NAN, 20.0, 0.0), 0.0);
        assert_eq!(lerp_finite(10.0, f64::INFINITY, 1.0), 0.0);
        assert_eq!(lerp_finite(10.0, 20.0, f64::NAN), 10.0);
        assert_eq!(lerp_finite(f64::NAN, f64::NAN, f64::NAN), 0.0);
        assert!(!is_neg_zero(lerp_finite(-0.0, -0.0, 0.5)));
    }

    #[test]
    fn smoothing_and_variance_handle_extreme_finite_series() {
        let constant_huge = [1e308, 1e308, 1e308, 1e308];
        let smoothed_g =
            smooth_series_1d(&constant_huge, 1, StabilizationSmoothingKernel::Gaussian);
        let smoothed_m = smooth_series_1d(
            &constant_huge,
            1,
            StabilizationSmoothingKernel::MovingAverage,
        );
        for v in smoothed_g.iter().chain(smoothed_m.iter()) {
            assert!(v.is_finite() && *v == 1e308);
        }
        assert_eq!(compute_detrended_variance_1d(&constant_huge), 0.0);
        assert_eq!(compute_detrended_variance_1d(&[1e308, -1e308]), 0.0);
        assert!(!is_neg_zero(compute_detrended_variance_1d(&[-0.0, -0.0])));
        assert!(!is_neg_zero(sanitize_time_ms(-0.0, -0.0)));
    }
}
