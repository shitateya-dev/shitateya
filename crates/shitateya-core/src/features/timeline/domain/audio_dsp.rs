use std::f64::consts::{FRAC_1_SQRT_2, FRAC_PI_2, PI};

use serde::{Deserialize, Serialize};

use super::TimelineError;

pub const MIN_VOLUME_KEYFRAME_DB: f64 = -96.0;
pub const MAX_VOLUME_KEYFRAME_DB: f64 = 24.0;
pub const MIN_EQ_LOW_CUT_HZ: f64 = 20.0;
pub const MAX_EQ_LOW_CUT_HZ: f64 = 500.0;
pub const MIN_EQ_BAND_GAIN_DB: f64 = -24.0;
pub const MAX_EQ_BAND_GAIN_DB: f64 = 24.0;
pub const MIN_COMPRESSOR_THRESHOLD_DB: f64 = -60.0;
pub const MAX_COMPRESSOR_THRESHOLD_DB: f64 = 0.0;
pub const MIN_COMPRESSOR_RATIO: f64 = 1.0;
pub const MAX_COMPRESSOR_RATIO: f64 = 20.0;
pub const MIN_COMPRESSOR_ATTACK_MS: f64 = 0.1;
pub const MAX_COMPRESSOR_ATTACK_MS: f64 = 500.0;
pub const MIN_COMPRESSOR_RELEASE_MS: f64 = 5.0;
pub const MAX_COMPRESSOR_RELEASE_MS: f64 = 5_000.0;
pub const MIN_COMPRESSOR_MAKEUP_DB: f64 = 0.0;
pub const MAX_COMPRESSOR_MAKEUP_DB: f64 = 24.0;
pub const MIN_NOISE_REDUCTION_FLOOR_DB: f64 = -80.0;
pub const MAX_NOISE_REDUCTION_FLOOR_DB: f64 = -10.0;

pub const AUDIO_REVERB_PRESETS: &[&str] = &["room", "hall", "plate", "ambient"];
pub const MIN_REVERB_WET_MIX: f64 = 0.0;
pub const MAX_REVERB_WET_MIX: f64 = 1.0;
pub const MIN_REVERB_DECAY_SEC: f64 = 0.1;
pub const MAX_REVERB_DECAY_SEC: f64 = 6.0;
pub const MIN_REVERB_DAMPING: f64 = 0.0;
pub const MAX_REVERB_DAMPING: f64 = 1.0;
pub const MIN_REVERB_PRE_DELAY_MS: f64 = 0.0;
pub const MAX_REVERB_PRE_DELAY_MS: f64 = 120.0;

pub const MIN_ECHO_DELAY_MS: f64 = 40.0;
pub const MAX_ECHO_DELAY_MS: f64 = 1_500.0;
pub const MIN_ECHO_FEEDBACK: f64 = 0.0;
pub const MAX_ECHO_FEEDBACK: f64 = 0.85;
pub const MIN_ECHO_WET_MIX: f64 = 0.0;
pub const MAX_ECHO_WET_MIX: f64 = 1.0;

pub const AUDIO_PAN_EASINGS: &[&str] = &["linear", "smooth", "ease_in", "ease_out", "ease_in_out"];
pub const MIN_PAN_KEYFRAME_VALUE: f64 = -1.0;
pub const MAX_PAN_KEYFRAME_VALUE: f64 = 1.0;

pub const MIN_PITCH_SEMITONES: f64 = -12.0;
pub const MAX_PITCH_SEMITONES: f64 = 12.0;

pub const EQ_LOW_SHELF_HZ: f64 = 120.0;
pub const EQ_MID_PEAK_HZ: f64 = 1_200.0;
pub const EQ_MID_PEAK_Q: f64 = 1.0;
pub const EQ_HIGH_SHELF_HZ: f64 = 6_500.0;
pub const EQ_SHELF_SLOPE: f64 = 1.0;

/// Brickwall peak limiter ceiling (`-0.5 dBFS`, linear `~0.94406`) applied when clip
/// dynamics compression is enabled to guarantee strictly zero digital clipping (`<= 1.0`).
pub const BRICKWALL_LIMITER_CEILING_DB: f64 = -0.5;
const BRICKWALL_LIMITER_RELEASE_MS: f64 = 50.0;

/// Interpolation curve between consecutive per-clip volume automation keyframes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AudioVolumeInterpolation {
    #[default]
    Linear,
    Smooth,
}

impl AudioVolumeInterpolation {
    pub fn parse_key(key: &str) -> Result<Self, TimelineError> {
        match key {
            "linear" => Ok(Self::Linear),
            "smooth" => Ok(Self::Smooth),
            other => Err(TimelineError::InvalidSpec(format!(
                "Invalid audio volume interpolation '{other}' (expected 'linear' or 'smooth')"
            ))),
        }
    }
}

/// Time-varying per-clip volume automation keyframe (`time_ms` is clip-local).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AudioVolumeKeyframe {
    pub time_ms: u32,
    pub gain_db: f64,
    #[serde(default)]
    pub interpolation: AudioVolumeInterpolation,
}

impl AudioVolumeKeyframe {
    pub fn linear(time_ms: u32, gain_db: f64) -> Self {
        Self {
            time_ms,
            gain_db,
            interpolation: AudioVolumeInterpolation::Linear,
        }
    }

    pub fn smooth(time_ms: u32, gain_db: f64) -> Self {
        Self {
            time_ms,
            gain_db,
            interpolation: AudioVolumeInterpolation::Smooth,
        }
    }

    pub fn validate(&self) -> Result<(), TimelineError> {
        validate_finite_range(
            "volume_keyframes[].gain_db",
            self.gain_db,
            MIN_VOLUME_KEYFRAME_DB,
            MAX_VOLUME_KEYFRAME_DB,
        )
    }
}

/// 3-band parametric/shelf EQ (Low-shelf 120 Hz, Peaking mid 1.2 kHz, High-shelf 6.5 kHz)
/// plus optional 2nd-order Butterworth high-pass rumble filter (`low_cut_hz`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct AudioEqSpec {
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub low_cut_hz: Option<f64>,
    pub low_gain_db: f64,
    pub mid_gain_db: f64,
    pub high_gain_db: f64,
}

impl Default for AudioEqSpec {
    fn default() -> Self {
        Self {
            enabled: false,
            low_cut_hz: None,
            low_gain_db: 0.0,
            mid_gain_db: 0.0,
            high_gain_db: 0.0,
        }
    }
}

impl AudioEqSpec {
    pub fn is_active(&self) -> bool {
        self.enabled
            && (self.low_cut_hz.is_some_and(f64::is_finite)
                || (self.low_gain_db.is_finite() && self.low_gain_db.abs() > 1e-4)
                || (self.mid_gain_db.is_finite() && self.mid_gain_db.abs() > 1e-4)
                || (self.high_gain_db.is_finite() && self.high_gain_db.abs() > 1e-4))
    }

    pub fn is_default(&self) -> bool {
        !self.enabled
            && self.low_cut_hz.is_none()
            && self.low_gain_db.abs() <= 1e-9
            && self.mid_gain_db.abs() <= 1e-9
            && self.high_gain_db.abs() <= 1e-9
    }

    pub fn validate(&self) -> Result<(), TimelineError> {
        if let Some(hz) = self.low_cut_hz {
            validate_finite_range("eq.low_cut_hz", hz, MIN_EQ_LOW_CUT_HZ, MAX_EQ_LOW_CUT_HZ)?;
        }
        validate_finite_range(
            "eq.low_gain_db",
            self.low_gain_db,
            MIN_EQ_BAND_GAIN_DB,
            MAX_EQ_BAND_GAIN_DB,
        )?;
        validate_finite_range(
            "eq.mid_gain_db",
            self.mid_gain_db,
            MIN_EQ_BAND_GAIN_DB,
            MAX_EQ_BAND_GAIN_DB,
        )?;
        validate_finite_range(
            "eq.high_gain_db",
            self.high_gain_db,
            MIN_EQ_BAND_GAIN_DB,
            MAX_EQ_BAND_GAIN_DB,
        )?;
        Ok(())
    }
}

/// Downward dynamic range compressor with integrated `-0.5 dBFS` brickwall peak limiter.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct AudioCompressorSpec {
    pub enabled: bool,
    pub threshold_db: f64,
    pub ratio: f64,
    pub attack_ms: f64,
    pub release_ms: f64,
    pub makeup_gain_db: f64,
}

impl Default for AudioCompressorSpec {
    fn default() -> Self {
        Self {
            enabled: false,
            threshold_db: -18.0,
            ratio: 4.0,
            attack_ms: 10.0,
            release_ms: 120.0,
            makeup_gain_db: 0.0,
        }
    }
}

impl AudioCompressorSpec {
    pub fn is_default(&self) -> bool {
        let def = Self::default();
        !self.enabled
            && (self.threshold_db - def.threshold_db).abs() <= 1e-9
            && (self.ratio - def.ratio).abs() <= 1e-9
            && (self.attack_ms - def.attack_ms).abs() <= 1e-9
            && (self.release_ms - def.release_ms).abs() <= 1e-9
            && (self.makeup_gain_db - def.makeup_gain_db).abs() <= 1e-9
    }

    pub fn validate(&self) -> Result<(), TimelineError> {
        validate_finite_range(
            "compressor.threshold_db",
            self.threshold_db,
            MIN_COMPRESSOR_THRESHOLD_DB,
            MAX_COMPRESSOR_THRESHOLD_DB,
        )?;
        validate_finite_range(
            "compressor.ratio",
            self.ratio,
            MIN_COMPRESSOR_RATIO,
            MAX_COMPRESSOR_RATIO,
        )?;
        validate_finite_range(
            "compressor.attack_ms",
            self.attack_ms,
            MIN_COMPRESSOR_ATTACK_MS,
            MAX_COMPRESSOR_ATTACK_MS,
        )?;
        validate_finite_range(
            "compressor.release_ms",
            self.release_ms,
            MIN_COMPRESSOR_RELEASE_MS,
            MAX_COMPRESSOR_RELEASE_MS,
        )?;
        validate_finite_range(
            "compressor.makeup_gain_db",
            self.makeup_gain_db,
            MIN_COMPRESSOR_MAKEUP_DB,
            MAX_COMPRESSOR_MAKEUP_DB,
        )?;
        Ok(())
    }
}

