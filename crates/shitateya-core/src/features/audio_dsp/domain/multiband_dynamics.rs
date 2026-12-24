use std::f64::consts::{FRAC_1_SQRT_2, PI};

use serde::{Deserialize, Serialize};

use super::{
    db_to_linear, linear_to_db, normalize_zero, validate_range, AudioDspError, MAX_SAMPLE_RATE_HZ,
    MIN_SAMPLE_RATE_HZ,
};

/// Number of frequency bands in the Linkwitz-Riley 4-band multiband processor.
pub const MULTIBAND_COUNT: usize = 4;

/// Default crossover frequencies `[Low/LowMid, LowMid/HighMid, HighMid/High]` in Hz.
pub const DEFAULT_CROSSOVER_HZ: [f64; 3] = [120.0, 1200.0, 6000.0];

/// Strict lower bound for crossover frequencies (Hz).
pub const MIN_CROSSOVER_FREQ_HZ: f64 = 20.0;

/// Minimum spacing required between adjacent crossover frequencies (Hz).
pub const MIN_CROSSOVER_SEPARATION_HZ: f64 = 50.0;

/// Upper bound ratio relative to sample rate (`f2 < 0.45 * sample_rate_hz`).
pub const NYQUIST_CROSSOVER_MAX_RATIO: f64 = 0.45;

/// Minimum and maximum supported channel counts (mono or stereo).
pub const MAX_MULTIBAND_CHANNELS: usize = 2;

/// Maximum interleaved input sample count (~10 min stereo at 48 kHz).
pub const MAX_MULTIBAND_INPUT_SAMPLES: usize = 48_000 * 600 * 2;

pub const MIN_BAND_THRESHOLD_DB: f64 = -60.0;
pub const MAX_BAND_THRESHOLD_DB: f64 = 0.0;
pub const MIN_BAND_RATIO: f64 = 1.0;
pub const MAX_BAND_RATIO: f64 = 20.0;
pub const MIN_BAND_KNEE_DB: f64 = 0.0;
pub const MAX_BAND_KNEE_DB: f64 = 24.0;
pub const MIN_BAND_ATTACK_MS: f64 = 0.5;
pub const MAX_BAND_ATTACK_MS: f64 = 200.0;
pub const MIN_BAND_RELEASE_MS: f64 = 10.0;
pub const MAX_BAND_RELEASE_MS: f64 = 1500.0;
pub const MIN_BAND_MAKEUP_GAIN_DB: f64 = -12.0;
pub const MAX_BAND_MAKEUP_GAIN_DB: f64 = 12.0;
pub const MIN_BAND_STEREO_WIDTH: f64 = 0.0;
pub const MAX_BAND_STEREO_WIDTH: f64 = 2.0;

const CORR_ENERGY_EPS: f64 = 1e-24;
const SILENCE_RMS_DBFS: f64 = -120.0;

/// Configuration for a single frequency band in the 4-band dynamics processor.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct BandDynamicsConfig {
    pub threshold_db: f64,
    pub ratio: f64,
    pub knee_db: f64,
    pub attack_ms: f64,
    pub release_ms: f64,
    pub makeup_gain_db: f64,
    pub stereo_width: f64,
    pub solo: bool,
    pub mute: bool,
    pub bypass: bool,
}

impl Default for BandDynamicsConfig {
    fn default() -> Self {
        Self {
            threshold_db: 0.0,
            ratio: 1.0,
            knee_db: 6.0,
            attack_ms: 10.0,
            release_ms: 100.0,
            makeup_gain_db: 0.0,
            stereo_width: 1.0,
            solo: false,
            mute: false,
            bypass: false,
        }
    }
}

