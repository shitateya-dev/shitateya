use serde::{Deserialize, Serialize};

use super::{
    validate_audio_gain_db, ClipColorAdjustment, TimelineClip, TimelineError, TransitionKind,
};

fn default_true() -> bool {
    true
}

fn default_one() -> f64 {
    1.0
}

fn normalize_zero(raw: f64) -> f64 {
    if raw == 0.0 {
        0.0
    } else {
        raw
    }
}

fn sanitize_speed_multiplier(raw: f64) -> f64 {
    if raw.is_finite() {
        raw.clamp(MIN_SPEED_MULTIPLIER, MAX_SPEED_MULTIPLIER)
    } else {
        1.0
    }
}

pub const MIN_SPEED_MULTIPLIER: f64 = 0.1;
pub const MAX_SPEED_MULTIPLIER: f64 = 8.0;
pub const MIN_ADJUSTMENT_ZOOM: f64 = 0.5;
pub const MAX_ADJUSTMENT_ZOOM: f64 = 4.0;
pub const MAX_TRANSITION_DURATION_MS: u32 = 10_000;

/// Eleven standard pro-grade transitions with full FFmpeg filtergraph expansion.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TransitionStyle {
    CrossDissolve,
    DipBlack,
    WhiteFlash,
    WhipZoomIn,
    WhipZoomOut,
    Spin,
    BlurDissolve,
    LightLeak,
    GlitchRgb,
    FilmBurn,
    AngledWipe,
}

impl TransitionStyle {
    pub const ALL: [Self; 11] = [
        Self::CrossDissolve,
        Self::DipBlack,
        Self::WhiteFlash,
        Self::WhipZoomIn,
        Self::WhipZoomOut,
        Self::Spin,
        Self::BlurDissolve,
        Self::LightLeak,
        Self::GlitchRgb,
        Self::FilmBurn,
        Self::AngledWipe,
    ];

    pub fn key(self) -> &'static str {
        match self {
            Self::CrossDissolve => "cross_dissolve",
            Self::DipBlack => "dip_black",
            Self::WhiteFlash => "white_flash",
            Self::WhipZoomIn => "whip_zoom_in",
            Self::WhipZoomOut => "whip_zoom_out",
            Self::Spin => "spin",
            Self::BlurDissolve => "blur_dissolve",
            Self::LightLeak => "light_leak",
            Self::GlitchRgb => "glitch_rgb",
            Self::FilmBurn => "film_burn",
            Self::AngledWipe => "angled_wipe",
        }
    }
}

impl From<TransitionKind> for TransitionStyle {
    fn from(kind: TransitionKind) -> Self {
        match kind {
            TransitionKind::CrossDissolve | TransitionKind::Fade => Self::CrossDissolve,
            TransitionKind::DipToBlack => Self::DipBlack,
            TransitionKind::Slide => Self::AngledWipe,
        }
    }
}

/// Associates one of the 11 rich `TransitionStyle` transitions with a specific clip
/// without modifying the legacy `TimelineClip` struct layout.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StyledTransitionSpec {
    pub clip_id: String,
    pub style: TransitionStyle,
    pub duration_ms: u32,
    #[serde(default = "default_one")]
    pub intensity: f64,
    #[serde(default)]
    pub color_hex: Option<String>,
    #[serde(default)]
    pub angle_deg: Option<f64>,
}

impl StyledTransitionSpec {
    pub fn new(clip_id: impl Into<String>, style: TransitionStyle, duration_ms: u32) -> Self {
        Self {
            clip_id: clip_id.into(),
            style,
            duration_ms,
            intensity: 1.0,
            color_hex: None,
            angle_deg: None,
        }
    }

    pub fn validate(&self) -> Result<(), TimelineError> {
        if self.clip_id.trim().is_empty() {
            return Err(TimelineError::InvalidSpec(
                "Styled transition clip_id must not be empty".to_string(),
            ));
        }
        if self.duration_ms == 0 || self.duration_ms > MAX_TRANSITION_DURATION_MS {
            return Err(TimelineError::InvalidSpec(format!(
                "Styled transition duration must be between 1 and {MAX_TRANSITION_DURATION_MS} ms"
            )));
        }
        if !self.intensity.is_finite() || !(0.0..=1.0).contains(&self.intensity) {
            return Err(TimelineError::InvalidSpec(
                "Styled transition intensity must be finite and within [0.0, 1.0]".to_string(),
            ));
        }
        if let Some(ref hex) = self.color_hex {
            validate_hex_color("Styled transition color_hex", hex)?;
        }
        if let Some(angle) = self.angle_deg {
            if !angle.is_finite() || !(-720.0..=720.0).contains(&angle) {
                return Err(TimelineError::InvalidSpec(
                    "Styled transition angle_deg must be finite and within [-720, 720]".to_string(),
                ));
            }
        }
        Ok(())
    }
}

