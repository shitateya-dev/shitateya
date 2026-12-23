use std::f64::consts::PI;

use serde::{Deserialize, Serialize};

use super::{linear_to_db, EqBand, EqBandType, ParametricEq6Band};

/// Predicted frequency response magnitude (in dB) at a given frequency.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct FrequencyResponsePoint {
    pub frequency_hz: f64,
    pub magnitude_db: f64,
}

/// Measured energy within a single frequency band (dBFS relative to full-scale sine).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SpectrumBandMeasurement {
    pub label: String,
    pub low_hz: f64,
    pub high_hz: f64,
    pub center_hz: f64,
    pub energy_db: f64,
}

/// Pure signal-level metrics derived from interleaved PCM audio samples.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PcmSignalAnalysis {
    pub duration_sec: f64,
    pub rms_db: f64,
    pub peak_db: f64,
    pub left_rms_db: Option<f64>,
    pub right_rms_db: Option<f64>,
    pub spectrum_bands: Vec<SpectrumBandMeasurement>,
    pub dominant_frequency_hz: Option<f64>,
}

/// Generates a logarithmically spaced frequency grid between 20 Hz and 20 kHz
/// suitable for EQ curve plotting.
pub fn standard_log_frequency_grid(num_points: usize) -> Vec<f64> {
    let count = num_points.max(2);
    let min_log = 20.0_f64.log10();
    let max_log = 20_000.0_f64.log10();
    let denom = (count - 1) as f64;
    (0..count)
        .map(|i| 10.0_f64.powf(min_log + (max_log - min_log) * (i as f64 / denom)))
        .collect()
}

/// Computes the exact combined frequency response curve (in dB) of the 6-band
/// parametric EQ using Robert Bristow-Johnson (RBJ) digital biquad transfer functions.
pub fn compute_eq_frequency_response(
    eq: &ParametricEq6Band,
    sample_rate_hz: u32,
    frequencies_hz: &[f64],
) -> Vec<FrequencyResponsePoint> {
    let sr = f64::from(sample_rate_hz.max(8_000));
    let active_biquads: Vec<BiquadCoeffs> = if eq.enabled {
        eq.bands
            .iter()
            .filter(|band| band.is_effective())
            .filter_map(|band| BiquadCoeffs::from_eq_band(band, sr))
            .collect()
    } else {
        Vec::new()
    };

    frequencies_hz
        .iter()
        .copied()
        .map(|frequency_hz| {
            let mut total_db = 0.0;
            for biquad in &active_biquads {
                let mag_db = biquad.magnitude_db_at(frequency_hz, sr);
                if mag_db.is_finite() {
                    total_db += mag_db;
                }
            }
            FrequencyResponsePoint {
                frequency_hz,
                magnitude_db: if total_db.is_finite() { total_db } else { 0.0 },
            }
        })
        .collect()
}

#[derive(Debug, Clone, Copy)]
struct BiquadCoeffs {
    b0: f64,
    b1: f64,
    b2: f64,
    a1: f64,
    a2: f64,
}