impl BandDynamicsConfig {
    pub fn validate(&self, band_index: usize) -> Result<(), AudioDspError> {
        let prefix = format!("bands[{band_index}]");
        validate_range(
            &format!("{prefix}.threshold_db"),
            self.threshold_db,
            MIN_BAND_THRESHOLD_DB,
            MAX_BAND_THRESHOLD_DB,
        )?;
        validate_range(
            &format!("{prefix}.ratio"),
            self.ratio,
            MIN_BAND_RATIO,
            MAX_BAND_RATIO,
        )?;
        validate_range(
            &format!("{prefix}.knee_db"),
            self.knee_db,
            MIN_BAND_KNEE_DB,
            MAX_BAND_KNEE_DB,
        )?;
        validate_range(
            &format!("{prefix}.attack_ms"),
            self.attack_ms,
            MIN_BAND_ATTACK_MS,
            MAX_BAND_ATTACK_MS,
        )?;
        validate_range(
            &format!("{prefix}.release_ms"),
            self.release_ms,
            MIN_BAND_RELEASE_MS,
            MAX_BAND_RELEASE_MS,
        )?;
        validate_range(
            &format!("{prefix}.makeup_gain_db"),
            self.makeup_gain_db,
            MIN_BAND_MAKEUP_GAIN_DB,
            MAX_BAND_MAKEUP_GAIN_DB,
        )?;
        validate_range(
            &format!("{prefix}.stereo_width"),
            self.stereo_width,
            MIN_BAND_STEREO_WIDTH,
            MAX_BAND_STEREO_WIDTH,
        )?;
        Ok(())
    }
}

/// Complete configuration for the 4-band Linkwitz-Riley LR4 multiband dynamics engine.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct MultibandDynamicsConfig {
    pub crossover_hz: [f64; 3],
    pub bands: [BandDynamicsConfig; MULTIBAND_COUNT],
    pub dry_wet_mix: f64,
    pub output_ceiling_linear: Option<f64>,
}

impl Default for MultibandDynamicsConfig {
    fn default() -> Self {
        Self {
            crossover_hz: DEFAULT_CROSSOVER_HZ,
            bands: [
                BandDynamicsConfig::default(),
                BandDynamicsConfig::default(),
                BandDynamicsConfig::default(),
                BandDynamicsConfig::default(),
            ],
            dry_wet_mix: 1.0,
            output_ceiling_linear: None,
        }
    }
}

impl MultibandDynamicsConfig {
    pub fn validate(&self, sample_rate_hz: u32) -> Result<(), AudioDspError> {
        validate_sample_rate(sample_rate_hz)?;
        validate_crossovers(sample_rate_hz, self.crossover_hz)?;
        for (idx, band) in self.bands.iter().enumerate() {
            band.validate(idx)?;
        }
        validate_range("dry_wet_mix", self.dry_wet_mix, 0.0, 1.0)?;
        if let Some(ceiling) = self.output_ceiling_linear {
            if !ceiling.is_finite() || ceiling <= 0.0 || ceiling > 1.0 {
                return Err(AudioDspError::InvalidConfig(format!(
                    "output_ceiling_linear ({ceiling}) must be finite and within (0.0, 1.0]"
                )));
            }
        }
        Ok(())
    }
}

/// Per-band telemetry returned in [`MultibandDynamicsReport`].
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct BandDynamicsMetrics {
    pub peak_gain_reduction_db: f64,
    pub rms_in_dbfs: f64,
    pub rms_out_dbfs: f64,
    pub stereo_correlation: f64,
}

/// Aggregate telemetry produced alongside processed PCM samples.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MultibandDynamicsReport {
    pub sample_rate_hz: u32,
    pub channels: usize,
    pub input_frames: usize,
    pub output_frames: usize,
    pub crossover_hz: [f64; 3],
    pub dry_wet_mix: f64,
    pub limiter_engaged: bool,
    pub input_rms_dbfs: f64,
    pub output_rms_dbfs: f64,
    pub peak_linear: f64,
    pub bands: [BandDynamicsMetrics; MULTIBAND_COUNT],
}

/// Interleaved `f32` PCM output paired with its multiband processing report.
#[derive(Debug, Clone, PartialEq)]
pub struct MultibandDynamicsResult {
    pub samples: Vec<f32>,
    pub report: MultibandDynamicsReport,
}

