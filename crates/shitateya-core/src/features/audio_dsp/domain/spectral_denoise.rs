use std::f64::consts::PI;

use serde::{Deserialize, Serialize};

use super::{
    db_to_linear, linear_to_db, normalize_zero, validate_range, AudioDspError, MAX_SAMPLE_RATE_HZ,
    MIN_SAMPLE_RATE_HZ,
};

pub const DEFAULT_RESTORE_FFT_SIZE: usize = 1024;
pub const MIN_RESTORE_FFT_SIZE: usize = 256;
pub const MAX_RESTORE_FFT_SIZE: usize = 4096;
pub const MAX_RESTORE_CHANNELS: usize = 8;
/// Maximum interleaved sample count allowed per restoration call (~10 min stereo at 48 kHz).
pub const MAX_RESTORE_SAMPLES: usize = 48_000 * 600 * 2;

pub const MIN_SPECTRAL_REDUCTION_DB: f64 = 0.0;
pub const MAX_SPECTRAL_REDUCTION_DB: f64 = 36.0;
pub const MIN_SPECTRAL_FLOOR_DB: f64 = -60.0;
pub const MAX_SPECTRAL_FLOOR_DB: f64 = 0.0;
pub const MIN_SENSITIVITY: f64 = 0.5;
pub const MAX_SENSITIVITY: f64 = 4.0;
pub const MIN_SMOOTHING: f64 = 0.0;
pub const MAX_SMOOTHING: f64 = 0.98;
pub const MIN_AUTO_NOISE_PERCENTILE: f64 = 0.05;
pub const MAX_AUTO_NOISE_PERCENTILE: f64 = 0.5;

const MIN_HUM_HARMONICS: u8 = 1;
const MAX_HUM_HARMONICS: u8 = 5;
const MIN_HUM_Q: f64 = 5.0;
const MAX_HUM_Q: f64 = 100.0;
const MIN_HUM_STAGES: u8 = 1;
const MAX_HUM_STAGES: u8 = 4;

const MIN_BIN_POWER_EPS: f64 = 1e-24;
const NYQUIST_SAFETY_RATIO_HUM: f64 = 0.98;
const NYQUIST_SAFETY_RATIO_FILTER: f64 = 0.95;

/// Regional AC mains hum fundamental frequency.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PowerLineFrequency {
    Hz50,
    Hz60,
}

impl PowerLineFrequency {
    pub fn as_hz(self) -> f64 {
        match self {
            Self::Hz50 => 50.0,
            Self::Hz60 => 60.0,
        }
    }
}

/// High-Q cascaded biquad notch filter configuration for AC power-line hum removal.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct HumRemovalConfig {
    pub enabled: bool,
    pub fundamental: PowerLineFrequency,
    pub harmonics: u8,
    pub q: f64,
    pub stages: u8,
}

impl Default for HumRemovalConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            fundamental: PowerLineFrequency::Hz50,
            harmonics: 5,
            q: 20.0,
            stages: 2,
        }
    }
}

impl HumRemovalConfig {
    pub fn validate(&self) -> Result<(), AudioDspError> {
        if !(MIN_HUM_HARMONICS..=MAX_HUM_HARMONICS).contains(&self.harmonics) {
            return Err(AudioDspError::InvalidConfig(format!(
                "hum_removal.harmonics ({}) must be within {MIN_HUM_HARMONICS}..={MAX_HUM_HARMONICS}",
                self.harmonics
            )));
        }
        validate_range("hum_removal.q", self.q, MIN_HUM_Q, MAX_HUM_Q)?;
        if !(MIN_HUM_STAGES..=MAX_HUM_STAGES).contains(&self.stages) {
            return Err(AudioDspError::InvalidConfig(format!(
                "hum_removal.stages ({}) must be within {MIN_HUM_STAGES}..={MAX_HUM_STAGES}",
                self.stages
            )));
        }
        Ok(())
    }
}

/// Complementary split-band dynamic suppressor for microphone plosive bursts (pops/wind thumps).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct DePlosiveConfig {
    pub enabled: bool,
    pub cutoff_hz: f64,
    pub threshold_db: f64,
    pub max_reduction_db: f64,
    pub attack_ms: f64,
    pub release_ms: f64,
}

impl Default for DePlosiveConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            cutoff_hz: 110.0,
            threshold_db: -24.0,
            max_reduction_db: 18.0,
            attack_ms: 2.0,
            release_ms: 60.0,
        }
    }
}

impl DePlosiveConfig {
    pub fn validate(&self, sample_rate_hz: u32) -> Result<(), AudioDspError> {
        validate_restore_sample_rate(sample_rate_hz)?;
        validate_range("de_plosive.cutoff_hz", self.cutoff_hz, 60.0, 200.0)?;
        let nyquist = f64::from(sample_rate_hz) * 0.5;
        if self.enabled && self.cutoff_hz >= nyquist * 0.45 {
            return Err(AudioDspError::InvalidConfig(format!(
                "de_plosive.cutoff_hz ({}) must be < 45% of Nyquist ({:.1} Hz)",
                self.cutoff_hz,
                nyquist * 0.45
            )));
        }
        validate_range("de_plosive.threshold_db", self.threshold_db, -60.0, 0.0)?;
        validate_range(
            "de_plosive.max_reduction_db",
            self.max_reduction_db,
            0.0,
            36.0,
        )?;
        validate_range("de_plosive.attack_ms", self.attack_ms, 0.2, 30.0)?;
        validate_range("de_plosive.release_ms", self.release_ms, 5.0, 300.0)?;
        Ok(())
    }
}

/// Linkwitz-Riley 4th-order 3-band split dynamic sibilance controller (de-esser).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct DeEsserConfig {
    pub enabled: bool,
    pub low_hz: f64,
    pub high_hz: f64,
    pub threshold_db: f64,
    pub ratio: f64,
    pub max_reduction_db: f64,
    pub attack_ms: f64,
    pub release_ms: f64,
}