/// Adaptive noise-floor downward expander / smooth noise gate with hysteresis.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct AudioNoiseReductionSpec {
    pub enabled: bool,
    pub strength: f64,
    pub floor_db: f64,
}

impl Default for AudioNoiseReductionSpec {
    fn default() -> Self {
        Self {
            enabled: false,
            strength: 0.5,
            floor_db: -40.0,
        }
    }
}

impl AudioNoiseReductionSpec {
    pub fn is_active(&self) -> bool {
        self.enabled && self.strength.is_finite() && self.strength > 1e-4
    }

    pub fn is_default(&self) -> bool {
        let def = Self::default();
        !self.enabled
            && (self.strength - def.strength).abs() <= 1e-9
            && (self.floor_db - def.floor_db).abs() <= 1e-9
    }

    pub fn validate(&self) -> Result<(), TimelineError> {
        validate_finite_range("noise_reduction.strength", self.strength, 0.0, 1.0)?;
        validate_finite_range(
            "noise_reduction.floor_db",
            self.floor_db,
            MIN_NOISE_REDUCTION_FLOOR_DB,
            MAX_NOISE_REDUCTION_FLOOR_DB,
        )?;
        Ok(())
    }
}

/// Pure-Rust stereo algorithmic Schroeder/Freeverb reverb specification.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct AudioReverbSpec {
    pub enabled: bool,
    pub preset: String,
    pub wet_mix: f32,
    pub decay_sec: f32,
    pub damping: f32,
    pub pre_delay_ms: f32,
}

impl Default for AudioReverbSpec {
    fn default() -> Self {
        Self {
            enabled: false,
            preset: "room".to_string(),
            wet_mix: 0.25,
            decay_sec: 1.2,
            damping: 0.45,
            pre_delay_ms: 12.0,
        }
    }
}

impl AudioReverbSpec {
    pub fn is_active(&self) -> bool {
        self.enabled && self.wet_mix.is_finite() && self.wet_mix > 1e-4
    }

    pub fn is_default(&self) -> bool {
        let def = Self::default();
        !self.enabled
            && self.preset == def.preset
            && (self.wet_mix - def.wet_mix).abs() <= 1e-6
            && (self.decay_sec - def.decay_sec).abs() <= 1e-6
            && (self.damping - def.damping).abs() <= 1e-6
            && (self.pre_delay_ms - def.pre_delay_ms).abs() <= 1e-6
    }

    pub fn validate(&self) -> Result<(), TimelineError> {
        if !AUDIO_REVERB_PRESETS.contains(&self.preset.as_str()) {
            return Err(TimelineError::InvalidSpec(format!(
                "Invalid reverb.preset '{}' (expected one of: {})",
                self.preset,
                AUDIO_REVERB_PRESETS.join(", ")
            )));
        }
        validate_finite_range(
            "reverb.wet_mix",
            f64::from(self.wet_mix),
            MIN_REVERB_WET_MIX,
            MAX_REVERB_WET_MIX,
        )?;
        validate_finite_range(
            "reverb.decay_sec",
            f64::from(self.decay_sec),
            MIN_REVERB_DECAY_SEC,
            MAX_REVERB_DECAY_SEC,
        )?;
        validate_finite_range(
            "reverb.damping",
            f64::from(self.damping),
            MIN_REVERB_DAMPING,
            MAX_REVERB_DAMPING,
        )?;
        validate_finite_range(
            "reverb.pre_delay_ms",
            f64::from(self.pre_delay_ms),
            MIN_REVERB_PRE_DELAY_MS,
            MAX_REVERB_PRE_DELAY_MS,
        )?;
        Ok(())
    }
}

/// Pure-Rust stereo feedback delay / ping-pong echo specification.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct AudioEchoSpec {
    pub enabled: bool,
    pub delay_ms: f32,
    pub feedback: f32,
    pub wet_mix: f32,
    pub ping_pong: bool,
}

impl Default for AudioEchoSpec {
    fn default() -> Self {
        Self {
            enabled: false,
            delay_ms: 250.0,
            feedback: 0.35,
            wet_mix: 0.30,
            ping_pong: false,
        }
    }
}

impl AudioEchoSpec {
    pub fn is_active(&self) -> bool {
        self.enabled && self.wet_mix.is_finite() && self.wet_mix > 1e-4
    }

    pub fn is_default(&self) -> bool {
        let def = Self::default();
        !self.enabled
            && (self.delay_ms - def.delay_ms).abs() <= 1e-5
            && (self.feedback - def.feedback).abs() <= 1e-6
            && (self.wet_mix - def.wet_mix).abs() <= 1e-6
            && self.ping_pong == def.ping_pong
    }

    pub fn validate(&self) -> Result<(), TimelineError> {
        validate_finite_range(
            "echo.delay_ms",
            f64::from(self.delay_ms),
            MIN_ECHO_DELAY_MS,
            MAX_ECHO_DELAY_MS,
        )?;
        if !self.feedback.is_finite()
            || !(MIN_ECHO_FEEDBACK as f32..=MAX_ECHO_FEEDBACK as f32).contains(&self.feedback)
        {
            return Err(TimelineError::InvalidSpec(format!(
                "echo.feedback must be finite and within [{MIN_ECHO_FEEDBACK}, {MAX_ECHO_FEEDBACK}]"
            )));
        }
        validate_finite_range(
            "echo.wet_mix",
            f64::from(self.wet_mix),
            MIN_ECHO_WET_MIX,
            MAX_ECHO_WET_MIX,
        )?;
        Ok(())
    }
}

fn default_pan_easing() -> String {
    "linear".to_string()
}

/// Time-varying per-clip stereo pan automation keyframe (`offset_ms` is clip-local).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AudioPanKeyframe {
    pub offset_ms: u64,
    pub pan: f32,
    #[serde(default = "default_pan_easing")]
    pub easing: String,
}

impl AudioPanKeyframe {
    pub fn linear(offset_ms: u64, pan: f32) -> Self {
        Self {
            offset_ms,
            pan,
            easing: "linear".to_string(),
        }
    }

    pub fn smooth(offset_ms: u64, pan: f32) -> Self {
        Self {
            offset_ms,
            pan,
            easing: "smooth".to_string(),
        }
    }

    pub fn validate(&self) -> Result<(), TimelineError> {
        validate_finite_range(
            "pan_keyframes[].pan",
            f64::from(self.pan),
            MIN_PAN_KEYFRAME_VALUE,
            MAX_PAN_KEYFRAME_VALUE,
        )?;
        if !AUDIO_PAN_EASINGS.contains(&self.easing.as_str()) {
            return Err(TimelineError::InvalidSpec(format!(
                "Invalid pan_keyframes[].easing '{}' (expected one of: {})",
                self.easing,
                AUDIO_PAN_EASINGS.join(", ")
            )));
        }
        Ok(())
    }
}

/// Complete per-clip non-destructive audio DSP & automation specification persisted in `.sht`
/// and executed identically in preview audio mix and FFmpeg video export.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ClipAudioDspSpec {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub volume_keyframes: Vec<AudioVolumeKeyframe>,
    #[serde(default)]
    pub eq: AudioEqSpec,
    #[serde(default)]
    pub compressor: AudioCompressorSpec,
    #[serde(default)]
    pub noise_reduction: AudioNoiseReductionSpec,
    #[serde(default)]
    pub reverb: AudioReverbSpec,
    #[serde(default)]
    pub echo: AudioEchoSpec,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pan_keyframes: Vec<AudioPanKeyframe>,
    #[serde(default)]
    pub pitch_semitones: f32,
    #[serde(default)]
    pub crossfade_in_ms: u32,
    #[serde(default)]
    pub crossfade_out_ms: u32,
}

impl ClipAudioDspSpec {
    pub fn is_default(&self) -> bool {
        self.volume_keyframes.is_empty()
            && self.eq.is_default()
            && self.compressor.is_default()
            && self.noise_reduction.is_default()
            && self.reverb.is_default()
            && self.echo.is_default()
            && self.pan_keyframes.is_empty()
            && self.pitch_semitones.abs() <= 1e-6
            && self.crossfade_in_ms == 0
            && self.crossfade_out_ms == 0
    }

    pub fn has_stateful_dsp(&self) -> bool {
        self.noise_reduction.is_active()
            || self.eq.is_active()
            || self.compressor.enabled
            || self.echo.is_active()
            || self.reverb.is_active()
    }

    pub fn has_pitch_shift(&self) -> bool {
        self.pitch_semitones.is_finite() && self.pitch_semitones.abs() > 1e-3
    }

    /// Bounded natural ring-out tail extension (ms) past a trimmed clip's end when
    /// reverb and/or echo is active. Returns `0` when neither spatial effect is active
    /// so normal clips incur zero extra work.
    pub fn spatial_tail_extension_ms(&self) -> u32 {
        const MAX_TAIL_MS: u32 = 6_000;
        let reverb_tail_ms = if self.reverb.is_active() {
            let decay_sec = sanitize_finite(f64::from(self.reverb.decay_sec), 1.2)
                .clamp(MIN_REVERB_DECAY_SEC, MAX_REVERB_DECAY_SEC);
            let pre_delay_ms = sanitize_finite(f64::from(self.reverb.pre_delay_ms), 12.0)
                .clamp(MIN_REVERB_PRE_DELAY_MS, MAX_REVERB_PRE_DELAY_MS);
            (decay_sec * 1_500.0 + pre_delay_ms)
                .ceil()
                .clamp(0.0, f64::from(MAX_TAIL_MS)) as u32
        } else {
            0
        };
        let echo_tail_ms = if self.echo.is_active() {
            let delay_ms = sanitize_finite(f64::from(self.echo.delay_ms), 250.0)
                .clamp(MIN_ECHO_DELAY_MS, MAX_ECHO_DELAY_MS);
            let feedback = sanitize_finite(f64::from(self.echo.feedback), 0.0)
                .clamp(MIN_ECHO_FEEDBACK, MAX_ECHO_FEEDBACK);
            (delay_ms * (1.0 + feedback * 8.0))
                .ceil()
                .clamp(0.0, f64::from(MAX_TAIL_MS)) as u32
        } else {
            0
        };
        reverb_tail_ms.saturating_add(echo_tail_ms).min(MAX_TAIL_MS)
    }