/// Phase-aligned 4-band Linkwitz-Riley 4th-order (LR4) crossover splitter.
///
/// Topology (balanced binary tree):
/// 1. Split input at `f1` into `low_mid` (`LP4(f1)`) and `mid_high` (`HP4(f1)`).
/// 2. Apply `AP2(f2)` to `low_mid` and split at `f0` into Band 0 (Low) and Band 1 (Low-Mid).
/// 3. Apply `AP2(f0)` to `mid_high` and split at `f2` into Band 2 (High-Mid) and Band 3 (High).
///
/// The un-modified sum of all four bands equals `AP2(f0) * AP2(f1) * AP2(f2) * input`,
/// yielding a flat `0.0 dB` all-pass magnitude response from DC to near Nyquist.
#[derive(Debug, Clone)]
pub struct LinkwitzRiley4BandSplitter {
    sample_rate_hz: u32,
    crossover_hz: [f64; 3],
    mid_lp: Lr4Section,
    mid_hp: Lr4Section,
    low_branch_ap: Biquad,
    high_branch_ap: Biquad,
    low_lp: Lr4Section,
    low_hp: Lr4Section,
    hi_lp: Lr4Section,
    hi_hp: Lr4Section,
}

impl LinkwitzRiley4BandSplitter {
    pub fn new(sample_rate_hz: u32, crossover_hz: [f64; 3]) -> Result<Self, AudioDspError> {
        validate_sample_rate(sample_rate_hz)?;
        validate_crossovers(sample_rate_hz, crossover_hz)?;
        let sr = f64::from(sample_rate_hz);
        let [f0, f1, f2] = crossover_hz;
        Ok(Self {
            sample_rate_hz,
            crossover_hz: [normalize_zero(f0), normalize_zero(f1), normalize_zero(f2)],
            mid_lp: Lr4Section::lowpass(f1, sr),
            mid_hp: Lr4Section::highpass(f1, sr),
            low_branch_ap: Biquad::allpass_butterworth(f2, sr),
            high_branch_ap: Biquad::allpass_butterworth(f0, sr),
            low_lp: Lr4Section::lowpass(f0, sr),
            low_hp: Lr4Section::highpass(f0, sr),
            hi_lp: Lr4Section::lowpass(f2, sr),
            hi_hp: Lr4Section::highpass(f2, sr),
        })
    }

    pub fn sample_rate_hz(&self) -> u32 {
        self.sample_rate_hz
    }

    pub fn crossover_hz(&self) -> [f64; 3] {
        self.crossover_hz
    }

    pub fn reset(&mut self) {
        self.mid_lp.reset();
        self.mid_hp.reset();
        self.low_branch_ap.reset();
        self.high_branch_ap.reset();
        self.low_lp.reset();
        self.low_hp.reset();
        self.hi_lp.reset();
        self.hi_hp.reset();
    }

    #[inline]
    pub fn split_sample(&mut self, input: f64) -> [f64; MULTIBAND_COUNT] {
        let low_mid = self.low_branch_ap.process(self.mid_lp.process(input));
        let mid_high = self.high_branch_ap.process(self.mid_hp.process(input));
        [
            normalize_zero(self.low_lp.process(low_mid)),
            normalize_zero(self.low_hp.process(low_mid)),
            normalize_zero(self.hi_lp.process(mid_high)),
            normalize_zero(self.hi_hp.process(mid_high)),
        ]
    }
}

#[derive(Debug, Clone, Copy)]
struct Biquad {
    b0: f64,
    b1: f64,
    b2: f64,
    a1: f64,
    a2: f64,
    z1: f64,
    z2: f64,
}

impl Biquad {
    fn lowpass_butterworth(freq_hz: f64, sample_rate: f64) -> Self {
        let (cos_w0, alpha, a0) = butterworth_terms(freq_hz, sample_rate);
        let one_minus = 1.0 - cos_w0;
        Self {
            b0: (one_minus * 0.5) / a0,
            b1: one_minus / a0,
            b2: (one_minus * 0.5) / a0,
            a1: (-2.0 * cos_w0) / a0,
            a2: (1.0 - alpha) / a0,
            z1: 0.0,
            z2: 0.0,
        }
    }

    fn highpass_butterworth(freq_hz: f64, sample_rate: f64) -> Self {
        let (cos_w0, alpha, a0) = butterworth_terms(freq_hz, sample_rate);
        let one_plus = 1.0 + cos_w0;
        Self {
            b0: (one_plus * 0.5) / a0,
            b1: -one_plus / a0,
            b2: (one_plus * 0.5) / a0,
            a1: (-2.0 * cos_w0) / a0,
            a2: (1.0 - alpha) / a0,
            z1: 0.0,
            z2: 0.0,
        }
    }