impl Default for DeEsserConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            low_hz: 4_000.0,
            high_hz: 10_000.0,
            threshold_db: -20.0,
            ratio: 4.0,
            max_reduction_db: 12.0,
            attack_ms: 1.0,
            release_ms: 35.0,
        }
    }
}

impl DeEsserConfig {
    pub fn validate(&self, sample_rate_hz: u32) -> Result<(), AudioDspError> {
        validate_restore_sample_rate(sample_rate_hz)?;
        validate_range("de_esser.low_hz", self.low_hz, 2_000.0, 10_000.0)?;
        validate_range("de_esser.high_hz", self.high_hz, 3_000.0, 16_000.0)?;
        if self.low_hz >= self.high_hz {
            return Err(AudioDspError::InvalidConfig(format!(
                "de_esser.low_hz ({}) must be < de_esser.high_hz ({})",
                self.low_hz, self.high_hz
            )));
        }
        let max_filter_hz = f64::from(sample_rate_hz) * 0.5 * NYQUIST_SAFETY_RATIO_FILTER;
        if self.enabled && (self.low_hz >= max_filter_hz || self.high_hz >= max_filter_hz) {
            return Err(AudioDspError::InvalidConfig(format!(
                "de_esser band ({}..={} Hz) must stay below {:.1} Hz at {} Hz sample rate",
                self.low_hz, self.high_hz, max_filter_hz, sample_rate_hz
            )));
        }
        validate_range("de_esser.threshold_db", self.threshold_db, -60.0, 0.0)?;
        validate_range("de_esser.ratio", self.ratio, 1.0, 12.0)?;
        validate_range(
            "de_esser.max_reduction_db",
            self.max_reduction_db,
            0.0,
            36.0,
        )?;
        validate_range("de_esser.attack_ms", self.attack_ms, 0.1, 20.0)?;
        validate_range("de_esser.release_ms", self.release_ms, 5.0, 250.0)?;
        Ok(())
    }
}

/// Pure-Rust STFT Ephraim-Malah / Wiener spectral noise reduction configuration.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct SpectralDenoiseConfig {
    pub enabled: bool,
    pub fft_size: usize,
    pub reduction_db: f64,
    pub sensitivity: f64,
    pub smoothing: f64,
    pub spectral_floor_db: f64,
    pub auto_noise_floor: bool,
    pub auto_noise_percentile: f64,
    pub link_stereo_gain: bool,
}

impl Default for SpectralDenoiseConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            fft_size: DEFAULT_RESTORE_FFT_SIZE,
            reduction_db: 18.0,
            sensitivity: 1.5,
            smoothing: 0.80,
            spectral_floor_db: -24.0,
            auto_noise_floor: true,
            auto_noise_percentile: 0.15,
            link_stereo_gain: true,
        }
    }
}

impl SpectralDenoiseConfig {
    pub fn validate(&self) -> Result<(), AudioDspError> {
        validate_fft_size(self.fft_size)?;
        validate_range(
            "spectral_denoise.reduction_db",
            self.reduction_db,
            MIN_SPECTRAL_REDUCTION_DB,
            MAX_SPECTRAL_REDUCTION_DB,
        )?;
        validate_range(
            "spectral_denoise.sensitivity",
            self.sensitivity,
            MIN_SENSITIVITY,
            MAX_SENSITIVITY,
        )?;
        validate_range(
            "spectral_denoise.smoothing",
            self.smoothing,
            MIN_SMOOTHING,
            MAX_SMOOTHING,
        )?;
        validate_range(
            "spectral_denoise.spectral_floor_db",
            self.spectral_floor_db,
            MIN_SPECTRAL_FLOOR_DB,
            MAX_SPECTRAL_FLOOR_DB,
        )?;
        validate_range(
            "spectral_denoise.auto_noise_percentile",
            self.auto_noise_percentile,
            MIN_AUTO_NOISE_PERCENTILE,
            MAX_AUTO_NOISE_PERCENTILE,
        )?;
        Ok(())
    }
}

/// Complete configuration for pure-Rust broadcast voice restoration.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct VoiceRestorationConfig {
    pub spectral_denoise: SpectralDenoiseConfig,
    pub hum_removal: HumRemovalConfig,
    pub de_plosive: DePlosiveConfig,
    pub de_esser: DeEsserConfig,
}

impl VoiceRestorationConfig {
    pub fn validate(&self, sample_rate_hz: u32) -> Result<(), AudioDspError> {
        validate_restore_sample_rate(sample_rate_hz)?;
        self.spectral_denoise.validate()?;
        self.hum_removal.validate()?;
        self.de_plosive.validate(sample_rate_hz)?;
        self.de_esser.validate(sample_rate_hz)?;
        Ok(())
    }
}

/// Learned per-bin noise power spectral density profile (channel-independent).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NoiseProfile {
    pub sample_rate_hz: u32,
    pub fft_size: usize,
    pub bin_power: Vec<f64>,
    pub frame_count: usize,
}

