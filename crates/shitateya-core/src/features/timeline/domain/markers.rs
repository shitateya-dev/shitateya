use std::f64::consts::PI;

use serde::{Deserialize, Serialize};

use super::pro_edits::validate_hex_color;
use super::TimelineError;

pub const DEFAULT_BEAT_COLOR_HEX: &str = "#38bdf8";
pub const DEFAULT_DOWNBEAT_COLOR_HEX: &str = "#f59e0b";

const MIN_TEMPO_BPM: f64 = 60.0;
const MAX_TEMPO_BPM: f64 = 190.0;
const TEMPO_PRIOR_CENTER_BPM: f64 = 116.0;
const TEMPO_PRIOR_SIGMA_OCTAVES: f64 = 0.65;
const NUM_FILTERBANK_BANDS: usize = 32;
const HARMONIC_PROFILE_BINS: usize = 16;
const DP_TIGHTNESS: f64 = 100.0;

fn has_forbidden_control_char(value: &str) -> bool {
    value
        .chars()
        .any(|c| c.is_control() || c == '\u{2028}' || c == '\u{2029}')
}

fn default_true() -> bool {
    true
}

fn default_min_beat_interval_ms() -> u32 {
    250
}

fn default_onset_sensitivity() -> f64 {
    1.5
}

fn default_beat_color_hex() -> String {
    DEFAULT_BEAT_COLOR_HEX.to_string()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TimelineMarkerKind {
    #[default]
    Manual,
    Beat,
    Section,
}

/// Named timeline marker for manual cues, auto-detected BGM beats, or sections.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TimelineMarker {
    pub id: String,
    pub time_ms: u32,
    pub label: String,
    pub color_hex: String,
    #[serde(default)]
    pub kind: TimelineMarkerKind,
    /// 1-based beat index within a bar (`1` = downbeat / 小節の頭, `2..=4` = regular on-beats).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub beat_in_bar: Option<u8>,
    /// 1-based bar (measure) number (`0` for pickup / anacrusis beats before bar 1).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bar_number: Option<u32>,
}

impl TimelineMarker {
    pub fn new(
        id: impl Into<String>,
        time_ms: u32,
        label: impl Into<String>,
        color_hex: impl Into<String>,
        kind: TimelineMarkerKind,
    ) -> Self {
        Self {
            id: id.into(),
            time_ms,
            label: label.into(),
            color_hex: color_hex.into(),
            kind,
            beat_in_bar: None,
            bar_number: None,
        }
    }

    /// Creates an auto-detected beat marker with bar/beat metadata and clear Japanese labeling
    /// distinguishing bar-head downbeats (`小節N (1拍目)`) from regular on-beats (`小節N・M拍目`).
    pub fn new_beat(
        id: impl Into<String>,
        time_ms: u32,
        bar_number: u32,
        beat_in_bar: u8,
        regular_beat_color_hex: &str,
    ) -> Self {
        let is_downbeat = beat_in_bar == 1;
        let label = if is_downbeat {
            format!("小節{bar_number} (1拍目)")
        } else if bar_number == 0 {
            format!("弱起・{beat_in_bar}拍目")
        } else {
            format!("小節{bar_number}・{beat_in_bar}拍目")
        };
        let color_hex = if is_downbeat {
            DEFAULT_DOWNBEAT_COLOR_HEX.to_string()
        } else {
            regular_beat_color_hex.to_string()
        };
        Self {
            id: id.into(),
            time_ms,
            label,
            color_hex,
            kind: TimelineMarkerKind::Beat,
            beat_in_bar: Some(beat_in_bar),
            bar_number: Some(bar_number),
        }
    }

    pub fn is_downbeat(&self) -> bool {
        self.kind == TimelineMarkerKind::Beat && self.beat_in_bar == Some(1)
    }

    pub fn validate(&self) -> Result<(), TimelineError> {
        if self.id.trim().is_empty()
            || self.id != self.id.trim()
            || has_forbidden_control_char(&self.id)
        {
            return Err(TimelineError::InvalidSpec(
                "TimelineMarker id must not be empty, padded with whitespace, or contain control characters"
                    .to_string(),
            ));
        }
        if has_forbidden_control_char(&self.label) {
            return Err(TimelineError::InvalidSpec(
                "TimelineMarker label must not contain control characters".to_string(),
            ));
        }
        if self.beat_in_bar == Some(0) {
            return Err(TimelineError::InvalidSpec(
                "TimelineMarker beat_in_bar must be 1 or greater when set".to_string(),
            ));
        }
        if self.bar_number == Some(0) && self.beat_in_bar == Some(1) {
            return Err(TimelineError::InvalidSpec(
                "TimelineMarker cannot be a downbeat (beat_in_bar=1) in pickup bar 0".to_string(),
            ));
        }
        if has_forbidden_control_char(&self.color_hex) {
            return Err(TimelineError::InvalidSpec(
                "TimelineMarker color_hex must not contain control characters".to_string(),
            ));
        }
        validate_hex_color("TimelineMarker color_hex", &self.color_hex)?;
        Ok(())
    }
}

/// Parameters controlling PCM onset beat detection and marker placement.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BeatDetectionOptions {
    /// Offset (ms) added to each detected beat when placing markers on the timeline.
    #[serde(default)]
    pub timeline_offset_ms: u32,
    /// Optional seek offset (ms) into the source audio file.
    #[serde(default)]
    pub source_in_ms: u32,
    /// Optional maximum duration (ms) to analyze from the source audio file.
    #[serde(default)]
    pub max_duration_ms: Option<u32>,
    /// Minimum refractory interval between consecutive beats (ms; default 250ms = 240 BPM max).
    #[serde(default = "default_min_beat_interval_ms")]
    pub min_beat_interval_ms: u32,
    /// Local moving-average multiplier threshold for onset detection (default 1.5).
    #[serde(default = "default_onset_sensitivity")]
    pub sensitivity: f64,
    /// Marker color hex used when materializing regular on-beat markers (default `#38bdf8`).
    #[serde(default = "default_beat_color_hex")]
    pub marker_color_hex: String,
    /// When `true`, clears existing `Beat` markers before adding newly detected beats.
    #[serde(default = "default_true")]
    pub replace_existing_beats: bool,
}