    fn allpass_butterworth(freq_hz: f64, sample_rate: f64) -> Self {
        let (cos_w0, alpha, a0) = butterworth_terms(freq_hz, sample_rate);
        Self {
            b0: (1.0 - alpha) / a0,
            b1: (-2.0 * cos_w0) / a0,
            b2: (1.0 + alpha) / a0,
            a1: (-2.0 * cos_w0) / a0,
            a2: (1.0 - alpha) / a0,
            z1: 0.0,
            z2: 0.0,
        }
    }

    #[inline]
    fn reset(&mut self) {
        self.z1 = 0.0;
        self.z2 = 0.0;
    }

    #[inline]
    fn process(&mut self, x: f64) -> f64 {
        let y = self.b0 * x + self.z1;
        self.z1 = self.b1 * x - self.a1 * y + self.z2;
        self.z2 = self.b2 * x - self.a2 * y;
        y
    }
}

fn butterworth_terms(freq_hz: f64, sample_rate: f64) -> (f64, f64, f64) {
    let w0 = 2.0 * PI * freq_hz / sample_rate;
    let cos_w0 = w0.cos();
    let alpha = w0.sin() / (2.0 * FRAC_1_SQRT_2);
    let a0 = 1.0 + alpha;
    (cos_w0, alpha, a0)
}

#[derive(Debug, Clone, Copy)]
struct Lr4Section {
    s1: Biquad,
    s2: Biquad,
}

impl Lr4Section {
    fn lowpass(freq_hz: f64, sample_rate: f64) -> Self {
        Self {
            s1: Biquad::lowpass_butterworth(freq_hz, sample_rate),
            s2: Biquad::lowpass_butterworth(freq_hz, sample_rate),
        }
    }

    fn highpass(freq_hz: f64, sample_rate: f64) -> Self {
        Self {
            s1: Biquad::highpass_butterworth(freq_hz, sample_rate),
            s2: Biquad::highpass_butterworth(freq_hz, sample_rate),
        }
    }

    #[inline]
    fn reset(&mut self) {
        self.s1.reset();
        self.s2.reset();
    }

    #[inline]
    fn process(&mut self, x: f64) -> f64 {
        self.s2.process(self.s1.process(x))
    }
}

/// Validates sample count overflow and memory budget prior to allocating PCM buffers.
pub fn validate_multiband_budget(
    input_frames: usize,
    channels: usize,
) -> Result<usize, AudioDspError> {
    if channels == 0 || channels > MAX_MULTIBAND_CHANNELS {
        return Err(AudioDspError::InvalidConfig(format!(
            "channels ({channels}) must be within 1..={MAX_MULTIBAND_CHANNELS}"
        )));
    }
    let total_samples = input_frames.checked_mul(channels).ok_or_else(|| {
        AudioDspError::InvalidConfig("input PCM sample count overflow".to_string())
    })?;
    if total_samples > MAX_MULTIBAND_INPUT_SAMPLES {
        return Err(AudioDspError::InvalidConfig(format!(
            "input PCM sample count ({total_samples}) exceeds maximum budget ({MAX_MULTIBAND_INPUT_SAMPLES})"
        )));
    }
    Ok(total_samples)
}

/// Computes static C¹-continuous soft-knee gain reduction in dB (`>= 0.0`).
pub fn compute_soft_knee_gain_reduction_db(
    input_db: f64,
    threshold_db: f64,
    ratio: f64,
    knee_db: f64,
) -> Result<f64, AudioDspError> {
    if !input_db.is_finite() {
        return Err(AudioDspError::InvalidConfig(
            "input_db must be a finite number".to_string(),
        ));
    }
    validate_range(
        "threshold_db",
        threshold_db,
        MIN_BAND_THRESHOLD_DB,
        MAX_BAND_THRESHOLD_DB,
    )?;
    validate_range("ratio", ratio, MIN_BAND_RATIO, MAX_BAND_RATIO)?;
    validate_range("knee_db", knee_db, MIN_BAND_KNEE_DB, MAX_BAND_KNEE_DB)?;
    Ok(static_gain_reduction_db(
        input_db,
        threshold_db,
        ratio,
        knee_db,
    ))
}

