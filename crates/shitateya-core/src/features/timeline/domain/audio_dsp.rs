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
            && (self.low_cut_hz.is_some()
                || self.low_gain_db.abs() > 1e-4
                || self.mid_gain_db.abs() > 1e-4
                || self.high_gain_db.abs() > 1e-4)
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
        self.enabled && self.strength > 1e-4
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
            && self.crossfade_in_ms == 0
            && self.crossfade_out_ms == 0
    }

    pub fn has_stateful_dsp(&self) -> bool {
        self.noise_reduction.is_active() || self.eq.is_active() || self.compressor.enabled
    }

    /// Normalizes keyframe ordering and validates every DSP parameter and duration bound.
    pub fn normalize_and_validate(&mut self, clip_duration_ms: u32) -> Result<(), TimelineError> {
        self.volume_keyframes.sort_by_key(|kf| kf.time_ms);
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
        self.eq.validate()?;
        self.compressor.validate()?;
        self.noise_reduction.validate()?;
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
        let left_kfs: Vec<AudioVolumeKeyframe> = self
            .volume_keyframes
            .iter()
            .filter(|kf| kf.time_ms <= split_offset_ms)
            .cloned()
            .collect();
        let right_kfs: Vec<AudioVolumeKeyframe> = self
            .volume_keyframes
            .iter()
            .filter(|kf| kf.time_ms >= split_offset_ms)
            .map(|kf| AudioVolumeKeyframe {
                time_ms: kf.time_ms.saturating_sub(split_offset_ms),
                gain_db: kf.gain_db,
                interpolation: kf.interpolation,
            })
            .collect();

        let left = Self {
            volume_keyframes: left_kfs,
            eq: self.eq.clone(),
            compressor: self.compressor.clone(),
            noise_reduction: self.noise_reduction.clone(),
            crossfade_in_ms: self.crossfade_in_ms.min(split_offset_ms),
            crossfade_out_ms: 0,
        };
        let right = Self {
            volume_keyframes: right_kfs,
            eq: self.eq.clone(),
            compressor: self.compressor.clone(),
            noise_reduction: self.noise_reduction.clone(),
            crossfade_in_ms: 0,
            crossfade_out_ms: self.crossfade_out_ms.min(right_duration_ms),
        };
        (left, right)
    }
}

/// Evaluates clip-local volume automation envelope in dB at `local_time_sec`.
pub fn evaluate_volume_keyframes_db(keyframes: &[AudioVolumeKeyframe], local_time_sec: f64) -> f64 {
    if keyframes.is_empty() {
        return 0.0;
    }
    let first = &keyframes[0];
    let first_t = f64::from(first.time_ms) / 1_000.0;
    if keyframes.len() == 1 || local_time_sec <= first_t {
        return first.gain_db;
    }
    let last = &keyframes[keyframes.len() - 1];
    let last_t = f64::from(last.time_ms) / 1_000.0;
    if local_time_sec >= last_t {
        return last.gain_db;
    }

    for pair in keyframes.windows(2) {
        let a = &pair[0];
        let b = &pair[1];
        let t0 = f64::from(a.time_ms) / 1_000.0;
        let t1 = f64::from(b.time_ms) / 1_000.0;
        if local_time_sec >= t0 && local_time_sec <= t1 {
            let span = t1 - t0;
            if span <= 1e-9 {
                return b.gain_db;
            }
            let raw_u = ((local_time_sec - t0) / span).clamp(0.0, 1.0);
            let u = match a.interpolation {
                AudioVolumeInterpolation::Linear => raw_u,
                AudioVolumeInterpolation::Smooth => raw_u * raw_u * (3.0 - 2.0 * raw_u),
            };
            return a.gain_db + (b.gain_db - a.gain_db) * u;
        }
    }
    last.gain_db
}

/// Evaluates clip-local volume automation envelope as a linear gain multiplier.
#[inline]
pub fn evaluate_volume_keyframes_gain(
    keyframes: &[AudioVolumeKeyframe],
    local_time_sec: f64,
) -> f64 {
    if keyframes.is_empty() {
        return 1.0;
    }
    let db = evaluate_volume_keyframes_db(keyframes, local_time_sec);
    if db <= MIN_VOLUME_KEYFRAME_DB + 0.1 {
        0.0
    } else {
        10_f64.powf(db / 20.0)
    }
}

/// Equal-power sine fade-in curve (`u in [0, 1]` -> `sin(u * pi/2)`).
#[inline]
pub fn equal_power_fade_in(u: f64) -> f64 {
    (u.clamp(0.0, 1.0) * FRAC_PI_2).sin()
}