impl NoiseProfile {
    pub fn validate(
        &self,
        expected_sample_rate_hz: u32,
        expected_fft_size: usize,
    ) -> Result<(), AudioDspError> {
        validate_restore_sample_rate(self.sample_rate_hz)?;
        validate_fft_size(self.fft_size)?;
        if self.sample_rate_hz != expected_sample_rate_hz {
            return Err(AudioDspError::InvalidConfig(format!(
                "noise_profile.sample_rate_hz ({}) does not match audio sample_rate_hz ({expected_sample_rate_hz})",
                self.sample_rate_hz
            )));
        }
        if self.fft_size != expected_fft_size {
            return Err(AudioDspError::InvalidConfig(format!(
                "noise_profile.fft_size ({}) does not match spectral_denoise.fft_size ({expected_fft_size})",
                self.fft_size
            )));
        }
        let expected_bins = self.fft_size / 2 + 1;
        if self.bin_power.len() != expected_bins {
            return Err(AudioDspError::InvalidConfig(format!(
                "noise_profile.bin_power length ({}) must equal fft_size / 2 + 1 ({expected_bins})",
                self.bin_power.len()
            )));
        }
        if self.frame_count == 0 {
            return Err(AudioDspError::InvalidConfig(
                "noise_profile.frame_count must be >= 1".to_string(),
            ));
        }
        for (idx, &power) in self.bin_power.iter().enumerate() {
            if !power.is_finite() || power < 0.0 {
                return Err(AudioDspError::InvalidConfig(format!(
                    "noise_profile.bin_power[{idx}] must be finite and >= 0"
                )));
            }
        }
        Ok(())
    }
}

/// Telemetry emitted alongside restored PCM samples.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VoiceRestorationReport {
    pub sample_rate_hz: u32,
    pub channels: usize,
    pub frames: usize,
    pub processed_stft_frames: usize,
    pub used_auto_noise_profile: bool,
    pub noise_profile_frames: usize,
    pub applied_hum_harmonics_hz: Vec<f64>,
    pub max_de_plosive_reduction_db: f64,
    pub max_de_esser_reduction_db: f64,
    pub input_rms_db: f64,
    pub output_rms_db: f64,
    pub peak_db: f64,
}

/// Restored interleaved `f32` PCM buffer paired with its processing report.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VoiceRestorationResult {
    pub samples: Vec<f32>,
    pub report: VoiceRestorationReport,
}

/// Learns a per-bin background noise power spectral density profile from a noise-only
/// (room tone) interleaved `f32` PCM slice.
pub fn estimate_noise_profile(
    interleaved_samples: &[f32],
    sample_rate_hz: u32,
    channels: usize,
    fft_size: usize,
) -> Result<NoiseProfile, AudioDspError> {
    validate_pcm_input(interleaved_samples, sample_rate_hz, channels)?;
    validate_fft_size(fft_size)?;

    let frames = interleaved_samples.len() / channels;
    let planar = deinterleave_to_f64(interleaved_samples, channels, frames);
    let window = periodic_hann_window(fft_size);
    let hop_size = fft_size / 4;
    let half = fft_size / 2;

    let frame_powers = collect_frame_powers(&planar, frames, fft_size, hop_size, &window);
    let frame_count = frame_powers.len();
    if frame_count == 0 {
        return Err(AudioDspError::InvalidConfig(
            "Unable to extract STFT frames for noise profile".to_string(),
        ));
    }

    let mut bin_power = vec![0.0_f64; half + 1];
    let mut scratch = Vec::with_capacity(frame_count);
    for (bin, dst) in bin_power.iter_mut().enumerate() {
        scratch.clear();
        for fp in &frame_powers {
            scratch.push(fp[bin]);
        }
        // Mild outlier cap protects room-tone profiles against isolated clicks
        // while staying virtually unbiased on stationary Gaussian noise.
        let cap = if frame_count >= 8 {
            let mut sorted = scratch.clone();
            sorted.sort_by(|a, b| a.total_cmp(b));
            let med = sorted[sorted.len() / 2];
            if med > 0.0 {
                med * 12.0
            } else {
                f64::INFINITY
            }
        } else {
            f64::INFINITY
        };
        let sum: f64 = scratch.iter().map(|&v| v.min(cap)).sum();
        let avg = sum / frame_count as f64;
        *dst = if avg.is_finite() && avg >= 0.0 {
            normalize_zero(avg)
        } else {
            0.0
        };
    }

    Ok(NoiseProfile {
        sample_rate_hz,
        fft_size,
        bin_power,
        frame_count,
    })
}

/// Restores interleaved `f32` PCM voice audio using pure-Rust hum notch filtering,
/// dynamic de-plosive control, STFT Ephraim-Malah / Wiener spectral denoising, and
/// Linkwitz-Riley 3-band dynamic de-essing.
pub fn restore_voice_pcm(
    interleaved_samples: &[f32],
    sample_rate_hz: u32,
    channels: usize,
    config: &VoiceRestorationConfig,
    noise_profile: Option<&NoiseProfile>,
) -> Result<VoiceRestorationResult, AudioDspError> {
    validate_pcm_input(interleaved_samples, sample_rate_hz, channels)?;
    config.validate(sample_rate_hz)?;

    if let Some(profile) = noise_profile {
        profile.validate(sample_rate_hz, config.spectral_denoise.fft_size)?;
    }

    let need_denoise_profile =
        config.spectral_denoise.enabled && config.spectral_denoise.reduction_db > 0.0;
    if need_denoise_profile && noise_profile.is_none() && !config.spectral_denoise.auto_noise_floor
    {
        return Err(AudioDspError::InvalidConfig(
            "spectral_denoise requires a noise_profile or auto_noise_floor = true when reduction_db > 0"
                .to_string(),
        ));
    }

    let frames = interleaved_samples.len() / channels;
    let (input_rms_db, _) = measure_rms_peak_f32(interleaved_samples);
    let mut planar = deinterleave_to_f64(interleaved_samples, channels, frames);

    // 1. Power-line hum & harmonic precision notch filtering
    let applied_hum_harmonics_hz = if config.hum_removal.enabled {
        apply_hum_removal(&mut planar, sample_rate_hz, &config.hum_removal)
    } else {
        Vec::new()
    };

    // 2. Dynamic low-band plosive suppressor (complementary split)
    let max_de_plosive_reduction_db = if config.de_plosive.enabled {
        apply_de_plosive(&mut planar, sample_rate_hz, &config.de_plosive)
    } else {
        0.0
    };

    // 3. Pure-Rust 75% overlap Hann WOLA STFT spectral denoising
    let (processed_stft_frames, used_auto_noise_profile, noise_profile_frames) =
        if config.spectral_denoise.enabled {
            apply_spectral_denoise(&mut planar, frames, &config.spectral_denoise, noise_profile)
        } else {
            (0, false, 0)
        };

    // 4. LR4 3-band dynamic sibilance controller (de-esser)
    let max_de_esser_reduction_db = if config.de_esser.enabled {
        apply_de_esser(&mut planar, sample_rate_hz, &config.de_esser)
    } else {
        0.0
    };

    let samples = interleave_to_f32(&planar, channels, frames)?;
    let (output_rms_db, peak_db) = measure_rms_peak_f32(&samples);

    Ok(VoiceRestorationResult {
        samples,
        report: VoiceRestorationReport {
            sample_rate_hz,
            channels,
            frames,
            processed_stft_frames,
            used_auto_noise_profile,
            noise_profile_frames,
            applied_hum_harmonics_hz,
            max_de_plosive_reduction_db: normalize_zero(max_de_plosive_reduction_db),
            max_de_esser_reduction_db: normalize_zero(max_de_esser_reduction_db),
            input_rms_db,
            output_rms_db,
            peak_db,
        },
    })
}