/// Resolved placement of an [`AdjustmentClip`] relative to the bottom-to-top
/// renderable video tracks `[t_0, t_1, ..., t_{n-1}]`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AdjustmentPlacement {
    /// Applies after all video tracks have been composited (legacy global behavior).
    AfterAllVideoTracks,
    /// Applies right after compositing video tracks `0..=after_track_order` (inclusive)
    /// and before any higher video tracks (`> after_track_order`) or subtitles.
    AfterTrackOrder(usize),
    /// Applies only to a non-prefix subset of tracks (e.g. `["v2"]` without `"v1"`),
    /// leaving lower non-targeted tracks and upper tracks untouched.
    IsolatedTrackOrders(Vec<usize>),
    /// Scope resolves to zero renderable video tracks (skip applying).
    NoTargetTracks,
}

/// Maps vignette intensity in `[0.0, 1.0]` to FFmpeg `vignette=angle=...` radians
/// so corner attenuation `cos^4(angle)` equals `1.0 - 0.85 * intensity`.
///
/// Both Preview (`frame_renderer` / `adjustment_clip_renderer`) and Export (`render_plan`)
/// call this single source of truth so weak (`0.22`), medium (`0.50`), and strong (`0.85`)
/// vignette levels match within `<= 2 / 255` across center, midpoint, and corners.
pub fn vignette_angle_for_intensity(intensity: f64) -> f64 {
    if !intensity.is_finite() {
        return 0.0;
    }
    let clamped = intensity.clamp(0.0, 1.0);
    let corner_factor = (1.0 - 0.85 * clamped).clamp(0.05, 1.0);
    corner_factor.powf(0.25).acos().clamp(0.0, 1.5)
}

/// Time-ranged global or track-scoped adjustment clip spanning across cut boundaries to apply
/// color grading, zoom, Gaussian blur, light leak, RGB glitch, vignette, flash,
/// or transition styling to the targeted composited video stream.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AdjustmentClip {
    pub id: String,
    pub name: String,
    pub start_ms: u32,
    pub duration_ms: u32,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub color_adjustment: ClipColorAdjustment,
    #[serde(default = "default_one")]
    pub zoom: f64,
    #[serde(default)]
    pub gaussian_blur_sigma: f64,
    #[serde(default)]
    pub light_leak_intensity: f64,
    #[serde(default)]
    pub light_leak_color_hex: Option<String>,
    #[serde(default)]
    pub rgb_glitch_px: f64,
    #[serde(default)]
    pub vignette_intensity: f64,
    #[serde(default)]
    pub flash_intensity: f64,
    #[serde(default)]
    pub flash_color_hex: Option<String>,
    #[serde(default)]
    pub transition_style: Option<TransitionStyle>,
    /// Optional list of video track IDs targeted by this adjustment clip (empty = all video tracks).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub target_track_ids: Vec<String>,
    /// Optional upper-bound video track ID: when set, applies only to video tracks stacked
    /// strictly below this track (e.g. `"v2"` applies to `"v1"` while keeping titles on `"v2"` untouched).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub apply_below_track_id: Option<String>,
}

impl AdjustmentClip {
    pub fn new(
        id: impl Into<String>,
        name: impl Into<String>,
        start_ms: u32,
        duration_ms: u32,
    ) -> Self {
        Self {
            id: id.into(),
            name: name.into(),
            start_ms,
            duration_ms,
            enabled: true,
            color_adjustment: ClipColorAdjustment::default(),
            zoom: 1.0,
            gaussian_blur_sigma: 0.0,
            light_leak_intensity: 0.0,
            light_leak_color_hex: None,
            rgb_glitch_px: 0.0,
            vignette_intensity: 0.0,
            flash_intensity: 0.0,
            flash_color_hex: None,
            transition_style: None,
            target_track_ids: Vec::new(),
            apply_below_track_id: None,
        }
    }

