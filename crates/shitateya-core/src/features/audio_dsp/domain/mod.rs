mod filter_chain;
mod frequency_response;
mod multiband_dynamics;
mod pitch_time_stretch;
mod presets;
mod spatial_surround_panner;
mod spectral_denoise;
mod stem_export;

use serde::{Deserialize, Serialize};
use thiserror::Error;

pub use filter_chain::{build_ffmpeg_audio_filter_chain, AudioFilterPlan};
pub use frequency_response::{
    analyze_pcm_signal, compute_eq_frequency_response, standard_log_frequency_grid,
    FrequencyResponsePoint, PcmSignalAnalysis, SpectrumBandMeasurement,
};
pub use multiband_dynamics::{
    compute_soft_knee_gain_reduction_db, process_multiband_dynamics, validate_multiband_budget,
    BandDynamicsConfig, BandDynamicsMetrics, LinkwitzRiley4BandSplitter, MultibandDynamicsConfig,
    MultibandDynamicsReport, MultibandDynamicsResult, DEFAULT_CROSSOVER_HZ, MAX_BAND_ATTACK_MS,
    MAX_BAND_KNEE_DB, MAX_BAND_MAKEUP_GAIN_DB, MAX_BAND_RATIO, MAX_BAND_RELEASE_MS,
    MAX_BAND_STEREO_WIDTH, MAX_BAND_THRESHOLD_DB, MAX_MULTIBAND_CHANNELS,
    MAX_MULTIBAND_INPUT_SAMPLES, MIN_BAND_ATTACK_MS, MIN_BAND_KNEE_DB, MIN_BAND_MAKEUP_GAIN_DB,
    MIN_BAND_RATIO, MIN_BAND_RELEASE_MS, MIN_BAND_STEREO_WIDTH, MIN_BAND_THRESHOLD_DB,
    MIN_CROSSOVER_FREQ_HZ, MIN_CROSSOVER_SEPARATION_HZ, MULTIBAND_COUNT,
    NYQUIST_CROSSOVER_MAX_RATIO,
};
pub use pitch_time_stretch::{
    process_pitch_time_stretch, validate_pitch_time_budget, PitchTimeAlgorithm,
    PitchTimeStretchConfig, PitchTimeStretchReport, PitchTimeStretchResult,
    ALLOWED_PITCH_TIME_FFT_SIZES, DEFAULT_PITCH_TIME_FFT_SIZE, MAX_PITCH_TIME_CHANNELS,
    MAX_PITCH_TIME_INPUT_SAMPLES, MAX_PITCH_TIME_OUTPUT_SAMPLES, MAX_PITCH_TIME_SHIFT_SEMITONES,
    MAX_PITCH_TIME_STRETCH_RATIO, MAX_PITCH_TIME_TRANSIENT_SENSITIVITY,
    MIN_PITCH_TIME_SHIFT_SEMITONES, MIN_PITCH_TIME_STRETCH_RATIO,
    MIN_PITCH_TIME_TRANSIENT_SENSITIVITY,
};
pub use presets::{
    builtin_audio_dsp_presets, find_audio_dsp_preset_by_slug, find_builtin_audio_dsp_preset,
    AudioDspPreset, AudioDspPresetId,
};
pub use spatial_surround_panner::{
    compute_speaker_gains, evaluate_trajectory, folddown_to_stereo_and_mono,
    render_binaural_spatial, render_spatial_surround, validate_spatial_budget,
    BinauralRenderReport, BinauralRenderResult, FolddownReport, FolddownResult,
    SpatialChannelLayout, SpatialPannerConfig, SpatialPannerReport, SpatialPannerResult,
    SpatialPosition, SpatialTrajectory, HEAD_RADIUS_M, ITU_BS775_COEFF, LFE_CROSSOVER_HZ,
    MAX_LFE_CROSSOVER_HZ, MAX_LFE_SEND_DB, MAX_SPATIAL_CHANNELS, MAX_SPATIAL_OUTPUT_SAMPLES,
    MIN_LFE_CROSSOVER_HZ, MIN_LFE_SEND_DB, SPEED_OF_SOUND_M_S,
};
pub use spectral_denoise::{
    estimate_noise_profile, restore_voice_pcm, DeEsserConfig, DePlosiveConfig, HumRemovalConfig,
    NoiseProfile, PowerLineFrequency, SpectralDenoiseConfig, VoiceRestorationConfig,
    VoiceRestorationReport, VoiceRestorationResult, DEFAULT_RESTORE_FFT_SIZE,
    MAX_AUTO_NOISE_PERCENTILE, MAX_RESTORE_CHANNELS, MAX_RESTORE_FFT_SIZE, MAX_RESTORE_SAMPLES,
    MAX_SENSITIVITY, MAX_SMOOTHING, MAX_SPECTRAL_FLOOR_DB, MAX_SPECTRAL_REDUCTION_DB,
    MIN_AUTO_NOISE_PERCENTILE, MIN_RESTORE_FFT_SIZE, MIN_SENSITIVITY, MIN_SMOOTHING,
    MIN_SPECTRAL_FLOOR_DB, MIN_SPECTRAL_REDUCTION_DB,
};
pub use stem_export::{
    apply_lufs_and_true_peak_limiter, builtin_stem_delivery_presets, check_pcm_buffer_budget,
    check_riff_wav_byte_limit, classify_track_role, decode_wav_pcm, encode_wav_pcm,
    evaluate_ducking_gain, find_stem_delivery_preset, format_csv_number, is_track_active,
    linear_stereo_pan_gains, measure_stereo_loudness, measure_true_peak_4x_linear,
    mix_stem_role_pcm, ms_to_frames_checked, normalize_neg_zero_f32, normalize_neg_zero_f64,
    redact_checksheet_for_export, redact_local_paths, render_checksheet_csv,
    render_checksheet_json, render_checksheet_markdown, resample_stereo_linear,
    resolve_and_validate_filenames, sanitize_csv_cell, sanitize_markdown_cell,
    validate_safe_filename, validate_sample_rate, validate_stem_export_config, LoudnessMeasurement,
    ResolvedStemFilenames, StemBitDepth, StemCheckSheet, StemCheckSheetFormat, StemClipInput,
    StemDeliveryPreset, StemDuckingMode, StemDuckingWindow, StemExportConfig, StemMixContext,
    StemPresetId, StemRenderReport, StemRole, StemSoloPolicy, StemTrackInput, StereoPcmBuffer,
    TrackClassification, DEFAULT_CHECKSHEET_BASE_NAME, DEFAULT_FADER_CUTOFF_DB,
    DEFAULT_LUFS_TOLERANCE_DB, DEFAULT_MAX_STEM_BUFFER_BYTES, DEFAULT_SILENCE_PEAK_THRESHOLD,
    DEFAULT_STEM_FILENAME_TEMPLATE, DEFAULT_STEM_SAMPLE_RATE_HZ, RIFF_HEADER_AFTER_RIFF_SIZE,
    RIFF_MAX_DATA_BYTES, RIFF_MAX_FILE_BYTES, STEM_CHECKSHEET_SCHEMA_VERSION,
};