/// Equal-power cosine fade-out curve (`u in [0, 1]` -> `cos(u * pi/2)`).
#[inline]
pub fn equal_power_fade_out(u: f64) -> f64 {
    (u.clamp(0.0, 1.0) * FRAC_PI_2).cos()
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
    fn from_normalized(b0: f64, b1: f64, b2: f64, a0: f64, a1: f64, a2: f64) -> Self {
        let inv_a0 = 1.0 / a0;
        Self {
            b0: b0 * inv_a0,
            b1: b1 * inv_a0,
            b2: b2 * inv_a0,
            a1: a1 * inv_a0,
            a2: a2 * inv_a0,
            z1_l: 0.0,
            z2_l: 0.0,
            z1_r: 0.0,
            z2_r: 0.0,
        }
    }

    fn high_pass(sample_rate: f64, freq_hz: f64, q: f64) -> Self {
        let f0 = freq_hz.clamp(MIN_EQ_LOW_CUT_HZ, sample_rate * 0.45);
        let w0 = 2.0 * PI * f0 / sample_rate;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let alpha = sin_w0 / (2.0 * q.max(0.1));

        let b0 = (1.0 + cos_w0) * 0.5;
        let b1 = -(1.0 + cos_w0);
        let b2 = (1.0 + cos_w0) * 0.5;
        let a0 = 1.0 + alpha;
        let a1 = -2.0 * cos_w0;
        let a2 = 1.0 - alpha;
        Self::from_normalized(b0, b1, b2, a0, a1, a2)
    }

    fn low_shelf(sample_rate: f64, freq_hz: f64, gain_db: f64, slope: f64) -> Self {
        let f0 = freq_hz.clamp(20.0, sample_rate * 0.45);
        let a = 10_f64.powf(gain_db / 40.0);
        let w0 = 2.0 * PI * f0 / sample_rate;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let alpha = (sin_w0 * 0.5) * ((a + 1.0 / a) * (1.0 / slope - 1.0) + 2.0).max(0.0).sqrt();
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
        let f0 = freq_hz.clamp(20.0, sample_rate * 0.45);
        let a = 10_f64.powf(gain_db / 40.0);
        let w0 = 2.0 * PI * f0 / sample_rate;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let alpha = sin_w0 / (2.0 * q.max(0.1));

        let b0 = 1.0 + alpha * a;
        let b1 = -2.0 * cos_w0;
        let b2 = 1.0 - alpha * a;
        let a0 = 1.0 + alpha / a;
        let a1 = -2.0 * cos_w0;
        let a2 = 1.0 - alpha / a;
        Self::from_normalized(b0, b1, b2, a0, a1, a2)
    }

    fn high_shelf(sample_rate: f64, freq_hz: f64, gain_db: f64, slope: f64) -> Self {
        let f0 = freq_hz.clamp(20.0, sample_rate * 0.45);
        let a = 10_f64.powf(gain_db / 40.0);
        let w0 = 2.0 * PI * f0 / sample_rate;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let alpha = (sin_w0 * 0.5) * ((a + 1.0 / a) * (1.0 / slope - 1.0) + 2.0).max(0.0).sqrt();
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
        let out_l = self.b0 * l + self.z1_l;
        self.z1_l = self.b1 * l - self.a1 * out_l + self.z2_l;
        self.z2_l = self.b2 * l - self.a2 * out_l;

        let out_r = self.b0 * r + self.z1_r;
        self.z1_r = self.b1 * r - self.a1 * out_r + self.z2_r;
        self.z2_r = self.b2 * r - self.a2 * out_r;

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
        let max_attenuation_db = -36.0 * spec.strength.clamp(0.0, 1.0);
        Self {
            open_threshold_db: spec.floor_db + 3.0,
            close_threshold_db: spec.floor_db,
            max_attenuation_db,
            env_attack_coeff: time_constant_coeff(5.0, sample_rate),
            env_release_coeff: time_constant_coeff(25.0, sample_rate),
            gain_attack_coeff: time_constant_coeff(5.0, sample_rate),
            gain_release_coeff: time_constant_coeff(50.0, sample_rate),
            hold_frames: (0.030 * sample_rate).round() as u32,
            smooth_power: 0.0,
            gate_open: false,
            hold_counter: 0,
            gain_db: max_attenuation_db,
        }
    }

    #[inline]
    fn process_stereo(&mut self, l: f64, r: f64) -> (f64, f64) {
        let inst_power = 0.5 * (l * l + r * r);
        let env_coeff = if inst_power > self.smooth_power {
            self.env_attack_coeff
        } else {
            self.env_release_coeff
        };
        self.smooth_power = env_coeff * self.smooth_power + (1.0 - env_coeff) * inst_power;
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
        self.gain_db = gain_coeff * self.gain_db + (1.0 - gain_coeff) * target_gain_db;
        let gain = 10_f64.powf(self.gain_db / 20.0);
        (l * gain, r * gain)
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
        Self {
            threshold_db: spec.threshold_db,
            ratio: spec.ratio.max(1.0),
            makeup_gain_db: spec.makeup_gain_db,
            attack_coeff: time_constant_coeff(spec.attack_ms, sample_rate),
            release_coeff: time_constant_coeff(spec.release_ms, sample_rate),
            env_gr_db: 0.0,
            limiter_ceiling: 10_f64.powf(BRICKWALL_LIMITER_CEILING_DB / 20.0),
            limiter_release_coeff: time_constant_coeff(BRICKWALL_LIMITER_RELEASE_MS, sample_rate),
            limiter_gain: 1.0,
        }
    }

    #[inline]
    fn process_stereo(&mut self, l: f64, r: f64) -> (f64, f64) {
        let det = l.abs().max(r.abs());
        let in_db = 20.0 * det.max(1e-9).log10();
        let over_db = (in_db - self.threshold_db).max(0.0);
        let target_gr_db = over_db * (1.0 - 1.0 / self.ratio);

        let coeff = if target_gr_db > self.env_gr_db {
            self.attack_coeff
        } else {
            self.release_coeff
        };
        self.env_gr_db = coeff * self.env_gr_db + (1.0 - coeff) * target_gr_db;

        let comp_gain = 10_f64.powf((self.makeup_gain_db - self.env_gr_db) / 20.0);
        let cl = l * comp_gain;
        let cr = r * comp_gain;

        self.apply_brickwall_limiter(cl, cr)
    }

    #[inline]
    fn apply_brickwall_limiter(&mut self, l: f64, r: f64) -> (f64, f64) {
        let peak = l.abs().max(r.abs());
        let needed_gain = if peak > self.limiter_ceiling {
            self.limiter_ceiling / peak
        } else {
            1.0
        };
        if needed_gain < self.limiter_gain {
            // Instant brickwall attack prevents any single-sample overshoot above ceiling.
            self.limiter_gain = needed_gain;
        } else {
            self.limiter_gain = self.limiter_release_coeff * self.limiter_gain
                + (1.0 - self.limiter_release_coeff) * 1.0;
            if peak * self.limiter_gain > self.limiter_ceiling {
                self.limiter_gain = self.limiter_ceiling / peak;
            }
        }
        (l * self.limiter_gain, r * self.limiter_gain)
    }
}