fn validate_restore_sample_rate(sample_rate_hz: u32) -> Result<(), AudioDspError> {
    if !(MIN_SAMPLE_RATE_HZ..=MAX_SAMPLE_RATE_HZ).contains(&sample_rate_hz) {
        return Err(AudioDspError::InvalidConfig(format!(
            "sample_rate_hz ({sample_rate_hz}) must be within {MIN_SAMPLE_RATE_HZ}..={MAX_SAMPLE_RATE_HZ}"
        )));
    }
    Ok(())
}

fn validate_fft_size(fft_size: usize) -> Result<(), AudioDspError> {
    if !fft_size.is_power_of_two()
        || !(MIN_RESTORE_FFT_SIZE..=MAX_RESTORE_FFT_SIZE).contains(&fft_size)
    {
        return Err(AudioDspError::InvalidConfig(format!(
            "fft_size ({fft_size}) must be a power of two within {MIN_RESTORE_FFT_SIZE}..={MAX_RESTORE_FFT_SIZE}"
        )));
    }
    Ok(())
}

fn validate_pcm_input(
    interleaved_samples: &[f32],
    sample_rate_hz: u32,
    channels: usize,
) -> Result<(), AudioDspError> {
    validate_restore_sample_rate(sample_rate_hz)?;
    if channels == 0 || channels > MAX_RESTORE_CHANNELS {
        return Err(AudioDspError::InvalidConfig(format!(
            "channels ({channels}) must be within 1..={MAX_RESTORE_CHANNELS}"
        )));
    }
    if interleaved_samples.is_empty() {
        return Err(AudioDspError::InvalidConfig(
            "input PCM buffer must not be empty".to_string(),
        ));
    }
    if interleaved_samples.len() > MAX_RESTORE_SAMPLES {
        return Err(AudioDspError::InvalidConfig(format!(
            "input PCM sample count ({}) exceeds maximum budget ({MAX_RESTORE_SAMPLES})",
            interleaved_samples.len()
        )));
    }
    if !interleaved_samples.len().is_multiple_of(channels) {
        return Err(AudioDspError::InvalidConfig(format!(
            "input PCM length ({}) must be a multiple of channels ({channels})",
            interleaved_samples.len()
        )));
    }
    for (idx, &sample) in interleaved_samples.iter().enumerate() {
        if !sample.is_finite() {
            return Err(AudioDspError::InvalidConfig(format!(
                "input PCM sample at index {idx} is non-finite"
            )));
        }
    }
    Ok(())
}

fn normalize_zero_f32(value: f32) -> f32 {
    if value == 0.0 {
        0.0
    } else {
        value
    }
}

fn deinterleave_to_f64(interleaved: &[f32], channels: usize, frames: usize) -> Vec<Vec<f64>> {
    let mut planar = vec![vec![0.0_f64; frames]; channels];
    for frame in 0..frames {
        let base = frame * channels;
        for (ch, ch_buf) in planar.iter_mut().enumerate() {
            ch_buf[frame] = normalize_zero(f64::from(interleaved[base + ch]));
        }
    }
    planar
}

fn interleave_to_f32(
    planar: &[Vec<f64>],
    channels: usize,
    frames: usize,
) -> Result<Vec<f32>, AudioDspError> {
    let mut out = vec![0.0_f32; frames * channels];
    for frame in 0..frames {
        let base = frame * channels;
        for (ch, ch_buf) in planar.iter().enumerate() {
            let v = ch_buf[frame];
            if !v.is_finite() {
                return Err(AudioDspError::ProcessingFailed(format!(
                    "non-finite output sample at frame {frame} channel {ch}"
                )));
            }
            let s = v as f32;
            if !s.is_finite() {
                return Err(AudioDspError::ProcessingFailed(format!(
                    "output sample overflow at frame {frame} channel {ch}"
                )));
            }
            out[base + ch] = normalize_zero_f32(s);
        }
    }
    Ok(out)
}

fn measure_rms_peak_f32(samples: &[f32]) -> (f64, f64) {
    if samples.is_empty() {
        return (-120.0, -120.0);
    }
    let mut sum_sq = 0.0_f64;
    let mut peak = 0.0_f64;
    for &s in samples {
        let v = f64::from(s);
        sum_sq += v * v;
        peak = peak.max(v.abs());
    }
    let rms = (sum_sq / samples.len() as f64).sqrt();
    (linear_to_db(rms), linear_to_db(peak))
}