impl Default for BeatDetectionOptions {
    fn default() -> Self {
        Self {
            timeline_offset_ms: 0,
            source_in_ms: 0,
            max_duration_ms: None,
            min_beat_interval_ms: default_min_beat_interval_ms(),
            sensitivity: default_onset_sensitivity(),
            marker_color_hex: default_beat_color_hex(),
            replace_existing_beats: true,
        }
    }
}

impl BeatDetectionOptions {
    pub fn validate(&self) -> Result<(), TimelineError> {
        if self.min_beat_interval_ms < 80 || self.min_beat_interval_ms > 2_000 {
            return Err(TimelineError::InvalidSpec(
                "BeatDetectionOptions min_beat_interval_ms must be within [80, 2000]".to_string(),
            ));
        }
        if !self.sensitivity.is_finite() || !(0.5..=10.0).contains(&self.sensitivity) {
            return Err(TimelineError::InvalidSpec(
                "BeatDetectionOptions sensitivity must be finite and within [0.5, 10.0]"
                    .to_string(),
            ));
        }
        if let Some(max_dur) = self.max_duration_ms {
            if max_dur == 0 {
                return Err(TimelineError::InvalidSpec(
                    "BeatDetectionOptions max_duration_ms must be positive when set".to_string(),
                ));
            }
        }
        if has_forbidden_control_char(&self.marker_color_hex) {
            return Err(TimelineError::InvalidSpec(
                "BeatDetectionOptions marker_color_hex must not contain control characters"
                    .to_string(),
            ));
        }
        validate_hex_color(
            "BeatDetectionOptions marker_color_hex",
            &self.marker_color_hex,
        )?;
        Ok(())
    }
}

/// Output of BGM beat & downbeat analysis.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DetectedBeats {
    pub source_path: String,
    pub estimated_bpm: f64,
    pub beat_times_ms: Vec<u32>,
    /// Timestamps (ms) of detected bar-head (downbeat / 1拍目) beats.
    #[serde(default)]
    pub downbeat_times_ms: Vec<u32>,
    /// 1-based beat position within a 4/4 bar (`1..=4`) parallel to `beat_times_ms`.
    #[serde(default)]
    pub beat_positions_in_bar: Vec<u8>,
    /// 1-based bar number (`0` for pickup beats before bar 1) parallel to `beat_times_ms`.
    #[serde(default)]
    pub bar_numbers: Vec<u32>,
    pub analyzed_duration_ms: u32,
}

impl DetectedBeats {
    fn empty(source_path: &str, analyzed_duration_ms: u32) -> Self {
        Self {
            source_path: source_path.to_string(),
            estimated_bpm: 0.0,
            beat_times_ms: Vec::new(),
            downbeat_times_ms: Vec::new(),
            beat_positions_in_bar: Vec::new(),
            bar_numbers: Vec::new(),
            analyzed_duration_ms,
        }
    }
}