    /// Resolves where in the bottom-to-top video track stack this adjustment clip applies.
    pub fn resolve_placement(
        &self,
        all_video_track_ids: &[String],
        renderable_video_track_ids: &[String],
    ) -> AdjustmentPlacement {
        let below_id = self
            .apply_below_track_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        if self.target_track_ids.is_empty() && below_id.is_none() {
            return AdjustmentPlacement::AfterAllVideoTracks;
        }
        if renderable_video_track_ids.is_empty() {
            return AdjustmentPlacement::NoTargetTracks;
        }

        let reference_tracks = if all_video_track_ids.is_empty() {
            renderable_video_track_ids
        } else {
            all_video_track_ids
        };
        let cutoff_len = match below_id {
            Some(bound) => reference_tracks
                .iter()
                .position(|id| id == bound)
                .unwrap_or(reference_tracks.len()),
            None => reference_tracks.len(),
        };
        let below_tracks = &reference_tracks[..cutoff_len];

        let mut matched_orders = Vec::new();
        for (order, track_id) in renderable_video_track_ids.iter().enumerate() {
            let under_cutoff = below_tracks.iter().any(|id| id == track_id);
            if !under_cutoff {
                continue;
            }
            if !self.target_track_ids.is_empty()
                && !self
                    .target_track_ids
                    .iter()
                    .any(|t| t.trim() == track_id.as_str())
            {
                continue;
            }
            matched_orders.push(order);
        }

        if matched_orders.is_empty() {
            return AdjustmentPlacement::NoTargetTracks;
        }
        if matched_orders.len() == renderable_video_track_ids.len() {
            return AdjustmentPlacement::AfterAllVideoTracks;
        }
        let is_prefix = matched_orders
            .iter()
            .enumerate()
            .all(|(i, &order)| order == i);
        if is_prefix {
            AdjustmentPlacement::AfterTrackOrder(matched_orders.len() - 1)
        } else {
            AdjustmentPlacement::IsolatedTrackOrders(matched_orders)
        }
    }

    pub fn end_ms(&self) -> u32 {
        self.start_ms.saturating_add(self.duration_ms)
    }

    pub fn overlaps_time(&self, time_ms: u32) -> bool {
        self.enabled && time_ms >= self.start_ms && time_ms < self.end_ms()
    }

    pub fn is_neutral(&self) -> bool {
        let adj = &self.color_adjustment;
        let color_neutral = adj.exposure.abs() < 1e-4
            && adj.contrast.abs() < 1e-4
            && adj.highlights.abs() < 1e-4
            && adj.shadows.abs() < 1e-4
            && adj.saturation.abs() < 1e-4
            && adj.temperature.abs() < 1e-4
            && adj.tint.abs() < 1e-4;
        color_neutral
            && (self.zoom - 1.0).abs() < 1e-3
            && self.gaussian_blur_sigma <= 0.01
            && self.light_leak_intensity <= 0.01
            && self.rgb_glitch_px < 1.0
            && self.vignette_intensity <= 0.01
            && self.flash_intensity <= 0.01
            && self.transition_style.is_none()
    }

    pub fn validate(&self) -> Result<(), TimelineError> {
        if self.id.trim().is_empty() || self.name.trim().is_empty() {
            return Err(TimelineError::InvalidSpec(
                "AdjustmentClip id and name must not be empty".to_string(),
            ));
        }
        if self.duration_ms == 0 {
            return Err(TimelineError::InvalidSpec(
                "AdjustmentClip duration_ms must be positive".to_string(),
            ));
        }
        if self.start_ms.checked_add(self.duration_ms).is_none() {
            return Err(TimelineError::InvalidSpec(
                "AdjustmentClip start_ms + duration_ms overflows u32 range".to_string(),
            ));
        }
        self.color_adjustment.validate()?;
        if !self.zoom.is_finite()
            || !(MIN_ADJUSTMENT_ZOOM..=MAX_ADJUSTMENT_ZOOM).contains(&self.zoom)
        {
            return Err(TimelineError::InvalidSpec(format!(
                "AdjustmentClip zoom must be finite and within [{MIN_ADJUSTMENT_ZOOM}, {MAX_ADJUSTMENT_ZOOM}]"
            )));
        }
        if !self.gaussian_blur_sigma.is_finite()
            || !(0.0..=50.0).contains(&self.gaussian_blur_sigma)
        {
            return Err(TimelineError::InvalidSpec(
                "AdjustmentClip gaussian_blur_sigma must be within [0.0, 50.0]".to_string(),
            ));
        }
        if !self.light_leak_intensity.is_finite()
            || !(0.0..=1.0).contains(&self.light_leak_intensity)
        {
            return Err(TimelineError::InvalidSpec(
                "AdjustmentClip light_leak_intensity must be within [0.0, 1.0]".to_string(),
            ));
        }
        if let Some(ref hex) = self.light_leak_color_hex {
            validate_hex_color("AdjustmentClip light_leak_color_hex", hex)?;
        }
        if !self.rgb_glitch_px.is_finite() || !(0.0..=60.0).contains(&self.rgb_glitch_px) {
            return Err(TimelineError::InvalidSpec(
                "AdjustmentClip rgb_glitch_px must be within [0.0, 60.0]".to_string(),
            ));
        }
        if !self.vignette_intensity.is_finite() || !(0.0..=1.0).contains(&self.vignette_intensity) {
            return Err(TimelineError::InvalidSpec(
                "AdjustmentClip vignette_intensity must be within [0.0, 1.0]".to_string(),
            ));
        }
        if !self.flash_intensity.is_finite() || !(0.0..=1.0).contains(&self.flash_intensity) {
            return Err(TimelineError::InvalidSpec(
                "AdjustmentClip flash_intensity must be within [0.0, 1.0]".to_string(),
            ));
        }
        if let Some(ref hex) = self.flash_color_hex {
            validate_hex_color("AdjustmentClip flash_color_hex", hex)?;
        }
        if self.target_track_ids.iter().any(|id| id.trim().is_empty()) {
            return Err(TimelineError::InvalidSpec(
                "AdjustmentClip target_track_ids must not contain empty track IDs".to_string(),
            ));
        }
        if let Some(ref below) = self.apply_below_track_id {
            if below.trim().is_empty() {
                return Err(TimelineError::InvalidSpec(
                    "AdjustmentClip apply_below_track_id must not be empty when specified"
                        .to_string(),
                ));
            }
        }
        Ok(())
    }
}