pub const DEFAULT_SAMPLE_RATE_HZ: u32 = 48_000;
pub const MIN_SAMPLE_RATE_HZ: u32 = 8_000;
pub const MAX_SAMPLE_RATE_HZ: u32 = 192_000;

pub const MIN_EQ_FREQ_HZ: f64 = 20.0;
pub const MAX_EQ_FREQ_HZ: f64 = 20_000.0;
pub const MIN_EQ_GAIN_DB: f64 = -24.0;
pub const MAX_EQ_GAIN_DB: f64 = 24.0;
pub const MIN_EQ_Q: f64 = 0.1;
pub const MAX_EQ_Q: f64 = 18.0;

pub const MIN_OUTPUT_GAIN_DB: f64 = -48.0;
pub const MAX_OUTPUT_GAIN_DB: f64 = 24.0;

pub const MIN_PITCH_SEMITONES: f64 = -12.0;
pub const MAX_PITCH_SEMITONES: f64 = 12.0;
pub const MIN_TIME_STRETCH: f64 = 0.5;
pub const MAX_TIME_STRETCH: f64 = 2.0;

pub const MIN_AUTOMATION_VOLUME_DB: f64 = -96.0;
pub const MAX_AUTOMATION_VOLUME_DB: f64 = 24.0;

const MIN_DB_FLOOR: f64 = -120.0;
const MAX_DB_CEILING: f64 = 120.0;
const MAX_LINEAR_GAIN: f64 = 1_000_000.0;