    /// Normalizes keyframe ordering and validates every DSP parameter and duration bound.
    pub fn normalize_and_validate(&mut self, clip_duration_ms: u32) -> Result<(), TimelineError> {
        self.volume_keyframes.sort_by_key(|kf| kf.time_ms);
        self.pan_keyframes.sort_by_key(|kf| kf.offset_ms);
        self.validate(clip_duration_ms)
    }

    pub fn validate(&self, clip_duration_ms: u32) -> Result<(), TimelineError> {
        let mut prev_time: Option<u32> = None;
        for kf in &self.volume_keyframes {
            kf.validate()?;
            if let Some(prev) = prev_time {
                if kf.time_ms == prev {
                    return Err(TimelineError::InvalidSpec(format!(
                        "Duplicate volume_keyframes timestamp at {} ms",
                        kf.time_ms
                    )));
                }
                if kf.time_ms < prev {
                    return Err(TimelineError::InvalidSpec(format!(
                        "volume_keyframes must be sorted by time_ms ({} < {prev})",
                        kf.time_ms
                    )));
                }
            }
            prev_time = Some(kf.time_ms);
        }
        let mut prev_pan_offset: Option<u64> = None;
        for kf in &self.pan_keyframes {
            kf.validate()?;
            if let Some(prev) = prev_pan_offset {
                if kf.offset_ms == prev {
                    return Err(TimelineError::InvalidSpec(format!(
                        "Duplicate pan_keyframes timestamp at {} ms",
                        kf.offset_ms
                    )));
                }
                if kf.offset_ms < prev {
                    return Err(TimelineError::InvalidSpec(format!(
                        "pan_keyframes must be sorted by offset_ms ({} < {prev})",
                        kf.offset_ms
                    )));
                }
            }
            prev_pan_offset = Some(kf.offset_ms);
        }
        self.eq.validate()?;
        self.compressor.validate()?;
        self.noise_reduction.validate()?;
        self.reverb.validate()?;
        self.echo.validate()?;
        validate_finite_range(
            "pitch_semitones",
            f64::from(self.pitch_semitones),
            MIN_PITCH_SEMITONES,
            MAX_PITCH_SEMITONES,
        )?;
        if u64::from(self.crossfade_in_ms) + u64::from(self.crossfade_out_ms)
            > u64::from(clip_duration_ms)
        {
            return Err(TimelineError::InvalidSpec(format!(
                "Clip crossfade_in_ms ({}) + crossfade_out_ms ({}) must not exceed clip duration_ms ({clip_duration_ms})",
                self.crossfade_in_ms, self.crossfade_out_ms
            )));
        }
        Ok(())
    }

    /// Splits DSP settings when a clip is cut at `split_offset_ms` (`left_dur = split_offset_ms`,
    /// `right_dur = orig_dur - split_offset_ms`).
    pub fn split_at(&self, split_offset_ms: u32, right_duration_ms: u32) -> (Self, Self) {
        let mut sorted_vol = self.volume_keyframes.clone();
        sorted_vol.sort_by_key(|kf| kf.time_ms);
        let mut left_kfs: Vec<AudioVolumeKeyframe> = sorted_vol
            .iter()
            .filter(|kf| kf.time_ms <= split_offset_ms)
            .cloned()
            .collect();
        let mut right_kfs: Vec<AudioVolumeKeyframe> = sorted_vol
            .iter()
            .filter(|kf| kf.time_ms >= split_offset_ms)
            .map(|kf| AudioVolumeKeyframe {
                time_ms: kf.time_ms.saturating_sub(split_offset_ms),
                gain_db: kf.gain_db,
                interpolation: kf.interpolation,
            })
            .collect();
        if let (Some(first), Some(last)) = (sorted_vol.first(), sorted_vol.last()) {
            let has_exact = sorted_vol.iter().any(|kf| kf.time_ms == split_offset_ms);
            if !has_exact && first.time_ms < split_offset_ms && split_offset_ms < last.time_ms {
                let interp = sorted_vol
                    .windows(2)
                    .find(|pair| {
                        pair[0].time_ms < split_offset_ms && split_offset_ms < pair[1].time_ms
                    })
                    .map_or(AudioVolumeInterpolation::Linear, |pair| {
                        pair[0].interpolation
                    });
                let boundary_db =
                    evaluate_volume_keyframes_db(&sorted_vol, f64::from(split_offset_ms) / 1_000.0);
                left_kfs.push(AudioVolumeKeyframe {
                    time_ms: split_offset_ms,
                    gain_db: boundary_db,
                    interpolation: interp,
                });
                right_kfs.insert(
                    0,
                    AudioVolumeKeyframe {
                        time_ms: 0,
                        gain_db: boundary_db,
                        interpolation: interp,
                    },
                );
            }
        }

        let split_u64 = u64::from(split_offset_ms);
        let mut sorted_pan = self.pan_keyframes.clone();
        sorted_pan.sort_by_key(|kf| kf.offset_ms);
        let mut left_pan_kfs: Vec<AudioPanKeyframe> = sorted_pan
            .iter()
            .filter(|kf| kf.offset_ms <= split_u64)
            .cloned()
            .collect();
        let mut right_pan_kfs: Vec<AudioPanKeyframe> = sorted_pan
            .iter()
            .filter(|kf| kf.offset_ms >= split_u64)
            .map(|kf| AudioPanKeyframe {
                offset_ms: kf.offset_ms.saturating_sub(split_u64),
                pan: kf.pan,
                easing: kf.easing.clone(),
            })
            .collect();
        if let (Some(first), Some(last)) = (sorted_pan.first(), sorted_pan.last()) {
            let has_exact = sorted_pan.iter().any(|kf| kf.offset_ms == split_u64);
            if !has_exact && first.offset_ms < split_u64 && split_u64 < last.offset_ms {
                let easing = sorted_pan
                    .windows(2)
                    .find(|pair| pair[0].offset_ms < split_u64 && split_u64 < pair[1].offset_ms)
                    .map_or_else(default_pan_easing, |pair| pair[0].easing.clone());
                let boundary_pan =
                    evaluate_pan_keyframes(&sorted_pan, split_u64 as f64 / 1_000.0) as f32;
                left_pan_kfs.push(AudioPanKeyframe {
                    offset_ms: split_u64,
                    pan: boundary_pan,
                    easing: easing.clone(),
                });
                right_pan_kfs.insert(
                    0,
                    AudioPanKeyframe {
                        offset_ms: 0,
                        pan: boundary_pan,
                        easing,
                    },
                );
            }
        }

        let left = Self {
            volume_keyframes: left_kfs,
            eq: self.eq.clone(),
            compressor: self.compressor.clone(),
            noise_reduction: self.noise_reduction.clone(),
            reverb: self.reverb.clone(),
            echo: self.echo.clone(),
            pan_keyframes: left_pan_kfs,
            pitch_semitones: self.pitch_semitones,
            crossfade_in_ms: self.crossfade_in_ms.min(split_offset_ms),
            crossfade_out_ms: 0,
        };
        let right = Self {
            volume_keyframes: right_kfs,
            eq: self.eq.clone(),
            compressor: self.compressor.clone(),
            noise_reduction: self.noise_reduction.clone(),
            reverb: self.reverb.clone(),
            echo: self.echo.clone(),
            pan_keyframes: right_pan_kfs,
            pitch_semitones: self.pitch_semitones,
            crossfade_in_ms: 0,
            crossfade_out_ms: self.crossfade_out_ms.min(right_duration_ms),
        };
        (left, right)
    }
}

/// Evaluates clip-local volume automation envelope in dB at `local_time_sec`.
///
/// Tolerates unvalidated inputs: non-finite `local_time_sec` returns `0.0` for `NaN`
/// or clamps to the first/last valid keyframe for `±Infinity`; `NaN` keyframe gains
/// are excluded from interpolation; `±Infinity` and extreme finite gains are clamped
/// to `[MIN_VOLUME_KEYFRAME_DB, MAX_VOLUME_KEYFRAME_DB]`; unsorted keyframes are
/// ordered stably before interpolation.
pub fn evaluate_volume_keyframes_db(keyframes: &[AudioVolumeKeyframe], local_time_sec: f64) -> f64 {
    if keyframes.is_empty() || local_time_sec.is_nan() {
        return 0.0;
    }
    let fast_ok = keyframes.iter().all(|kf| {
        kf.gain_db.is_finite()
            && (MIN_VOLUME_KEYFRAME_DB..=MAX_VOLUME_KEYFRAME_DB).contains(&kf.gain_db)
    }) && keyframes.windows(2).all(|w| w[0].time_ms < w[1].time_ms);
    if fast_ok {
        return evaluate_sorted_volume_keyframes_db(keyframes, local_time_sec);
    }

    let mut cleaned: Vec<AudioVolumeKeyframe> = keyframes
        .iter()
        .filter(|kf| !kf.gain_db.is_nan())
        .map(|kf| AudioVolumeKeyframe {
            time_ms: kf.time_ms,
            gain_db: clamp_volume_db(kf.gain_db),
            interpolation: kf.interpolation,
        })
        .collect();
    if cleaned.is_empty() {
        return 0.0;
    }
    cleaned.sort_by_key(|kf| kf.time_ms);
    let mut deduped: Vec<AudioVolumeKeyframe> = Vec::with_capacity(cleaned.len());
    for kf in cleaned {
        if let Some(last) = deduped.last_mut() {
            if last.time_ms == kf.time_ms {
                *last = kf;
                continue;
            }
        }
        deduped.push(kf);
    }
    evaluate_sorted_volume_keyframes_db(&deduped, local_time_sec)
}

fn clamp_volume_db(db: f64) -> f64 {
    let clamped = if db.is_nan() {
        0.0
    } else if db.is_infinite() {
        if db.is_sign_positive() {
            MAX_VOLUME_KEYFRAME_DB
        } else {
            MIN_VOLUME_KEYFRAME_DB
        }
    } else {
        db.clamp(MIN_VOLUME_KEYFRAME_DB, MAX_VOLUME_KEYFRAME_DB)
    };
    canonical_zero(clamped)
}