/// Independent audio trim for J-cuts (audio leads video), L-cuts (audio trails
/// past the video cut), or detached audio placement linked to a video clip.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AudioSplitEdit {
    pub clip_id: String,
    /// J-cut offset: audio starts this many milliseconds BEFORE the video clip `start_ms`.
    #[serde(default)]
    pub audio_lead_in_ms: u32,
    /// L-cut offset: audio continues this many milliseconds AFTER the video clip `end_ms()`.
    #[serde(default)]
    pub audio_trail_out_ms: u32,
    /// When `true`, audio is detached from the video clip timing/mute state.
    #[serde(default)]
    pub detached: bool,
    /// Explicit start timestamp used when `detached == true`.
    #[serde(default)]
    pub detached_start_ms: Option<u32>,
    /// Explicit duration used when `detached == true`.
    #[serde(default)]
    pub detached_duration_ms: Option<u32>,
    /// Optional separate audio asset path (defaults to the linked clip's `source_path`).
    #[serde(default)]
    pub audio_source_path: Option<String>,
    #[serde(default)]
    pub audio_gain_db: f64,
    #[serde(default)]
    pub fade_in_ms: u32,
    #[serde(default)]
    pub fade_out_ms: u32,
    #[serde(default)]
    pub muted: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResolvedAudioWindow {
    pub start_ms: u32,
    pub duration_ms: u32,
    pub source_in_ms: u32,
    pub end_ms: u32,
}

impl AudioSplitEdit {
    pub fn new(
        clip_id: impl Into<String>,
        audio_lead_in_ms: u32,
        audio_trail_out_ms: u32,
        detached: bool,
    ) -> Self {
        Self {
            clip_id: clip_id.into(),
            audio_lead_in_ms,
            audio_trail_out_ms,
            detached,
            detached_start_ms: None,
            detached_duration_ms: None,
            audio_source_path: None,
            audio_gain_db: 0.0,
            fade_in_ms: 0,
            fade_out_ms: 0,
            muted: false,
        }
    }

    pub fn validate(&self) -> Result<(), TimelineError> {
        if self.clip_id.trim().is_empty() {
            return Err(TimelineError::InvalidSpec(
                "AudioSplitEdit clip_id must not be empty".to_string(),
            ));
        }
        validate_audio_gain_db("AudioSplitEdit audio_gain_db", self.audio_gain_db)?;
        if let Some(dur) = self.detached_duration_ms {
            if dur == 0 {
                return Err(TimelineError::InvalidSpec(
                    "AudioSplitEdit detached_duration_ms must be positive".to_string(),
                ));
            }
        }
        if let Some(start) = self.detached_start_ms {
            match self.detached_duration_ms {
                Some(dur) if start.checked_add(dur).is_none() => {
                    return Err(TimelineError::InvalidSpec(
                        "AudioSplitEdit detached_start_ms + detached_duration_ms overflows u32 range"
                            .to_string(),
                    ));
                }
                None if start == u32::MAX => {
                    return Err(TimelineError::InvalidSpec(
                        "AudioSplitEdit detached_start_ms must be less than u32::MAX when duration is omitted"
                            .to_string(),
                    ));
                }
                _ => {}
            }
        }
        if let Some(ref path) = self.audio_source_path {
            if path.trim().is_empty() {
                return Err(TimelineError::InvalidSpec(
                    "AudioSplitEdit audio_source_path must not be empty when specified".to_string(),
                ));
            }
        }
        Ok(())
    }