#[inline]
fn static_gain_reduction_db(input_db: f64, threshold_db: f64, ratio: f64, knee_db: f64) -> f64 {
    let slope = 1.0 - 1.0 / ratio;
    if slope <= 0.0 {
        return 0.0;
    }
    let over = input_db - threshold_db;
    let half_knee = knee_db * 0.5;
    let gr = if knee_db <= 0.0 {
        if over <= 0.0 {
            0.0
        } else {
            over * slope
        }
    } else if over <= -half_knee {
        0.0
    } else if over >= half_knee {
        over * slope
    } else {
        let x = over + half_knee;
        slope * (x * x) / (2.0 * knee_db)
    };
    normalize_zero(gr.max(0.0))
}

#[derive(Debug, Clone, Copy, Default)]
struct BandRuntimeState {
    env_gr_db: f64,
    peak_gr_db: f64,
    attack_coeff: f64,
    release_coeff: f64,
    in_sq_sum: f64,
    out_sq_sum: f64,
    out_l2_sum: f64,
    out_r2_sum: f64,
    out_lr_sum: f64,
}

impl BandRuntimeState {
    fn new(config: &BandDynamicsConfig, sample_rate: f64) -> Self {
        Self {
            attack_coeff: time_constant_coeff(config.attack_ms, sample_rate),
            release_coeff: time_constant_coeff(config.release_ms, sample_rate),
            ..Self::default()
        }
    }

    fn finalize(&self, frames: usize, channels: usize, is_stereo: bool) -> BandDynamicsMetrics {
        let denom = (frames as f64) * (channels as f64);
        let rms_in_dbfs = if denom > 0.0 {
            linear_to_db((self.in_sq_sum / denom).sqrt())
        } else {
            SILENCE_RMS_DBFS
        };
        let rms_out_dbfs = if denom > 0.0 {
            linear_to_db((self.out_sq_sum / denom).sqrt())
        } else {
            SILENCE_RMS_DBFS
        };
        let stereo_correlation =
            finalize_correlation(self.out_l2_sum, self.out_r2_sum, self.out_lr_sum, is_stereo);
        BandDynamicsMetrics {
            peak_gain_reduction_db: normalize_zero(self.peak_gr_db.max(0.0)),
            rms_in_dbfs: normalize_zero(rms_in_dbfs),
            rms_out_dbfs: normalize_zero(rms_out_dbfs),
            stereo_correlation,
        }
    }
}

