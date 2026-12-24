use std::f64::consts::PI;

use serde::{Deserialize, Serialize};

use super::{linear_to_db, normalize_zero, AudioDspError, MAX_SAMPLE_RATE_HZ, MIN_SAMPLE_RATE_HZ};

/// Default STFT FFT window size for [`PitchTimeAlgorithm::PhaseVocoderLocked`].
pub const DEFAULT_PITCH_TIME_FFT_SIZE: usize = 2048;
/// Supported STFT FFT window sizes for [`PitchTimeAlgorithm::PhaseVocoderLocked`].
pub const ALLOWED_PITCH_TIME_FFT_SIZES: [usize; 3] = [1024, 2048, 4096];

/// Minimum duration multiplier (`0.25x` = 4x faster / shorter duration).
pub const MIN_PITCH_TIME_STRETCH_RATIO: f64 = 0.25;
/// Maximum duration multiplier (`4.0x` = 4x slower / longer duration).
pub const MAX_PITCH_TIME_STRETCH_RATIO: f64 = 4.0;

/// Minimum pitch shift in semitones (`-24.0` = two octaves down).
pub const MIN_PITCH_TIME_SHIFT_SEMITONES: f64 = -24.0;
/// Maximum pitch shift in semitones (`+24.0` = two octaves up).
pub const MAX_PITCH_TIME_SHIFT_SEMITONES: f64 = 24.0;

/// Minimum transient detector sensitivity multiplier.
pub const MIN_PITCH_TIME_TRANSIENT_SENSITIVITY: f64 = 0.5;
/// Maximum transient detector sensitivity multiplier.
pub const MAX_PITCH_TIME_TRANSIENT_SENSITIVITY: f64 = 5.0;

/// Maximum supported channel count (mono or stereo).
pub const MAX_PITCH_TIME_CHANNELS: usize = 2;

/// Maximum interleaved input sample count (~10 min stereo at 48 kHz).
pub const MAX_PITCH_TIME_INPUT_SAMPLES: usize = 48_000 * 600 * 2;
/// Maximum interleaved output sample count (~10 min stereo at 48 kHz).
pub const MAX_PITCH_TIME_OUTPUT_SAMPLES: usize = 48_000 * 600 * 2;

const MIN_MAG_EPS: f64 = 1e-12;
const UNITY_EPS: f64 = 1e-12;
const BUTTERWORTH_8TH_ORDER_STAGES: usize = 4;
const SINC_HALF_TAPS: isize = 8;

/// Algorithm used by the pure-Rust pitch-shift and time-stretch engine.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PitchTimeAlgorithm {
    /// Periodic Hann STFT with instantaneous frequency unwrapping, Laroche-Dolson
    /// identity phase locking, and spectral-flux transient phase reset.
    /// Best suited for BGM, polyphonic chords, and complex mixes.
    #[default]
    PhaseVocoderLocked,
    /// Waveform Similarity Overlap-Add using stereo-linked normalized
    /// cross-correlation and Hann crossfade synthesis.
    /// Best suited for monophonic narration, ADR dialogue, and solo voice.
    Wsola,
}

/// Configuration for pure-Rust pitch-independent time stretching and
/// duration-independent pitch shifting.
///
/// # Semantics of `time_stretch_ratio`
/// `time_stretch_ratio` is a **duration multiplier** (`0.25..=4.0`):
/// - `1.0` = original duration
/// - `> 1.0` = longer duration / slower playback (e.g. `1.5` stretches 1.0 s to 1.5 s)
/// - `< 1.0` = shorter duration / faster playback (e.g. `0.75` shrinks 1.0 s to 0.75 s)
///
/// Note: This is the reciprocal of [`super::PitchTimeConfig::time_stretch`],
/// which represents a playback tempo multiplier (`> 1.0` = faster / shorter).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct PitchTimeStretchConfig {
    pub algorithm: PitchTimeAlgorithm,
    pub time_stretch_ratio: f64,
    pub pitch_shift_semitones: f64,
    pub fft_size: usize,
    pub preserve_transients: bool,
    pub transient_sensitivity: f64,
    pub dry_wet_mix: f64,
    pub limiter_ceiling_linear: Option<f64>,
}

impl Default for PitchTimeStretchConfig {
    fn default() -> Self {
        Self {
            algorithm: PitchTimeAlgorithm::PhaseVocoderLocked,
            time_stretch_ratio: 1.0,
            pitch_shift_semitones: 0.0,
            fft_size: DEFAULT_PITCH_TIME_FFT_SIZE,
            preserve_transients: true,
            transient_sensitivity: 1.5,
            dry_wet_mix: 1.0,
            limiter_ceiling_linear: None,
        }
    }
}