/// 4-stage MIR beat & downbeat tracker operating on mono floating-point PCM samples:
///
/// 1. **Multi-Band Percussive SuperFlux OSF (~100 Hz)**: centered STFT + 32 log-spaced bands
///    weighted heavily toward kick/bass (`< 220 Hz`) and snare/mid percussion (`220..2500 Hz`),
///    with log compression, adjacent-band vibrato suppression, and adaptive mean subtraction so
///    sustained vocals and offbeat hi-hats do not overwhelm true beat transients.
/// 2. **Octave-Aware Tempo Estimation (`60..190 BPM`)**: unbiased OSF autocorrelation with
///    harmonic comb weighting, perceptual log-Gaussian tempo prior, explicit `T` vs `2T` vs `T/2`
///    octave disambiguation, and sub-frame parabolic refinement.
/// 3. **Dynamic Programming Periodic Beat Alignment (Ellis 2007)**: locks beats onto the true
///    musical pulse across vocal breaks, rubato, and offbeat fills.
/// 4. **Downbeat (Bar-Head / 1拍目) Phase Classification**: evaluates all 4 bar phases using
///    low-frequency kick onset energy, bass sustain, and bar-boundary harmonic spectral novelty.
pub fn estimate_beats_from_mono_pcm(
    source_path: &str,
    samples: &[f32],
    sample_rate: u32,
    options: &BeatDetectionOptions,
) -> Result<DetectedBeats, TimelineError> {
    options.validate()?;
    if sample_rate == 0 {
        return Err(TimelineError::InvalidSpec(
            "Audio sample_rate must be positive".to_string(),
        ));
    }

    let analyzed_duration_ms = ((samples.len() as f64 / f64::from(sample_rate)) * 1_000.0)
        .round()
        .clamp(0.0, f64::from(u32::MAX)) as u32;
    if samples.is_empty() {
        return Ok(DetectedBeats::empty(source_path, 0));
    }

    let max_abs = samples
        .iter()
        .map(|&s| finite_sample(s).abs())
        .fold(0.0_f64, f64::max);
    if !max_abs.is_finite() || max_abs < 1e-4 {
        return Ok(DetectedBeats::empty(source_path, analyzed_duration_ms));
    }

    let hop_samples = ((f64::from(sample_rate) * 0.010).round() as usize).max(1);
    let fps = f64::from(sample_rate) / hop_samples as f64;
    let features = extract_multiband_onset_features(samples, sample_rate, hop_samples, max_abs);

    if features.osf_beat.len() < 4 {
        return Ok(DetectedBeats::empty(source_path, analyzed_duration_ms));
    }

    let (first_audible, last_audible) = match find_audible_bounds(&features.frame_rms) {
        Some(bounds) => bounds,
        None => return Ok(DetectedBeats::empty(source_path, analyzed_duration_ms)),
    };

    let active_osf = &features.osf_beat[first_audible..=last_audible];
    let osf_std = compute_rms(active_osf);
    if !osf_std.is_finite() || osf_std < 1e-6 {
        return Ok(DetectedBeats::empty(source_path, analyzed_duration_ms));
    }

    let osf_norm: Vec<f64> = features.osf_beat.iter().map(|&v| v / osf_std).collect();

    let effective_max_bpm = if options.min_beat_interval_ms > 316 {
        let max_allowed = MAX_TEMPO_BPM.min(60_000.0 / f64::from(options.min_beat_interval_ms));
        if max_allowed < MIN_TEMPO_BPM {
            return Ok(DetectedBeats::empty(source_path, analyzed_duration_ms));
        }
        max_allowed
    } else {
        MAX_TEMPO_BPM
    };

    let Some(tempo_period_frames) = estimate_tempo_period_frames(
        &osf_norm[first_audible..=last_audible],
        fps,
        MIN_TEMPO_BPM,
        effective_max_bpm,
    ) else {
        return Ok(DetectedBeats::empty(source_path, analyzed_duration_ms));
    };

    let tracked_frames = track_beats_dp(
        &osf_norm,
        tempo_period_frames,
        first_audible,
        last_audible,
        options.sensitivity,
        fps,
        options.min_beat_interval_ms,
    );

    if tracked_frames.is_empty() {
        return Ok(DetectedBeats::empty(source_path, analyzed_duration_ms));
    }

    let mut aligned_frames: Vec<f64> = Vec::with_capacity(tracked_frames.len());
    let mut beat_times_ms: Vec<u32> = Vec::with_capacity(tracked_frames.len());
    for frame_pos in tracked_frames {
        let raw_ms = (frame_pos * hop_samples as f64 / f64::from(sample_rate)) * 1_000.0;
        let ms = raw_ms.round().clamp(0.0, f64::from(analyzed_duration_ms)) as u32;
        let resolved_ms = if let Some(&prev_ms) = beat_times_ms.last() {
            if ms.saturating_sub(prev_ms) < options.min_beat_interval_ms {
                let ceil_ms =
                    (frame_pos.ceil() * hop_samples as f64 / f64::from(sample_rate)) * 1_000.0;
                let ceil_candidate =
                    ceil_ms.round().clamp(0.0, f64::from(analyzed_duration_ms)) as u32;
                if ceil_candidate.saturating_sub(prev_ms) >= options.min_beat_interval_ms {
                    ceil_candidate
                } else if let Some(min_allowed) = prev_ms
                    .checked_add(options.min_beat_interval_ms)
                    .filter(|&v| v <= analyzed_duration_ms)
                {
                    min_allowed
                } else {
                    continue;
                }
            } else {
                ms
            }
        } else {
            ms
        };
        aligned_frames.push(frame_pos);
        beat_times_ms.push(resolved_ms);
    }

    if beat_times_ms.is_empty() {
        return Ok(DetectedBeats::empty(source_path, analyzed_duration_ms));
    }

    let estimated_bpm = refine_bpm_from_grid(tempo_period_frames, fps, &beat_times_ms);
    let (beat_positions_in_bar, bar_numbers, downbeat_times_ms) = classify_downbeats(
        &aligned_frames,
        &beat_times_ms,
        tempo_period_frames,
        &features,
    );

    Ok(DetectedBeats {
        source_path: source_path.to_string(),
        estimated_bpm,
        beat_times_ms,
        downbeat_times_ms,
        beat_positions_in_bar,
        bar_numbers,
        analyzed_duration_ms,
    })
}

struct OnsetFeatures {
    osf_beat: Vec<f64>,
    osf_low: Vec<f64>,
    low_energy: Vec<f64>,
    frame_rms: Vec<f64>,
    harmonic_profiles: Vec<[f64; HARMONIC_PROFILE_BINS]>,
}

struct FilterBand {
    bins: Vec<(usize, f64)>,
    beat_weight: f64,
    is_low: bool,
    harmonic_slot: Option<usize>,
}

fn select_fft_size(sample_rate: u32) -> usize {
    if sample_rate <= 16_000 {
        512
    } else if sample_rate <= 32_000 {
        1024
    } else {
        2048
    }
}

fn build_log_filterbank(fft_size: usize, sample_rate: u32) -> Vec<FilterBand> {
    let half_fft = fft_size / 2;
    let nyquist = f64::from(sample_rate) * 0.5;
    let f_min = 30.0_f64.min(nyquist * 0.25);
    let f_max = 8_000.0_f64.min(nyquist * 0.95);
    let bin_hz = f64::from(sample_rate) / fft_size as f64;

    let mut edges = Vec::with_capacity(NUM_FILTERBANK_BANDS + 2);
    let log_min = f_min.ln();
    let log_max = f_max.max(f_min * 2.0).ln();
    for i in 0..=(NUM_FILTERBANK_BANDS + 1) {
        let frac = i as f64 / (NUM_FILTERBANK_BANDS + 1) as f64;
        edges.push((log_min + frac * (log_max - log_min)).exp());
    }

    let mut bands = Vec::with_capacity(NUM_FILTERBANK_BANDS);
    for b in 0..NUM_FILTERBANK_BANDS {
        let f_lo = edges[b];
        let f_mid = edges[b + 1];
        let f_hi = edges[b + 2];

        let start_bin = ((f_lo / bin_hz).floor() as usize).max(1).min(half_fft);
        let end_bin = ((f_hi / bin_hz).ceil() as usize)
            .max(start_bin)
            .min(half_fft);

        let mut bins = Vec::new();
        for k in start_bin..=end_bin {
            let freq = k as f64 * bin_hz;
            let w = if freq <= f_mid {
                ((freq - f_lo) / (f_mid - f_lo).max(1e-6)).clamp(0.0, 1.0)
            } else {
                ((f_hi - freq) / (f_hi - f_mid).max(1e-6)).clamp(0.0, 1.0)
            };
            if w > 1e-4 {
                bins.push((k, w));
            }
        }
        if bins.is_empty() {
            let nearest = ((f_mid / bin_hz).round() as usize).clamp(1, half_fft);
            bins.push((nearest, 1.0));
        }

        // Normalize triangular filter energy so narrow low bands aren't drowned by wide high bands
        let weight_sum: f64 = bins.iter().map(|&(_, w)| w).sum();
        if weight_sum > 0.0 {
            for (_, w) in &mut bins {
                *w /= weight_sum;
            }
        }

        // Weight kick/bass heavily and snare/mid strongly while suppressing offbeat hi-hats
        let beat_weight = if f_mid < 220.0 {
            2.2
        } else if f_mid < 700.0 {
            1.15
        } else if f_mid < 2_200.0 {
            0.95
        } else if f_mid < 4_200.0 {
            0.50
        } else {
            0.15
        };

        let is_low = f_mid <= 220.0;
        let harmonic_slot = if (80.0..=2_200.0).contains(&f_mid) {
            let slot_frac = (f_mid.ln() - 80.0_f64.ln()) / (2_200.0_f64.ln() - 80.0_f64.ln());
            let slot = (slot_frac * (HARMONIC_PROFILE_BINS as f64 - 1.0))
                .round()
                .clamp(0.0, (HARMONIC_PROFILE_BINS - 1) as f64) as usize;
            Some(slot)
        } else {
            None
        };

        bands.push(FilterBand {
            bins,
            beat_weight,
            is_low,
            harmonic_slot,
        });
    }

    bands
}