#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum AudioDspError {
    #[error("Invalid audio DSP configuration: {0}")]
    InvalidConfig(String),
    #[error("Audio DSP preset not found: {0}")]
    PresetNotFound(String),
    #[error("Audio media engine unavailable: {0}")]
    EngineUnavailable(String),
    #[error("Audio processing failed: {0}")]
    ProcessingFailed(String),
}

/// Filter topology for each band in the 6-band parametric equalizer.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EqBandType {
    HighPass,
    LowShelf,
    Peak,
    HighShelf,
}

/// Single band within the 6-band parametric EQ.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct EqBand {
    pub enabled: bool,
    pub band_type: EqBandType,
    pub frequency_hz: f64,
    pub gain_db: f64,
    pub q: f64,
}

impl Default for EqBand {
    fn default() -> Self {
        Self {
            enabled: false,
            band_type: EqBandType::Peak,
            frequency_hz: 1_000.0,
            gain_db: 0.0,
            q: 1.0,
        }
    }
}

impl EqBand {
    pub fn high_pass(frequency_hz: f64, q: f64, enabled: bool) -> Self {
        Self {
            enabled,
            band_type: EqBandType::HighPass,
            frequency_hz,
            gain_db: 0.0,
            q,
        }
    }

    pub fn low_shelf(frequency_hz: f64, gain_db: f64, q: f64, enabled: bool) -> Self {
        Self {
            enabled,
            band_type: EqBandType::LowShelf,
            frequency_hz,
            gain_db,
            q,
        }
    }

    pub fn peak(frequency_hz: f64, gain_db: f64, q: f64, enabled: bool) -> Self {
        Self {
            enabled,
            band_type: EqBandType::Peak,
            frequency_hz,
            gain_db,
            q,
        }
    }

    pub fn high_shelf(frequency_hz: f64, gain_db: f64, q: f64, enabled: bool) -> Self {
        Self {
            enabled,
            band_type: EqBandType::HighShelf,
            frequency_hz,
            gain_db,
            q,
        }
    }

    pub fn is_effective(&self) -> bool {
        if !self.enabled
            || !self.frequency_hz.is_finite()
            || self.frequency_hz <= 0.0
            || !self.q.is_finite()
            || self.q <= 0.0
            || !self.gain_db.is_finite()
        {
            return false;
        }
        match self.band_type {
            EqBandType::HighPass => true,
            EqBandType::LowShelf | EqBandType::Peak | EqBandType::HighShelf => {
                self.gain_db.abs() > 1e-4
            }
        }
    }

    pub fn validate(&self, band_index: usize, nyquist_hz: f64) -> Result<(), AudioDspError> {
        if !nyquist_hz.is_finite() || nyquist_hz <= 0.0 {
            return Err(AudioDspError::InvalidConfig(format!(
                "eq.bands[{band_index}] nyquist_hz must be finite and > 0"
            )));
        }
        let max_freq = MAX_EQ_FREQ_HZ.min(nyquist_hz * 0.95);
        if !max_freq.is_finite() || max_freq < MIN_EQ_FREQ_HZ {
            return Err(AudioDspError::InvalidConfig(format!(
                "eq.bands[{band_index}] nyquist_hz ({nyquist_hz}) is too low for minimum EQ frequency {MIN_EQ_FREQ_HZ} Hz"
            )));
        }
        validate_range(
            &format!("eq.bands[{band_index}].frequency_hz"),
            self.frequency_hz,
            MIN_EQ_FREQ_HZ,
            max_freq,
        )?;
        validate_range(
            &format!("eq.bands[{band_index}].gain_db"),
            self.gain_db,
            MIN_EQ_GAIN_DB,
            MAX_EQ_GAIN_DB,
        )?;
        validate_range(
            &format!("eq.bands[{band_index}].q"),
            self.q,
            MIN_EQ_Q,
            MAX_EQ_Q,
        )?;
        Ok(())
    }
}