    /// Resolves the exact timeline window and source offset for this J/L-cut or
    /// detached audio edit relative to its linked video clip.
    pub fn resolve_audio_window(&self, clip: &TimelineClip) -> ResolvedAudioWindow {
        let actual_lead_in = self.audio_lead_in_ms.min(clip.start_ms);
        let speed = sanitize_speed_multiplier(clip.effective_speed());
        let lead_in_source = (f64::from(actual_lead_in) * speed)
            .round()
            .clamp(0.0, f64::from(u32::MAX)) as u32;
        let source_in_ms = clip.source_in_ms.saturating_sub(lead_in_source);

        let default_start = clip.start_ms.saturating_sub(actual_lead_in);
        let default_duration = actual_lead_in
            .saturating_add(clip.duration_ms)
            .saturating_add(self.audio_trail_out_ms)
            .max(1);

        let (start_ms, requested_duration_ms) = if self.detached {
            (
                self.detached_start_ms.unwrap_or(default_start),
                self.detached_duration_ms.unwrap_or(default_duration).max(1),
            )
        } else {
            (default_start, default_duration)
        };
        let end_ms = start_ms.saturating_add(requested_duration_ms);
        let duration_ms = end_ms.saturating_sub(start_ms);

        ResolvedAudioWindow {
            start_ms,
            duration_ms,
            source_in_ms,
            end_ms,
        }
    }
}

/// One piecewise speed segment over a clip-local **output timeline** interval `[start_ms, end_ms)`.
///
/// Over this output interval of length `end_ms - start_ms`, source media is consumed at
/// constant playback rate `speed`, consuming `(end_ms - start_ms) * speed` ms of source media.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SpeedRampSegment {
    pub start_ms: u32,
    pub end_ms: u32,
    pub speed: f64,
}

impl SpeedRampSegment {
    pub fn new(start_ms: u32, end_ms: u32, speed: f64) -> Self {
        Self {
            start_ms,
            end_ms,
            speed,
        }
    }

    pub fn output_duration_ms(&self) -> u32 {
        self.end_ms.saturating_sub(self.start_ms)
    }

    pub fn source_duration_ms(&self) -> u32 {
        let out_dur = self.output_duration_ms();
        if out_dur == 0 {
            return 0;
        }
        let out_ms = f64::from(out_dur);
        let speed = sanitize_speed_multiplier(self.speed);
        (out_ms * speed).round().clamp(1.0, f64::from(u32::MAX)) as u32
    }

    pub fn validate(&self) -> Result<(), TimelineError> {
        if self.end_ms <= self.start_ms {
            return Err(TimelineError::InvalidSpec(format!(
                "SpeedRampSegment end_ms ({}) must be greater than start_ms ({})",
                self.end_ms, self.start_ms
            )));
        }
        if !self.speed.is_finite()
            || !(MIN_SPEED_MULTIPLIER..=MAX_SPEED_MULTIPLIER).contains(&self.speed)
        {
            return Err(TimelineError::InvalidSpec(format!(
                "SpeedRampSegment speed ({}) must be finite and within [{MIN_SPEED_MULTIPLIER}, {MAX_SPEED_MULTIPLIER}]",
                self.speed
            )));
        }
        Ok(())
    }
}

/// One normalized, gap-free speed-ramp segment aligned to clip-local output timeline
/// time `[out_start_ms, out_end_ms)` together with its integrated source-media interval
/// `[src_start_sec, src_end_sec)` relative to `clip.source_in_ms`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ResolvedSpeedRampSegment {
    pub out_start_ms: u32,
    pub out_end_ms: u32,
    pub speed: f64,
    pub src_start_sec: f64,
    pub src_end_sec: f64,
}

impl ResolvedSpeedRampSegment {
    pub fn out_duration_ms(&self) -> u32 {
        self.out_end_ms.saturating_sub(self.out_start_ms)
    }

    pub fn out_start_sec(&self) -> f64 {
        f64::from(self.out_start_ms) / 1_000.0
    }

    pub fn out_end_sec(&self) -> f64 {
        f64::from(self.out_end_ms) / 1_000.0
    }