impl BiquadCoeffs {
    fn from_eq_band(band: &EqBand, sample_rate: f64) -> Option<Self> {
        if !sample_rate.is_finite()
            || sample_rate <= 0.0
            || !band.frequency_hz.is_finite()
            || !band.gain_db.is_finite()
            || !band.q.is_finite()
        {
            return None;
        }
        let nyquist = sample_rate * 0.5;
        if band.frequency_hz <= 0.0
            || band.frequency_hz >= nyquist
            || band.q < 1e-6
            || band.gain_db.abs() > 240.0
        {
            return None;
        }
        let w0 = 2.0 * PI * band.frequency_hz / sample_rate;
        let cos_w0 = w0.cos();
        let sin_w0 = w0.sin();
        let alpha = sin_w0 / (2.0 * band.q);
        let a = 10.0_f64.powf(band.gain_db / 40.0);
        if !alpha.is_finite() || !a.is_finite() || a <= 1e-9 {
            return None;
        }

        let (b0, b1, b2, a0, a1, a2) = match band.band_type {
            EqBandType::HighPass => (
                (1.0 + cos_w0) * 0.5,
                -(1.0 + cos_w0),
                (1.0 + cos_w0) * 0.5,
                1.0 + alpha,
                -2.0 * cos_w0,
                1.0 - alpha,
            ),
            EqBandType::Peak => (
                1.0 + alpha * a,
                -2.0 * cos_w0,
                1.0 - alpha * a,
                1.0 + alpha / a,
                -2.0 * cos_w0,
                1.0 - alpha / a,
            ),
            EqBandType::LowShelf => {
                let two_sqrt_a_alpha = 2.0 * a.sqrt() * alpha;
                (
                    a * ((a + 1.0) - (a - 1.0) * cos_w0 + two_sqrt_a_alpha),
                    2.0 * a * ((a - 1.0) - (a + 1.0) * cos_w0),
                    a * ((a + 1.0) - (a - 1.0) * cos_w0 - two_sqrt_a_alpha),
                    (a + 1.0) + (a - 1.0) * cos_w0 + two_sqrt_a_alpha,
                    -2.0 * ((a - 1.0) + (a + 1.0) * cos_w0),
                    (a + 1.0) + (a - 1.0) * cos_w0 - two_sqrt_a_alpha,
                )
            }
            EqBandType::HighShelf => {
                let two_sqrt_a_alpha = 2.0 * a.sqrt() * alpha;
                (
                    a * ((a + 1.0) + (a - 1.0) * cos_w0 + two_sqrt_a_alpha),
                    -2.0 * a * ((a - 1.0) + (a + 1.0) * cos_w0),
                    a * ((a + 1.0) + (a - 1.0) * cos_w0 - two_sqrt_a_alpha),
                    (a + 1.0) - (a - 1.0) * cos_w0 + two_sqrt_a_alpha,
                    2.0 * ((a - 1.0) - (a + 1.0) * cos_w0),
                    (a + 1.0) - (a - 1.0) * cos_w0 - two_sqrt_a_alpha,
                )
            }
        };

        if !a0.is_finite() || a0.abs() < 1e-12 {
            return None;
        }
        let coeffs = Self {
            b0: b0 / a0,
            b1: b1 / a0,
            b2: b2 / a0,
            a1: a1 / a0,
            a2: a2 / a0,
        };
        (coeffs.b0.is_finite()
            && coeffs.b1.is_finite()
            && coeffs.b2.is_finite()
            && coeffs.a1.is_finite()
            && coeffs.a2.is_finite())
        .then_some(coeffs)
    }

    fn magnitude_db_at(&self, frequency_hz: f64, sample_rate: f64) -> f64 {
        if !frequency_hz.is_finite()
            || frequency_hz < 0.0
            || !sample_rate.is_finite()
            || sample_rate <= 0.0
        {
            return 0.0;
        }
        let clamped_freq = frequency_hz.min(sample_rate * 0.5);
        let w = 2.0 * PI * clamped_freq / sample_rate;
        let phi = (w * 0.5).sin().powi(2);

        let num = (self.b0 + self.b1 + self.b2).powi(2)
            - 4.0 * (self.b0 * self.b1 + 4.0 * self.b0 * self.b2 + self.b1 * self.b2) * phi
            + 16.0 * self.b0 * self.b2 * phi * phi;
        let den = (1.0 + self.a1 + self.a2).powi(2)
            - 4.0 * (self.a1 + 4.0 * self.a2 + self.a1 * self.a2) * phi
            + 16.0 * self.a2 * phi * phi;

        if !num.is_finite() || !den.is_finite() || den <= 1e-18 || num <= 1e-18 {
            return -120.0;
        }
        let db = 10.0 * (num / den).max(1e-12).log10();
        if db.is_finite() {
            db
        } else {
            0.0
        }
    }
}