fn periodic_hann_window(size: usize) -> Vec<f64> {
    (0..size)
        .map(|n| 0.5 * (1.0 - (2.0 * PI * n as f64 / size as f64).cos()))
        .collect()
}

/// Iterative Cooley-Tukey radix-2 FFT / IFFT in-place (`re.len()` must be a power of two).
fn fft_in_place(re: &mut [f64], im: &mut [f64], inverse: bool) {
    let n = re.len();
    debug_assert!(n.is_power_of_two() && im.len() == n);

    let mut j = 0usize;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j ^= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }

    let sign = if inverse { 1.0 } else { -1.0 };
    let mut len = 2usize;
    while len <= n {
        let half = len / 2;
        let angle_step = sign * 2.0 * PI / len as f64;
        let wlen_re = angle_step.cos();
        let wlen_im = angle_step.sin();

        let mut start = 0usize;
        while start < n {
            let mut w_re = 1.0_f64;
            let mut w_im = 0.0_f64;
            for k in 0..half {
                let even = start + k;
                let odd = even + half;
                let t_re = re[odd] * w_re - im[odd] * w_im;
                let t_im = re[odd] * w_im + im[odd] * w_re;
                re[odd] = re[even] - t_re;
                im[odd] = im[even] - t_im;
                re[even] += t_re;
                im[even] += t_im;

                let next_w_re = w_re * wlen_re - w_im * wlen_im;
                w_im = w_re * wlen_im + w_im * wlen_re;
                w_re = next_w_re;
            }
            start += len;
        }
        len <<= 1;
    }

    if inverse {
        let inv_n = 1.0 / n as f64;
        for (r, i) in re.iter_mut().zip(im.iter_mut()) {
            *r *= inv_n;
            *i *= inv_n;
        }
    }
}

/// Computes per-frame channel-averaged power spectra over unpadded STFT frames
/// (zero-padding only when `frames < fft_size`).
fn collect_frame_powers(
    planar: &[Vec<f64>],
    frames: usize,
    fft_size: usize,
    hop_size: usize,
    window: &[f64],
) -> Vec<Vec<f64>> {
    let channels = planar.len();
    let inv_channels = 1.0 / channels as f64;
    let half = fft_size / 2;
    let mut re = vec![0.0_f64; fft_size];
    let mut im = vec![0.0_f64; fft_size];
    let mut out = Vec::new();

    let mut offset = 0usize;
    loop {
        let available = frames.saturating_sub(offset).min(fft_size);
        let mut power = vec![0.0_f64; half + 1];
        for ch_buf in planar {
            re.fill(0.0);
            im.fill(0.0);
            for i in 0..available {
                re[i] = ch_buf[offset + i] * window[i];
            }
            fft_in_place(&mut re, &mut im, false);
            for (bin, dst) in power.iter_mut().enumerate() {
                let mag_sq = re[bin] * re[bin] + im[bin] * im[bin];
                *dst += mag_sq * inv_channels;
            }
        }
        out.push(power);

        if offset + fft_size >= frames {
            break;
        }
        offset += hop_size;
    }

    out
}

fn estimate_auto_noise_bins(
    planar: &[Vec<f64>],
    frames: usize,
    fft_size: usize,
    hop_size: usize,
    window: &[f64],
    percentile: f64,
) -> (Vec<f64>, usize) {
    let frame_powers = collect_frame_powers(planar, frames, fft_size, hop_size, window);
    let total = frame_powers.len();
    let half = fft_size / 2;
    if total == 0 {
        return (vec![0.0_f64; half + 1], 0);
    }

    let mut indexed_energy: Vec<(usize, f64)> = frame_powers
        .iter()
        .enumerate()
        .map(|(idx, fp)| {
            let energy: f64 = fp.iter().sum();
            (idx, energy)
        })
        .collect();
    indexed_energy.sort_by(|a, b| a.1.total_cmp(&b.1));

    let take_count = ((total as f64 * percentile).ceil() as usize).clamp(1, total);
    let mut noise_bins = vec![0.0_f64; half + 1];
    for &(idx, _) in indexed_energy.iter().take(take_count) {
        for (dst, &p) in noise_bins.iter_mut().zip(frame_powers[idx].iter()) {
            *dst += p;
        }
    }
    let inv = 1.0 / take_count as f64;
    for dst in &mut noise_bins {
        *dst *= inv;
    }
    (noise_bins, take_count)
}