impl PitchTimeStretchConfig {
    pub fn validate(&self, sample_rate_hz: u32) -> Result<(), AudioDspError> {
        validate_sample_rate(sample_rate_hz)?;
        validate_finite_range(
            "time_stretch_ratio",
            self.time_stretch_ratio,
            MIN_PITCH_TIME_STRETCH_RATIO,
            MAX_PITCH_TIME_STRETCH_RATIO,
        )?;
        validate_finite_range(
            "pitch_shift_semitones",
            self.pitch_shift_semitones,
            MIN_PITCH_TIME_SHIFT_SEMITONES,
            MAX_PITCH_TIME_SHIFT_SEMITONES,
        )?;
        if !ALLOWED_PITCH_TIME_FFT_SIZES.contains(&self.fft_size) {
            return Err(AudioDspError::InvalidConfig(format!(
                "fft_size ({}) must be one of {ALLOWED_PITCH_TIME_FFT_SIZES:?}",
                self.fft_size
            )));
        }
        validate_finite_range(
            "transient_sensitivity",
            self.transient_sensitivity,
            MIN_PITCH_TIME_TRANSIENT_SENSITIVITY,
            MAX_PITCH_TIME_TRANSIENT_SENSITIVITY,
        )?;
        validate_finite_range("dry_wet_mix", self.dry_wet_mix, 0.0, 1.0)?;

        let is_duration_unchanged = (self.time_stretch_ratio - 1.0).abs() <= UNITY_EPS;
        if !is_duration_unchanged && self.dry_wet_mix < 1.0 {
            return Err(AudioDspError::InvalidConfig(
                "dry_wet_mix < 1.0 is only supported when time_stretch_ratio == 1.0".to_string(),
            ));
        }

        if let Some(ceiling) = self.limiter_ceiling_linear {
            if !ceiling.is_finite() || ceiling <= 0.0 || ceiling > 1.0 {
                return Err(AudioDspError::InvalidConfig(format!(
                    "limiter_ceiling_linear ({ceiling}) must be finite and within (0.0, 1.0]"
                )));
            }
        }
        Ok(())
    }
}

/// Telemetry emitted alongside stretched / pitch-shifted PCM samples.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PitchTimeStretchReport {
    pub sample_rate_hz: u32,
    pub channels: usize,
    pub input_frames: usize,
    pub output_frames: usize,
    pub algorithm: PitchTimeAlgorithm,
    pub time_stretch_ratio: f64,
    pub pitch_shift_semitones: f64,
    pub pitch_factor: f64,
    pub processed_frames: usize,
    pub transient_resets: usize,
    pub limiter_engaged: bool,
    pub input_rms_db: f64,
    pub output_rms_db: f64,
    pub peak_linear: f64,
}

/// Interleaved `f32` PCM output paired with its processing telemetry.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PitchTimeStretchResult {
    pub samples: Vec<f32>,
    pub report: PitchTimeStretchReport,
}

/// Pre-validates input and computed output sample budgets without allocating audio buffers.
///
/// Returns the target output frame count (`input_frames` exactly when `time_stretch_ratio == 1.0`).
pub fn validate_pitch_time_budget(
    input_frames: usize,
    channels: usize,
    time_stretch_ratio: f64,
) -> Result<usize, AudioDspError> {
    if channels == 0 || channels > MAX_PITCH_TIME_CHANNELS {
        return Err(AudioDspError::InvalidConfig(format!(
            "channels ({channels}) must be within 1..={MAX_PITCH_TIME_CHANNELS}"
        )));
    }
    if input_frames == 0 {
        return Err(AudioDspError::InvalidConfig(
            "input PCM buffer must not be empty".to_string(),
        ));
    }
    let input_samples = input_frames.checked_mul(channels).ok_or_else(|| {
        AudioDspError::InvalidConfig("input PCM sample count overflow".to_string())
    })?;
    if input_samples > MAX_PITCH_TIME_INPUT_SAMPLES {
        return Err(AudioDspError::InvalidConfig(format!(
            "input PCM sample count ({input_samples}) exceeds maximum budget ({MAX_PITCH_TIME_INPUT_SAMPLES})"
        )));
    }
    validate_finite_range(
        "time_stretch_ratio",
        time_stretch_ratio,
        MIN_PITCH_TIME_STRETCH_RATIO,
        MAX_PITCH_TIME_STRETCH_RATIO,
    )?;

    let target_frames = if (time_stretch_ratio - 1.0).abs() <= UNITY_EPS {
        input_frames
    } else {
        let raw = (input_frames as f64 * time_stretch_ratio).round();
        if !raw.is_finite() || raw > MAX_PITCH_TIME_OUTPUT_SAMPLES as f64 {
            return Err(AudioDspError::InvalidConfig(format!(
                "computed output frame count ({raw}) exceeds maximum budget ({MAX_PITCH_TIME_OUTPUT_SAMPLES} samples)"
            )));
        }
        raw.max(1.0) as usize
    };

    let output_samples = target_frames.checked_mul(channels).ok_or_else(|| {
        AudioDspError::InvalidConfig("output PCM sample count overflow".to_string())
    })?;
    if output_samples > MAX_PITCH_TIME_OUTPUT_SAMPLES {
        return Err(AudioDspError::InvalidConfig(format!(
            "output PCM sample count ({output_samples}) exceeds maximum budget ({MAX_PITCH_TIME_OUTPUT_SAMPLES})"
        )));
    }

    Ok(target_frames)
}