/// Fairlight-style 6-band parametric equalizer:
/// `[0] HPF`, `[1] LowShelf`, `[2] Peak Low-Mid`, `[3] Peak Mid`,
/// `[4] Peak High-Mid`, `[5] HighShelf`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ParametricEq6Band {
    pub enabled: bool,
    pub bands: [EqBand; 6],
}

impl Default for ParametricEq6Band {
    fn default() -> Self {
        Self {
            enabled: false,
            bands: [
                EqBand::high_pass(80.0, 0.707, false),
                EqBand::low_shelf(120.0, 0.0, 0.707, true),
                EqBand::peak(400.0, 0.0, 1.0, true),
                EqBand::peak(1_500.0, 0.0, 1.0, true),
                EqBand::peak(4_500.0, 0.0, 1.0, true),
                EqBand::high_shelf(10_000.0, 0.0, 0.707, true),
            ],
        }
    }
}

impl ParametricEq6Band {
    pub fn high_pass(&self) -> &EqBand {
        &self.bands[0]
    }

    pub fn high_pass_mut(&mut self) -> &mut EqBand {
        &mut self.bands[0]
    }

    pub fn low_shelf(&self) -> &EqBand {
        &self.bands[1]
    }

    pub fn low_shelf_mut(&mut self) -> &mut EqBand {
        &mut self.bands[1]
    }

    pub fn peak_low_mid(&self) -> &EqBand {
        &self.bands[2]
    }

    pub fn peak_low_mid_mut(&mut self) -> &mut EqBand {
        &mut self.bands[2]
    }

    pub fn peak_mid(&self) -> &EqBand {
        &self.bands[3]
    }

    pub fn peak_mid_mut(&mut self) -> &mut EqBand {
        &mut self.bands[3]
    }

    pub fn peak_high_mid(&self) -> &EqBand {
        &self.bands[4]
    }

    pub fn peak_high_mid_mut(&mut self) -> &mut EqBand {
        &mut self.bands[4]
    }

    pub fn high_shelf(&self) -> &EqBand {
        &self.bands[5]
    }

    pub fn high_shelf_mut(&mut self) -> &mut EqBand {
        &mut self.bands[5]
    }

    pub fn validate(&self, sample_rate_hz: u32) -> Result<(), AudioDspError> {
        if !(MIN_SAMPLE_RATE_HZ..=MAX_SAMPLE_RATE_HZ).contains(&sample_rate_hz) {
            return Err(AudioDspError::InvalidConfig(format!(
                "sample_rate_hz ({sample_rate_hz}) must be within {MIN_SAMPLE_RATE_HZ}..={MAX_SAMPLE_RATE_HZ}"
            )));
        }
        let expected_types = [
            EqBandType::HighPass,
            EqBandType::LowShelf,
            EqBandType::Peak,
            EqBandType::Peak,
            EqBandType::Peak,
            EqBandType::HighShelf,
        ];
        let nyquist_hz = f64::from(sample_rate_hz) * 0.5;
        for (idx, (band, expected)) in self.bands.iter().zip(expected_types).enumerate() {
            if band.band_type != expected {
                return Err(AudioDspError::InvalidConfig(format!(
                    "eq.bands[{idx}] must have type {expected:?}, got {:?}",
                    band.band_type
                )));
            }
            band.validate(idx, nyquist_hz)?;
        }
        Ok(())
    }
}

/// Downward dynamic range compressor configuration.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct CompressorConfig {
    pub enabled: bool,
    pub threshold_db: f64,
    pub ratio: f64,
    pub attack_ms: f64,
    pub release_ms: f64,
    pub knee_db: f64,
    pub makeup_gain_db: f64,
    pub mix: f64,
}