fn evaluate_sorted_volume_keyframes_db(
    keyframes: &[AudioVolumeKeyframe],
    local_time_sec: f64,
) -> f64 {
    let first = &keyframes[0];
    let first_t = f64::from(first.time_ms) / 1_000.0;
    if keyframes.len() == 1 || local_time_sec <= first_t {
        return canonical_zero(first.gain_db);
    }
    let last = &keyframes[keyframes.len() - 1];
    let last_t = f64::from(last.time_ms) / 1_000.0;
    if local_time_sec >= last_t {
        return canonical_zero(last.gain_db);
    }

    for pair in keyframes.windows(2) {
        let a = &pair[0];
        let b = &pair[1];
        let t0 = f64::from(a.time_ms) / 1_000.0;
        let t1 = f64::from(b.time_ms) / 1_000.0;
        if local_time_sec >= t0 && local_time_sec <= t1 {
            let span = t1 - t0;
            if span <= 1e-9 {
                return canonical_zero(b.gain_db);
            }
            let raw_u = ((local_time_sec - t0) / span).clamp(0.0, 1.0);
            let u = match a.interpolation {
                AudioVolumeInterpolation::Linear => raw_u,
                AudioVolumeInterpolation::Smooth => raw_u * raw_u * (3.0 - 2.0 * raw_u),
            };
            let db = a.gain_db + (b.gain_db - a.gain_db) * u;
            return clamp_volume_db(db);
        }
    }
    canonical_zero(last.gain_db)
}

/// Evaluates clip-local volume automation envelope as a linear gain multiplier.
#[inline]
pub fn evaluate_volume_keyframes_gain(
    keyframes: &[AudioVolumeKeyframe],
    local_time_sec: f64,
) -> f64 {
    if keyframes.is_empty() || local_time_sec.is_nan() {
        return 1.0;
    }
    let db = clamp_volume_db(evaluate_volume_keyframes_db(keyframes, local_time_sec));
    if db <= MIN_VOLUME_KEYFRAME_DB + 0.1 {
        0.0
    } else {
        let gain = 10_f64.powf(db / 20.0);
        if gain.is_finite() {
            gain
        } else {
            1.0
        }
    }
}

/// Equal-power sine fade-in curve (`u in [0, 1]` -> `sin(u * pi/2)`).
#[inline]
pub fn equal_power_fade_in(u: f64) -> f64 {
    if !u.is_finite() {
        return if u.is_sign_positive() && u.is_infinite() {
            1.0
        } else {
            0.0
        };
    }
    canonical_zero((u.clamp(0.0, 1.0) * FRAC_PI_2).sin())
}

/// Equal-power cosine fade-out curve (`u in [0, 1]` -> `cos(u * pi/2)`).
#[inline]
pub fn equal_power_fade_out(u: f64) -> f64 {
    if !u.is_finite() {
        return if u.is_sign_negative() && u.is_infinite() {
            1.0
        } else {
            0.0
        };
    }
    canonical_zero((u.clamp(0.0, 1.0) * FRAC_PI_2).cos())
}

/// Evaluates clip-local stereo pan automation (`-1.0` full Left ..= `+1.0` full Right) at `local_time_sec`.
///
/// Tolerates unvalidated inputs: non-finite `local_time_sec` returns `0.0` for `NaN`
/// or clamps to the first/last valid keyframe for `±Infinity`; `NaN` pan entries are
/// excluded; `±Infinity` entries clamp to `[-1.0, +1.0]`; unsorted keyframes are
/// ordered stably before interpolation.
pub fn evaluate_pan_keyframes(keyframes: &[AudioPanKeyframe], local_time_sec: f64) -> f64 {
    if keyframes.is_empty() || local_time_sec.is_nan() {
        return 0.0;
    }
    let fast_ok = keyframes.iter().all(|kf| kf.pan.is_finite())
        && keyframes
            .windows(2)
            .all(|w| w[0].offset_ms < w[1].offset_ms);
    if fast_ok {
        return evaluate_sorted_pan_keyframes(keyframes, local_time_sec);
    }

    let mut cleaned: Vec<AudioPanKeyframe> = keyframes
        .iter()
        .filter(|kf| !kf.pan.is_nan())
        .map(|kf| AudioPanKeyframe {
            offset_ms: kf.offset_ms,
            pan: clamp_pan_value(f64::from(kf.pan)) as f32,
            easing: kf.easing.clone(),
        })
        .collect();
    if cleaned.is_empty() {
        return 0.0;
    }
    cleaned.sort_by_key(|kf| kf.offset_ms);
    let mut deduped: Vec<AudioPanKeyframe> = Vec::with_capacity(cleaned.len());
    for kf in cleaned {
        if let Some(last) = deduped.last_mut() {
            if last.offset_ms == kf.offset_ms {
                *last = kf;
                continue;
            }
        }
        deduped.push(kf);
    }
    evaluate_sorted_pan_keyframes(&deduped, local_time_sec)
}

fn clamp_pan_value(pan: f64) -> f64 {
    let clamped = if pan.is_nan() {
        0.0
    } else if pan.is_infinite() {
        if pan.is_sign_positive() {
            MAX_PAN_KEYFRAME_VALUE
        } else {
            MIN_PAN_KEYFRAME_VALUE
        }
    } else {
        pan.clamp(MIN_PAN_KEYFRAME_VALUE, MAX_PAN_KEYFRAME_VALUE)
    };
    canonical_zero(clamped)
}

fn evaluate_sorted_pan_keyframes(keyframes: &[AudioPanKeyframe], local_time_sec: f64) -> f64 {
    let first = &keyframes[0];
    let first_t = first.offset_ms as f64 / 1_000.0;
    if keyframes.len() == 1 || local_time_sec <= first_t {
        return clamp_pan_value(f64::from(first.pan));
    }
    let last = &keyframes[keyframes.len() - 1];
    let last_t = last.offset_ms as f64 / 1_000.0;
    if local_time_sec >= last_t {
        return clamp_pan_value(f64::from(last.pan));
    }

    for pair in keyframes.windows(2) {
        let a = &pair[0];
        let b = &pair[1];
        let t0 = a.offset_ms as f64 / 1_000.0;
        let t1 = b.offset_ms as f64 / 1_000.0;
        if local_time_sec >= t0 && local_time_sec <= t1 {
            let span = t1 - t0;
            if span <= 1e-9 {
                return clamp_pan_value(f64::from(b.pan));
            }
            let raw_u = ((local_time_sec - t0) / span).clamp(0.0, 1.0);
            let u = match a.easing.as_str() {
                "smooth" | "ease_in_out" => raw_u * raw_u * (3.0 - 2.0 * raw_u),
                "ease_in" => raw_u * raw_u,
                "ease_out" => 1.0 - (1.0 - raw_u) * (1.0 - raw_u),
                _ => raw_u,
            };
            let p0 = clamp_pan_value(f64::from(a.pan));
            let p1 = clamp_pan_value(f64::from(b.pan));
            return clamp_pan_value(p0 + (p1 - p0) * u);
        }
    }
    clamp_pan_value(f64::from(last.pan))
}

/// Constant-power stereo pan law (`pan in [-1.0, +1.0]` -> `(cos(theta), sin(theta))`).
#[inline]
pub fn constant_power_pan_gains(pan: f64) -> (f64, f64) {
    let clamped = if pan.is_nan() {
        0.0
    } else if pan.is_infinite() {
        if pan.is_sign_positive() {
            MAX_PAN_KEYFRAME_VALUE
        } else {
            MIN_PAN_KEYFRAME_VALUE
        }
    } else {
        pan.clamp(MIN_PAN_KEYFRAME_VALUE, MAX_PAN_KEYFRAME_VALUE)
    };
    let theta = (clamped + 1.0) * 0.5 * FRAC_PI_2;
    (theta.cos(), theta.sin())
}

/// Stereo Direct Form II Transposed biquad IIR filter (Audio EQ Cookbook).
#[derive(Debug, Clone)]
struct StereoBiquad {
    b0: f64,
    b1: f64,
    b2: f64,
    a1: f64,
    a2: f64,
    z1_l: f64,
    z2_l: f64,
    z1_r: f64,
    z2_r: f64,
}

impl StereoBiquad {
    fn identity() -> Self {
        Self {
            b0: 1.0,
            b1: 0.0,
            b2: 0.0,
            a1: 0.0,
            a2: 0.0,
            z1_l: 0.0,
            z2_l: 0.0,
            z1_r: 0.0,
            z2_r: 0.0,
        }
    }

    fn from_normalized(b0: f64, b1: f64, b2: f64, a0: f64, a1: f64, a2: f64) -> Self {
        if !a0.is_finite() || a0.abs() < 1e-12 {
            return Self::identity();
        }
        let inv_a0 = 1.0 / a0;
        let coeffs = Self {
            b0: b0 * inv_a0,
            b1: b1 * inv_a0,
            b2: b2 * inv_a0,
            a1: a1 * inv_a0,
            a2: a2 * inv_a0,
            z1_l: 0.0,
            z2_l: 0.0,
            z1_r: 0.0,
            z2_r: 0.0,
        };
        if coeffs.b0.is_finite()
            && coeffs.b1.is_finite()
            && coeffs.b2.is_finite()
            && coeffs.a1.is_finite()
            && coeffs.a2.is_finite()
        {
            coeffs
        } else {
            Self::identity()
        }
    }

    fn high_pass(sample_rate: f64, freq_hz: f64, q: f64) -> Self {
        let sr = sanitize_sample_rate(sample_rate);
        if !freq_hz.is_finite() {
            return Self::identity();
        }
        let f0 = freq_hz.clamp(MIN_EQ_LOW_CUT_HZ, sr * 0.45);
        let safe_q = sanitize_finite(q, FRAC_1_SQRT_2).clamp(0.1, 30.0);
        let w0 = 2.0 * PI * f0 / sr;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let alpha = sin_w0 / (2.0 * safe_q);

        let b0 = (1.0 + cos_w0) * 0.5;
        let b1 = -(1.0 + cos_w0);
        let b2 = (1.0 + cos_w0) * 0.5;
        let a0 = 1.0 + alpha;
        let a1 = -2.0 * cos_w0;
        let a2 = 1.0 - alpha;
        Self::from_normalized(b0, b1, b2, a0, a1, a2)
    }