/// Processes interleaved `f32` PCM audio through a 4-band phase-aligned LR4 crossover,
/// per-band stereo-linked C¹ soft-knee compressor, per-band M/S stereo width imager,
/// phase-aligned dry/wet blender, and strict output ceiling limiter.
pub fn process_multiband_dynamics(
    interleaved_samples: &[f32],
    sample_rate_hz: u32,
    channels: usize,
    config: &MultibandDynamicsConfig,
) -> Result<MultibandDynamicsResult, AudioDspError> {
    config.validate(sample_rate_hz)?;
    if channels == 0 || channels > MAX_MULTIBAND_CHANNELS {
        return Err(AudioDspError::InvalidConfig(format!(
            "channels ({channels}) must be within 1..={MAX_MULTIBAND_CHANNELS}"
        )));
    }
    if interleaved_samples.is_empty() {
        return Err(AudioDspError::InvalidConfig(
            "input PCM buffer must not be empty".to_string(),
        ));
    }
    if !interleaved_samples.len().is_multiple_of(channels) {
        return Err(AudioDspError::InvalidConfig(format!(
            "input PCM length ({}) must be a multiple of channels ({channels})",
            interleaved_samples.len()
        )));
    }
    let input_frames = interleaved_samples.len() / channels;
    let total_samples = validate_multiband_budget(input_frames, channels)?;

    for (idx, &sample) in interleaved_samples.iter().enumerate() {
        if !sample.is_finite() {
            return Err(AudioDspError::InvalidConfig(format!(
                "input PCM sample at index {idx} is non-finite"
            )));
        }
    }

    let crossover_hz = [
        normalize_zero(config.crossover_hz[0]),
        normalize_zero(config.crossover_hz[1]),
        normalize_zero(config.crossover_hz[2]),
    ];
    let dry_wet_mix = normalize_zero(config.dry_wet_mix);
    let is_stereo = channels == 2;

    if interleaved_samples.iter().all(|&s| s == 0.0) {
        let silent_band = BandDynamicsMetrics {
            peak_gain_reduction_db: 0.0,
            rms_in_dbfs: SILENCE_RMS_DBFS,
            rms_out_dbfs: SILENCE_RMS_DBFS,
            stereo_correlation: 0.0,
        };
        return Ok(MultibandDynamicsResult {
            samples: vec![0.0_f32; total_samples],
            report: MultibandDynamicsReport {
                sample_rate_hz,
                channels,
                input_frames,
                output_frames: input_frames,
                crossover_hz,
                dry_wet_mix,
                limiter_engaged: false,
                input_rms_dbfs: SILENCE_RMS_DBFS,
                output_rms_dbfs: SILENCE_RMS_DBFS,
                peak_linear: 0.0,
                bands: [silent_band; MULTIBAND_COUNT],
            },
        });
    }

    let input_rms_dbfs = measure_rms_dbfs_f32(interleaved_samples);
    let sr = f64::from(sample_rate_hz);
    let mut splitter_l = LinkwitzRiley4BandSplitter::new(sample_rate_hz, crossover_hz)?;
    let mut splitter_r = LinkwitzRiley4BandSplitter::new(sample_rate_hz, crossover_hz)?;

    let any_solo = config.bands.iter().any(|b| b.solo);
    let mut states = [
        BandRuntimeState::new(&config.bands[0], sr),
        BandRuntimeState::new(&config.bands[1], sr),
        BandRuntimeState::new(&config.bands[2], sr),
        BandRuntimeState::new(&config.bands[3], sr),
    ];

    let mut work_f64 = vec![0.0_f64; total_samples];
    let dry_only = dry_wet_mix == 0.0;

    for (frame_in, frame_out) in interleaved_samples
        .chunks_exact(channels)
        .zip(work_f64.chunks_exact_mut(channels))
    {
        let dry_l = normalize_zero(f64::from(frame_in[0]));
        let dry_r = if is_stereo {
            normalize_zero(f64::from(frame_in[1]))
        } else {
            0.0
        };

        let bands_l = splitter_l.split_sample(dry_l);
        let bands_r = if is_stereo {
            splitter_r.split_sample(dry_r)
        } else {
            [0.0; MULTIBAND_COUNT]
        };

        if dry_only {
            for ((state, &bl), &br) in states.iter_mut().zip(bands_l.iter()).zip(bands_r.iter()) {
                let e = bl * bl + br * br;
                state.in_sq_sum += e;
                state.out_sq_sum += e;
                state.out_l2_sum += bl * bl;
                state.out_r2_sum += br * br;
                state.out_lr_sum += bl * br;
            }
            frame_out[0] = dry_l;
            if is_stereo {
                frame_out[1] = dry_r;
            }
            continue;
        }

        let mut dry_aligned_l = 0.0_f64;
        let mut dry_aligned_r = 0.0_f64;
        let mut wet_l = 0.0_f64;
        let mut wet_r = 0.0_f64;

        for (((state, band_cfg), &bl), &br) in states
            .iter_mut()
            .zip(config.bands.iter())
            .zip(bands_l.iter())
            .zip(bands_r.iter())
        {
            state.in_sq_sum += bl * bl + br * br;
            dry_aligned_l += bl;
            dry_aligned_r += br;

            if band_cfg.mute || (any_solo && !band_cfg.solo) {
                continue;
            }

            let (proc_l, proc_r) = if band_cfg.bypass {
                (bl, br)
            } else {
                let peak = if is_stereo {
                    bl.abs().max(br.abs())
                } else {
                    bl.abs()
                };
                let db_in = linear_to_db(peak);
                let target_gr_db = static_gain_reduction_db(
                    db_in,
                    band_cfg.threshold_db,
                    band_cfg.ratio,
                    band_cfg.knee_db,
                );
                let coeff = if target_gr_db > state.env_gr_db {
                    state.attack_coeff
                } else {
                    state.release_coeff
                };
                state.env_gr_db = coeff * state.env_gr_db + (1.0 - coeff) * target_gr_db;
                state.peak_gr_db = state.peak_gr_db.max(state.env_gr_db);
                let gain_lin = db_to_linear(-state.env_gr_db + band_cfg.makeup_gain_db);
                (bl * gain_lin, br * gain_lin)
            };

            let (out_l, out_r) = if is_stereo {
                let mid = 0.5 * (proc_l + proc_r);
                let side = 0.5 * (proc_l - proc_r) * band_cfg.stereo_width;
                (mid + side, mid - side)
            } else {
                (proc_l, 0.0)
            };

            state.out_sq_sum += out_l * out_l + out_r * out_r;
            state.out_l2_sum += out_l * out_l;
            state.out_r2_sum += out_r * out_r;
            state.out_lr_sum += out_l * out_r;

            wet_l += out_l;
            wet_r += out_r;
        }

        let (final_l, final_r) = if dry_wet_mix == 1.0 {
            (wet_l, wet_r)
        } else {
            let dry_gain = 1.0 - dry_wet_mix;
            (
                dry_gain * dry_aligned_l + dry_wet_mix * wet_l,
                dry_gain * dry_aligned_r + dry_wet_mix * wet_r,
            )
        };

        if !final_l.is_finite() || (is_stereo && !final_r.is_finite()) {
            return Err(AudioDspError::ProcessingFailed(
                "multiband dynamics produced non-finite sample".to_string(),
            ));
        }

        frame_out[0] = normalize_zero(final_l);
        if is_stereo {
            frame_out[1] = normalize_zero(final_r);
        }
    }

    let (samples, limiter_engaged) =
        apply_ceiling_and_convert_to_f32(&mut work_f64, channels, config.output_ceiling_linear)?;
    let output_rms_dbfs = measure_rms_dbfs_f32(&samples);
    let peak_linear = samples
        .iter()
        .fold(0.0_f64, |acc, &s| acc.max(f64::from(s).abs()));

    let bands = [
        states[0].finalize(input_frames, channels, is_stereo),
        states[1].finalize(input_frames, channels, is_stereo),
        states[2].finalize(input_frames, channels, is_stereo),
        states[3].finalize(input_frames, channels, is_stereo),
    ];

    Ok(MultibandDynamicsResult {
        samples,
        report: MultibandDynamicsReport {
            sample_rate_hz,
            channels,
            input_frames,
            output_frames: input_frames,
            crossover_hz,
            dry_wet_mix,
            limiter_engaged,
            input_rms_dbfs,
            output_rms_dbfs,
            peak_linear: normalize_zero(peak_linear),
            bands,
        },
    })
}