impl Default for CompressorConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            threshold_db: -18.0,
            ratio: 3.0,
            attack_ms: 10.0,
            release_ms: 120.0,
            knee_db: 6.0,
            makeup_gain_db: 0.0,
            mix: 1.0,
        }
    }
}

impl CompressorConfig {
    pub fn validate(&self) -> Result<(), AudioDspError> {
        validate_range(
            "dynamics.compressor.threshold_db",
            self.threshold_db,
            -60.0,
            0.0,
        )?;
        validate_range("dynamics.compressor.ratio", self.ratio, 1.0, 20.0)?;
        validate_range("dynamics.compressor.attack_ms", self.attack_ms, 0.1, 500.0)?;
        validate_range(
            "dynamics.compressor.release_ms",
            self.release_ms,
            5.0,
            5_000.0,
        )?;
        validate_range("dynamics.compressor.knee_db", self.knee_db, 0.0, 18.0)?;
        validate_range(
            "dynamics.compressor.makeup_gain_db",
            self.makeup_gain_db,
            0.0,
            24.0,
        )?;
        validate_range("dynamics.compressor.mix", self.mix, 0.0, 1.0)?;
        Ok(())
    }
}

/// Lookahead brickwall peak limiter configuration.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct LimiterConfig {
    pub enabled: bool,
    pub ceiling_db: f64,
    pub attack_ms: f64,
    pub release_ms: f64,
}

impl Default for LimiterConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            ceiling_db: -1.0,
            attack_ms: 5.0,
            release_ms: 50.0,
        }
    }
}

impl LimiterConfig {
    pub fn validate(&self) -> Result<(), AudioDspError> {
        validate_range("dynamics.limiter.ceiling_db", self.ceiling_db, -24.0, 0.0)?;
        validate_range("dynamics.limiter.attack_ms", self.attack_ms, 0.1, 80.0)?;
        validate_range("dynamics.limiter.release_ms", self.release_ms, 1.0, 2_000.0)?;
        Ok(())
    }
}

/// Downward noise gate configuration for attenuating low-level background noise or breaths.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct NoiseGateConfig {
    pub enabled: bool,
    pub threshold_db: f64,
    pub ratio: f64,
    pub attack_ms: f64,
    pub release_ms: f64,
    pub range_db: f64,
}

impl Default for NoiseGateConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            threshold_db: -42.0,
            ratio: 4.0,
            attack_ms: 5.0,
            release_ms: 100.0,
            range_db: -24.0,
        }
    }
}

impl NoiseGateConfig {
    pub fn validate(&self) -> Result<(), AudioDspError> {
        validate_range(
            "dynamics.noise_gate.threshold_db",
            self.threshold_db,
            -80.0,
            0.0,
        )?;
        validate_range("dynamics.noise_gate.ratio", self.ratio, 1.0, 20.0)?;
        validate_range("dynamics.noise_gate.attack_ms", self.attack_ms, 0.1, 500.0)?;
        validate_range(
            "dynamics.noise_gate.release_ms",
            self.release_ms,
            5.0,
            5_000.0,
        )?;
        validate_range("dynamics.noise_gate.range_db", self.range_db, -90.0, 0.0)?;
        Ok(())
    }
}

/// Combined dynamics section: input noise gate, compressor, and output limiter.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct DynamicsConfig {
    pub noise_gate: NoiseGateConfig,
    pub compressor: CompressorConfig,
    pub limiter: LimiterConfig,
}

impl DynamicsConfig {
    pub fn validate(&self) -> Result<(), AudioDspError> {
        self.noise_gate.validate()?;
        self.compressor.validate()?;
        self.limiter.validate()?;
        Ok(())
    }
}

/// FFT-based broadband noise reduction configuration.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct NoiseReductionConfig {
    pub enabled: bool,
    pub reduction_db: f64,
    pub noise_floor_db: f64,
    pub track_noise: bool,
}

impl Default for NoiseReductionConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            reduction_db: 12.0,
            noise_floor_db: -45.0,
            track_noise: false,
        }
    }
}