#[inline]
fn finite_sample(sample: f32) -> f64 {
    let v = f64::from(sample);
    if v.is_finite() {
        v
    } else {
        0.0
    }
}

fn extract_multiband_onset_features(
    samples: &[f32],
    sample_rate: u32,
    hop_samples: usize,
    max_abs: f64,
) -> OnsetFeatures {
    let fft_size = select_fft_size(sample_rate);
    let half_fft = fft_size / 2;
    let num_frames = (samples.len() / hop_samples).max(1);
    let inv_peak = 1.0 / max_abs;

    let hann: Vec<f64> = (0..fft_size)
        .map(|n| 0.5 * (1.0 - (2.0 * PI * n as f64 / fft_size as f64).cos()))
        .collect();
    let bands = build_log_filterbank(fft_size, sample_rate);
    let fft_plan = Radix2FftPlan::new(fft_size);

    let mut re = vec![0.0_f64; fft_size];
    let mut im = vec![0.0_f64; fft_size];
    let mut mag = vec![0.0_f64; half_fft + 1];
    let mut prev_log_bands = vec![0.0_f64; NUM_FILTERBANK_BANDS];
    let mut cur_log_bands = vec![0.0_f64; NUM_FILTERBANK_BANDS];

    let mut raw_osf_beat = Vec::with_capacity(num_frames);
    let mut raw_osf_low = Vec::with_capacity(num_frames);
    let mut low_energy = Vec::with_capacity(num_frames);
    let mut frame_rms = Vec::with_capacity(num_frames);
    let mut harmonic_profiles = Vec::with_capacity(num_frames);

    let low_band_count = bands.iter().filter(|b| b.is_low).count().max(1) as f64;
    let fft_scale = 2.0 / fft_size as f64;

    for frame_idx in 0..num_frames {
        let center = (frame_idx * hop_samples) as isize;
        let win_start = center - half_fft as isize;

        let mut rms_sq = 0.0_f64;
        let mut rms_count = 0usize;
        for k in 0..fft_size {
            let sample_pos = win_start + k as isize;
            let s = if sample_pos >= 0 && (sample_pos as usize) < samples.len() {
                let v = finite_sample(samples[sample_pos as usize]) * inv_peak;
                rms_sq += v * v;
                rms_count += 1;
                v
            } else {
                0.0
            };
            re[k] = s * hann[k];
            im[k] = 0.0;
        }
        frame_rms.push((rms_sq / rms_count.max(1) as f64).sqrt());

        fft_plan.transform(&mut re, &mut im);
        for k in 0..=half_fft {
            mag[k] = (re[k] * re[k] + im[k] * im[k]).sqrt() * fft_scale;
        }

        let mut low_e_sum = 0.0_f64;
        let mut harmonic_vec = [0.0_f64; HARMONIC_PROFILE_BINS];
        let mut harmonic_counts = [0.0_f64; HARMONIC_PROFILE_BINS];

        for (b_idx, band) in bands.iter().enumerate() {
            let mut band_mag = 0.0_f64;
            for &(bin, w) in &band.bins {
                band_mag += mag[bin] * w;
            }
            // Log compression prevents vocal volume swells from dwarfing crisp drum transients
            let log_val = (1.0 + 120.0 * band_mag).ln();
            cur_log_bands[b_idx] = log_val;
            if band.is_low {
                low_e_sum += log_val;
            }
            if let Some(slot) = band.harmonic_slot {
                harmonic_vec[slot] += log_val;
                harmonic_counts[slot] += 1.0;
            }
        }

        for slot in 0..HARMONIC_PROFILE_BINS {
            if harmonic_counts[slot] > 0.0 {
                harmonic_vec[slot] /= harmonic_counts[slot];
            }
        }
        harmonic_profiles.push(harmonic_vec);
        low_energy.push(low_e_sum / low_band_count);

        // SuperFlux: compare against local frequency-neighborhood maximum of previous frame
        // to reject vocal vibrato and pitch glides while preserving percussive attacks.
        let mut flux_beat = 0.0_f64;
        let mut flux_low = 0.0_f64;
        for (b_idx, band) in bands.iter().enumerate() {
            let lo = b_idx.saturating_sub(1);
            let hi = (b_idx + 1).min(NUM_FILTERBANK_BANDS - 1);
            let mut ref_prev = prev_log_bands[b_idx];
            for &val in &prev_log_bands[lo..=hi] {
                if val > ref_prev {
                    ref_prev = val;
                }
            }
            let diff = (cur_log_bands[b_idx] - ref_prev).max(0.0);
            flux_beat += diff * band.beat_weight;
            if band.is_low {
                flux_low += diff;
            }
        }

        raw_osf_beat.push(flux_beat);
        raw_osf_low.push(flux_low);
        prev_log_bands.copy_from_slice(&cur_log_bands);
    }

    let osf_beat = smooth_3tap(&subtract_local_mean(&raw_osf_beat, 15));
    let osf_low = smooth_3tap(&subtract_local_mean(&raw_osf_low, 15));

    OnsetFeatures {
        osf_beat,
        osf_low,
        low_energy,
        frame_rms,
        harmonic_profiles,
    }
}