fn apply_spectral_denoise(
    planar: &mut [Vec<f64>],
    frames: usize,
    config: &SpectralDenoiseConfig,
    explicit_profile: Option<&NoiseProfile>,
) -> (usize, bool, usize) {
    let channels = planar.len();
    let fft_size = config.fft_size;
    let hop_size = fft_size / 4;
    let half = fft_size / 2;
    let pad = fft_size - hop_size;
    let window = periodic_hann_window(fft_size);

    let (noise_bins, used_auto, profile_frames) = if config.reduction_db == 0.0 {
        (vec![0.0_f64; half + 1], false, 0)
    } else if let Some(profile) = explicit_profile {
        (profile.bin_power.clone(), false, profile.frame_count)
    } else {
        let (bins, count) = estimate_auto_noise_bins(
            planar,
            frames,
            fft_size,
            hop_size,
            &window,
            config.auto_noise_percentile,
        );
        (bins, true, count)
    };

    let padded_len = pad + frames;
    let num_frames = padded_len.div_ceil(hop_size).max(1);
    let work_len = (num_frames - 1) * hop_size + fft_size;

    let mut out_planar = vec![vec![0.0_f64; work_len]; channels];
    let mut win_norm = vec![0.0_f64; work_len];

    let mut ch_re = vec![vec![0.0_f64; fft_size]; channels];
    let mut ch_im = vec![vec![0.0_f64; fft_size]; channels];

    let track_count = if config.link_stereo_gain || channels == 1 {
        1
    } else {
        channels
    };
    let mut prev_gain = vec![vec![1.0_f64; half + 1]; track_count];
    let mut prev_gamma = vec![vec![1.0_f64; half + 1]; track_count];
    let mut raw_gain = vec![1.0_f64; half + 1];
    let mut smooth_freq_gain = vec![1.0_f64; half + 1];

    let is_zero_reduction = config.reduction_db == 0.0;
    let alpha_dd = config.smoothing.clamp(MIN_SMOOTHING, MAX_SMOOTHING);
    let max_att_gain = db_to_linear(-config.reduction_db);
    let floor_gain = db_to_linear(config.spectral_floor_db);
    let min_gain = max_att_gain.max(floor_gain).clamp(0.0, 1.0);
    let attack_coef = (1.0 - config.smoothing * 0.4).clamp(0.35, 1.0);
    let release_coef = (1.0 - config.smoothing * 0.85).clamp(0.08, 1.0);

    for frame_idx in 0..num_frames {
        let offset = frame_idx * hop_size;

        // Forward STFT across all channels
        for ch in 0..channels {
            ch_re[ch].fill(0.0);
            ch_im[ch].fill(0.0);
            for (i, &w) in window.iter().enumerate() {
                let pos = offset + i;
                if pos >= pad {
                    let src_idx = pos - pad;
                    if src_idx < frames {
                        ch_re[ch][i] = planar[ch][src_idx] * w;
                    }
                }
            }
            fft_in_place(&mut ch_re[ch], &mut ch_im[ch], false);
        }

        // Gain computation and masking
        if !is_zero_reduction {
            if config.link_stereo_gain || channels == 1 {
                compute_wiener_gains(
                    half,
                    |bin| {
                        let mut max_p = 0.0_f64;
                        for ch in 0..channels {
                            let p =
                                ch_re[ch][bin] * ch_re[ch][bin] + ch_im[ch][bin] * ch_im[ch][bin];
                            if p > max_p {
                                max_p = p;
                            }
                        }
                        max_p
                    },
                    &noise_bins,
                    config.sensitivity,
                    alpha_dd,
                    attack_coef,
                    release_coef,
                    min_gain,
                    &mut prev_gain[0],
                    &mut prev_gamma[0],
                    &mut raw_gain,
                    &mut smooth_freq_gain,
                );
                for ch in 0..channels {
                    apply_hermitian_gain(
                        &mut ch_re[ch],
                        &mut ch_im[ch],
                        &smooth_freq_gain,
                        fft_size,
                    );
                }
            } else {
                for ch in 0..channels {
                    compute_wiener_gains(
                        half,
                        |bin| ch_re[ch][bin] * ch_re[ch][bin] + ch_im[ch][bin] * ch_im[ch][bin],
                        &noise_bins,
                        config.sensitivity,
                        alpha_dd,
                        attack_coef,
                        release_coef,
                        min_gain,
                        &mut prev_gain[ch],
                        &mut prev_gamma[ch],
                        &mut raw_gain,
                        &mut smooth_freq_gain,
                    );
                    apply_hermitian_gain(
                        &mut ch_re[ch],
                        &mut ch_im[ch],
                        &smooth_freq_gain,
                        fft_size,
                    );
                }
            }
        }

        // Inverse STFT + WOLA synthesis window accumulation
        for (i, &w) in window.iter().enumerate() {
            win_norm[offset + i] += w * w;
        }
        for ch in 0..channels {
            fft_in_place(&mut ch_re[ch], &mut ch_im[ch], true);
            for (i, &w) in window.iter().enumerate() {
                out_planar[ch][offset + i] += ch_re[ch][i] * w;
            }
        }
    }

    for (ch, ch_buf) in planar.iter_mut().enumerate().take(channels) {
        for (i, dst) in ch_buf.iter_mut().enumerate().take(frames) {
            let pos = pad + i;
            let norm = win_norm[pos];
            *dst = if norm > 1e-12 {
                normalize_zero(out_planar[ch][pos] / norm)
            } else {
                0.0
            };
        }
    }

    (num_frames, used_auto, profile_frames)
}

#[allow(clippy::too_many_arguments)]
fn compute_wiener_gains<F>(
    half: usize,
    bin_power_fn: F,
    noise_bins: &[f64],
    sensitivity: f64,
    alpha_dd: f64,
    attack_coef: f64,
    release_coef: f64,
    min_gain: f64,
    prev_gain: &mut [f64],
    prev_gamma: &mut [f64],
    raw_gain: &mut [f64],
    out_gain: &mut [f64],
) where
    F: Fn(usize) -> f64,
{
    for bin in 0..=half {
        let n_psd = noise_bins[bin];
        if n_psd <= MIN_BIN_POWER_EPS {
            raw_gain[bin] = 1.0;
            prev_gamma[bin] = 1.0;
            continue;
        }
        let y_sq = bin_power_fn(bin);
        let gamma = (y_sq / n_psd).clamp(0.0, 1e8);
        let xi = alpha_dd * (prev_gain[bin] * prev_gain[bin] * prev_gamma[bin])
            + (1.0 - alpha_dd) * (gamma - 1.0).max(0.0);
        let wiener = if xi <= 0.0 {
            0.0
        } else {
            xi / (xi + sensitivity)
        };
        raw_gain[bin] = wiener.clamp(0.0, 1.0);
        prev_gamma[bin] = gamma;
    }

    // 3-bin frequency smoothing suppresses isolated musical-noise tonal peaks
    for bin in 0..=half {
        let smoothed_f = if bin == 0 {
            if half >= 1 {
                0.8 * raw_gain[0] + 0.2 * raw_gain[1]
            } else {
                raw_gain[0]
            }
        } else if bin == half {
            0.8 * raw_gain[half] + 0.2 * raw_gain[half - 1]
        } else {
            0.15 * raw_gain[bin - 1] + 0.70 * raw_gain[bin] + 0.15 * raw_gain[bin + 1]
        };

        let target = smoothed_f.clamp(min_gain, 1.0);
        let prev = prev_gain[bin];
        let coef = if target > prev {
            attack_coef
        } else {
            release_coef
        };
        let next = (prev + coef * (target - prev)).clamp(min_gain, 1.0);
        prev_gain[bin] = next;
        out_gain[bin] = next;
    }
}