impl NoiseReductionConfig {
    pub fn validate(&self) -> Result<(), AudioDspError> {
        validate_range(
            "noise_reduction.reduction_db",
            self.reduction_db,
            0.01,
            48.0,
        )?;
        validate_range(
            "noise_reduction.noise_floor_db",
            self.noise_floor_db,
            -80.0,
            -20.0,
        )?;
        Ok(())
    }
}

/// Algorithmic room/hall reverb configuration rendered via multi-tap reflection network.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ReverbConfig {
    pub enabled: bool,
    pub room_size: f64,
    pub decay_sec: f64,
    pub pre_delay_ms: f64,
    pub damping: f64,
    pub wet_mix: f64,
}

impl Default for ReverbConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            room_size: 0.45,
            decay_sec: 1.2,
            pre_delay_ms: 20.0,
            damping: 0.4,
            wet_mix: 0.28,
        }
    }
}

impl ReverbConfig {
    pub fn validate(&self) -> Result<(), AudioDspError> {
        validate_range("spatial.reverb.room_size", self.room_size, 0.0, 1.0)?;
        validate_range("spatial.reverb.decay_sec", self.decay_sec, 0.1, 4.0)?;
        validate_range("spatial.reverb.pre_delay_ms", self.pre_delay_ms, 0.0, 150.0)?;
        validate_range("spatial.reverb.damping", self.damping, 0.0, 1.0)?;
        validate_range("spatial.reverb.wet_mix", self.wet_mix, 0.0, 1.0)?;
        Ok(())
    }
}

/// Multi-tap feedback echo / delay configuration.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct DelayConfig {
    pub enabled: bool,
    pub delay_ms: f64,
    pub feedback: f64,
    pub wet_mix: f64,
}

impl Default for DelayConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            delay_ms: 240.0,
            feedback: 0.35,
            wet_mix: 0.25,
        }
    }
}

impl DelayConfig {
    pub fn validate(&self) -> Result<(), AudioDspError> {
        validate_range("spatial.delay.delay_ms", self.delay_ms, 5.0, 2_000.0)?;
        validate_range("spatial.delay.feedback", self.feedback, 0.0, 0.9)?;
        validate_range("spatial.delay.wet_mix", self.wet_mix, 0.0, 1.0)?;
        Ok(())
    }
}

/// Combined spatial effects section.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct SpatialConfig {
    pub reverb: ReverbConfig,
    pub delay: DelayConfig,
}

impl SpatialConfig {
    pub fn validate(&self) -> Result<(), AudioDspError> {
        self.reverb.validate()?;
        self.delay.validate()?;
        Ok(())
    }
}

/// Pitch shift (in semitones) and independent time stretch (playback tempo multiplier:
/// `1.0` = original speed, `> 1.0` = faster / shorter duration, `< 1.0` = slower / longer duration).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct PitchTimeConfig {
    pub enabled: bool,
    pub pitch_semitones: f64,
    pub time_stretch: f64,
}

impl Default for PitchTimeConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            pitch_semitones: 0.0,
            time_stretch: 1.0,
        }
    }
}

impl PitchTimeConfig {
    pub fn validate(&self) -> Result<(), AudioDspError> {
        validate_range(
            "pitch_time.pitch_semitones",
            self.pitch_semitones,
            MIN_PITCH_SEMITONES,
            MAX_PITCH_SEMITONES,
        )?;
        validate_range(
            "pitch_time.time_stretch",
            self.time_stretch,
            MIN_TIME_STRETCH,
            MAX_TIME_STRETCH,
        )?;
        Ok(())
    }
}

/// Single automation keyframe at timestamp `time_ms`.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct AutomationPoint {
    pub time_ms: u64,
    pub value: f64,
}

/// Time-varying automation curve evaluated via piecewise linear interpolation.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct AutomationCurve {
    pub enabled: bool,
    pub points: Vec<AutomationPoint>,
}

impl AutomationCurve {
    pub fn new(points: Vec<AutomationPoint>) -> Self {
        Self {
            enabled: !points.is_empty(),
            points,
        }
    }