fn subtract_local_mean(signal: &[f64], radius: usize) -> Vec<f64> {
    let n = signal.len();
    if n == 0 {
        return Vec::new();
    }
    let mut prefix = Vec::with_capacity(n + 1);
    prefix.push(0.0_f64);
    for &v in signal {
        prefix.push(prefix[prefix.len() - 1] + v);
    }
    let mut out = Vec::with_capacity(n);
    for (i, &val) in signal.iter().enumerate() {
        let start = i.saturating_sub(radius);
        let end = (i + radius + 1).min(n);
        let mean = (prefix[end] - prefix[start]) / (end - start).max(1) as f64;
        out.push((val - mean).max(0.0));
    }
    out
}

fn smooth_3tap(signal: &[f64]) -> Vec<f64> {
    let n = signal.len();
    if n < 3 {
        return signal.to_vec();
    }
    let mut out = Vec::with_capacity(n);
    out.push(0.75 * signal[0] + 0.25 * signal[1]);
    for i in 1..(n - 1) {
        out.push(0.20 * signal[i - 1] + 0.60 * signal[i] + 0.20 * signal[i + 1]);
    }
    out.push(0.25 * signal[n - 2] + 0.75 * signal[n - 1]);
    out
}

fn find_audible_bounds(frame_rms: &[f64]) -> Option<(usize, usize)> {
    let peak = frame_rms.iter().copied().fold(0.0_f64, f64::max);
    if !peak.is_finite() || peak < 1e-4 {
        return None;
    }
    let thresh = peak * 0.03;
    let first = frame_rms.iter().position(|&v| v >= thresh)?;
    let last = frame_rms.iter().rposition(|&v| v >= thresh)?;
    if last <= first {
        return None;
    }
    Some((first, last))
}

fn compute_rms(values: &[f64]) -> f64 {
    if values.is_empty() {
        return 0.0;
    }
    let sum_sq: f64 = values.iter().map(|&v| v * v).sum();
    (sum_sq / values.len() as f64).sqrt()
}

/// Stage 2: Octave-aware tempo period estimation in OSF frames.
fn estimate_tempo_period_frames(osf: &[f64], fps: f64, min_bpm: f64, max_bpm: f64) -> Option<f64> {
    let n = osf.len();
    let lag_min = ((60.0 * fps) / max_bpm).floor().max(2.0) as usize;
    let lag_max_tempo = ((60.0 * fps) / min_bpm).ceil() as usize;
    let max_lag = ((n * 3) / 4)
        .min((fps * 4.2).ceil() as usize)
        .min(n.saturating_sub(2));
    if max_lag <= lag_min.saturating_add(2) {
        return None;
    }

    let mut acf = vec![0.0_f64; max_lag + 1];
    let energy0: f64 = osf.iter().map(|&v| v * v).sum::<f64>() / n as f64;
    if !energy0.is_finite() || energy0 <= 1e-12 {
        return None;
    }
    acf[0] = 1.0;

    for (lag, slot) in acf.iter_mut().enumerate().skip(1) {
        let count = n - lag;
        if count < 4 {
            break;
        }
        let dot: f64 = osf[..count]
            .iter()
            .zip(&osf[lag..])
            .map(|(&a, &b)| a * b)
            .sum();
        *slot = (dot / count as f64) / energy0;
    }

    let search_hi = lag_max_tempo.min(max_lag.saturating_sub(1));
    if search_hi < lag_min {
        return None;
    }

    let mut best_lag = lag_min;
    let mut best_score = f64::NEG_INFINITY;

    for lag in lag_min..=search_hi {
        let bpm = (60.0 * fps) / lag as f64;
        let comb = harmonic_comb_score(&acf, lag);
        let prior = tempo_prior_weight(bpm);
        let score = comb * prior;
        if score.is_finite() && score > best_score {
            best_score = score;
            best_lag = lag;
        }
    }

    if !best_score.is_finite() || best_score <= 1e-6 {
        return None;
    }

    // Explicit octave disambiguation:
    // 1) Guard against double-time (e.g. 8th-note hi-hats / syncopated vocals creating a 2x peak)
    let cur_bpm = (60.0 * fps) / best_lag as f64;
    if let Some(double_lag_target) = best_lag.checked_mul(2) {
        if cur_bpm * 0.5 >= min_bpm && double_lag_target <= max_lag {
            let (peak_cur_lag, r_cur) = local_acf_peak(&acf, best_lag, 2);
            let (peak_double_lag, r_double) = local_acf_peak(&acf, double_lag_target, 3);
            let strongly_weaker_odd_pulses = r_double > 1e-6 && r_cur < 0.72 * r_double;
            let high_tempo_prefers_half = cur_bpm > 155.0 && r_double > 1.12 * r_cur;
            if strongly_weaker_odd_pulses || high_tempo_prefers_half {
                best_lag = peak_double_lag;
            } else {
                best_lag = peak_cur_lag;
            }
        }
    }

    // 2) Guard against half-time (e.g. kick on 1&3 overshadowing snare on 2&4 in fast songs)
    let updated_bpm = (60.0 * fps) / best_lag as f64;
    let half_lag_target = best_lag / 2;
    if updated_bpm < 88.0 && updated_bpm * 2.0 <= max_bpm && half_lag_target >= lag_min {
        let (_, r_cur) = local_acf_peak(&acf, best_lag, 2);
        let (peak_half_lag, r_half) = local_acf_peak(&acf, half_lag_target, 2);
        if r_cur > 1e-6 && r_half >= 0.85 * r_cur {
            best_lag = peak_half_lag;
        }
    }

    // Sub-frame parabolic refinement combining fundamental lag and harmonic multiples (2x, 4x)
    Some(refine_lag_subframe(&acf, best_lag))
}