fn apply_hermitian_gain(re: &mut [f64], im: &mut [f64], gains: &[f64], fft_size: usize) {
    let half = fft_size / 2;
    re[0] *= gains[0];
    im[0] *= gains[0];
    re[half] *= gains[half];
    im[half] *= gains[half];
    for (bin, &g) in gains.iter().enumerate().take(half).skip(1) {
        re[bin] *= g;
        im[bin] *= g;
        let mirror = fft_size - bin;
        re[mirror] *= g;
        im[mirror] *= g;
    }
}

#[derive(Debug, Clone, Copy)]
struct BiquadSection {
    b0: f64,
    b1: f64,
    b2: f64,
    a1: f64,
    a2: f64,
    z1: f64,
    z2: f64,
}

impl BiquadSection {
    fn notch(freq_hz: f64, q: f64, sample_rate: f64) -> Self {
        let w0 = 2.0 * PI * freq_hz / sample_rate;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let alpha = sin_w0 / (2.0 * q);
        let a0 = 1.0 + alpha;
        Self {
            b0: 1.0 / a0,
            b1: (-2.0 * cos_w0) / a0,
            b2: 1.0 / a0,
            a1: (-2.0 * cos_w0) / a0,
            a2: (1.0 - alpha) / a0,
            z1: 0.0,
            z2: 0.0,
        }
    }

    fn lowpass_butterworth(freq_hz: f64, sample_rate: f64) -> Self {
        let w0 = 2.0 * PI * freq_hz / sample_rate;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let q = std::f64::consts::FRAC_1_SQRT_2;
        let alpha = sin_w0 / (2.0 * q);
        let a0 = 1.0 + alpha;
        Self {
            b0: ((1.0 - cos_w0) * 0.5) / a0,
            b1: (1.0 - cos_w0) / a0,
            b2: ((1.0 - cos_w0) * 0.5) / a0,
            a1: (-2.0 * cos_w0) / a0,
            a2: (1.0 - alpha) / a0,
            z1: 0.0,
            z2: 0.0,
        }
    }

    fn highpass_butterworth(freq_hz: f64, sample_rate: f64) -> Self {
        let w0 = 2.0 * PI * freq_hz / sample_rate;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let q = std::f64::consts::FRAC_1_SQRT_2;
        let alpha = sin_w0 / (2.0 * q);
        let a0 = 1.0 + alpha;
        Self {
            b0: ((1.0 + cos_w0) * 0.5) / a0,
            b1: (-(1.0 + cos_w0)) / a0,
            b2: ((1.0 + cos_w0) * 0.5) / a0,
            a1: (-2.0 * cos_w0) / a0,
            a2: (1.0 - alpha) / a0,
            z1: 0.0,
            z2: 0.0,
        }
    }

    #[inline]
    fn process(&mut self, x: f64) -> f64 {
        let y = self.b0 * x + self.z1;
        self.z1 = self.b1 * x - self.a1 * y + self.z2;
        self.z2 = self.b2 * x - self.a2 * y;
        y
    }
}

#[derive(Debug, Clone, Copy)]
struct LinkwitzRiley4 {
    s1: BiquadSection,
    s2: BiquadSection,
}

impl LinkwitzRiley4 {
    fn lowpass(freq_hz: f64, sample_rate: f64) -> Self {
        Self {
            s1: BiquadSection::lowpass_butterworth(freq_hz, sample_rate),
            s2: BiquadSection::lowpass_butterworth(freq_hz, sample_rate),
        }
    }

    fn highpass(freq_hz: f64, sample_rate: f64) -> Self {
        Self {
            s1: BiquadSection::highpass_butterworth(freq_hz, sample_rate),
            s2: BiquadSection::highpass_butterworth(freq_hz, sample_rate),
        }
    }

    #[inline]
    fn process(&mut self, x: f64) -> f64 {
        self.s2.process(self.s1.process(x))
    }
}

fn apply_hum_removal(
    planar: &mut [Vec<f64>],
    sample_rate_hz: u32,
    config: &HumRemovalConfig,
) -> Vec<f64> {
    let sr = f64::from(sample_rate_hz);
    let nyquist = sr * 0.5;
    let base_hz = config.fundamental.as_hz();

    let mut applied_hz = Vec::with_capacity(usize::from(config.harmonics));
    for h in 1..=config.harmonics {
        let f0 = base_hz * f64::from(h);
        if f0 < nyquist * NYQUIST_SAFETY_RATIO_HUM {
            applied_hz.push(f0);
        }
    }

    for ch_buf in planar.iter_mut() {
        let mut sections = Vec::with_capacity(applied_hz.len() * usize::from(config.stages));
        for &f0 in &applied_hz {
            for _ in 0..config.stages {
                sections.push(BiquadSection::notch(f0, config.q, sr));
            }
        }
        for sample in ch_buf.iter_mut() {
            let mut x = *sample;
            for section in &mut sections {
                x = section.process(x);
            }
            *sample = normalize_zero(x);
        }
    }

    applied_hz
}

fn time_constant_coeff(ms: f64, sample_rate: f64) -> f64 {
    let samples = (ms * 0.001 * sample_rate).max(1.0);
    (-1.0 / samples).exp()
}