    pub fn src_duration_sec(&self) -> f64 {
        (self.src_end_sec - self.src_start_sec).max(0.0)
    }
}

/// Optional keyframe input for generating smoothly stepped speed ramps.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct SpeedKeyframe {
    pub time_ms: u32,
    pub speed: f64,
}

/// Piecewise variable-speed ramp attached to a clip.
///
/// Segments are defined in clip-local **output timeline** time so the clip always fills
/// its exact `clip.duration_ms` while FFmpeg video export, Rust audio mixing, and preview
/// still rendering all share the same integrated output-to-source time mapping.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SpeedRampSpec {
    pub clip_id: String,
    pub segments: Vec<SpeedRampSegment>,
}

impl SpeedRampSpec {
    pub fn new(clip_id: impl Into<String>, mut segments: Vec<SpeedRampSegment>) -> Self {
        segments.sort_by_key(|seg| (seg.start_ms, seg.end_ms));
        Self {
            clip_id: clip_id.into(),
            segments,
        }
    }

    /// Discretizes a sequence of speed keyframes into contiguous `SpeedRampSegment`s.
    pub fn from_keyframes(
        clip_id: impl Into<String>,
        keyframes: &[SpeedKeyframe],
        steps_per_span: usize,
    ) -> Result<Self, TimelineError> {
        if keyframes.len() < 2 {
            return Err(TimelineError::InvalidSpec(
                "SpeedRampSpec::from_keyframes requires at least 2 keyframes".to_string(),
            ));
        }
        for kf in keyframes {
            if !kf.speed.is_finite()
                || !(MIN_SPEED_MULTIPLIER..=MAX_SPEED_MULTIPLIER).contains(&kf.speed)
            {
                return Err(TimelineError::InvalidSpec(format!(
                    "Speed keyframe speed ({}) must be finite and within [{MIN_SPEED_MULTIPLIER}, {MAX_SPEED_MULTIPLIER}]",
                    kf.speed
                )));
            }
        }
        let mut sorted = keyframes.to_vec();
        sorted.sort_by_key(|kf| kf.time_ms);

        let steps = steps_per_span.clamp(1, 16);
        let mut segments = Vec::new();
        for pair in sorted.windows(2) {
            let k0 = pair[0];
            let k1 = pair[1];
            if k1.time_ms <= k0.time_ms {
                return Err(TimelineError::InvalidSpec(
                    "Speed keyframes must have strictly increasing timestamps".to_string(),
                ));
            }
            let span = k1.time_ms - k0.time_ms;
            for step_idx in 0..steps {
                let s0 = k0.time_ms + ((u64::from(span) * step_idx as u64) / steps as u64) as u32;
                let s1 =
                    k0.time_ms + ((u64::from(span) * (step_idx + 1) as u64) / steps as u64) as u32;
                if s1 <= s0 {
                    continue;
                }
                let mid_u = (step_idx as f64 + 0.5) / steps as f64;
                let speed = (k0.speed + (k1.speed - k0.speed) * mid_u)
                    .clamp(MIN_SPEED_MULTIPLIER, MAX_SPEED_MULTIPLIER);
                segments.push(SpeedRampSegment::new(s0, s1, speed));
            }
        }
        let spec = Self::new(clip_id, segments);
        spec.validate()?;
        Ok(spec)
    }

    pub fn validate(&self) -> Result<(), TimelineError> {
        if self.clip_id.trim().is_empty() {
            return Err(TimelineError::InvalidSpec(
                "SpeedRampSpec clip_id must not be empty".to_string(),
            ));
        }
        if self.segments.is_empty() {
            return Err(TimelineError::InvalidSpec(
                "SpeedRampSpec must contain at least one segment".to_string(),
            ));
        }
        let mut sorted = self.segments.clone();
        sorted.sort_by_key(|s| (s.start_ms, s.end_ms));
        let mut prev_end = 0u32;
        for (idx, seg) in sorted.iter().enumerate() {
            seg.validate()?;
            if idx > 0 && seg.start_ms < prev_end {
                return Err(TimelineError::InvalidSpec(format!(
                    "SpeedRampSpec segments overlap around {}ms",
                    seg.start_ms
                )));
            }
            prev_end = seg.end_ms;
        }
        Ok(())
    }