    fn low_pass(sample_rate: f64, freq_hz: f64, q: f64) -> Self {
        let sr = sanitize_sample_rate(sample_rate);
        if !freq_hz.is_finite() {
            return Self::identity();
        }
        let f0 = freq_hz.clamp(20.0, sr * 0.45);
        let safe_q = sanitize_finite(q, FRAC_1_SQRT_2).clamp(0.1, 30.0);
        let w0 = 2.0 * PI * f0 / sr;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let alpha = sin_w0 / (2.0 * safe_q);

        let b0 = (1.0 - cos_w0) * 0.5;
        let b1 = 1.0 - cos_w0;
        let b2 = (1.0 - cos_w0) * 0.5;
        let a0 = 1.0 + alpha;
        let a1 = -2.0 * cos_w0;
        let a2 = 1.0 - alpha;
        Self::from_normalized(b0, b1, b2, a0, a1, a2)
    }

    fn low_shelf(sample_rate: f64, freq_hz: f64, gain_db: f64, slope: f64) -> Self {
        let sr = sanitize_sample_rate(sample_rate);
        if !freq_hz.is_finite() || !gain_db.is_finite() {
            return Self::identity();
        }
        let f0 = freq_hz.clamp(20.0, sr * 0.45);
        let safe_gain = gain_db.clamp(-60.0, 60.0);
        let safe_slope = sanitize_finite(slope, EQ_SHELF_SLOPE).clamp(0.1, 4.0);
        let a = 10_f64.powf(safe_gain / 40.0);
        let w0 = 2.0 * PI * f0 / sr;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let alpha = (sin_w0 * 0.5)
            * ((a + 1.0 / a) * (1.0 / safe_slope - 1.0) + 2.0)
                .max(0.0)
                .sqrt();
        let two_sqrt_a_alpha = 2.0 * a.sqrt() * alpha;

        let b0 = a * ((a + 1.0) - (a - 1.0) * cos_w0 + two_sqrt_a_alpha);
        let b1 = 2.0 * a * ((a - 1.0) - (a + 1.0) * cos_w0);
        let b2 = a * ((a + 1.0) - (a - 1.0) * cos_w0 - two_sqrt_a_alpha);
        let a0 = (a + 1.0) + (a - 1.0) * cos_w0 + two_sqrt_a_alpha;
        let a1 = -2.0 * ((a - 1.0) + (a + 1.0) * cos_w0);
        let a2 = (a + 1.0) + (a - 1.0) * cos_w0 - two_sqrt_a_alpha;
        Self::from_normalized(b0, b1, b2, a0, a1, a2)
    }

    fn peaking(sample_rate: f64, freq_hz: f64, gain_db: f64, q: f64) -> Self {
        let sr = sanitize_sample_rate(sample_rate);
        if !freq_hz.is_finite() || !gain_db.is_finite() {
            return Self::identity();
        }
        let f0 = freq_hz.clamp(20.0, sr * 0.45);
        let safe_gain = gain_db.clamp(-60.0, 60.0);
        let safe_q = sanitize_finite(q, EQ_MID_PEAK_Q).clamp(0.1, 30.0);
        let a = 10_f64.powf(safe_gain / 40.0);
        let w0 = 2.0 * PI * f0 / sr;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let alpha = sin_w0 / (2.0 * safe_q);

        let b0 = 1.0 + alpha * a;
        let b1 = -2.0 * cos_w0;
        let b2 = 1.0 - alpha * a;
        let a0 = 1.0 + alpha / a;
        let a1 = -2.0 * cos_w0;
        let a2 = 1.0 - alpha / a;
        Self::from_normalized(b0, b1, b2, a0, a1, a2)
    }

    fn high_shelf(sample_rate: f64, freq_hz: f64, gain_db: f64, slope: f64) -> Self {
        let sr = sanitize_sample_rate(sample_rate);
        if !freq_hz.is_finite() || !gain_db.is_finite() {
            return Self::identity();
        }
        let f0 = freq_hz.clamp(20.0, sr * 0.45);
        let safe_gain = gain_db.clamp(-60.0, 60.0);
        let safe_slope = sanitize_finite(slope, EQ_SHELF_SLOPE).clamp(0.1, 4.0);
        let a = 10_f64.powf(safe_gain / 40.0);
        let w0 = 2.0 * PI * f0 / sr;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let alpha = (sin_w0 * 0.5)
            * ((a + 1.0 / a) * (1.0 / safe_slope - 1.0) + 2.0)
                .max(0.0)
                .sqrt();
        let two_sqrt_a_alpha = 2.0 * a.sqrt() * alpha;

        let b0 = a * ((a + 1.0) + (a - 1.0) * cos_w0 + two_sqrt_a_alpha);
        let b1 = -2.0 * a * ((a - 1.0) + (a + 1.0) * cos_w0);
        let b2 = a * ((a + 1.0) + (a - 1.0) * cos_w0 - two_sqrt_a_alpha);
        let a0 = (a + 1.0) - (a - 1.0) * cos_w0 + two_sqrt_a_alpha;
        let a1 = 2.0 * ((a - 1.0) - (a + 1.0) * cos_w0);
        let a2 = (a + 1.0) - (a - 1.0) * cos_w0 - two_sqrt_a_alpha;
        Self::from_normalized(b0, b1, b2, a0, a1, a2)
    }

    #[inline]
    fn process_stereo(&mut self, l: f64, r: f64) -> (f64, f64) {
        let sl = sanitize_sample(l);
        let sr = sanitize_sample(r);

        let mut out_l = self.b0 * sl + self.z1_l;
        self.z1_l = flush_denormal(self.b1 * sl - self.a1 * out_l + self.z2_l);
        self.z2_l = flush_denormal(self.b2 * sl - self.a2 * out_l);
        if !out_l.is_finite() || !self.z1_l.is_finite() || !self.z2_l.is_finite() {
            out_l = 0.0;
            self.z1_l = 0.0;
            self.z2_l = 0.0;
        }

        let mut out_r = self.b0 * sr + self.z1_r;
        self.z1_r = flush_denormal(self.b1 * sr - self.a1 * out_r + self.z2_r);
        self.z2_r = flush_denormal(self.b2 * sr - self.a2 * out_r);
        if !out_r.is_finite() || !self.z1_r.is_finite() || !self.z2_r.is_finite() {
            out_r = 0.0;
            self.z1_r = 0.0;
            self.z2_r = 0.0;
        }

        (out_l, out_r)
    }
}

#[derive(Debug, Clone)]
struct NoiseGateState {
    open_threshold_db: f64,
    close_threshold_db: f64,
    max_attenuation_db: f64,
    env_attack_coeff: f64,
    env_release_coeff: f64,
    gain_attack_coeff: f64,
    gain_release_coeff: f64,
    hold_frames: u32,
    smooth_power: f64,
    gate_open: bool,
    hold_counter: u32,
    gain_db: f64,
}

impl NoiseGateState {
    fn new(spec: &AudioNoiseReductionSpec, sample_rate: f64) -> Self {
        let sr = sanitize_sample_rate(sample_rate);
        let strength = sanitize_finite(spec.strength, 0.0).clamp(0.0, 1.0);
        let floor_db = sanitize_finite(spec.floor_db, -40.0)
            .clamp(MIN_NOISE_REDUCTION_FLOOR_DB, MAX_NOISE_REDUCTION_FLOOR_DB);
        let max_attenuation_db = canonical_zero(-36.0 * strength);
        Self {
            open_threshold_db: floor_db + 3.0,
            close_threshold_db: floor_db,
            max_attenuation_db,
            env_attack_coeff: time_constant_coeff(5.0, sr),
            env_release_coeff: time_constant_coeff(25.0, sr),
            gain_attack_coeff: time_constant_coeff(5.0, sr),
            gain_release_coeff: time_constant_coeff(50.0, sr),
            hold_frames: (0.030 * sr).round() as u32,
            smooth_power: 0.0,
            gate_open: false,
            hold_counter: 0,
            gain_db: max_attenuation_db,
        }
    }

    #[inline]
    fn process_stereo(&mut self, l: f64, r: f64) -> (f64, f64) {
        const MAX_POWER_DETECTOR_AMP: f64 = 1e100;
        let sl = sanitize_sample(l);
        let sr = sanitize_sample(r);
        let det_l = sl.clamp(-MAX_POWER_DETECTOR_AMP, MAX_POWER_DETECTOR_AMP);
        let det_r = sr.clamp(-MAX_POWER_DETECTOR_AMP, MAX_POWER_DETECTOR_AMP);
        let inst_power = sanitize_sample(0.5 * (det_l * det_l + det_r * det_r));
        let env_coeff = if inst_power > self.smooth_power {
            self.env_attack_coeff
        } else {
            self.env_release_coeff
        };
        let next_power = env_coeff * self.smooth_power + (1.0 - env_coeff) * inst_power;
        self.smooth_power = if next_power.is_finite() {
            next_power.max(0.0)
        } else {
            0.0
        };
        let level_db = 10.0 * self.smooth_power.max(1e-12).log10();

        if level_db >= self.open_threshold_db {
            self.gate_open = true;
            self.hold_counter = self.hold_frames;
        } else if self.gate_open {
            if level_db < self.close_threshold_db {
                if self.hold_counter > 0 {
                    self.hold_counter -= 1;
                } else {
                    self.gate_open = false;
                }
            } else {
                self.hold_counter = self.hold_frames;
            }
        }

        let target_gain_db = if self.gate_open {
            0.0
        } else if level_db > self.close_threshold_db {
            let frac = ((level_db - self.close_threshold_db)
                / (self.open_threshold_db - self.close_threshold_db).max(0.1))
            .clamp(0.0, 1.0);
            self.max_attenuation_db * (1.0 - frac)
        } else {
            self.max_attenuation_db
        };

        let gain_coeff = if target_gain_db > self.gain_db {
            self.gain_attack_coeff
        } else {
            self.gain_release_coeff
        };
        let next_gain_db = gain_coeff * self.gain_db + (1.0 - gain_coeff) * target_gain_db;
        self.gain_db = sanitize_finite(next_gain_db, self.max_attenuation_db);
        let gain = 10_f64.powf(self.gain_db / 20.0);
        (sanitize_sample(sl * gain), sanitize_sample(sr * gain))
    }
}