/// Stateful per-clip DSP processor combining Noise Reduction -> 3-Band EQ (+ HPF) ->
/// Dynamic Range Compressor + `-0.5 dBFS` Brickwall Limiter.
#[derive(Debug, Clone)]
pub struct ClipAudioDspProcessor {
    noise_gate: Option<NoiseGateState>,
    eq_filters: Vec<StereoBiquad>,
    compressor: Option<CompressorLimiterState>,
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
            if let Some(low_cut_hz) = spec.eq.low_cut_hz {
                eq_filters.push(StereoBiquad::high_pass(sr, low_cut_hz, FRAC_1_SQRT_2));
            }
            if spec.eq.low_gain_db.abs() > 1e-4 {
                eq_filters.push(StereoBiquad::low_shelf(
                    sr,
                    EQ_LOW_SHELF_HZ,
                    spec.eq.low_gain_db,
                    EQ_SHELF_SLOPE,
                ));
            }
            if spec.eq.mid_gain_db.abs() > 1e-4 {
                eq_filters.push(StereoBiquad::peaking(
                    sr,
                    EQ_MID_PEAK_HZ,
                    spec.eq.mid_gain_db,
                    EQ_MID_PEAK_Q,
                ));
            }
            if spec.eq.high_gain_db.abs() > 1e-4 {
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

        Self {
            noise_gate,
            eq_filters,
            compressor,
        }
    }

    pub fn has_brickwall_limiter(&self) -> bool {
        self.compressor.is_some()
    }

    #[inline]
    pub fn process_stereo_frame(&mut self, mut l: f64, mut r: f64) -> (f64, f64) {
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
}

/// Post-fader brickwall ceiling guard (`-0.5 dBFS`) applied only when clip dynamics
/// compression is enabled, ensuring makeup gain + clip gain never digitally clip.
#[inline]
pub fn clamp_brickwall_stereo(l: f64, r: f64) -> (f64, f64) {
    let ceiling = 10_f64.powf(BRICKWALL_LIMITER_CEILING_DB / 20.0);
    let peak = l.abs().max(r.abs());
    if peak > ceiling {
        let scale = ceiling / peak;
        (l * scale, r * scale)
    } else {
        (l, r)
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