    pub fn validate(&self, label: &str, min_val: f64, max_val: f64) -> Result<(), AudioDspError> {
        validate_bounds(label, min_val, max_val)?;
        if self.enabled && self.points.is_empty() {
            return Err(AudioDspError::InvalidConfig(format!(
                "{label} is enabled but has no automation points"
            )));
        }
        let mut prev_time: Option<u64> = None;
        for (idx, pt) in self.points.iter().enumerate() {
            validate_range(
                &format!("{label}.points[{idx}].value"),
                pt.value,
                min_val,
                max_val,
            )?;
            if let Some(prev) = prev_time {
                if pt.time_ms <= prev {
                    return Err(AudioDspError::InvalidConfig(format!(
                        "{label}.points[{idx}].time_ms ({}) must be strictly greater than previous ({prev})",
                        pt.time_ms
                    )));
                }
            }
            prev_time = Some(pt.time_ms);
        }
        Ok(())
    }

    /// Evaluates the curve at `time_ms` using clamped piecewise linear interpolation.
    ///
    /// Tolerates unvalidated inputs (unsorted timestamps, duplicate timestamps, and
    /// non-finite values): non-finite points are excluded, remaining points are ordered
    /// stably by timestamp (keeping the last entry for duplicate timestamps), and `None`
    /// is returned when no finite points exist.
    pub fn evaluate_at_ms(&self, time_ms: u64) -> Option<f64> {
        if !self.enabled || self.points.is_empty() {
            return None;
        }
        let fast_ok = self.points.iter().all(|pt| pt.value.is_finite())
            && self.points.windows(2).all(|w| w[0].time_ms < w[1].time_ms);
        if fast_ok {
            return evaluate_sorted_finite_curve(&self.points, time_ms);
        }

        let mut cleaned: Vec<AutomationPoint> = self
            .points
            .iter()
            .copied()
            .filter(|pt| pt.value.is_finite())
            .collect();
        if cleaned.is_empty() {
            return None;
        }
        cleaned.sort_by_key(|pt| pt.time_ms);
        // Collapse duplicate timestamps keeping the latest entry.
        let mut deduped: Vec<AutomationPoint> = Vec::with_capacity(cleaned.len());
        for pt in cleaned {
            if let Some(last) = deduped.last_mut() {
                if last.time_ms == pt.time_ms {
                    *last = pt;
                    continue;
                }
            }
            deduped.push(pt);
        }
        evaluate_sorted_finite_curve(&deduped, time_ms)
    }
}

fn evaluate_sorted_finite_curve(points: &[AutomationPoint], time_ms: u64) -> Option<f64> {
    let first = *points.first()?;
    if time_ms <= first.time_ms || points.len() == 1 {
        return first
            .value
            .is_finite()
            .then_some(normalize_zero(first.value));
    }
    let last = points[points.len() - 1];
    if time_ms >= last.time_ms {
        return last.value.is_finite().then_some(normalize_zero(last.value));
    }
    for window in points.windows(2) {
        let a = window[0];
        let b = window[1];
        if time_ms >= a.time_ms && time_ms <= b.time_ms {
            if time_ms == a.time_ms {
                return a.value.is_finite().then_some(normalize_zero(a.value));
            }
            if time_ms == b.time_ms {
                return b.value.is_finite().then_some(normalize_zero(b.value));
            }
            if a.value == b.value {
                return a.value.is_finite().then_some(normalize_zero(a.value));
            }
            let span = (b.time_ms - a.time_ms) as f64;
            if span <= 0.0 {
                return b.value.is_finite().then_some(normalize_zero(b.value));
            }
            let t = ((time_ms - a.time_ms) as f64 / span).clamp(0.0, 1.0);
            // Convex combination prevents `b.value - a.value` overflow on wide finite ranges.
            let val = a.value * (1.0 - t) + b.value * t;
            return val.is_finite().then_some(normalize_zero(val));
        }
    }
    last.value.is_finite().then_some(normalize_zero(last.value))
}