fn harmonic_comb_score(acf: &[f64], lag: usize) -> f64 {
    const WEIGHTS: [(usize, f64); 4] = [(1, 1.0), (2, 0.55), (3, 0.25), (4, 0.20)];
    let mut weighted_sum = 0.0_f64;
    let mut weight_total = 0.0_f64;
    for (mult, weight) in WEIGHTS {
        let target = lag * mult;
        if target < acf.len() {
            let radius = mult.min(2);
            let (_, val) = local_acf_peak(acf, target, radius);
            weighted_sum += weight * val;
            weight_total += weight;
        }
    }
    if weight_total > 0.0 {
        weighted_sum / weight_total
    } else {
        0.0
    }
}

fn tempo_prior_weight(bpm: f64) -> f64 {
    let octaves = (bpm / TEMPO_PRIOR_CENTER_BPM).log2();
    (-0.5 * (octaves / TEMPO_PRIOR_SIGMA_OCTAVES).powi(2)).exp()
}

fn local_acf_peak(acf: &[f64], center: usize, radius: usize) -> (usize, f64) {
    let lo = center.saturating_sub(radius).max(1);
    let hi = (center + radius).min(acf.len().saturating_sub(1));
    let mut best_idx = center.clamp(lo, hi);
    let mut best_val = acf[best_idx];
    for (idx, &val) in acf.iter().enumerate().take(hi + 1).skip(lo) {
        if val > best_val {
            best_val = val;
            best_idx = idx;
        }
    }
    (best_idx, best_val)
}

fn parabolic_peak_offset(left: f64, center: f64, right: f64) -> f64 {
    if !left.is_finite() || !center.is_finite() || !right.is_finite() {
        return 0.0;
    }
    let denom = left - 2.0 * center + right;
    if !denom.is_finite() || denom.abs() < 1e-12 || center < left || center < right {
        return 0.0;
    }
    (0.5 * (left - right) / denom).clamp(-0.5, 0.5)
}

fn refine_lag_subframe(acf: &[f64], base_lag: usize) -> f64 {
    let refine_one = |idx: usize| -> f64 {
        if idx > 1 && idx + 1 < acf.len() {
            idx as f64 + parabolic_peak_offset(acf[idx - 1], acf[idx], acf[idx + 1])
        } else {
            idx as f64
        }
    };

    let l1 = refine_one(base_lag);
    let mut weighted_period = l1;
    let mut total_w = 1.0_f64;

    for (mult, weight) in [(2usize, 1.5_f64), (4usize, 2.0_f64)] {
        let expected = base_lag * mult;
        if expected + 2 < acf.len() {
            let (peak_idx, peak_val) = local_acf_peak(acf, expected, 2);
            if peak_val > 0.35 * acf[base_lag] {
                let candidate_period = refine_one(peak_idx) / mult as f64;
                if (candidate_period - l1).abs() <= 1.0 {
                    weighted_period += candidate_period * weight;
                    total_w += weight;
                }
            }
        }
    }

    let refined = weighted_period / total_w;
    if refined.is_finite() && refined > 0.0 {
        refined
    } else {
        base_lag as f64
    }
}

/// Stage 3: Ellis (2007) dynamic programming beat tracker.
fn track_beats_dp(
    osf_norm: &[f64],
    period_frames: f64,
    first_audible: usize,
    last_audible: usize,
    sensitivity: f64,
    fps: f64,
    min_beat_interval_ms: u32,
) -> Vec<f64> {
    let n = osf_norm.len();
    if n == 0 || last_audible <= first_audible {
        return Vec::new();
    }

    // Narrow Gaussian smoothing (~10ms sigma) absorbs sub-frame period rounding while keeping
    // tracked beat positions locked within ~10ms of actual transients.
    let local_score = gaussian_smooth(osf_norm, 1.0);
    let raw_active_std = compute_rms(&local_score[first_audible..=last_audible]);
    if !raw_active_std.is_finite() {
        return Vec::new();
    }
    let active_std = raw_active_std.max(1e-6);
    let score_norm: Vec<f64> = local_score.iter().map(|&v| v / active_std).collect();

    // Scale DP tightness gently with sensitivity (higher sensitivity = slightly looser tracking,
    // default 1.5 = Ellis standard 100.0) while preventing offbeat jumps.
    let sensitivity_factor = (1.5 / sensitivity.clamp(0.8, 3.0)).clamp(0.7, 1.3);
    let tightness = DP_TIGHTNESS * sensitivity_factor;

    let min_interval_frames = ((f64::from(min_beat_interval_ms) / 1_000.0) * fps)
        .ceil()
        .max(1.0) as usize;
    let min_step = (period_frames * 0.55)
        .round()
        .max(1.0)
        .max(min_interval_frames as f64) as usize;
    let max_step = (period_frames * 1.65)
        .round()
        .max(min_step.saturating_add(1) as f64) as usize;
    let start_window_end =
        (first_audible + (period_frames * 1.25).ceil() as usize).min(last_audible);

    let mut cum_score = vec![f64::NEG_INFINITY; n];
    let mut backlink: Vec<Option<usize>> = vec![None; n];

    for t in first_audible..=last_audible {
        let mut best_score = if t <= start_window_end {
            score_norm[t]
        } else {
            f64::NEG_INFINITY
        };
        let mut best_prev: Option<usize> = None;

        if t >= first_audible + min_step {
            let p_lo = t.saturating_sub(max_step).max(first_audible);
            let p_hi = t - min_step;
            for (p, &prev_score) in cum_score.iter().enumerate().take(p_hi + 1).skip(p_lo) {
                if !prev_score.is_finite() {
                    continue;
                }
                let dt = (t - p) as f64;
                let ratio = dt / period_frames;
                let penalty = -tightness * ratio.ln().powi(2);
                let cand = prev_score + penalty + score_norm[t];
                if cand.is_finite() && cand > best_score {
                    best_score = cand;
                    best_prev = Some(p);
                }
            }
        }

        cum_score[t] = best_score;
        backlink[t] = best_prev;
    }

    let end_window_start = last_audible
        .saturating_sub(period_frames.round() as usize)
        .max(first_audible);
    let mut end_frame = last_audible;
    let mut best_end_score = f64::NEG_INFINITY;
    for (t, &val) in cum_score
        .iter()
        .enumerate()
        .take(last_audible + 1)
        .skip(end_window_start)
    {
        if val > best_end_score {
            best_end_score = val;
            end_frame = t;
        }
    }

    if !best_end_score.is_finite() {
        return Vec::new();
    }

    let mut frames_rev = Vec::new();
    let mut cur = Some(end_frame);
    while let Some(idx) = cur {
        frames_rev.push(idx);
        cur = backlink[idx];
    }
    frames_rev.reverse();

    // Sub-frame peak refinement on the unsmoothed onset curve within ±1 frame
    frames_rev
        .into_iter()
        .map(|idx| {
            if idx > 0 && idx + 1 < score_norm.len() {
                idx as f64
                    + parabolic_peak_offset(
                        score_norm[idx - 1],
                        score_norm[idx],
                        score_norm[idx + 1],
                    )
            } else {
                idx as f64
            }
        })
        .collect()
}