#[derive(Debug, Clone)]
struct CompressorLimiterState {
    threshold_db: f64,
    ratio: f64,
    makeup_gain_db: f64,
    attack_coeff: f64,
    release_coeff: f64,
    env_gr_db: f64,
    limiter_ceiling: f64,
    limiter_release_coeff: f64,
    limiter_gain: f64,
}

impl CompressorLimiterState {
    fn new(spec: &AudioCompressorSpec, sample_rate: f64) -> Self {
        let sr = sanitize_sample_rate(sample_rate);
        let threshold_db = sanitize_finite(spec.threshold_db, -18.0)
            .clamp(MIN_COMPRESSOR_THRESHOLD_DB, MAX_COMPRESSOR_THRESHOLD_DB);
        let ratio =
            sanitize_finite(spec.ratio, 1.0).clamp(MIN_COMPRESSOR_RATIO, MAX_COMPRESSOR_RATIO);
        let makeup_gain_db = sanitize_finite(spec.makeup_gain_db, 0.0)
            .clamp(MIN_COMPRESSOR_MAKEUP_DB, MAX_COMPRESSOR_MAKEUP_DB);
        let attack_ms = sanitize_finite(spec.attack_ms, 10.0)
            .clamp(MIN_COMPRESSOR_ATTACK_MS, MAX_COMPRESSOR_ATTACK_MS);
        let release_ms = sanitize_finite(spec.release_ms, 120.0)
            .clamp(MIN_COMPRESSOR_RELEASE_MS, MAX_COMPRESSOR_RELEASE_MS);
        Self {
            threshold_db,
            ratio,
            makeup_gain_db,
            attack_coeff: time_constant_coeff(attack_ms, sr),
            release_coeff: time_constant_coeff(release_ms, sr),
            env_gr_db: 0.0,
            limiter_ceiling: 10_f64.powf(BRICKWALL_LIMITER_CEILING_DB / 20.0),
            limiter_release_coeff: time_constant_coeff(BRICKWALL_LIMITER_RELEASE_MS, sr),
            limiter_gain: 1.0,
        }
    }

    #[inline]
    fn process_stereo(&mut self, l: f64, r: f64) -> (f64, f64) {
        let sl = sanitize_sample(l);
        let sr = sanitize_sample(r);
        let det = sl.abs().max(sr.abs());
        let in_db = 20.0 * det.max(1e-9).log10();
        let over_db = (in_db - self.threshold_db).max(0.0);
        let target_gr_db = sanitize_finite(over_db * (1.0 - 1.0 / self.ratio), 0.0);

        let coeff = if target_gr_db > self.env_gr_db {
            self.attack_coeff
        } else {
            self.release_coeff
        };
        let next_gr = coeff * self.env_gr_db + (1.0 - coeff) * target_gr_db;
        self.env_gr_db = if next_gr.is_finite() {
            next_gr.max(0.0)
        } else {
            0.0
        };

        let comp_gain = sanitize_finite(
            10_f64.powf((self.makeup_gain_db - self.env_gr_db) / 20.0),
            1.0,
        );
        let raw_cl = sl * comp_gain;
        let raw_cr = sr * comp_gain;
        let (cl, cr) = if raw_cl.is_finite() && raw_cr.is_finite() {
            (raw_cl, raw_cr)
        } else if det > 0.0 {
            let scale = self.limiter_ceiling / det;
            (sl * scale, sr * scale)
        } else {
            (0.0, 0.0)
        };

        self.apply_brickwall_limiter(cl, cr)
    }

    #[inline]
    fn apply_brickwall_limiter(&mut self, l: f64, r: f64) -> (f64, f64) {
        let sl = sanitize_sample(l);
        let sr = sanitize_sample(r);
        let peak = sl.abs().max(sr.abs());
        let needed_gain = if peak > self.limiter_ceiling {
            self.limiter_ceiling / peak
        } else {
            1.0
        };
        if !self.limiter_gain.is_finite() {
            self.limiter_gain = 1.0;
        }
        if needed_gain < self.limiter_gain {
            // Instant brickwall attack prevents any single-sample overshoot above ceiling.
            self.limiter_gain = needed_gain;
        } else {
            let next_gain = self.limiter_release_coeff * self.limiter_gain
                + (1.0 - self.limiter_release_coeff) * 1.0;
            self.limiter_gain = sanitize_finite(next_gain, 1.0).clamp(0.0, 1.0);
            if peak * self.limiter_gain > self.limiter_ceiling {
                self.limiter_gain = self.limiter_ceiling / peak;
            }
        }
        let out_l = sanitize_sample(sl * self.limiter_gain);
        let out_r = sanitize_sample(sr * self.limiter_gain);
        if out_l.abs().max(out_r.abs()) > self.limiter_ceiling {
            (
                out_l.clamp(-self.limiter_ceiling, self.limiter_ceiling),
                out_r.clamp(-self.limiter_ceiling, self.limiter_ceiling),
            )
        } else {
            (out_l, out_r)
        }
    }
}

/// Stateful stereo feedback / ping-pong echo delay line.
#[derive(Debug, Clone)]
struct StereoEchoState {
    buf_l: Vec<f64>,
    buf_r: Vec<f64>,
    pos: usize,
    feedback: f64,
    wet_mix: f64,
    ping_pong: bool,
}

impl StereoEchoState {
    fn new(spec: &AudioEchoSpec, sample_rate: f64) -> Self {
        let sr = sanitize_sample_rate(sample_rate);
        let delay_ms = sanitize_finite(f64::from(spec.delay_ms), 250.0)
            .clamp(MIN_ECHO_DELAY_MS, MAX_ECHO_DELAY_MS);
        let delay_samples = ((delay_ms / 1_000.0) * sr).round().max(1.0) as usize;
        let feedback = sanitize_finite(f64::from(spec.feedback), 0.0)
            .clamp(MIN_ECHO_FEEDBACK, MAX_ECHO_FEEDBACK);
        let wet_mix =
            sanitize_finite(f64::from(spec.wet_mix), 0.0).clamp(MIN_ECHO_WET_MIX, MAX_ECHO_WET_MIX);
        Self {
            buf_l: vec![0.0; delay_samples],
            buf_r: vec![0.0; delay_samples],
            pos: 0,
            feedback,
            wet_mix,
            ping_pong: spec.ping_pong,
        }
    }

    #[inline]
    fn process_stereo(&mut self, l: f64, r: f64) -> (f64, f64) {
        let sl = sanitize_sample(l);
        let sr = sanitize_sample(r);
        let tap_l = sanitize_sample(self.buf_l[self.pos]);
        let tap_r = sanitize_sample(self.buf_r[self.pos]);

        if self.ping_pong {
            // Cross-feed input and feedback into opposite channels so an impulse on L
            // bounces first to R at `delay_ms`, then back to L at `2 * delay_ms`.
            self.buf_r[self.pos] = flush_denormal(sanitize_sample(sl + tap_l * self.feedback));
            self.buf_l[self.pos] = flush_denormal(sanitize_sample(sr + tap_r * self.feedback));
        } else {
            self.buf_l[self.pos] = flush_denormal(sanitize_sample(sl + tap_l * self.feedback));
            self.buf_r[self.pos] = flush_denormal(sanitize_sample(sr + tap_r * self.feedback));
        }

        self.pos += 1;
        if self.pos >= self.buf_l.len() {
            self.pos = 0;
        }

        let dry = 1.0 - self.wet_mix;
        (
            sanitize_sample(sl * dry + tap_l * self.wet_mix),
            sanitize_sample(sr * dry + tap_r * self.wet_mix),
        )
    }
}

#[derive(Debug, Clone)]
struct LowpassCombFilter {
    buf: Vec<f64>,
    pos: usize,
    feedback: f64,
    damp1: f64,
    damp2: f64,
    filter_store: f64,
}

impl LowpassCombFilter {
    fn new(delay_samples: usize, feedback: f64, damp: f64) -> Self {
        let len = delay_samples.max(1);
        let damp1 = sanitize_finite(damp, 0.45).clamp(0.0, 0.85);
        Self {
            buf: vec![0.0; len],
            pos: 0,
            feedback: sanitize_finite(feedback, 0.0).clamp(0.0, 0.985),
            damp1,
            damp2: 1.0 - damp1,
            filter_store: 0.0,
        }
    }

    #[inline]
    fn process(&mut self, input: f64) -> f64 {
        let x = sanitize_sample(input);
        let output = sanitize_sample(self.buf[self.pos]);
        self.filter_store = flush_denormal(sanitize_sample(
            output * self.damp2 + self.filter_store * self.damp1,
        ));
        self.buf[self.pos] = flush_denormal(sanitize_sample(x + self.filter_store * self.feedback));
        self.pos += 1;
        if self.pos >= self.buf.len() {
            self.pos = 0;
        }
        output
    }
}

#[derive(Debug, Clone)]
struct SchroederAllPass {
    buf: Vec<f64>,
    pos: usize,
    feedback: f64,
}

impl SchroederAllPass {
    fn new(delay_samples: usize, feedback: f64) -> Self {
        let len = delay_samples.max(1);
        Self {
            buf: vec![0.0; len],
            pos: 0,
            feedback: sanitize_finite(feedback, 0.5).clamp(0.1, 0.75),
        }
    }

    #[inline]
    fn process(&mut self, input: f64) -> f64 {
        let x = sanitize_sample(input);
        let buf_out = sanitize_sample(self.buf[self.pos]);
        let v = flush_denormal(sanitize_sample(x + self.feedback * buf_out));
        self.buf[self.pos] = v;
        self.pos += 1;
        if self.pos >= self.buf.len() {
            self.pos = 0;
        }
        sanitize_sample(buf_out - self.feedback * v)
    }
}