/// Analyzes interleaved stereo or mono floating-point PCM samples to compute
/// duration, overall RMS/Peak, per-channel L/R RMS, 8-band Welch FFT spectrum,
/// and dominant peak frequency (with parabolic interpolation).
pub fn analyze_pcm_signal(
    interleaved_samples: &[f32],
    sample_rate_hz: u32,
    channels: usize,
) -> PcmSignalAnalysis {
    let ch = channels.max(1);
    let total_frames = interleaved_samples.len() / ch;
    let sr = f64::from(sample_rate_hz.max(1));
    let duration_sec = total_frames as f64 / sr;

    if total_frames == 0 {
        return PcmSignalAnalysis {
            duration_sec: 0.0,
            rms_db: -120.0,
            peak_db: -120.0,
            left_rms_db: None,
            right_rms_db: None,
            spectrum_bands: default_empty_bands(),
            dominant_frequency_hz: None,
        };
    }

    let mut sum_sq = 0.0_f64;
    let mut peak = 0.0_f64;
    let mut left_sq = 0.0_f64;
    let mut right_sq = 0.0_f64;
    let mut mono = Vec::with_capacity(total_frames);

    for frame in interleaved_samples.chunks_exact(ch) {
        let mut frame_sum = 0.0_f64;
        for &s in frame {
            let raw = f64::from(s);
            let v = if raw.is_finite() { raw } else { 0.0 };
            sum_sq += v * v;
            peak = peak.max(v.abs());
            frame_sum += v;
        }
        if ch >= 2 {
            let l_raw = f64::from(frame[0]);
            let r_raw = f64::from(frame[1]);
            let l = if l_raw.is_finite() { l_raw } else { 0.0 };
            let r = if r_raw.is_finite() { r_raw } else { 0.0 };
            left_sq += l * l;
            right_sq += r * r;
        }
        mono.push(frame_sum / ch as f64);
    }

    let total_samples = (total_frames * ch) as f64;
    let rms = (sum_sq / total_samples).sqrt();
    let rms_db = linear_to_db(rms);
    let peak_db = linear_to_db(peak);

    let (left_rms_db, right_rms_db) = if ch >= 2 {
        (
            Some(linear_to_db((left_sq / total_frames as f64).sqrt())),
            Some(linear_to_db((right_sq / total_frames as f64).sqrt())),
        )
    } else {
        (None, None)
    };

    let (spectrum_bands, dominant_frequency_hz) = compute_welch_spectrum(&mono, sr);

    PcmSignalAnalysis {
        duration_sec,
        rms_db,
        peak_db,
        left_rms_db,
        right_rms_db,
        spectrum_bands,
        dominant_frequency_hz,
    }
}

const SPECTRUM_BAND_DEFS: [(&str, f64, f64); 8] = [
    ("Sub", 20.0, 60.0),
    ("Bass", 60.0, 150.0),
    ("Low-Mid", 150.0, 400.0),
    ("Mid", 400.0, 1_000.0),
    ("Upper-Mid", 1_000.0, 2_500.0),
    ("Presence", 2_500.0, 5_000.0),
    ("Brilliance", 5_000.0, 10_000.0),
    ("Air", 10_000.0, 18_000.0),
];

fn default_empty_bands() -> Vec<SpectrumBandMeasurement> {
    SPECTRUM_BAND_DEFS
        .iter()
        .map(|&(label, low_hz, high_hz)| SpectrumBandMeasurement {
            label: label.to_string(),
            low_hz,
            high_hz,
            center_hz: (low_hz * high_hz).sqrt(),
            energy_db: -120.0,
        })
        .collect()
}