fn gaussian_smooth(signal: &[f64], sigma: f64) -> Vec<f64> {
    let radius = (sigma * 3.0).ceil() as usize;
    let mut kernel = Vec::with_capacity(radius * 2 + 1);
    let mut sum = 0.0_f64;
    for k in -(radius as isize)..=(radius as isize) {
        let w = (-0.5 * (k as f64 / sigma).powi(2)).exp();
        kernel.push(w);
        sum += w;
    }
    for w in &mut kernel {
        *w /= sum;
    }

    let n = signal.len();
    let mut out = vec![0.0_f64; n];
    for (i, slot) in out.iter_mut().enumerate() {
        let mut acc = 0.0_f64;
        for (j, &w) in kernel.iter().enumerate() {
            let offset = j as isize - radius as isize;
            let pos = (i as isize + offset).clamp(0, (n - 1) as isize) as usize;
            acc += signal[pos] * w;
        }
        *slot = acc;
    }
    out
}

fn refine_bpm_from_grid(period_frames: f64, fps: f64, beat_times_ms: &[u32]) -> f64 {
    if !period_frames.is_finite() || period_frames <= 0.0 || !fps.is_finite() || fps <= 0.0 {
        return 0.0;
    }
    let bpm_acf = (60.0 * fps) / period_frames;
    if !bpm_acf.is_finite() || bpm_acf <= 0.0 {
        return 0.0;
    }
    let refined = if beat_times_ms.len() >= 4 {
        let m = beat_times_ms.len() as f64;
        let mean_x = (m - 1.0) * 0.5;
        let mean_y: f64 = beat_times_ms.iter().map(|&t| f64::from(t)).sum::<f64>() / m;
        let mut num = 0.0_f64;
        let mut den = 0.0_f64;
        for (idx, &t) in beat_times_ms.iter().enumerate() {
            let dx = idx as f64 - mean_x;
            num += dx * (f64::from(t) - mean_y);
            den += dx * dx;
        }
        if den > 0.0 && num > 0.0 {
            let slope_ms = num / den;
            let bpm_ols = 60_000.0 / slope_ms;
            if slope_ms > 0.0
                && bpm_ols.is_finite()
                && ((bpm_ols - bpm_acf) / bpm_acf).abs() <= 0.03
            {
                bpm_ols
            } else {
                bpm_acf
            }
        } else {
            bpm_acf
        }
    } else {
        bpm_acf
    };
    if refined.is_finite() && refined > 0.0 {
        let rounded = (refined * 100.0).round() / 100.0;
        if rounded == 0.0 {
            0.0
        } else {
            rounded
        }
    } else {
        0.0
    }
}