/// Complete non-destructive Fairlight-grade audio DSP chain for a clip, track, or master bus.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct AudioDspChain {
    pub enabled: bool,
    pub sample_rate_hz: u32,
    pub eq: ParametricEq6Band,
    pub noise_reduction: NoiseReductionConfig,
    pub dynamics: DynamicsConfig,
    pub spatial: SpatialConfig,
    pub pitch_time: PitchTimeConfig,
    pub volume_automation: AutomationCurve,
    pub pan_automation: AutomationCurve,
    pub output_gain_db: f64,
}

impl Default for AudioDspChain {
    fn default() -> Self {
        Self {
            enabled: true,
            sample_rate_hz: DEFAULT_SAMPLE_RATE_HZ,
            eq: ParametricEq6Band::default(),
            noise_reduction: NoiseReductionConfig::default(),
            dynamics: DynamicsConfig::default(),
            spatial: SpatialConfig::default(),
            pitch_time: PitchTimeConfig::default(),
            volume_automation: AutomationCurve::default(),
            pan_automation: AutomationCurve::default(),
            output_gain_db: 0.0,
        }
    }
}

impl AudioDspChain {
    pub fn validate(&self) -> Result<(), AudioDspError> {
        if self.sample_rate_hz < MIN_SAMPLE_RATE_HZ || self.sample_rate_hz > MAX_SAMPLE_RATE_HZ {
            return Err(AudioDspError::InvalidConfig(format!(
                "sample_rate_hz ({}) must be within {MIN_SAMPLE_RATE_HZ}..={MAX_SAMPLE_RATE_HZ}",
                self.sample_rate_hz
            )));
        }
        self.eq.validate(self.sample_rate_hz)?;
        self.noise_reduction.validate()?;
        self.dynamics.validate()?;
        self.spatial.validate()?;
        self.pitch_time.validate()?;
        self.volume_automation.validate(
            "volume_automation",
            MIN_AUTOMATION_VOLUME_DB,
            MAX_AUTOMATION_VOLUME_DB,
        )?;
        self.pan_automation.validate("pan_automation", -1.0, 1.0)?;
        validate_range(
            "output_gain_db",
            self.output_gain_db,
            MIN_OUTPUT_GAIN_DB,
            MAX_OUTPUT_GAIN_DB,
        )?;
        Ok(())
    }
}

fn normalize_zero(value: f64) -> f64 {
    if value == 0.0 {
        0.0
    } else {
        value
    }
}

pub(crate) fn db_to_linear(db: f64) -> f64 {
    if db.is_nan() || db == f64::NEG_INFINITY {
        return 0.0;
    }
    if db == f64::INFINITY || db >= MAX_DB_CEILING {
        return MAX_LINEAR_GAIN;
    }
    let lin = 10.0_f64.powf(db / 20.0);
    if !lin.is_finite() {
        MAX_LINEAR_GAIN
    } else {
        normalize_zero(lin.min(MAX_LINEAR_GAIN))
    }
}

pub(crate) fn linear_to_db(linear: f64) -> f64 {
    if linear.is_nan() || linear <= 1e-6 {
        MIN_DB_FLOOR
    } else if linear.is_infinite() {
        MAX_DB_CEILING
    } else {
        normalize_zero((20.0 * linear.log10()).clamp(MIN_DB_FLOOR, MAX_DB_CEILING))
    }
}

fn validate_bounds(field: &str, min: f64, max: f64) -> Result<(), AudioDspError> {
    if !min.is_finite() || !max.is_finite() || min > max {
        return Err(AudioDspError::InvalidConfig(format!(
            "{field} validation bounds are invalid ({min}..={max})"
        )));
    }
    Ok(())
}

fn validate_range(field: &str, value: f64, min: f64, max: f64) -> Result<(), AudioDspError> {
    validate_bounds(field, min, max)?;
    if !value.is_finite() {
        return Err(AudioDspError::InvalidConfig(format!(
            "{field} must be a finite number"
        )));
    }
    if value < min || value > max {
        return Err(AudioDspError::InvalidConfig(format!(
            "{field} ({value}) must be within {min}..={max}"
        )));
    }
    Ok(())
}