fn apply_ceiling_and_convert_to_f32(
    work_f64: &mut [f64],
    channels: usize,
    output_ceiling_linear: Option<f64>,
) -> Result<(Vec<f32>, bool), AudioDspError> {
    let mut limiter_engaged = false;
    let ceiling_f32 = output_ceiling_linear.map(downward_round_ceiling_f32);

    if let Some(ceiling) = output_ceiling_linear {
        for frame in work_f64.chunks_exact_mut(channels) {
            let peak = frame.iter().fold(0.0_f64, |acc, &s| acc.max(s.abs()));
            if peak > ceiling && peak > 0.0 {
                let scale = ceiling / peak;
                for s in frame.iter_mut() {
                    *s = normalize_zero(*s * scale);
                }
                limiter_engaged = true;
            }
        }
    }

    let mut out = Vec::with_capacity(work_f64.len());
    for &sample in work_f64.iter() {
        let mut s = sample as f32;
        if !s.is_finite() {
            return Err(AudioDspError::ProcessingFailed(
                "converted f32 sample is non-finite".to_string(),
            ));
        }
        if let (Some(ceiling), Some(lim_f32)) = (output_ceiling_linear, ceiling_f32) {
            // Downward-rounded f32 ceiling guarantees `f64::from(s).abs() <= ceiling`
            // strictly even for non-dyadic values such as `0.3`.
            if f64::from(s).abs() > ceiling {
                s = if s.is_sign_negative() {
                    -lim_f32
                } else {
                    lim_f32
                };
                limiter_engaged = true;
            }
        }
        if s == 0.0 {
            s = 0.0;
        }
        out.push(s);
    }

    Ok((out, limiter_engaged))
}