    /// Returns gap-free ordered segments in clip-local output timeline time starting from `0ms`
    /// through the final segment end, inserting `1.0x` normal-speed segments across any
    /// uncovered leading or middle gaps.
    pub fn resolved_segments(&self) -> Vec<SpeedRampSegment> {
        let mut sorted = self.segments.clone();
        sorted.sort_by_key(|s| (s.start_ms, s.end_ms));
        let mut out = Vec::with_capacity(sorted.len());
        let mut cursor = 0u32;
        for seg in sorted {
            let clamped_start = seg.start_ms.max(cursor);
            if seg.end_ms <= clamped_start {
                continue;
            }
            if clamped_start > cursor {
                out.push(SpeedRampSegment::new(cursor, clamped_start, 1.0));
            }
            cursor = seg.end_ms;
            out.push(SpeedRampSegment::new(
                clamped_start,
                seg.end_ms,
                sanitize_speed_multiplier(seg.speed),
            ));
        }
        out
    }

    /// Normalizes this ramp into strictly contiguous output-timeline segments covering
    /// `[0, output_duration_ms]` with zero gaps, integrating cumulative source consumption
    /// `src_dur = out_dur * speed` for every segment.
    pub fn resolved_segments_for_output(
        &self,
        output_duration_ms: u32,
    ) -> Vec<ResolvedSpeedRampSegment> {
        if output_duration_ms == 0 {
            return Vec::new();
        }
        let mut sorted = self.segments.clone();
        sorted.sort_by_key(|s| (s.start_ms, s.end_ms));

        let mut out = Vec::with_capacity(sorted.len() + 2);
        let mut out_cursor = 0u32;
        let mut src_cursor_sec = 0.0_f64;

        let mut push_segment = |start_ms: u32, end_ms: u32, raw_speed: f64| {
            if end_ms <= start_ms {
                return;
            }
            let speed = sanitize_speed_multiplier(raw_speed);
            let out_dur_sec = f64::from(end_ms - start_ms) / 1_000.0;
            let src_start_sec = src_cursor_sec;
            let src_end_sec = src_cursor_sec + out_dur_sec * speed;
            src_cursor_sec = src_end_sec;
            out.push(ResolvedSpeedRampSegment {
                out_start_ms: start_ms,
                out_end_ms: end_ms,
                speed,
                src_start_sec,
                src_end_sec,
            });
        };

        for seg in sorted {
            if seg.start_ms >= output_duration_ms {
                break;
            }
            let clamped_start = seg.start_ms.max(out_cursor);
            let clamped_end = seg.end_ms.min(output_duration_ms);
            if clamped_end <= clamped_start {
                continue;
            }
            if clamped_start > out_cursor {
                push_segment(out_cursor, clamped_start, 1.0);
            }
            push_segment(clamped_start, clamped_end, seg.speed);
            out_cursor = clamped_end;
        }

        if out_cursor < output_duration_ms {
            push_segment(out_cursor, output_duration_ms, 1.0);
        }

        out
    }

    pub fn total_output_duration_ms(&self) -> u32 {
        self.segments
            .iter()
            .map(|seg| seg.end_ms)
            .max()
            .unwrap_or(0)
    }

    pub fn total_source_duration_ms(&self) -> u32 {
        let total_out = self.total_output_duration_ms();
        self.total_source_duration_for_output_ms(total_out)
    }

    pub fn total_source_duration_for_output_ms(&self, output_duration_ms: u32) -> u32 {
        self.resolved_segments_for_output(output_duration_ms)
            .last()
            .map_or(0, |seg| {
                (seg.src_end_sec * 1_000.0)
                    .round()
                    .clamp(0.0, f64::from(u32::MAX)) as u32
            })
    }

    pub fn speed_at_output_ms(&self, output_ms: u32) -> f64 {
        for seg in self.resolved_segments() {
            if output_ms >= seg.start_ms && output_ms < seg.end_ms {
                return seg.speed;
            }
        }
        1.0
    }

    pub fn speed_at_source_ms(&self, source_ms: u32) -> f64 {
        let src_sec = f64::from(source_ms) / 1_000.0;
        let segments = self.resolved_segments_for_output(self.total_output_duration_ms());
        for seg in &segments {
            if src_sec >= seg.src_start_sec && src_sec < seg.src_end_sec {
                return seg.speed;
            }
        }
        segments.last().map_or(1.0, |seg| seg.speed)
    }

    /// Maps an output playback timestamp (ms relative to clip start) into the
    /// corresponding source media offset (ms relative to `source_in_ms`).
    pub fn map_output_to_source_ms(&self, output_ms: u32) -> u32 {
        let span_ms = self.total_output_duration_ms().max(output_ms);
        let segments = self.resolved_segments_for_output(span_ms);
        let src_sec = map_output_sec_with_segments(&segments, f64::from(output_ms) / 1_000.0);
        (src_sec * 1_000.0).round().clamp(0.0, f64::from(u32::MAX)) as u32
    }
}