/// Pure-Rust Stereo Schroeder/Freeverb algorithmic reverb:
/// stereo pre-delay -> 8 parallel lowpass-feedback comb filters per channel
/// (decorrelated L/R delay lengths for studio stereo width) -> 4 series all-pass diffusers.
#[derive(Debug, Clone)]
struct StereoReverbState {
    pre_delay_l: Vec<f64>,
    pre_delay_r: Vec<f64>,
    pre_delay_pos: usize,
    combs_l: [LowpassCombFilter; 8],
    combs_r: [LowpassCombFilter; 8],
    allpasses_l: [SchroederAllPass; 4],
    allpasses_r: [SchroederAllPass; 4],
    wet_mix: f64,
    wet_scale: f64,
}

impl StereoReverbState {
    fn new(spec: &AudioReverbSpec, sample_rate: f64) -> Self {
        const BASE_COMB_TUNINGS_44K: [usize; 8] = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
        const BASE_ALLPASS_TUNINGS_44K: [usize; 4] = [556, 441, 341, 225];
        const STEREO_SPREAD_44K: f64 = 23.0;

        let (length_scale, damp_bias, allpass_fb, wet_gain) = match spec.preset.as_str() {
            "hall" => (1.15_f64, 0.0_f64, 0.55_f64, 1.0_f64),
            "plate" => (0.92, -0.10, 0.62, 1.05),
            "ambient" => (1.35, -0.06, 0.58, 1.08),
            _ => (0.82, 0.08, 0.50, 0.96), // "room"
        };

        let sr = sanitize_sample_rate(sample_rate);
        let sr_ratio = sr / 44_100.0;
        let stereo_spread = (STEREO_SPREAD_44K * sr_ratio).round().max(1.0) as usize;
        let decay_sec = sanitize_finite(f64::from(spec.decay_sec), 1.2)
            .clamp(MIN_REVERB_DECAY_SEC, MAX_REVERB_DECAY_SEC);
        let raw_damp = sanitize_finite(f64::from(spec.damping), 0.45);
        let damp = (raw_damp + damp_bias).clamp(0.0, 1.0) * 0.65;

        let make_comb = |base_44k: usize, extra_spread: usize| -> LowpassCombFilter {
            let len = ((base_44k as f64) * sr_ratio * length_scale)
                .round()
                .max(16.0) as usize
                + extra_spread;
            // Exact RT60 feedback gain per comb line: g = 10^(-3 * L / (RT60 * fs))
            let feedback = 10_f64.powf(-3.0 * (len as f64) / (decay_sec * sr));
            LowpassCombFilter::new(len, feedback, damp)
        };

        let make_allpass = |base_44k: usize, extra_spread: usize| -> SchroederAllPass {
            let len = ((base_44k as f64) * sr_ratio * length_scale.sqrt())
                .round()
                .max(8.0) as usize
                + extra_spread;
            SchroederAllPass::new(len, allpass_fb)
        };

        let combs_l = std::array::from_fn(|i| make_comb(BASE_COMB_TUNINGS_44K[i], 0));
        let combs_r = std::array::from_fn(|i| make_comb(BASE_COMB_TUNINGS_44K[i], stereo_spread));
        let allpasses_l = std::array::from_fn(|i| make_allpass(BASE_ALLPASS_TUNINGS_44K[i], 0));
        let allpasses_r =
            std::array::from_fn(|i| make_allpass(BASE_ALLPASS_TUNINGS_44K[i], stereo_spread));

        let pre_delay_ms = sanitize_finite(f64::from(spec.pre_delay_ms), 12.0)
            .clamp(MIN_REVERB_PRE_DELAY_MS, MAX_REVERB_PRE_DELAY_MS);
        let pre_delay_samples = ((pre_delay_ms / 1_000.0) * sr).round().max(0.0) as usize;
        let wet_mix = sanitize_finite(f64::from(spec.wet_mix), 0.0)
            .clamp(MIN_REVERB_WET_MIX, MAX_REVERB_WET_MIX);

        Self {
            pre_delay_l: vec![0.0; pre_delay_samples],
            pre_delay_r: vec![0.0; pre_delay_samples],
            pre_delay_pos: 0,
            combs_l,
            combs_r,
            allpasses_l,
            allpasses_r,
            wet_mix,
            // Normalize 8 parallel combs so wet output sits cleanly near dry signal level
            wet_scale: 0.25 * wet_gain,
        }
    }

    #[inline]
    fn process_stereo(&mut self, l: f64, r: f64) -> (f64, f64) {
        let sl = sanitize_sample(l);
        let sr = sanitize_sample(r);
        let (pre_l, pre_r) = if self.pre_delay_l.is_empty() {
            (sl, sr)
        } else {
            let out_l = sanitize_sample(self.pre_delay_l[self.pre_delay_pos]);
            let out_r = sanitize_sample(self.pre_delay_r[self.pre_delay_pos]);
            self.pre_delay_l[self.pre_delay_pos] = sl;
            self.pre_delay_r[self.pre_delay_pos] = sr;
            self.pre_delay_pos += 1;
            if self.pre_delay_pos >= self.pre_delay_l.len() {
                self.pre_delay_pos = 0;
            }
            (out_l, out_r)
        };

        // Cross-blend input gently so even hard-panned sources bloom across both channels
        let in_l = sanitize_sample(0.7 * pre_l + 0.3 * pre_r);
        let in_r = sanitize_sample(0.7 * pre_r + 0.3 * pre_l);

        let mut acc_l = 0.0_f64;
        let mut acc_r = 0.0_f64;
        for comb in &mut self.combs_l {
            acc_l += comb.process(in_l);
        }
        for comb in &mut self.combs_r {
            acc_r += comb.process(in_r);
        }

        let mut wet_l = sanitize_sample(acc_l * self.wet_scale);
        let mut wet_r = sanitize_sample(acc_r * self.wet_scale);
        for ap in &mut self.allpasses_l {
            wet_l = ap.process(wet_l);
        }
        for ap in &mut self.allpasses_r {
            wet_r = ap.process(wet_r);
        }

        let dry = 1.0 - self.wet_mix;
        (
            sanitize_sample(sl * dry + wet_l * self.wet_mix),
            sanitize_sample(sr * dry + wet_r * self.wet_mix),
        )
    }
}

/// Stateful per-clip DSP processor combining Noise Reduction -> 3-Band EQ (+ HPF) ->
/// Dynamic Range Compressor + `-0.5 dBFS` Brickwall Limiter -> Stereo Echo -> Stereo Reverb.
#[derive(Debug, Clone)]
pub struct ClipAudioDspProcessor {
    noise_gate: Option<NoiseGateState>,
    eq_filters: Vec<StereoBiquad>,
    compressor: Option<CompressorLimiterState>,
    echo: Option<StereoEchoState>,
    reverb: Option<StereoReverbState>,
}

impl ClipAudioDspProcessor {
    pub fn new(spec: &ClipAudioDspSpec, sample_rate: u32) -> Self {
        let sr = f64::from(sample_rate);
        let noise_gate = if spec.noise_reduction.is_active() {
            Some(NoiseGateState::new(&spec.noise_reduction, sr))
        } else {
            None
        };

        let mut eq_filters = Vec::with_capacity(4);
        if spec.eq.is_active() {
            if let Some(low_cut_hz) = spec.eq.low_cut_hz.filter(|hz| hz.is_finite()) {
                eq_filters.push(StereoBiquad::high_pass(sr, low_cut_hz, FRAC_1_SQRT_2));
            }
            if spec.eq.low_gain_db.is_finite() && spec.eq.low_gain_db.abs() > 1e-4 {
                eq_filters.push(StereoBiquad::low_shelf(
                    sr,
                    EQ_LOW_SHELF_HZ,
                    spec.eq.low_gain_db,
                    EQ_SHELF_SLOPE,
                ));
            }
            if spec.eq.mid_gain_db.is_finite() && spec.eq.mid_gain_db.abs() > 1e-4 {
                eq_filters.push(StereoBiquad::peaking(
                    sr,
                    EQ_MID_PEAK_HZ,
                    spec.eq.mid_gain_db,
                    EQ_MID_PEAK_Q,
                ));
            }
            if spec.eq.high_gain_db.is_finite() && spec.eq.high_gain_db.abs() > 1e-4 {
                eq_filters.push(StereoBiquad::high_shelf(
                    sr,
                    EQ_HIGH_SHELF_HZ,
                    spec.eq.high_gain_db,
                    EQ_SHELF_SLOPE,
                ));
            }
        }

        let compressor = if spec.compressor.enabled {
            Some(CompressorLimiterState::new(&spec.compressor, sr))
        } else {
            None
        };

        let echo = if spec.echo.is_active() {
            Some(StereoEchoState::new(&spec.echo, sr))
        } else {
            None
        };

        let reverb = if spec.reverb.is_active() {
            Some(StereoReverbState::new(&spec.reverb, sr))
        } else {
            None
        };

        Self {
            noise_gate,
            eq_filters,
            compressor,
            echo,
            reverb,
        }
    }

    pub fn has_brickwall_limiter(&self) -> bool {
        self.compressor.is_some()
    }

    pub fn has_spatial_dsp(&self) -> bool {
        self.echo.is_some() || self.reverb.is_some()
    }

    #[inline]
    pub fn process_pre_spatial_frame(&mut self, mut l: f64, mut r: f64) -> (f64, f64) {
        if let Some(ref mut gate) = self.noise_gate {
            (l, r) = gate.process_stereo(l, r);
        }
        for biquad in &mut self.eq_filters {
            (l, r) = biquad.process_stereo(l, r);
        }
        if let Some(ref mut comp) = self.compressor {
            (l, r) = comp.process_stereo(l, r);
        }
        (l, r)
    }

    #[inline]
    pub fn process_spatial_frame(&mut self, mut l: f64, mut r: f64) -> (f64, f64) {
        if let Some(ref mut echo) = self.echo {
            (l, r) = echo.process_stereo(l, r);
        }
        if let Some(ref mut reverb) = self.reverb {
            (l, r) = reverb.process_stereo(l, r);
        }
        (l, r)
    }

    #[inline]
    pub fn process_stereo_frame(&mut self, l: f64, r: f64) -> (f64, f64) {
        let (l, r) = self.process_pre_spatial_frame(l, r);
        self.process_spatial_frame(l, r)
    }
}