fn downward_round_ceiling_f32(ceiling: f64) -> f32 {
    let mut lim = ceiling as f32;
    if !lim.is_finite() {
        lim = f32::MAX;
    }
    if f64::from(lim) > ceiling && lim > 0.0 {
        lim = f32::from_bits(lim.to_bits() - 1);
    }
    lim
}

fn validate_sample_rate(sample_rate_hz: u32) -> Result<(), AudioDspError> {
    if !(MIN_SAMPLE_RATE_HZ..=MAX_SAMPLE_RATE_HZ).contains(&sample_rate_hz) {
        return Err(AudioDspError::InvalidConfig(format!(
            "sample_rate_hz ({sample_rate_hz}) must be within {MIN_SAMPLE_RATE_HZ}..={MAX_SAMPLE_RATE_HZ}"
        )));
    }
    Ok(())
}

fn validate_crossovers(sample_rate_hz: u32, crossover_hz: [f64; 3]) -> Result<(), AudioDspError> {
    let [f0, f1, f2] = crossover_hz;
    for (idx, &f) in crossover_hz.iter().enumerate() {
        if !f.is_finite() {
            return Err(AudioDspError::InvalidConfig(format!(
                "crossover_hz[{idx}] must be a finite number"
            )));
        }
    }
    let max_hz = f64::from(sample_rate_hz) * NYQUIST_CROSSOVER_MAX_RATIO;
    if f0 <= MIN_CROSSOVER_FREQ_HZ {
        return Err(AudioDspError::InvalidConfig(format!(
            "crossover_hz[0] ({f0}) must be greater than {MIN_CROSSOVER_FREQ_HZ}"
        )));
    }
    if !(f0 < f1 && f1 < f2) {
        return Err(AudioDspError::InvalidConfig(format!(
            "crossover_hz ({crossover_hz:?}) must be strictly ascending"
        )));
    }
    if f2 >= max_hz {
        return Err(AudioDspError::InvalidConfig(format!(
            "crossover_hz[2] ({f2}) must be less than {max_hz:.2} Hz (0.45 * sample_rate_hz)"
        )));
    }
    if (f1 - f0) < MIN_CROSSOVER_SEPARATION_HZ {
        return Err(AudioDspError::InvalidConfig(format!(
            "crossover_hz[1] - crossover_hz[0] ({:.2} Hz) must be >= {MIN_CROSSOVER_SEPARATION_HZ} Hz",
            f1 - f0
        )));
    }
    if (f2 - f1) < MIN_CROSSOVER_SEPARATION_HZ {
        return Err(AudioDspError::InvalidConfig(format!(
            "crossover_hz[2] - crossover_hz[1] ({:.2} Hz) must be >= {MIN_CROSSOVER_SEPARATION_HZ} Hz",
            f2 - f1
        )));
    }
    Ok(())
}

fn time_constant_coeff(ms: f64, sample_rate: f64) -> f64 {
    let samples = (ms * 0.001 * sample_rate).max(1.0);
    (-1.0 / samples).exp()
}

fn finalize_correlation(sum_l2: f64, sum_r2: f64, sum_lr: f64, is_stereo: bool) -> f64 {
    if !is_stereo {
        return if sum_l2 > CORR_ENERGY_EPS { 1.0 } else { 0.0 };
    }
    if sum_l2 <= CORR_ENERGY_EPS || sum_r2 <= CORR_ENERGY_EPS {
        return 0.0;
    }
    let denom = (sum_l2 * sum_r2).sqrt();
    if denom <= CORR_ENERGY_EPS || !denom.is_finite() {
        return 0.0;
    }
    normalize_zero((sum_lr / denom).clamp(-1.0, 1.0))
}

fn measure_rms_dbfs_f32(samples: &[f32]) -> f64 {
    if samples.is_empty() {
        return SILENCE_RMS_DBFS;
    }
    let sum_sq = samples.iter().fold(0.0_f64, |acc, &s| {
        let v = f64::from(s);
        acc + v * v
    });
    let rms = (sum_sq / samples.len() as f64).sqrt();
    normalize_zero(linear_to_db(rms))
}