/// Single shared source of truth for resolving a clip's output-timeline speed segments
/// (with or without a `SpeedRampSpec`), strictly partitioning `[0, clip_duration_ms]`.
pub fn speed_ramp_segments_for_output(
    clip_duration_ms: u32,
    constant_speed: f64,
    speed_ramp: Option<&SpeedRampSpec>,
) -> Vec<ResolvedSpeedRampSegment> {
    if clip_duration_ms == 0 {
        return Vec::new();
    }
    if let Some(ramp) = speed_ramp {
        return ramp.resolved_segments_for_output(clip_duration_ms);
    }
    let speed = sanitize_speed_multiplier(constant_speed);
    let src_end_sec = (f64::from(clip_duration_ms) / 1_000.0) * speed;
    vec![ResolvedSpeedRampSegment {
        out_start_ms: 0,
        out_end_ms: clip_duration_ms,
        speed,
        src_start_sec: 0.0,
        src_end_sec,
    }]
}

/// Computes the source-media span (ms) consumed by a clip over `[0, clip_duration_ms]`.
pub fn required_source_duration_ms(
    clip_duration_ms: u32,
    constant_speed: f64,
    speed_ramp: Option<&SpeedRampSpec>,
) -> u32 {
    let segments = speed_ramp_segments_for_output(clip_duration_ms, constant_speed, speed_ramp);
    let src_ms = segments
        .last()
        .map_or(0.0, |seg| seg.src_end_sec * 1_000.0)
        .round()
        .max(100.0);
    src_ms as u32
}

/// Single shared source of truth mapping a clip-local output timeline timestamp
/// `local_output_ms` into an absolute source-media timestamp (ms, including `clip.source_in_ms`).
pub fn map_clip_output_to_source_ms(
    clip: &TimelineClip,
    speed_ramp: Option<&SpeedRampSpec>,
    local_output_ms: u32,
) -> u64 {
    let sec = map_clip_output_to_source_sec(clip, speed_ramp, f64::from(local_output_ms) / 1_000.0);
    (sec * 1_000.0).round().max(0.0) as u64
}

/// High-precision version of [`map_clip_output_to_source_ms`] operating in seconds so
/// rational frame-grid timestamps (e.g. `1/30 s`, `1/24 s`, `1/60 s`) retain exact
/// sub-millisecond alignment with export's `fps={fps}:start_time=0:round=up` filter.
pub fn map_clip_output_to_source_sec(
    clip: &TimelineClip,
    speed_ramp: Option<&SpeedRampSpec>,
    local_output_sec: f64,
) -> f64 {
    let clamped_local_sec = if local_output_sec.is_finite() {
        normalize_zero(local_output_sec.clamp(0.0, f64::from(u32::MAX) / 1_000.0))
    } else {
        0.0
    };
    let span_ms = clip
        .duration_ms
        .max((clamped_local_sec * 1_000.0).ceil() as u32);
    let segments = speed_ramp_segments_for_output(span_ms, clip.effective_speed(), speed_ramp);
    let offset_sec = map_output_sec_with_segments(&segments, clamped_local_sec);
    (f64::from(clip.source_in_ms) / 1_000.0) + offset_sec
}

fn map_output_sec_with_segments(
    segments: &[ResolvedSpeedRampSegment],
    local_output_sec: f64,
) -> f64 {
    if segments.is_empty() {
        return local_output_sec;
    }
    for seg in segments {
        let seg_end_sec = f64::from(seg.out_end_ms) / 1_000.0;
        if local_output_sec <= seg_end_sec + 1e-9 {
            let local_in_seg_sec = (local_output_sec - seg.out_start_sec()).max(0.0);
            return seg.src_start_sec + local_in_seg_sec * seg.speed;
        }
    }
    let last = segments.last().expect("checked non-empty");
    let extra_sec = (local_output_sec - f64::from(last.out_end_ms) / 1_000.0).max(0.0);
    last.src_end_sec + extra_sec
}

pub(crate) fn validate_hex_color(field_name: &str, raw: &str) -> Result<(), TimelineError> {
    let trimmed = raw.trim();
    let hex = trimmed.strip_prefix('#').unwrap_or(trimmed);
    if hex.len() != 6 || !hex.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(TimelineError::InvalidSpec(format!(
            "{field_name} must be a 6-digit hex color (e.g. #ffffff), got '{raw}'"
        )));
    }
    Ok(())
}