fn compute_welch_spectrum(
    mono: &[f64],
    sample_rate_hz: f64,
) -> (Vec<SpectrumBandMeasurement>, Option<f64>) {
    const FFT_SIZE: usize = 4096;
    const HOP_SIZE: usize = 2048;
    const HALF: usize = FFT_SIZE / 2;

    let window: Vec<f64> = (0..FFT_SIZE)
        .map(|n| 0.5 * (1.0 - (2.0 * PI * n as f64 / FFT_SIZE as f64).cos()))
        .collect();
    let window_sum_sq: f64 = window.iter().map(|w| w * w).sum();
    let window_sum: f64 = window.iter().sum();

    let mut avg_power = vec![0.0_f64; HALF + 1];
    let mut segment_count = 0usize;

    let mut offset = 0usize;
    while offset < mono.len() {
        let mut re = vec![0.0_f64; FFT_SIZE];
        let mut im = vec![0.0_f64; FFT_SIZE];
        let available = (mono.len() - offset).min(FFT_SIZE);
        for ((dst, &sample), &w) in re
            .iter_mut()
            .zip(mono[offset..offset + available].iter())
            .zip(window.iter())
        {
            *dst = sample * w;
        }
        fft_in_place(&mut re, &mut im);

        for bin in 0..=HALF {
            let mag_sq = re[bin] * re[bin] + im[bin] * im[bin];
            // Single-sided power normalization (Parseval consistent)
            let scale = if bin == 0 || bin == HALF { 1.0 } else { 2.0 };
            avg_power[bin] += scale * mag_sq / (FFT_SIZE as f64 * window_sum_sq);
        }
        segment_count += 1;

        if offset + FFT_SIZE >= mono.len() {
            break;
        }
        offset += HOP_SIZE;
    }

    if segment_count == 0 {
        return (default_empty_bands(), None);
    }

    let inv_segments = 1.0 / segment_count as f64;
    for p in &mut avg_power {
        *p *= inv_segments;
    }

    let bin_hz = sample_rate_hz / FFT_SIZE as f64;
    let nyquist_hz = sample_rate_hz * 0.5;
    let bands = SPECTRUM_BAND_DEFS
        .iter()
        .map(|&(label, low_hz, high_hz)| {
            let energy_db = if low_hz >= nyquist_hz {
                -120.0
            } else {
                let start_bin = ((low_hz / bin_hz).floor() as usize).clamp(1, HALF);
                let end_bin = ((high_hz / bin_hz).ceil() as usize).clamp(start_bin, HALF);
                let band_power: f64 = avg_power[start_bin..=end_bin].iter().sum();
                // Convert RMS power to dBFS (a full-scale sine wave has RMS power 0.5 -> -3.01 dBFS)
                if band_power <= 1e-12 || !band_power.is_finite() {
                    -120.0
                } else {
                    10.0 * band_power.log10()
                }
            };
            SpectrumBandMeasurement {
                label: label.to_string(),
                low_hz,
                high_hz,
                center_hz: (low_hz * high_hz).sqrt(),
                energy_db,
            }
        })
        .collect();

    // Find dominant frequency peak above 20 Hz using quadratic (parabolic) bin interpolation
    let min_bin = ((20.0 / bin_hz).ceil() as usize).clamp(1, HALF - 1);
    let mut peak_bin = min_bin;
    let mut peak_power = 0.0_f64;
    for (bin, &power) in avg_power.iter().enumerate().take(HALF).skip(min_bin) {
        if power.is_finite() && power > peak_power {
            peak_power = power;
            peak_bin = bin;
        }
    }

    let min_detectable_power = 1e-9 * (window_sum / FFT_SIZE as f64);
    let dominant_frequency_hz = if peak_power > min_detectable_power {
        let refined_bin = if peak_bin > 1 && peak_bin + 1 < HALF {
            let alpha = avg_power[peak_bin - 1].max(1e-18).ln();
            let beta = avg_power[peak_bin].max(1e-18).ln();
            let gamma = avg_power[peak_bin + 1].max(1e-18).ln();
            let denom = alpha - 2.0 * beta + gamma;
            if denom.abs() > 1e-12 {
                let delta = (0.5 * (alpha - gamma) / denom).clamp(-0.5, 0.5);
                peak_bin as f64 + delta
            } else {
                peak_bin as f64
            }
        } else {
            peak_bin as f64
        };
        Some(refined_bin * bin_hz)
    } else {
        None
    };

    (bands, dominant_frequency_hz)
}

/// Iterative Cooley-Tukey radix-2 FFT in-place (`n` must be a power of two).
fn fft_in_place(re: &mut [f64], im: &mut [f64]) {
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

    let mut len = 2usize;
    while len <= n {
        let half = len / 2;
        let angle_step = -2.0 * PI / len as f64;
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
}