/// Processes interleaved `f32` PCM audio with independent time stretching and pitch shifting.
pub fn process_pitch_time_stretch(
    interleaved_samples: &[f32],
    sample_rate_hz: u32,
    channels: usize,
    config: &PitchTimeStretchConfig,
) -> Result<PitchTimeStretchResult, AudioDspError> {
    config.validate(sample_rate_hz)?;
    if channels == 0 || channels > MAX_PITCH_TIME_CHANNELS {
        return Err(AudioDspError::InvalidConfig(format!(
            "channels ({channels}) must be within 1..={MAX_PITCH_TIME_CHANNELS}"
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
    let target_frames =
        validate_pitch_time_budget(input_frames, channels, config.time_stretch_ratio)?;

    for (idx, &sample) in interleaved_samples.iter().enumerate() {
        if !sample.is_finite() {
            return Err(AudioDspError::InvalidConfig(format!(
                "input PCM sample at index {idx} is non-finite"
            )));
        }
    }

    let time_stretch_ratio = normalize_zero(config.time_stretch_ratio);
    let pitch_shift_semitones = normalize_zero(config.pitch_shift_semitones);
    let dry_wet_mix = normalize_zero(config.dry_wet_mix);
    let pitch_factor = 2.0_f64.powf(pitch_shift_semitones / 12.0);
    let input_rms_db = measure_rms_db_f32(interleaved_samples);

    let is_duration_unchanged = (time_stretch_ratio - 1.0).abs() <= UNITY_EPS;
    let is_pitch_unchanged = pitch_shift_semitones.abs() <= UNITY_EPS;
    let is_all_zero = interleaved_samples.iter().all(|&s| s == 0.0);

    let (mut out_planar, processed_frames, transient_resets) = if is_all_zero {
        (vec![vec![0.0_f64; target_frames]; channels], 0, 0)
    } else if (is_duration_unchanged && is_pitch_unchanged)
        || (is_duration_unchanged && dry_wet_mix == 0.0)
    {
        (
            deinterleave_to_f64(interleaved_samples, channels, input_frames),
            0,
            0,
        )
    } else {
        let dry_planar = deinterleave_to_f64(interleaved_samples, channels, input_frames);
        let (wet_planar, frames_proc, resets) = run_pitch_time_pipeline(
            &dry_planar,
            sample_rate_hz,
            target_frames,
            pitch_factor,
            config,
        );
        let blended = if is_duration_unchanged && dry_wet_mix < 1.0 {
            blend_planar(&dry_planar, &wet_planar, dry_wet_mix)
        } else {
            wet_planar
        };
        (blended, frames_proc, resets)
    };

    let limiter_engaged = if let Some(ceiling) = config.limiter_ceiling_linear {
        apply_stereo_linked_peak_limiter(&mut out_planar, ceiling)
    } else {
        false
    };

    let samples = interleave_to_f32(
        &out_planar,
        channels,
        target_frames,
        config.limiter_ceiling_linear,
    )?;
    let output_rms_db = measure_rms_db_f32(&samples);
    let peak_linear = samples
        .iter()
        .fold(0.0_f64, |acc, &s| acc.max(f64::from(s).abs()));

    Ok(PitchTimeStretchResult {
        samples,
        report: PitchTimeStretchReport {
            sample_rate_hz,
            channels,
            input_frames,
            output_frames: target_frames,
            algorithm: config.algorithm,
            time_stretch_ratio,
            pitch_shift_semitones,
            pitch_factor,
            processed_frames,
            transient_resets,
            limiter_engaged,
            input_rms_db,
            output_rms_db,
            peak_linear: normalize_zero(peak_linear),
        },
    })
}

/// Optimal memory & anti-aliasing ordering:
/// - When `pitch_factor > 1.0` (shifting up): band-limit lowpass + resample FIRST
///   (shrinking intermediate buffer to `<= input_frames`), then time-stretch to `target_frames`.
/// - When `pitch_factor < 1.0` (shifting down): time-stretch FIRST to a smaller intermediate
///   buffer (`< target_frames`), then resample up to `target_frames`.
/// - When `pitch_factor == 1.0`: time-stretch directly to `target_frames`.
fn run_pitch_time_pipeline(
    input: &[Vec<f64>],
    sample_rate_hz: u32,
    target_frames: usize,
    pitch_factor: f64,
    config: &PitchTimeStretchConfig,
) -> (Vec<Vec<f64>>, usize, usize) {
    let input_frames = input[0].len();
    let is_pitch_unchanged = (pitch_factor - 1.0).abs() <= UNITY_EPS;

    if is_pitch_unchanged {
        return run_time_stretch_stage(input, sample_rate_hz, target_frames, config);
    }

    if pitch_factor > 1.0 {
        let down_frames = ((input_frames as f64 / pitch_factor).round() as usize).max(1);
        let nyquist = f64::from(sample_rate_hz) * 0.5;
        let cutoff_hz = (0.95 * (nyquist / pitch_factor)).clamp(20.0, nyquist * 0.96);
        let mut filtered = input.to_vec();
        apply_zero_phase_butterworth_lowpass(&mut filtered, cutoff_hz, f64::from(sample_rate_hz));
        let resampled = resample_windowed_sinc(&filtered, down_frames, pitch_factor);
        if down_frames == target_frames {
            (resampled, down_frames, 0)
        } else {
            run_time_stretch_stage(&resampled, sample_rate_hz, target_frames, config)
        }
    } else {
        let stretch_frames = ((target_frames as f64 * pitch_factor).round() as usize).max(1);
        let (stretched, proc_frames, resets) = if stretch_frames == input_frames {
            (input.to_vec(), 0, 0)
        } else {
            run_time_stretch_stage(input, sample_rate_hz, stretch_frames, config)
        };
        let resampled = resample_windowed_sinc(&stretched, target_frames, pitch_factor);
        (resampled, proc_frames.max(target_frames), resets)
    }
}

fn run_time_stretch_stage(
    input: &[Vec<f64>],
    sample_rate_hz: u32,
    target_frames: usize,
    config: &PitchTimeStretchConfig,
) -> (Vec<Vec<f64>>, usize, usize) {
    match config.algorithm {
        PitchTimeAlgorithm::PhaseVocoderLocked => phase_vocoder_locked_stretch(
            input,
            target_frames,
            config.fft_size,
            config.preserve_transients,
            config.transient_sensitivity,
        ),
        PitchTimeAlgorithm::Wsola => wsola_stretch(input, sample_rate_hz, target_frames),
    }
}

fn validate_sample_rate(sample_rate_hz: u32) -> Result<(), AudioDspError> {
    if !(MIN_SAMPLE_RATE_HZ..=MAX_SAMPLE_RATE_HZ).contains(&sample_rate_hz) {
        return Err(AudioDspError::InvalidConfig(format!(
            "sample_rate_hz ({sample_rate_hz}) must be within {MIN_SAMPLE_RATE_HZ}..={MAX_SAMPLE_RATE_HZ}"
        )));
    }
    Ok(())
}

fn validate_finite_range(field: &str, value: f64, min: f64, max: f64) -> Result<(), AudioDspError> {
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
    ceiling_linear: Option<f64>,
) -> Result<Vec<f32>, AudioDspError> {
    let mut out = vec![0.0_f32; frames * channels];
    let ceiling_f32 = ceiling_linear.map(|c| {
        let mut lim = c as f32;
        // Round downward so `f64::from(sample).abs() <= ceiling` holds strictly for non-dyadic values (e.g. 0.3).
        if f64::from(lim) > c && lim > 0.0 {
            lim = f32::from_bits(lim.to_bits() - 1);
        }
        lim
    });
    for frame in 0..frames {
        let base = frame * channels;
        for (ch, ch_buf) in planar.iter().enumerate() {
            let v = ch_buf[frame];
            if !v.is_finite() {
                return Err(AudioDspError::ProcessingFailed(format!(
                    "non-finite output sample at frame {frame} channel {ch}"
                )));
            }
            let mut s = v as f32;
            if !s.is_finite() {
                return Err(AudioDspError::ProcessingFailed(format!(
                    "output sample overflow at frame {frame} channel {ch}"
                )));
            }
            if let Some(limit) = ceiling_f32 {
                s = s.clamp(-limit, limit);
            }
            out[base + ch] = normalize_zero_f32(s);
        }
    }
    Ok(out)
}

fn blend_planar(dry: &[Vec<f64>], wet: &[Vec<f64>], wet_mix: f64) -> Vec<Vec<f64>> {
    let dry_mix = 1.0 - wet_mix;
    dry.iter()
        .zip(wet.iter())
        .map(|(d_ch, w_ch)| {
            d_ch.iter()
                .zip(w_ch.iter())
                .map(|(&d, &w)| normalize_zero(d * dry_mix + w * wet_mix))
                .collect()
        })
        .collect()
}

fn apply_stereo_linked_peak_limiter(planar: &mut [Vec<f64>], ceiling: f64) -> bool {
    let frames = planar[0].len();
    let mut engaged = false;
    for frame in 0..frames {
        let mut frame_peak = 0.0_f64;
        for ch_buf in planar.iter() {
            let a = ch_buf[frame].abs();
            if a > frame_peak {
                frame_peak = a;
            }
        }
        if frame_peak > ceiling && frame_peak.is_finite() {
            engaged = true;
            let gain = ceiling / frame_peak;
            for ch_buf in planar.iter_mut() {
                ch_buf[frame] = normalize_zero(ch_buf[frame] * gain);
            }
        }
    }
    engaged
}

fn measure_rms_db_f32(samples: &[f32]) -> f64 {
    if samples.is_empty() {
        return -120.0;
    }
    let sum_sq: f64 = samples
        .iter()
        .map(|&s| {
            let v = f64::from(s);
            v * v
        })
        .sum();
    let rms = (sum_sq / samples.len() as f64).sqrt();
    linear_to_db(rms)
}

fn periodic_hann_window(size: usize) -> Vec<f64> {
    let inv = 2.0 * PI / size as f64;
    (0..size)
        .map(|n| 0.5 * (1.0 - (inv * n as f64).cos()))
        .collect()
}

#[inline]
fn wrap_phase_pi(angle: f64) -> f64 {
    let two_pi = 2.0 * PI;
    let wrapped = (angle + PI).rem_euclid(two_pi) - PI;
    if wrapped == -PI {
        PI
    } else {
        wrapped
    }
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

/// Phase-coherent Laroche-Dolson Identity Phase Locking Phase Vocoder with
/// spectral-flux transient detection and phase reset.
fn phase_vocoder_locked_stretch(
    input: &[Vec<f64>],
    target_frames: usize,
    fft_size: usize,
    preserve_transients: bool,
    transient_sensitivity: f64,
) -> (Vec<Vec<f64>>, usize, usize) {
    let channels = input.len();
    let in_frames = input[0].len();
    let hop_syn = fft_size / 4;
    let half = fft_size / 2;
    let bins = half + 1;
    let pad = fft_size / 2;
    let window = periodic_hann_window(fft_size);

    let out_work_len = target_frames + fft_size + hop_syn;
    let num_syn_frames = (target_frames + pad).div_ceil(hop_syn) + 2;
    let ha_exact = hop_syn as f64 * (in_frames as f64 / target_frames.max(1) as f64);

    let mut out_planar = vec![vec![0.0_f64; out_work_len]; channels];
    let mut win_norm = vec![0.0_f64; out_work_len];

    let mut ch_re = vec![vec![0.0_f64; fft_size]; channels];
    let mut ch_im = vec![vec![0.0_f64; fft_size]; channels];
    let mut ch_mag = vec![vec![0.0_f64; bins]; channels];
    let mut ch_phase = vec![vec![0.0_f64; bins]; channels];
    let mut prev_ana_phase = vec![vec![0.0_f64; bins]; channels];
    let mut prev_syn_phase = vec![vec![0.0_f64; bins]; channels];
    let mut out_phase = vec![vec![0.0_f64; bins]; channels];

    let mut combined_mag = vec![0.0_f64; bins];
    let mut prev_combined_mag = vec![0.0_f64; bins];
    let mut ref_channel = vec![0usize; bins];
    let mut peak_bins: Vec<usize> = Vec::with_capacity(bins / 4);

    let omega: Vec<f64> = (0..bins)
        .map(|k| 2.0 * PI * k as f64 / fft_size as f64)
        .collect();

    let mut prev_ana_pos: Option<isize> = None;
    let mut transient_resets = 0usize;
    let mut flux_ema = 0.0_f64;
    let mut cooldown = 0usize;
    let flux_mult = 1.6 + (MAX_PITCH_TIME_TRANSIENT_SENSITIVITY - transient_sensitivity) * 0.55;

    for frame_idx in 0..num_syn_frames {
        let syn_offset = frame_idx * hop_syn;
        if syn_offset >= out_work_len {
            break;
        }
        let max_write = (out_work_len - syn_offset).min(fft_size);

        // Centered mapping so analysis frame 0 aligns with output pad center.
        let ana_center = (frame_idx as f64 * ha_exact).round() as isize;
        let ana_start = ana_center - pad as isize;
        let delta_a = prev_ana_pos
            .map(|p| (ana_start - p) as f64)
            .unwrap_or(hop_syn as f64);

        // 1. Forward STFT for all channels.
        for ch in 0..channels {
            ch_re[ch].fill(0.0);
            ch_im[ch].fill(0.0);
            for (i, &w) in window.iter().enumerate() {
                let src_idx = ana_start + i as isize;
                if src_idx >= 0 && (src_idx as usize) < in_frames {
                    ch_re[ch][i] = input[ch][src_idx as usize] * w;
                }
            }
            fft_in_place(&mut ch_re[ch], &mut ch_im[ch], false);
            for b in 0..bins {
                let re = ch_re[ch][b];
                let im = ch_im[ch][b];
                ch_mag[ch][b] = re.hypot(im);
                ch_phase[ch][b] = im.atan2(re);
            }
        }

        // 2. Stereo-coherent combined magnitude (max across channels avoids L+R anti-phase cancellation).
        for b in 0..bins {
            let mut best_mag = ch_mag[0][b];
            let mut best_ch = 0usize;
            for (ch, mag_buf) in ch_mag.iter().enumerate().skip(1) {
                if mag_buf[b] > best_mag {
                    best_mag = mag_buf[b];
                    best_ch = ch;
                }
            }
            combined_mag[b] = best_mag;
            ref_channel[b] = best_ch;
        }

        // 3. Spectral-flux transient detection.
        let mut is_transient = false;
        if frame_idx > 0 {
            let flux: f64 = combined_mag
                .iter()
                .zip(prev_combined_mag.iter())
                .map(|(&cur, &prev)| (cur - prev).max(0.0))
                .sum();
            let prev_energy: f64 = prev_combined_mag.iter().sum();
            let cur_energy: f64 = combined_mag.iter().sum();
            let flux_rel = flux / prev_energy.max(cur_energy * 0.25).max(MIN_MAG_EPS);

            if preserve_transients && cooldown == 0 && cur_energy > 1e-4 && flux_ema > 0.0 {
                let min_rel = (0.42 - (transient_sensitivity - 0.5) * 0.06).clamp(0.14, 0.45);
                if flux > flux_ema * flux_mult && flux_rel > min_rel {
                    is_transient = true;
                    transient_resets += 1;
                    cooldown = 3;
                }
            }
            if cooldown > 0 && !is_transient {
                cooldown -= 1;
            }
            // Update baseline slowly (ignore sharp transient spikes so back-to-back hits remain detectable).
            let alpha = if is_transient { 0.05 } else { 0.18 };
            flux_ema = if flux_ema == 0.0 {
                flux
            } else {
                flux_ema * (1.0 - alpha) + flux * alpha
            };
        }

        // 4. Phase propagation (Identity Phase Locking vs transient reset).
        if frame_idx == 0 || is_transient || delta_a.abs() < 0.5 {
            for ch in 0..channels {
                out_phase[ch].copy_from_slice(&ch_phase[ch]);
            }
        } else {
            // Detect local magnitude peaks (Laroche-Dolson 1999).
            peak_bins.clear();
            let peak_floor = combined_mag.iter().copied().fold(0.0_f64, f64::max) * 1e-6;
            for b in 0..bins {
                let m = combined_mag[b];
                if m <= peak_floor {
                    continue;
                }
                let left_ok = b == 0 || m >= combined_mag[b - 1];
                let right_ok = b == half || m >= combined_mag[b + 1];
                let far_left_ok = b < 2 || m >= combined_mag[b - 2];
                let far_right_ok = b + 2 >= bins || m >= combined_mag[b + 2];
                if left_ok && right_ok && far_left_ok && far_right_ok {
                    peak_bins.push(b);
                }
            }

            if peak_bins.is_empty() {
                for ch in 0..channels {
                    for b in 0..bins {
                        let dphi = wrap_phase_pi(
                            ch_phase[ch][b] - prev_ana_phase[ch][b] - omega[b] * delta_a,
                        );
                        let inst_freq = omega[b] + dphi / delta_a;
                        out_phase[ch][b] =
                            wrap_phase_pi(prev_syn_phase[ch][b] + inst_freq * hop_syn as f64);
                    }
                }
            } else {
                // Propagate each peak using its dominant reference channel, then apply
                // the identical rotation angle `delta_theta` to every channel and every bin
                // inside the peak's region of influence (preserves stereo pan & phase!).
                let mut prev_boundary = 0usize;
                for (p_idx, &p_bin) in peak_bins.iter().enumerate() {
                    let next_boundary = if p_idx + 1 < peak_bins.len() {
                        (p_bin + peak_bins[p_idx + 1]).div_ceil(2)
                    } else {
                        bins
                    };
                    let r_ch = ref_channel[p_bin];
                    let dphi = wrap_phase_pi(
                        ch_phase[r_ch][p_bin]
                            - prev_ana_phase[r_ch][p_bin]
                            - omega[p_bin] * delta_a,
                    );
                    let inst_freq = omega[p_bin] + dphi / delta_a;
                    let syn_peak =
                        wrap_phase_pi(prev_syn_phase[r_ch][p_bin] + inst_freq * hop_syn as f64);
                    let delta_theta = wrap_phase_pi(syn_peak - ch_phase[r_ch][p_bin]);

                    for ch in 0..channels {
                        for b in prev_boundary..next_boundary {
                            out_phase[ch][b] = wrap_phase_pi(ch_phase[ch][b] + delta_theta);
                        }
                    }
                    prev_boundary = next_boundary;
                }
            }
        }

        // Save state for next frame.
        prev_ana_pos = Some(ana_start);
        prev_combined_mag.copy_from_slice(&combined_mag);
        for ch in 0..channels {
            prev_ana_phase[ch].copy_from_slice(&ch_phase[ch]);
            prev_syn_phase[ch].copy_from_slice(&out_phase[ch]);
        }

        // 5. Reconstruct Hermitian spectrum & inverse STFT + Hann WOLA accumulation.
        for (i, &w) in window.iter().enumerate().take(max_write) {
            win_norm[syn_offset + i] += w * w;
        }
        for ch in 0..channels {
            // DC and Nyquist bins are strictly real for real signals.
            ch_re[ch][0] = ch_mag[ch][0] * out_phase[ch][0].cos();
            ch_im[ch][0] = 0.0;
            ch_re[ch][half] = ch_mag[ch][half] * out_phase[ch][half].cos();
            ch_im[ch][half] = 0.0;
            for b in 1..half {
                let mag = ch_mag[ch][b];
                let ph = out_phase[ch][b];
                let r = mag * ph.cos();
                let i = mag * ph.sin();
                ch_re[ch][b] = r;
                ch_im[ch][b] = i;
                let mirror = fft_size - b;
                ch_re[ch][mirror] = r;
                ch_im[ch][mirror] = -i;
            }
            fft_in_place(&mut ch_re[ch], &mut ch_im[ch], true);
            for (i, &w) in window.iter().enumerate().take(max_write) {
                out_planar[ch][syn_offset + i] += ch_re[ch][i] * w;
            }
        }
    }

    // 6. COLA normalization and slice exact `target_frames`.
    let mut result = vec![vec![0.0_f64; target_frames]; channels];
    for ch in 0..channels {
        for (i, dst) in result[ch].iter_mut().enumerate().take(target_frames) {
            let pos = pad + i;
            let norm = win_norm.get(pos).copied().unwrap_or(0.0);
            *dst = if norm > 1e-12 {
                normalize_zero(out_planar[ch][pos] / norm)
            } else {
                0.0
            };
        }
    }

    (result, num_syn_frames, transient_resets)
}

/// Stereo-coherent Waveform Similarity Overlap-Add (WSOLA) time stretcher.
/// Uses joint L+R normalized cross-correlation (summing channel products rather than
/// waveforms so anti-phase stereo never cancels) and periodic Hann 50% crossfade.
fn wsola_stretch(
    input: &[Vec<f64>],
    sample_rate_hz: u32,
    target_frames: usize,
) -> (Vec<Vec<f64>>, usize, usize) {
    let channels = input.len();
    let in_frames = input[0].len();

    // Choose an even window around ~32 ms, clamped safely for very short buffers.
    let desired_win = ((f64::from(sample_rate_hz) * 0.032).round() as usize)
        .max(256)
        .next_multiple_of(2);
    if in_frames < 32 {
        return (
            resample_linear_fallback(input, target_frames),
            target_frames,
            0,
        );
    }
    let win_len = desired_win.min(in_frames.next_multiple_of(2).max(32));
    let win_len = if win_len > in_frames {
        (in_frames / 2) * 2
    } else {
        win_len
    };
    let hop_syn = (win_len / 2).max(1);
    let search_radius = (hop_syn / 2).min(in_frames.saturating_sub(win_len));
    let window = periodic_hann_window(win_len);

    let out_work_len = target_frames + win_len + hop_syn;
    let mut out_planar = vec![vec![0.0_f64; out_work_len]; channels];
    let mut win_norm = vec![0.0_f64; out_work_len];

    let max_start = in_frames.saturating_sub(win_len);
    let num_grains = target_frames.div_ceil(hop_syn) + 2;
    // Match exact target duration ratio across interior grains.
    let ha_ratio = hop_syn as f64 * (in_frames as f64 / target_frames.max(1) as f64);

    let mut prev_pos = 0usize;

    for grain_idx in 0..num_grains {
        let syn_offset = grain_idx * hop_syn;
        if syn_offset >= target_frames {
            break;
        }
        let chosen_pos = if grain_idx == 0 {
            0usize
        } else {
            let nominal = ((grain_idx as f64 * ha_ratio).round() as isize)
                .clamp(0, max_start as isize) as usize;
            let ref_start = (prev_pos + hop_syn).min(max_start);
            if search_radius == 0 || max_start == 0 {
                nominal
            } else {
                find_best_wsola_offset(input, ref_start, nominal, search_radius, max_start, hop_syn)
            }
        };
        prev_pos = chosen_pos;

        let max_write = (out_work_len - syn_offset)
            .min(win_len)
            .min(in_frames.saturating_sub(chosen_pos));
        for (i, &w) in window.iter().enumerate().take(max_write) {
            win_norm[syn_offset + i] += w;
        }
        for ch in 0..channels {
            for (i, &w) in window.iter().enumerate().take(max_write) {
                out_planar[ch][syn_offset + i] += input[ch][chosen_pos + i] * w;
            }
        }
    }

    let mut result = vec![vec![0.0_f64; target_frames]; channels];
    for ch in 0..channels {
        for (i, dst) in result[ch].iter_mut().enumerate().take(target_frames) {
            let norm = win_norm[i];
            *dst = if norm > 1e-12 {
                normalize_zero(out_planar[ch][i] / norm)
            } else {
                0.0
            };
        }
    }

    (result, num_grains, 0)
}

fn find_best_wsola_offset(
    input: &[Vec<f64>],
    ref_start: usize,
    nominal: usize,
    search_radius: usize,
    max_start: usize,
    corr_len: usize,
) -> usize {
    let low = nominal.saturating_sub(search_radius);
    let high = nominal.saturating_add(search_radius).min(max_start);
    if low >= high || corr_len == 0 {
        return nominal.min(max_start);
    }

    let mut ref_energy = 0.0_f64;
    for ch_buf in input {
        for &s in ch_buf.iter().skip(ref_start).take(corr_len) {
            ref_energy += s * s;
        }
    }
    if ref_energy <= MIN_MAG_EPS {
        return nominal.min(max_start);
    }

    // Coarse-to-fine search for high accuracy at low CPU cost.
    let stride = if corr_len >= 512 { 4 } else { 2 };
    let mut best_pos = nominal.min(max_start);
    let mut best_score = f64::NEG_INFINITY;

    let mut pos = low;
    while pos <= high {
        let score = stereo_linked_ncc(input, ref_start, pos, corr_len, ref_energy, stride);
        if score > best_score {
            best_score = score;
            best_pos = pos;
        }
        pos = pos.saturating_add(stride);
    }

    let refine_low = best_pos.saturating_sub(stride).max(low);
    let refine_high = best_pos.saturating_add(stride).min(high);
    best_score = f64::NEG_INFINITY;
    for cand in refine_low..=refine_high {
        let score = stereo_linked_ncc(input, ref_start, cand, corr_len, ref_energy, 1);
        if score > best_score {
            best_score = score;
            best_pos = cand;
        }
    }

    best_pos
}

fn stereo_linked_ncc(
    input: &[Vec<f64>],
    ref_start: usize,
    cand_start: usize,
    corr_len: usize,
    ref_energy_full: f64,
    stride: usize,
) -> f64 {
    let mut dot = 0.0_f64;
    let mut ref_e = 0.0_f64;
    let mut cand_e = 0.0_f64;

    if stride == 1 {
        ref_e = ref_energy_full;
        for ch_buf in input {
            let r_slice = &ch_buf[ref_start..ref_start + corr_len];
            let c_slice = &ch_buf[cand_start..cand_start + corr_len];
            for (&r, &c) in r_slice.iter().zip(c_slice.iter()) {
                dot += r * c;
                cand_e += c * c;
            }
        }
    } else {
        for ch_buf in input {
            let r_slice = &ch_buf[ref_start..ref_start + corr_len];
            let c_slice = &ch_buf[cand_start..cand_start + corr_len];
            for (&r, &c) in r_slice.iter().zip(c_slice.iter()).step_by(stride) {
                dot += r * c;
                ref_e += r * r;
                cand_e += c * c;
            }
        }
    }

    let denom = (ref_e * cand_e).sqrt();
    if denom <= MIN_MAG_EPS {
        0.0
    } else {
        dot / denom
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
    fn lowpass_with_q(freq_hz: f64, q: f64, sample_rate: f64) -> Self {
        let w0 = 2.0 * PI * freq_hz / sample_rate;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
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

/// Zero-phase (forward-backward) 8th-order Butterworth lowpass filter (16th-order
/// effective magnitude roll-off) for steep anti-aliasing prior to upward pitch shifts.
fn apply_zero_phase_butterworth_lowpass(planar: &mut [Vec<f64>], cutoff_hz: f64, sample_rate: f64) {
    let total_order = (BUTTERWORTH_8TH_ORDER_STAGES * 2) as f64;
    for ch_buf in planar.iter_mut() {
        let mut sections: Vec<Biquad> = (0..BUTTERWORTH_8TH_ORDER_STAGES)
            .map(|k| {
                let angle = PI * (2 * k + 1) as f64 / (2.0 * total_order);
                let q = 1.0 / (2.0 * angle.cos());
                Biquad::lowpass_with_q(cutoff_hz, q, sample_rate)
            })
            .collect();

        // Forward pass
        for s in ch_buf.iter_mut() {
            let mut x = *s;
            for sec in &mut sections {
                x = sec.process(x);
            }
            *s = x;
        }
        // Backward pass (zero phase distortion, preserves stereo alignment)
        for sec in &mut sections {
            sec.reset();
        }
        for s in ch_buf.iter_mut().rev() {
            let mut x = *s;
            for sec in &mut sections {
                x = sec.process(x);
            }
            *s = normalize_zero(x);
        }
    }
}

/// 16-tap Blackman-windowed Sinc resampler with unity DC gain normalization.
fn resample_windowed_sinc(
    input: &[Vec<f64>],
    target_frames: usize,
    step_ratio: f64,
) -> Vec<Vec<f64>> {
    let channels = input.len();
    let in_frames = input[0].len();
    if target_frames == 0 || in_frames == 0 {
        return vec![vec![0.0_f64; target_frames]; channels];
    }
    if in_frames == 1 {
        return input
            .iter()
            .map(|ch_buf| vec![ch_buf[0]; target_frames])
            .collect();
    }

    let max_src = (in_frames - 1) as f64;
    let effective_step = if target_frames > 1 {
        // Use exact pitch step while safely clamping at the final sample boundary.
        let ideal_end = (target_frames - 1) as f64 * step_ratio;
        if (ideal_end - max_src).abs() <= 2.0 * step_ratio.max(1.0) {
            max_src / (target_frames - 1) as f64
        } else {
            step_ratio
        }
    } else {
        0.0
    };

    let mut out: Vec<Vec<f64>> = (0..channels)
        .map(|_| Vec::with_capacity(target_frames))
        .collect();
    let radius = SINC_HALF_TAPS as f64;

    for out_idx in 0..target_frames {
        let src_pos = (out_idx as f64 * effective_step).clamp(0.0, max_src);
        let center = src_pos.floor() as isize;
        let frac = src_pos - center as f64;

        let mut weights = [0.0_f64; (SINC_HALF_TAPS * 2) as usize];
        let mut w_sum = 0.0_f64;
        for (slot, dst) in weights.iter_mut().enumerate() {
            let rel = slot as isize - (SINC_HALF_TAPS - 1);
            let x = rel as f64 - frac;
            if x.abs() >= radius {
                *dst = 0.0;
                continue;
            }
            let sinc = if x.abs() < 1e-10 {
                1.0
            } else {
                let px = PI * x;
                px.sin() / px
            };
            // Periodic Blackman window centered at x = 0 over [-radius, +radius].
            let u = (x + radius) / (2.0 * radius);
            let win = 0.42 - 0.5 * (2.0 * PI * u).cos() + 0.08 * (4.0 * PI * u).cos();
            let w = sinc * win;
            *dst = w;
            w_sum += w;
        }
        let inv_sum = if w_sum.abs() > 1e-12 {
            1.0 / w_sum
        } else {
            1.0
        };

        for (out_ch, in_ch) in out.iter_mut().zip(input.iter()) {
            let mut acc = 0.0_f64;
            for (slot, &w) in weights.iter().enumerate() {
                if w == 0.0 {
                    continue;
                }
                let rel = slot as isize - (SINC_HALF_TAPS - 1);
                let idx = (center + rel).clamp(0, in_frames as isize - 1) as usize;
                acc += in_ch[idx] * w;
            }
            out_ch.push(normalize_zero(acc * inv_sum));
        }
    }

    out
}

fn resample_linear_fallback(input: &[Vec<f64>], target_frames: usize) -> Vec<Vec<f64>> {
    let channels = input.len();
    let in_frames = input[0].len();
    if target_frames == 0 || in_frames == 0 {
        return vec![vec![0.0_f64; target_frames]; channels];
    }
    if in_frames == 1 || target_frames == 1 {
        return input
            .iter()
            .map(|ch_buf| vec![ch_buf[0]; target_frames])
            .collect();
    }
    let scale = (in_frames - 1) as f64 / (target_frames - 1) as f64;
    let mut out: Vec<Vec<f64>> = (0..channels)
        .map(|_| Vec::with_capacity(target_frames))
        .collect();
    for out_idx in 0..target_frames {
        let pos = (out_idx as f64 * scale).clamp(0.0, (in_frames - 1) as f64);
        let i0 = pos.floor() as usize;
        let i1 = (i0 + 1).min(in_frames - 1);
        let t = pos - i0 as f64;
        for (out_ch, in_ch) in out.iter_mut().zip(input.iter()) {
            out_ch.push(normalize_zero(in_ch[i0] * (1.0 - t) + in_ch[i1] * t));
        }
    }
    out
}