/// Duration-preserving pure-Rust stereo pitch shifter (`semitones in [-12.0, +12.0]`).
///
/// Uses WSOLA (Waveform Similarity Overlap-Add) time-scaling by `pitch_ratio = 2^(semitones/12)`
/// followed by optional anti-aliasing Butterworth low-pass filtering and Catmull-Rom cubic
/// resampling back to the exact original frame count, guaranteeing 100% duration preservation
/// and bit-identical output between chunked preview and full export.
pub fn pitch_shift_stereo_pcm(samples: &[f32], sample_rate: u32, semitones: f32) -> Vec<f32> {
    let total_frames = samples.len() / 2;
    let sanitized: Vec<f32> = samples[..total_frames * 2]
        .iter()
        .map(|&s| if s.is_finite() { s } else { 0.0 })
        .collect();
    if total_frames < 2 || sample_rate == 0 || !semitones.is_finite() || semitones.abs() <= 1e-3 {
        return sanitized;
    }

    let clamped_st = f64::from(semitones).clamp(MIN_PITCH_SEMITONES, MAX_PITCH_SEMITONES);
    let pitch_ratio = 2.0_f64.powf(clamped_st / 12.0);
    let stretched_frames = ((total_frames as f64) * pitch_ratio).round().max(2.0) as usize;

    let (mut stretched_l, mut stretched_r) =
        wsola_time_scale_stereo(&sanitized, total_frames, stretched_frames, sample_rate);

    if pitch_ratio > 1.02 {
        let sr = sanitize_sample_rate(f64::from(sample_rate));
        let max_cutoff = 0.45 * sr;
        let min_cutoff = 800.0_f64.min(max_cutoff);
        let cutoff = (0.44 * sr / pitch_ratio).clamp(min_cutoff, max_cutoff);
        let mut lpf = StereoBiquad::low_pass(sr, cutoff, FRAC_1_SQRT_2);
        for (sl, sr_sample) in stretched_l.iter_mut().zip(stretched_r.iter_mut()) {
            let (fl, fr) = lpf.process_stereo(*sl, *sr_sample);
            *sl = fl;
            *sr_sample = fr;
        }
    }

    let mut output = Vec::with_capacity(total_frames * 2);
    let denom = (total_frames - 1).max(1) as f64;
    let max_src = (stretched_frames - 1) as f64;
    let max_f32 = f64::from(f32::MAX);
    for i in 0..total_frames {
        let src_pos = ((i as f64) * max_src / denom).clamp(0.0, max_src);
        let sl =
            sanitize_sample(sample_catmull_rom(&stretched_l, src_pos)).clamp(-max_f32, max_f32);
        let sr =
            sanitize_sample(sample_catmull_rom(&stretched_r, src_pos)).clamp(-max_f32, max_f32);
        output.push(sl as f32);
        output.push(sr as f32);
    }
    output
}

fn wsola_time_scale_stereo(
    interleaved: &[f32],
    in_frames: usize,
    out_frames: usize,
    sample_rate: u32,
) -> (Vec<f64>, Vec<f64>) {
    if in_frames < 64 {
        let mut out_l = vec![0.0_f64; out_frames];
        let mut out_r = vec![0.0_f64; out_frames];
        for i in 0..out_frames {
            let src = ((i * in_frames) / out_frames.max(1)).min(in_frames - 1);
            out_l[i] = f64::from(interleaved[src * 2]);
            out_r[i] = f64::from(interleaved[src * 2 + 1]);
        }
        return (out_l, out_r);
    }

    let target_win = ((sample_rate as usize).saturating_mul(40) / 1_000).clamp(128, 2_048);
    let win_len = (target_win.min(in_frames / 2).max(32)) & !1;
    let hop_s = (win_len / 2).max(16);
    let delta_max = (hop_s / 2).min(512);
    let stretch = out_frames as f64 / in_frames as f64;

    let mut mono = Vec::with_capacity(in_frames);
    for i in 0..in_frames {
        mono.push(0.5 * (f64::from(interleaved[i * 2]) + f64::from(interleaved[i * 2 + 1])));
    }

    let mut hann = Vec::with_capacity(win_len);
    for j in 0..win_len {
        hann.push(0.5 * (1.0 - (2.0 * PI * (j as f64) / (win_len as f64)).cos()));
    }

    let buf_len = out_frames + win_len;
    let mut acc_l = vec![0.0_f64; buf_len];
    let mut acc_r = vec![0.0_f64; buf_len];
    let mut win_norm = vec![0.0_f64; buf_len];

    let max_ana_start = in_frames.saturating_sub(win_len);
    let mut prev_ana_pos = 0_usize;
    let mut syn_pos = 0_usize;

    while syn_pos < out_frames {
        let ana_pos = if syn_pos == 0 {
            0
        } else {
            let nominal = ((syn_pos as f64) / stretch).round() as isize;
            let natural = prev_ana_pos.saturating_add(hop_s);
            if natural + hop_s <= in_frames && max_ana_start > 0 {
                let lo = (nominal - delta_max as isize).clamp(0, max_ana_start as isize) as usize;
                let hi = (nominal + delta_max as isize).clamp(0, max_ana_start as isize) as usize;
                find_best_wsola_offset(&mono, natural, lo, hi, hop_s)
            } else {
                nominal.clamp(0, max_ana_start as isize) as usize
            }
        };

        for (j, &w) in hann.iter().enumerate() {
            let src_idx = (ana_pos + j) * 2;
            let dst_idx = syn_pos + j;
            acc_l[dst_idx] += f64::from(interleaved[src_idx]) * w;
            acc_r[dst_idx] += f64::from(interleaved[src_idx + 1]) * w;
            win_norm[dst_idx] += w;
        }

        prev_ana_pos = ana_pos;
        syn_pos += hop_s;
    }

    let mut out_l = vec![0.0_f64; out_frames];
    let mut out_r = vec![0.0_f64; out_frames];
    for i in 0..out_frames {
        let norm = win_norm[i];
        if norm > 1e-6 {
            out_l[i] = acc_l[i] / norm;
            out_r[i] = acc_r[i] / norm;
        }
    }
    (out_l, out_r)
}

fn find_best_wsola_offset(
    mono: &[f64],
    template_start: usize,
    lo: usize,
    hi: usize,
    cmp_len: usize,
) -> usize {
    if lo >= hi {
        return lo;
    }

    let score = |cand: usize, stride: usize| -> f64 {
        let mut dot = 0.0_f64;
        let mut energy = 1e-12_f64;
        let mut i = 0;
        while i < cmp_len {
            let a = mono[template_start + i];
            let b = mono[cand + i];
            dot += a * b;
            energy += b * b;
            i += stride;
        }
        dot / energy.sqrt()
    };

    // Coarse search (step 4, stride 4) followed by 1-sample fine refinement.
    let mut best_pos = lo;
    let mut best_score = f64::NEG_INFINITY;
    let mut cand = lo;
    while cand <= hi {
        let s = score(cand, 4);
        if s > best_score {
            best_score = s;
            best_pos = cand;
        }
        cand += 4;
    }

    let refine_lo = best_pos.saturating_sub(4).max(lo);
    let refine_hi = (best_pos + 4).min(hi);
    best_score = f64::NEG_INFINITY;
    for pos in refine_lo..=refine_hi {
        let s = score(pos, 2);
        if s > best_score {
            best_score = s;
            best_pos = pos;
        }
    }
    best_pos
}

#[inline]
fn sample_catmull_rom(buf: &[f64], pos: f64) -> f64 {
    let last = buf.len() - 1;
    let i1 = (pos.floor() as usize).min(last);
    let t = (pos - i1 as f64).clamp(0.0, 1.0);
    let i0 = i1.saturating_sub(1);
    let i2 = (i1 + 1).min(last);
    let i3 = (i1 + 2).min(last);

    let p0 = buf[i0];
    let p1 = buf[i1];
    let p2 = buf[i2];
    let p3 = buf[i3];

    let t2 = t * t;
    let t3 = t2 * t;
    0.5 * ((2.0 * p1)
        + (-p0 + p2) * t
        + (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * t2
        + (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * t3)
}

#[inline]
fn canonical_zero(x: f64) -> f64 {
    if x == 0.0 {
        0.0
    } else {
        x
    }
}

#[inline]
fn flush_denormal(x: f64) -> f64 {
    if x.abs() < 1e-18 {
        0.0
    } else {
        x
    }
}

#[inline]
fn sanitize_sample(x: f64) -> f64 {
    if x.is_finite() {
        x
    } else {
        0.0
    }
}

#[inline]
fn sanitize_finite(x: f64, fallback: f64) -> f64 {
    if x.is_finite() {
        x
    } else {
        fallback
    }
}

#[inline]
fn sanitize_sample_rate(sample_rate: f64) -> f64 {
    sanitize_finite(sample_rate, 48_000.0).clamp(1_000.0, 384_000.0)
}

/// Post-fader brickwall ceiling guard (`-0.5 dBFS`) applied only when clip dynamics
/// compression is enabled, ensuring makeup gain + clip gain never digitally clip.
#[inline]
pub fn clamp_brickwall_stereo(l: f64, r: f64) -> (f64, f64) {
    let sl = sanitize_sample(l);
    let sr = sanitize_sample(r);
    let ceiling = 10_f64.powf(BRICKWALL_LIMITER_CEILING_DB / 20.0);
    let peak = sl.abs().max(sr.abs());
    if peak > ceiling {
        let scale = ceiling / peak;
        let out_l = sanitize_sample(sl * scale);
        let out_r = sanitize_sample(sr * scale);
        if out_l.abs().max(out_r.abs()) > ceiling {
            (
                out_l.clamp(-ceiling, ceiling),
                out_r.clamp(-ceiling, ceiling),
            )
        } else {
            (out_l, out_r)
        }
    } else {
        (sl, sr)
    }
}

#[inline]
fn time_constant_coeff(ms: f64, sample_rate: f64) -> f64 {
    let tau_sec = (ms.max(0.05)) / 1_000.0;
    (-1.0 / (tau_sec * sample_rate)).exp()
}

fn validate_finite_range(field: &str, value: f64, min: f64, max: f64) -> Result<(), TimelineError> {
    if !value.is_finite() || !(min..=max).contains(&value) {
        return Err(TimelineError::InvalidSpec(format!(
            "{field} must be finite and within [{min}, {max}]"
        )));
    }
    Ok(())
}