fn apply_de_plosive(planar: &mut [Vec<f64>], sample_rate_hz: u32, config: &DePlosiveConfig) -> f64 {
    let channels = planar.len();
    let frames = planar[0].len();
    let sr = f64::from(sample_rate_hz);

    // Linkwitz-Riley 4th-order split guarantees 0 dB flat magnitude sum when inactive
    // and steep -24 dB/oct attenuation so low-end suppression actually cuts plosive energy
    // instead of leaking phase-shifted residue via `x - low`.
    let mut lpfs: Vec<LinkwitzRiley4> = (0..channels)
        .map(|_| LinkwitzRiley4::lowpass(config.cutoff_hz, sr))
        .collect();
    let mut hpfs: Vec<LinkwitzRiley4> = (0..channels)
        .map(|_| LinkwitzRiley4::highpass(config.cutoff_hz, sr))
        .collect();
    let mut low_frame = vec![0.0_f64; channels];
    let mut high_frame = vec![0.0_f64; channels];

    let attack_coeff = time_constant_coeff(config.attack_ms, sr);
    let release_coeff = time_constant_coeff(config.release_ms, sr);
    let mut low_env = 0.0_f64;
    let mut max_reduction_db = 0.0_f64;

    for frame in 0..frames {
        let mut max_low_abs = 0.0_f64;
        for (ch, ch_buf) in planar.iter().enumerate() {
            let x = ch_buf[frame];
            let low = lpfs[ch].process(x);
            let high = hpfs[ch].process(x);
            low_frame[ch] = low;
            high_frame[ch] = high;
            let a = low.abs();
            if a > max_low_abs {
                max_low_abs = a;
            }
        }

        let coeff = if max_low_abs > low_env {
            attack_coeff
        } else {
            release_coeff
        };
        low_env = coeff * low_env + (1.0 - coeff) * max_low_abs;

        let low_db = linear_to_db(low_env);
        let reduction_db = if low_db > config.threshold_db && config.max_reduction_db > 0.0 {
            ((low_db - config.threshold_db) * 0.9).clamp(0.0, config.max_reduction_db)
        } else {
            0.0
        };
        if reduction_db > max_reduction_db {
            max_reduction_db = reduction_db;
        }
        let gain = if reduction_db > 0.0 {
            db_to_linear(-reduction_db)
        } else {
            1.0
        };

        for (ch, ch_buf) in planar.iter_mut().enumerate() {
            ch_buf[frame] = normalize_zero(high_frame[ch] + low_frame[ch] * gain);
        }
    }

    max_reduction_db
}

fn apply_de_esser(planar: &mut [Vec<f64>], sample_rate_hz: u32, config: &DeEsserConfig) -> f64 {
    let channels = planar.len();
    let frames = planar[0].len();
    let sr = f64::from(sample_rate_hz);

    struct ChannelSplit {
        low_lp: LinkwitzRiley4,
        low_hp: LinkwitzRiley4,
        ap_lp: LinkwitzRiley4,
        ap_hp: LinkwitzRiley4,
        hi_lp: LinkwitzRiley4,
        hi_hp: LinkwitzRiley4,
    }

    let mut splits: Vec<ChannelSplit> = (0..channels)
        .map(|_| ChannelSplit {
            low_lp: LinkwitzRiley4::lowpass(config.low_hz, sr),
            low_hp: LinkwitzRiley4::highpass(config.low_hz, sr),
            ap_lp: LinkwitzRiley4::lowpass(config.high_hz, sr),
            ap_hp: LinkwitzRiley4::highpass(config.high_hz, sr),
            hi_lp: LinkwitzRiley4::lowpass(config.high_hz, sr),
            hi_hp: LinkwitzRiley4::highpass(config.high_hz, sr),
        })
        .collect();

    let mut low_ap_frame = vec![0.0_f64; channels];
    let mut sib_frame = vec![0.0_f64; channels];
    let mut air_frame = vec![0.0_f64; channels];

    let attack_coeff = time_constant_coeff(config.attack_ms, sr);
    let release_coeff = time_constant_coeff(config.release_ms, sr);
    let slope = 1.0 - 1.0 / config.ratio;
    let mut sib_env = 0.0_f64;
    let mut max_reduction_db = 0.0_f64;

    for frame in 0..frames {
        let mut max_sib_abs = 0.0_f64;
        for (ch, ch_buf) in planar.iter().enumerate() {
            let x = ch_buf[frame];
            let s = &mut splits[ch];
            let low_raw = s.low_lp.process(x);
            // Phase-matched LR4 all-pass on the low band ensures 0 dB flat magnitude sum
            let low_ap = s.ap_lp.process(low_raw) + s.ap_hp.process(low_raw);
            let high_all = s.low_hp.process(x);
            let sib = s.hi_lp.process(high_all);
            let air = s.hi_hp.process(high_all);

            low_ap_frame[ch] = low_ap;
            sib_frame[ch] = sib;
            air_frame[ch] = air;
            let a = sib.abs();
            if a > max_sib_abs {
                max_sib_abs = a;
            }
        }

        let coeff = if max_sib_abs > sib_env {
            attack_coeff
        } else {
            release_coeff
        };
        sib_env = coeff * sib_env + (1.0 - coeff) * max_sib_abs;

        let sib_db = linear_to_db(sib_env);
        let reduction_db =
            if sib_db > config.threshold_db && config.max_reduction_db > 0.0 && slope > 0.0 {
                ((sib_db - config.threshold_db) * slope).clamp(0.0, config.max_reduction_db)
            } else {
                0.0
            };
        if reduction_db > max_reduction_db {
            max_reduction_db = reduction_db;
        }
        let gain = if reduction_db > 0.0 {
            db_to_linear(-reduction_db)
        } else {
            1.0
        };

        for (ch, ch_buf) in planar.iter_mut().enumerate() {
            ch_buf[frame] = normalize_zero(low_ap_frame[ch] + sib_frame[ch] * gain + air_frame[ch]);
        }
    }

    max_reduction_db
}