/// Stage 4: Classify bar-head (downbeat / 1拍目) phase in 4/4 meter using kick onset strength,
/// low-end bass sustain, and bar-boundary harmonic spectral novelty.
fn classify_downbeats(
    tracked_frames: &[f64],
    beat_times_ms: &[u32],
    period_frames: f64,
    features: &OnsetFeatures,
) -> (Vec<u8>, Vec<u32>, Vec<u32>) {
    let m = tracked_frames.len();
    if m == 0 {
        return (Vec::new(), Vec::new(), Vec::new());
    }

    let n = features.osf_low.len();
    let half_beat = (period_frames * 0.45).round().max(2.0) as usize;
    let third_beat = (period_frames * 0.35).round().max(2.0) as usize;

    let mut kick_scores = Vec::with_capacity(m);
    let mut bass_sustains = Vec::with_capacity(m);
    let mut chord_changes = Vec::with_capacity(m);

    for &frame_f in tracked_frames {
        let center = (frame_f.round() as usize).min(n.saturating_sub(1));

        // 1. Kick/low-frequency transient peak within ±2 frames (~±20ms)
        let k_lo = center.saturating_sub(2);
        let k_hi = (center + 2).min(n - 1);
        let kick_peak = features.osf_low[k_lo..=k_hi]
            .iter()
            .copied()
            .fold(0.0_f64, f64::max);
        kick_scores.push(kick_peak);

        // 2. Low-frequency bass sustain right after beat onset
        let b_hi = (center + third_beat).min(n - 1);
        let bass_mean =
            features.low_energy[center..=b_hi].iter().sum::<f64>() / (b_hi - center + 1) as f64;
        bass_sustains.push(bass_mean);

        // 3. Harmonic/spectral change across the beat boundary (chord changes cluster on Beat 1)
        let prev_lo = center.saturating_sub(half_beat);
        let prev_hi = center.saturating_sub(1);
        let next_lo = (center + 1).min(n - 1);
        let next_hi = (center + half_beat).min(n - 1);
        let change = if prev_hi > prev_lo && next_hi > next_lo {
            harmonic_change_distance(
                &features.harmonic_profiles[prev_lo..=prev_hi],
                &features.harmonic_profiles[next_lo..=next_hi],
            )
        } else {
            0.0
        };
        chord_changes.push(change);
    }

    let norm_kick = normalize_by_mean(&kick_scores);
    let norm_bass = normalize_by_mean(&bass_sustains);
    let norm_chord = normalize_by_mean(&chord_changes);

    let beat_accent: Vec<f64> = (0..m)
        .map(|i| 0.45 * norm_kick[i] + 0.25 * norm_bass[i] + 0.30 * norm_chord[i])
        .collect();

    let mut best_phase = 0usize;
    let mut best_phase_score = f64::NEG_INFINITY;

    for phase in 0..4usize {
        let mean_on = |target_mod: usize, arr: &[f64]| -> f64 {
            let mut sum = 0.0_f64;
            let mut cnt = 0usize;
            for (idx, &val) in arr.iter().enumerate() {
                if idx % 4 == target_mod {
                    sum += val;
                    cnt += 1;
                }
            }
            if cnt > 0 {
                sum / cnt as f64
            } else {
                0.0
            }
        };

        let beat1_accent = mean_on(phase, &beat_accent);
        let beat3_kick = mean_on((phase + 2) % 4, &norm_kick);
        let backbeat_kick =
            0.5 * (mean_on((phase + 1) % 4, &norm_kick) + mean_on((phase + 3) % 4, &norm_kick));

        // Mild deterministic tie-break (+0.03) for phase 0 so uniform click tracks start on Bar 1.1
        let start_prior = if phase == 0 { 0.03 } else { 0.0 };
        let phase_score = beat1_accent + 0.22 * beat3_kick - 0.15 * backbeat_kick + start_prior;

        if phase_score > best_phase_score {
            best_phase_score = phase_score;
            best_phase = phase;
        }
    }

    let mut beat_positions_in_bar = Vec::with_capacity(m);
    let mut bar_numbers = Vec::with_capacity(m);
    let mut downbeat_times_ms = Vec::new();
    let mut current_bar: u32 = 0;

    for (idx, &time_ms) in beat_times_ms.iter().enumerate() {
        let beat_in_bar = (((idx + 4 - best_phase) % 4) + 1) as u8;
        if beat_in_bar == 1 {
            current_bar = current_bar.saturating_add(1);
            downbeat_times_ms.push(time_ms);
        }
        beat_positions_in_bar.push(beat_in_bar);
        bar_numbers.push(current_bar);
    }

    (beat_positions_in_bar, bar_numbers, downbeat_times_ms)
}

fn harmonic_change_distance(
    before: &[[f64; HARMONIC_PROFILE_BINS]],
    after: &[[f64; HARMONIC_PROFILE_BINS]],
) -> f64 {
    let mut mean_a = [0.0_f64; HARMONIC_PROFILE_BINS];
    let mut mean_b = [0.0_f64; HARMONIC_PROFILE_BINS];
    for frame in before {
        for (dst, &v) in mean_a.iter_mut().zip(frame.iter()) {
            *dst += v;
        }
    }
    for frame in after {
        for (dst, &v) in mean_b.iter_mut().zip(frame.iter()) {
            *dst += v;
        }
    }
    let inv_a = 1.0 / before.len().max(1) as f64;
    let inv_b = 1.0 / after.len().max(1) as f64;

    let mut l1_pos = 0.0_f64;
    let mut dot = 0.0_f64;
    let mut norm_a = 0.0_f64;
    let mut norm_b = 0.0_f64;
    for i in 0..HARMONIC_PROFILE_BINS {
        let a = mean_a[i] * inv_a;
        let b = mean_b[i] * inv_b;
        l1_pos += (b - a).abs();
        dot += a * b;
        norm_a += a * a;
        norm_b += b * b;
    }
    let denom = norm_a.sqrt() * norm_b.sqrt();
    let cosine_dist = if denom.is_finite() && denom > 1e-12 {
        (1.0 - (dot / denom).clamp(-1.0, 1.0)).max(0.0)
    } else {
        0.0
    };
    0.5 * (l1_pos / HARMONIC_PROFILE_BINS as f64) + 1.5 * cosine_dist
}

fn normalize_by_mean(values: &[f64]) -> Vec<f64> {
    let mean = values.iter().sum::<f64>() / values.len().max(1) as f64;
    if !mean.is_finite() || mean <= 1e-9 {
        return vec![0.0; values.len()];
    }
    values.iter().map(|&v| v / mean).collect()
}

/// Pure-Rust iterative Radix-2 Cooley-Tukey FFT plan (zero external dependencies).
struct Radix2FftPlan {
    size: usize,
    bit_rev: Vec<usize>,
    twiddles: Vec<(f64, f64)>,
}

impl Radix2FftPlan {
    fn new(size: usize) -> Self {
        debug_assert!(size.is_power_of_two());
        let bits = size.trailing_zeros() as usize;
        let bit_rev = (0..size)
            .map(|i| i.reverse_bits() >> (usize::BITS as usize - bits))
            .collect();
        let half = size / 2;
        let twiddles = (0..half)
            .map(|k| {
                let angle = -2.0 * PI * k as f64 / size as f64;
                (angle.cos(), angle.sin())
            })
            .collect();
        Self {
            size,
            bit_rev,
            twiddles,
        }
    }

    fn transform(&self, re: &mut [f64], im: &mut [f64]) {
        let n = self.size;
        for (i, &j) in self.bit_rev.iter().enumerate().take(n) {
            if i < j {
                re.swap(i, j);
                im.swap(i, j);
            }
        }

        let mut len = 2usize;
        while len <= n {
            let half = len / 2;
            let step = n / len;
            for start in (0..n).step_by(len) {
                for k in 0..half {
                    let (wr, wi) = self.twiddles[k * step];
                    let u_idx = start + k;
                    let v_idx = start + k + half;
                    let tr = wr * re[v_idx] - wi * im[v_idx];
                    let ti = wr * im[v_idx] + wi * re[v_idx];
                    re[v_idx] = re[u_idx] - tr;
                    im[v_idx] = im[u_idx] - ti;
                    re[u_idx] += tr;
                    im[u_idx] += ti;
                }
            }
            len *= 2;
        }
    }
}
