use std::f64::consts::{FRAC_1_SQRT_2, FRAC_PI_2, PI};

use serde::{Deserialize, Serialize};

use super::{
    db_to_linear, normalize_neg_zero_f32, normalize_neg_zero_f64, validate_range,
    validate_sample_rate, AudioDspError,
};

/// Default 4th-order Linkwitz-Riley LFE lowpass crossover frequency (Hz).
pub const LFE_CROSSOVER_HZ: f64 = 120.0;

/// Minimum configurable LFE lowpass crossover frequency (Hz).
pub const MIN_LFE_CROSSOVER_HZ: f64 = 40.0;

/// Maximum configurable LFE lowpass crossover frequency (Hz).
pub const MAX_LFE_CROSSOVER_HZ: f64 = 250.0;

/// Minimum LFE send level in dB (`-60.0 dB` represents strict mute `0.0`).
pub const MIN_LFE_SEND_DB: f64 = -60.0;

/// Maximum LFE send level in dB.
pub const MAX_LFE_SEND_DB: f64 = 0.0;

/// Standard ITU-R BS.775 folddown attenuation coefficient (`-3.01 dB = 1 / sqrt(2)`).
pub const ITU_BS775_COEFF: f64 = FRAC_1_SQRT_2;

/// Maximum supported output channel count (`Atmos7_1_4`).
pub const MAX_SPATIAL_CHANNELS: usize = 12;

/// Maximum total interleaved output sample budget (~60 s at 48 kHz 7.1.4 = 34,560,000 samples).
pub const MAX_SPATIAL_OUTPUT_SAMPLES: usize = 48_000 * 60 * MAX_SPATIAL_CHANNELS;

/// Average human head radius (m) for the Woodworth spherical head ITD model.
pub const HEAD_RADIUS_M: f64 = 0.0875;

/// Speed of sound in air at ~20 C (m/s) for the Woodworth spherical head ITD model.
pub const SPEED_OF_SOUND_M_S: f64 = 343.0;

const SILENCE_DELTA_FLOOR_DB: f64 = -120.0;
const RMS_ENERGY_EPS: f64 = 1e-12;
const CORR_ENERGY_EPS: f64 = 1e-24;
const HEAD_SHADOW_HIGH_HZ: f64 = 18_000.0;
const HEAD_SHADOW_LOW_HZ: f64 = 1_200.0;
const ORBIT_RADIUS: f64 = 0.85;
const FLYBY_X_SCALE: f64 = 0.2;
const ELEVATION_ITD_ATTENUATION: f64 = 0.35;
const BINAURAL_NEAR_BOOST: f64 = 0.35;
const BINAURAL_FAR_ATTEN: f64 = 0.55;

const LABELS_STEREO_2_0: [&str; 2] = ["L", "R"];
const LABELS_SURROUND_5_1: [&str; 6] = ["L", "R", "C", "LFE", "Ls", "Rs"];
const LABELS_ATMOS_7_1_4: [&str; 12] = [
    "L", "R", "C", "LFE", "Lss", "Rss", "Lrs", "Rrs", "Ltf", "Rtf", "Ltr", "Rtr",
];

/// Supported multichannel speaker layouts for 3D spatial panning and BS.775 folddown.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SpatialChannelLayout {
    Stereo2_0,
    Surround5_1,
    Atmos7_1_4,
}

impl SpatialChannelLayout {
    pub const fn channel_count(self) -> usize {
        match self {
            Self::Stereo2_0 => 2,
            Self::Surround5_1 => 6,
            Self::Atmos7_1_4 => 12,
        }
    }

    pub const fn main_channel_count(self) -> usize {
        match self {
            Self::Stereo2_0 => 2,
            Self::Surround5_1 => 5,
            Self::Atmos7_1_4 => 11,
        }
    }

    pub const fn lfe_channel_index(self) -> Option<usize> {
        match self {
            Self::Stereo2_0 => None,
            Self::Surround5_1 | Self::Atmos7_1_4 => Some(3),
        }
    }

    pub const fn channel_labels(self) -> &'static [&'static str] {
        match self {
            Self::Stereo2_0 => &LABELS_STEREO_2_0,
            Self::Surround5_1 => &LABELS_SURROUND_5_1,
            Self::Atmos7_1_4 => &LABELS_ATMOS_7_1_4,
        }
    }
}

/// Deterministic animated trajectory evaluated per sample across `[phase_start, phase_end]`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SpatialTrajectory {
    #[default]
    StaticPoint,
    Orbit360,
    FlybyFrontToRear,
    LrPendulum,
    HeightRise,
}

/// Evaluated normalized 3D sound object position.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct SpatialPosition {
    pub pan_x: f64,
    pub pan_y: f64,
    pub elevation_z: f64,
}

/// Complete configuration for multichannel 3D panning and binaural rendering.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct SpatialPannerConfig {
    pub layout: SpatialChannelLayout,
    pub pan_x: f64,
    pub pan_y: f64,
    pub elevation_z: f64,
    pub spread: f64,
    pub center_divergence: f64,
    pub lfe_send_db: f64,
    pub lfe_crossover_hz: f64,
    pub trajectory: SpatialTrajectory,
    pub phase_start: f64,
    pub phase_end: f64,
}

impl Default for SpatialPannerConfig {
    fn default() -> Self {
        Self {
            layout: SpatialChannelLayout::Surround5_1,
            pan_x: 0.0,
            pan_y: 1.0,
            elevation_z: 0.0,
            spread: 0.0,
            center_divergence: 1.0,
            lfe_send_db: MIN_LFE_SEND_DB,
            lfe_crossover_hz: LFE_CROSSOVER_HZ,
            trajectory: SpatialTrajectory::StaticPoint,
            phase_start: 0.0,
            phase_end: 1.0,
        }
    }
}

impl SpatialPannerConfig {
    pub fn validate(&self, sample_rate_hz: u32) -> Result<(), AudioDspError> {
        validate_sample_rate(sample_rate_hz)?;
        validate_range("pan_x", self.pan_x, -1.0, 1.0)?;
        validate_range("pan_y", self.pan_y, -1.0, 1.0)?;
        validate_range("elevation_z", self.elevation_z, 0.0, 1.0)?;
        validate_range("spread", self.spread, 0.0, 1.0)?;
        validate_range("center_divergence", self.center_divergence, 0.0, 1.0)?;
        validate_range(
            "lfe_send_db",
            self.lfe_send_db,
            MIN_LFE_SEND_DB,
            MAX_LFE_SEND_DB,
        )?;
        let nyquist_cap = MAX_LFE_CROSSOVER_HZ.min(f64::from(sample_rate_hz) * 0.45);
        validate_range(
            "lfe_crossover_hz",
            self.lfe_crossover_hz,
            MIN_LFE_CROSSOVER_HZ,
            nyquist_cap,
        )?;
        validate_range("phase_start", self.phase_start, 0.0, 1.0)?;
        validate_range("phase_end", self.phase_end, 0.0, 1.0)?;
        Ok(())
    }
}

/// Telemetry emitted alongside multichannel spatial surround output.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SpatialPannerReport {
    pub sample_rate_hz: u32,
    pub layout: SpatialChannelLayout,
    pub output_channels: usize,
    pub input_frames: usize,
    pub output_frames: usize,
    pub lfe_crossover_hz: f64,
    pub lfe_send_db: f64,
    pub lfe_peak_linear: f64,
    pub peak_linear: f64,
}

/// Interleaved `f32` multichannel output paired with its spatial rendering report.
#[derive(Debug, Clone, PartialEq)]
pub struct SpatialPannerResult {
    pub samples: Vec<f32>,
    pub report: SpatialPannerReport,
}

/// ITU-R BS.775 folddown waveform measurements (RMS/correlation computed in `f64`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FolddownReport {
    pub sample_rate_hz: u32,
    pub layout: SpatialChannelLayout,
    pub input_channels: usize,
    pub frames: usize,
    pub input_total_rms: f64,
    pub stereo_total_rms: f64,
    pub mono_rms: f64,
    pub stereo_folddown_delta_db: f64,
    pub mono_folddown_delta_db: f64,
    /// Zero-mean cosine similarity in `[-1.0, 1.0]` (`0.0` on silent/degenerate energy).
    /// Note: may differ from mean-subtracted Pearson correlation when input carries DC offset.
    pub phase_correlation: f64,
    pub stereo_peak_linear: f64,
    pub mono_peak_linear: f64,
}

/// Folded-down stereo (interleaved 2ch) and mono (1ch) waveforms with BS.775 report.
#[derive(Debug, Clone, PartialEq)]
pub struct FolddownResult {
    pub stereo_samples: Vec<f32>,
    pub mono_samples: Vec<f32>,
    pub report: FolddownReport,
}

/// Telemetry emitted alongside binaural ITD/ILD headphone output.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BinauralRenderReport {
    pub sample_rate_hz: u32,
    pub input_frames: usize,
    pub output_frames: usize,
    pub left_rms: f64,
    pub right_rms: f64,
    pub left_peak_linear: f64,
    pub right_peak_linear: f64,
    pub peak_itd_ms: f64,
}

/// Interleaved stereo `f32` binaural output paired with its spatial telemetry.
#[derive(Debug, Clone, PartialEq)]
pub struct BinauralRenderResult {
    pub samples: Vec<f32>,
    pub report: BinauralRenderReport,
}

#[derive(Debug, Clone, Copy)]
struct ButterworthBiquad {
    b0: f64,
    b1: f64,
    b2: f64,
    a1: f64,
    a2: f64,
    z1: f64,
    z2: f64,
}

impl ButterworthBiquad {
    fn lowpass(freq_hz: f64, sample_rate: f64) -> Self {
        let w0 = 2.0 * PI * freq_hz / sample_rate;
        let cos_w0 = w0.cos();
        let alpha = w0.sin() / (2.0 * FRAC_1_SQRT_2);
        let a0 = 1.0 + alpha;
        let b1 = (1.0 - cos_w0) / a0;
        let b0 = b1 * 0.5;
        Self {
            b0,
            b1,
            b2: b0,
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
struct LfeLr4Lowpass {
    s1: ButterworthBiquad,
    s2: ButterworthBiquad,
}

impl LfeLr4Lowpass {
    fn new(freq_hz: f64, sample_rate: f64) -> Self {
        Self {
            s1: ButterworthBiquad::lowpass(freq_hz, sample_rate),
            s2: ButterworthBiquad::lowpass(freq_hz, sample_rate),
        }
    }

    #[inline]
    fn process(&mut self, x: f64) -> f64 {
        self.s2.process(self.s1.process(x))
    }
}

/// Validates sample count multiplication overflow and memory budget prior to allocation.
pub fn validate_spatial_budget(frames: usize, channels: usize) -> Result<usize, AudioDspError> {
    if channels == 0 || channels > MAX_SPATIAL_CHANNELS {
        return Err(AudioDspError::InvalidConfig(format!(
            "channels ({channels}) must be within 1..={MAX_SPATIAL_CHANNELS}"
        )));
    }
    let total_samples = frames.checked_mul(channels).ok_or_else(|| {
        AudioDspError::InvalidConfig("spatial PCM sample count overflow".to_string())
    })?;
    if total_samples > MAX_SPATIAL_OUTPUT_SAMPLES {
        return Err(AudioDspError::InvalidConfig(format!(
            "spatial PCM sample count ({total_samples}) exceeds maximum budget ({MAX_SPATIAL_OUTPUT_SAMPLES})"
        )));
    }
    Ok(total_samples)
}

/// Evaluates a normalized 3D trajectory at `phase` in `[0.0, 1.0]`.
pub fn evaluate_trajectory(
    trajectory: SpatialTrajectory,
    base_pan_x: f64,
    base_pan_y: f64,
    base_elevation_z: f64,
    phase: f64,
) -> Result<SpatialPosition, AudioDspError> {
    validate_range("pan_x", base_pan_x, -1.0, 1.0)?;
    validate_range("pan_y", base_pan_y, -1.0, 1.0)?;
    validate_range("elevation_z", base_elevation_z, 0.0, 1.0)?;
    validate_range("phase", phase, 0.0, 1.0)?;
    Ok(evaluate_trajectory_unchecked(
        trajectory,
        base_pan_x,
        base_pan_y,
        base_elevation_z,
        phase,
    ))
}

/// Computes constant-power 3D speaker amplitude gains for `pos` (LFE gain is always `0.0`).
pub fn compute_speaker_gains(
    config: &SpatialPannerConfig,
    pos: SpatialPosition,
) -> Result<Vec<f64>, AudioDspError> {
    validate_range("pos.pan_x", pos.pan_x, -1.0, 1.0)?;
    validate_range("pos.pan_y", pos.pan_y, -1.0, 1.0)?;
    validate_range("pos.elevation_z", pos.elevation_z, 0.0, 1.0)?;
    validate_range("spread", config.spread, 0.0, 1.0)?;
    validate_range("center_divergence", config.center_divergence, 0.0, 1.0)?;

    let mut gains = [0.0_f64; MAX_SPATIAL_CHANNELS];
    let ch_count = config.layout.channel_count();
    compute_speaker_gains_into(
        config.layout,
        pos,
        config.spread,
        config.center_divergence,
        &mut gains[..ch_count],
    );
    Ok(gains[..ch_count].to_vec())
}

/// Renders mono PCM into interleaved 2.0 / 5.1 / 7.1.4 spatial audio with independent LR4 LFE.
pub fn render_spatial_surround(
    mono_input: &[f32],
    sample_rate_hz: u32,
    config: &SpatialPannerConfig,
) -> Result<SpatialPannerResult, AudioDspError> {
    config.validate(sample_rate_hz)?;
    if mono_input.is_empty() {
        return Err(AudioDspError::InvalidConfig(
            "mono_input must not be empty".to_string(),
        ));
    }
    let ch_count = config.layout.channel_count();
    let frames = mono_input.len();
    let total_out = validate_spatial_budget(frames, ch_count)?;
    validate_finite_pcm(mono_input, "mono_input")?;

    let lfe_idx = config.layout.lfe_channel_index();
    let lfe_active = lfe_idx.is_some() && config.lfe_send_db > MIN_LFE_SEND_DB;
    let lfe_gain = if lfe_active {
        db_to_linear(config.lfe_send_db)
    } else {
        0.0
    };
    let mut lfe_filter = LfeLr4Lowpass::new(config.lfe_crossover_hz, f64::from(sample_rate_hz));

    let mut output = vec![0.0_f32; total_out];
    let mut gains_buf = [0.0_f64; MAX_SPATIAL_CHANNELS];
    let mut peak_linear = 0.0_f64;
    let mut lfe_peak_linear = 0.0_f64;
    let phase_delta = config.phase_end - config.phase_start;
    let denom = if frames > 1 { (frames - 1) as f64 } else { 1.0 };

    for (frame_idx, (&sample_f32, out_frame)) in mono_input
        .iter()
        .zip(output.chunks_exact_mut(ch_count))
        .enumerate()
    {
        let phase = if frames <= 1 {
            config.phase_start
        } else {
            (config.phase_start + (frame_idx as f64 / denom) * phase_delta).clamp(0.0, 1.0)
        };
        let pos = evaluate_trajectory_unchecked(
            config.trajectory,
            config.pan_x,
            config.pan_y,
            config.elevation_z,
            phase,
        );
        compute_speaker_gains_into(
            config.layout,
            pos,
            config.spread,
            config.center_divergence,
            &mut gains_buf[..ch_count],
        );

        let x = f64::from(sample_f32);
        let lfe_val = if lfe_active {
            lfe_filter.process(x) * lfe_gain
        } else {
            0.0
        };

        for (ch, (out_sample, &gain)) in out_frame
            .iter_mut()
            .zip(gains_buf[..ch_count].iter())
            .enumerate()
        {
            let raw = if Some(ch) == lfe_idx {
                lfe_val
            } else {
                x * gain
            };
            let s_f32 = sanitize_f32(raw)?;
            *out_sample = s_f32;
            let abs_val = f64::from(s_f32).abs();
            if abs_val > peak_linear {
                peak_linear = abs_val;
            }
            if Some(ch) == lfe_idx && abs_val > lfe_peak_linear {
                lfe_peak_linear = abs_val;
            }
        }
    }

    Ok(SpatialPannerResult {
        samples: output,
        report: SpatialPannerReport {
            sample_rate_hz,
            layout: config.layout,
            output_channels: ch_count,
            input_frames: frames,
            output_frames: frames,
            lfe_crossover_hz: normalize_neg_zero_f64(config.lfe_crossover_hz),
            lfe_send_db: normalize_neg_zero_f64(config.lfe_send_db),
            lfe_peak_linear: normalize_neg_zero_f64(lfe_peak_linear),
            peak_linear: normalize_neg_zero_f64(peak_linear),
        },
    })
}

/// Folds multichannel PCM down to stereo (2ch) and mono (1ch) using ITU-R BS.775 coefficients.
pub fn folddown_to_stereo_and_mono(
    multichannel_input: &[f32],
    layout: SpatialChannelLayout,
    sample_rate_hz: u32,
) -> Result<FolddownResult, AudioDspError> {
    validate_sample_rate(sample_rate_hz)?;
    if multichannel_input.is_empty() {
        return Err(AudioDspError::InvalidConfig(
            "multichannel_input must not be empty".to_string(),
        ));
    }
    let ch_count = layout.channel_count();
    if !multichannel_input.len().is_multiple_of(ch_count) {
        return Err(AudioDspError::InvalidConfig(format!(
            "multichannel_input length ({}) must be a multiple of layout channel count ({ch_count})",
            multichannel_input.len()
        )));
    }
    let frames = multichannel_input.len() / ch_count;
    validate_spatial_budget(frames, ch_count)?;
    validate_finite_pcm(multichannel_input, "multichannel_input")?;

    let lfe_idx = layout.lfe_channel_index();
    let mut stereo_samples = Vec::with_capacity(
        frames
            .checked_mul(2)
            .ok_or_else(|| AudioDspError::InvalidConfig("stereo output overflow".to_string()))?,
    );
    let mut mono_samples = Vec::with_capacity(frames);

    let mut input_energy_sum = 0.0_f64;
    let mut l_energy_sum = 0.0_f64;
    let mut r_energy_sum = 0.0_f64;
    let mut lr_cross_sum = 0.0_f64;
    let mut mono_energy_sum = 0.0_f64;
    let mut stereo_peak_linear = 0.0_f64;
    let mut mono_peak_linear = 0.0_f64;

    for frame in multichannel_input.chunks_exact(ch_count) {
        let mut frame_main_energy = 0.0_f64;
        for (ch, &sample) in frame.iter().enumerate() {
            if Some(ch) != lfe_idx {
                let v = f64::from(sample);
                frame_main_energy += v * v;
            }
        }
        input_energy_sum += frame_main_energy;

        let (l_d, r_d) = folddown_frame_bs775(layout, frame);
        let m_d = (l_d + r_d) * ITU_BS775_COEFF;

        l_energy_sum += l_d * l_d;
        r_energy_sum += r_d * r_d;
        lr_cross_sum += l_d * r_d;
        mono_energy_sum += m_d * m_d;

        let l_f32 = sanitize_f32(l_d)?;
        let r_f32 = sanitize_f32(r_d)?;
        let m_f32 = sanitize_f32(m_d)?;

        stereo_samples.push(l_f32);
        stereo_samples.push(r_f32);
        mono_samples.push(m_f32);

        stereo_peak_linear = stereo_peak_linear
            .max(f64::from(l_f32).abs())
            .max(f64::from(r_f32).abs());
        mono_peak_linear = mono_peak_linear.max(f64::from(m_f32).abs());
    }

    let inv_frames = 1.0 / frames as f64;
    let input_total_rms = (input_energy_sum * inv_frames).sqrt();
    let stereo_total_rms = ((l_energy_sum + r_energy_sum) * inv_frames).sqrt();
    let mono_rms = (mono_energy_sum * inv_frames).sqrt();

    let stereo_folddown_delta_db = compute_delta_db(stereo_total_rms, input_total_rms);
    let mono_folddown_delta_db = compute_delta_db(mono_rms, input_total_rms);

    let phase_correlation = if l_energy_sum <= CORR_ENERGY_EPS || r_energy_sum <= CORR_ENERGY_EPS {
        0.0
    } else {
        (lr_cross_sum / (l_energy_sum * r_energy_sum).sqrt()).clamp(-1.0, 1.0)
    };

    Ok(FolddownResult {
        stereo_samples,
        mono_samples,
        report: FolddownReport {
            sample_rate_hz,
            layout,
            input_channels: ch_count,
            frames,
            input_total_rms: normalize_neg_zero_f64(input_total_rms),
            stereo_total_rms: normalize_neg_zero_f64(stereo_total_rms),
            mono_rms: normalize_neg_zero_f64(mono_rms),
            stereo_folddown_delta_db: normalize_neg_zero_f64(stereo_folddown_delta_db),
            mono_folddown_delta_db: normalize_neg_zero_f64(mono_folddown_delta_db),
            phase_correlation: normalize_neg_zero_f64(phase_correlation),
            stereo_peak_linear: normalize_neg_zero_f64(stereo_peak_linear),
            mono_peak_linear: normalize_neg_zero_f64(mono_peak_linear),
        },
    })
}

/// Renders mono PCM into binaural stereo headphones using Woodworth ITD, ILD, and head-shadow LPF.
pub fn render_binaural_spatial(
    mono_input: &[f32],
    sample_rate_hz: u32,
    config: &SpatialPannerConfig,
) -> Result<BinauralRenderResult, AudioDspError> {
    config.validate(sample_rate_hz)?;
    if mono_input.is_empty() {
        return Err(AudioDspError::InvalidConfig(
            "mono_input must not be empty".to_string(),
        ));
    }
    let frames = mono_input.len();
    let total_out = validate_spatial_budget(frames, 2)?;
    validate_finite_pcm(mono_input, "mono_input")?;

    let sr = f64::from(sample_rate_hz);
    let f_high = (0.45 * sr).min(HEAD_SHADOW_HIGH_HZ);
    let f_low = HEAD_SHADOW_LOW_HZ.min(f_high);
    let log_ratio = (f_low / f_high).ln();

    let mut output = vec![0.0_f32; total_out];
    let mut lpf_state_l = 0.0_f64;
    let mut lpf_state_r = 0.0_f64;
    let mut sum_sq_l = 0.0_f64;
    let mut sum_sq_r = 0.0_f64;
    let mut peak_l = 0.0_f64;
    let mut peak_r = 0.0_f64;
    let mut peak_itd_ms = 0.0_f64;

    let phase_delta = config.phase_end - config.phase_start;
    let denom = if frames > 1 { (frames - 1) as f64 } else { 1.0 };

    for (frame_idx, out_frame) in output.as_chunks_mut::<2>().0.iter_mut().enumerate() {
        let phase = if frames <= 1 {
            config.phase_start
        } else {
            (config.phase_start + (frame_idx as f64 / denom) * phase_delta).clamp(0.0, 1.0)
        };
        let pos = evaluate_trajectory_unchecked(
            config.trajectory,
            config.pan_x,
            config.pan_y,
            config.elevation_z,
            phase,
        );

        let x_eff = pos.pan_x * (1.0 - config.spread);
        let theta = x_eff * FRAC_PI_2 * (1.0 - ELEVATION_ITD_ATTENUATION * pos.elevation_z);
        let abs_theta = theta.abs();
        let itd_sec = (HEAD_RADIUS_M / SPEED_OF_SOUND_M_S) * (abs_theta + abs_theta.sin());
        let itd_ms = itd_sec * 1_000.0;
        if itd_ms > peak_itd_ms {
            peak_itd_ms = itd_ms;
        }
        let itd_samples = itd_sec * sr;

        let amt = (abs_theta / FRAC_PI_2).clamp(0.0, 1.0);
        let g_near_base = FRAC_1_SQRT_2 * (1.0 + BINAURAL_NEAR_BOOST * amt);
        let g_far_base = FRAC_1_SQRT_2 * (1.0 - BINAURAL_FAR_ATTEN * amt);
        let norm = (g_near_base * g_near_base + g_far_base * g_far_base).sqrt();
        let g_near = g_near_base / norm;
        let g_far = g_far_base / norm;

        let (delay_l, delay_r, gain_l, gain_r, alpha_l, alpha_r) = if theta == 0.0 {
            (0.0, 0.0, FRAC_1_SQRT_2, FRAC_1_SQRT_2, 1.0, 1.0)
        } else {
            let fc = f_high * (log_ratio * amt).exp();
            let raw_alpha = (1.0 - (-2.0 * PI * fc / sr).exp()).clamp(0.0, 1.0);
            // Blend continuously toward 1.0 as amt -> 0 so crossing theta = 0 never jumps.
            let shadow_alpha = (1.0 - amt * (1.0 - raw_alpha)).clamp(0.0, 1.0);
            if theta > 0.0 {
                // Sound on the right: right ear near/unfiltered, left ear delayed/shadowed.
                (itd_samples, 0.0, g_far, g_near, shadow_alpha, 1.0)
            } else {
                // Sound on the left: exact mirror image.
                (0.0, itd_samples, g_near, g_far, 1.0, shadow_alpha)
            }
        };

        let sample_l = sample_hermite_zero_pad(mono_input, frame_idx as f64 - delay_l);
        let sample_r = sample_hermite_zero_pad(mono_input, frame_idx as f64 - delay_r);

        let filt_l = if alpha_l >= 1.0 {
            sample_l
        } else {
            alpha_l * sample_l + (1.0 - alpha_l) * lpf_state_l
        };
        lpf_state_l = filt_l;

        let filt_r = if alpha_r >= 1.0 {
            sample_r
        } else {
            alpha_r * sample_r + (1.0 - alpha_r) * lpf_state_r
        };
        lpf_state_r = filt_r;

        let out_l = sanitize_f32(filt_l * gain_l)?;
        let out_r = sanitize_f32(filt_r * gain_r)?;
        out_frame[0] = out_l;
        out_frame[1] = out_r;

        let fl = f64::from(out_l);
        let fr = f64::from(out_r);
        sum_sq_l += fl * fl;
        sum_sq_r += fr * fr;
        peak_l = peak_l.max(fl.abs());
        peak_r = peak_r.max(fr.abs());
    }

    let inv_frames = 1.0 / frames as f64;
    Ok(BinauralRenderResult {
        samples: output,
        report: BinauralRenderReport {
            sample_rate_hz,
            input_frames: frames,
            output_frames: frames,
            left_rms: normalize_neg_zero_f64((sum_sq_l * inv_frames).sqrt()),
            right_rms: normalize_neg_zero_f64((sum_sq_r * inv_frames).sqrt()),
            left_peak_linear: normalize_neg_zero_f64(peak_l),
            right_peak_linear: normalize_neg_zero_f64(peak_r),
            peak_itd_ms: normalize_neg_zero_f64(peak_itd_ms),
        },
    })
}

fn evaluate_trajectory_unchecked(
    trajectory: SpatialTrajectory,
    base_pan_x: f64,
    base_pan_y: f64,
    base_elevation_z: f64,
    phase: f64,
) -> SpatialPosition {
    let t = phase.clamp(0.0, 1.0);
    let (x, y, z) = match trajectory {
        SpatialTrajectory::StaticPoint => (base_pan_x, base_pan_y, base_elevation_z),
        SpatialTrajectory::Orbit360 => {
            let angle = 2.0 * PI * t;
            (
                ORBIT_RADIUS * angle.sin(),
                ORBIT_RADIUS * angle.cos(),
                base_elevation_z,
            )
        }
        SpatialTrajectory::FlybyFrontToRear => {
            (base_pan_x * FLYBY_X_SCALE, 1.0 - 2.0 * t, (PI * t).sin())
        }
        SpatialTrajectory::LrPendulum => (-(2.0 * PI * t).cos(), base_pan_y, base_elevation_z),
        SpatialTrajectory::HeightRise => (base_pan_x, base_pan_y, t),
    };
    SpatialPosition {
        pan_x: normalize_neg_zero_f64(x.clamp(-1.0, 1.0)),
        pan_y: normalize_neg_zero_f64(y.clamp(-1.0, 1.0)),
        elevation_z: normalize_neg_zero_f64(z.clamp(0.0, 1.0)),
    }
}

fn compute_speaker_gains_into(
    layout: SpatialChannelLayout,
    pos: SpatialPosition,
    spread: f64,
    center_divergence: f64,
    out: &mut [f64],
) {
    out.fill(0.0);
    let x = pos.pan_x.clamp(-1.0, 1.0);
    let y = pos.pan_y.clamp(-1.0, 1.0);
    let (e_l, e_r) = if x == 0.0 {
        (0.5, 0.5)
    } else if x <= -1.0 {
        (1.0, 0.0)
    } else if x >= 1.0 {
        (0.0, 1.0)
    } else {
        let theta_lr = (x + 1.0) * 0.5 * FRAC_PI_2;
        let cos_lr = theta_lr.cos();
        let sin_lr = theta_lr.sin();
        (cos_lr * cos_lr, sin_lr * sin_lr)
    };
    let (e_rear, e_front) = if y == 0.0 {
        (0.5, 0.5)
    } else if y <= -1.0 {
        (1.0, 0.0)
    } else if y >= 1.0 {
        (0.0, 1.0)
    } else {
        let theta_fb = (y + 1.0) * 0.5 * FRAC_PI_2;
        let cos_fb = theta_fb.cos();
        let sin_fb = theta_fb.sin();
        (cos_fb * cos_fb, sin_fb * sin_fb)
    };

    let shared = 2.0 * e_l.min(e_r);
    let p_front_c = (1.0 - center_divergence) * shared;
    let p_front_l = (e_l - 0.5 * p_front_c).max(0.0);
    let p_front_r = (e_r - 0.5 * p_front_c).max(0.0);

    match layout {
        SpatialChannelLayout::Stereo2_0 => {
            out[0] = e_l;
            out[1] = e_r;
        }
        SpatialChannelLayout::Surround5_1 => {
            out[0] = e_front * p_front_l;
            out[1] = e_front * p_front_r;
            out[2] = e_front * p_front_c;
            out[3] = 0.0; // LFE handled separately.
            out[4] = e_rear * e_l;
            out[5] = e_rear * e_r;
        }
        SpatialChannelLayout::Atmos7_1_4 => {
            let z = pos.elevation_z.clamp(0.0, 1.0);
            let y = pos.pan_y.clamp(-1.0, 1.0);
            let e_height = z;
            let e_floor = 1.0 - z;
            let (w_front, w_side, w_rear) = if y >= 0.0 {
                (y, 1.0 - y, 0.0)
            } else {
                (0.0, 1.0 + y, -y)
            };
            out[0] = e_floor * w_front * p_front_l;
            out[1] = e_floor * w_front * p_front_r;
            out[2] = e_floor * w_front * p_front_c;
            out[3] = 0.0; // LFE handled separately.
            out[4] = e_floor * w_side * e_l;
            out[5] = e_floor * w_side * e_r;
            out[6] = e_floor * w_rear * e_l;
            out[7] = e_floor * w_rear * e_r;
            out[8] = e_height * e_front * e_l;
            out[9] = e_height * e_front * e_r;
            out[10] = e_height * e_rear * e_l;
            out[11] = e_height * e_rear * e_r;
        }
    }

    let lfe_idx = layout.lfe_channel_index();
    let uniform = 1.0 / layout.main_channel_count() as f64;
    let mut energy_sum = 0.0_f64;
    for (idx, p) in out.iter_mut().enumerate() {
        if Some(idx) == lfe_idx {
            *p = 0.0;
            continue;
        }
        let blended = ((1.0 - spread) * (*p) + spread * uniform).max(0.0);
        *p = blended;
        energy_sum += blended;
    }

    if energy_sum > 0.0 {
        let inv_sqrt = 1.0 / energy_sum.sqrt();
        for (idx, slot) in out.iter_mut().enumerate() {
            if Some(idx) == lfe_idx {
                *slot = 0.0;
            } else {
                *slot = normalize_neg_zero_f64(slot.sqrt() * inv_sqrt);
            }
        }
    }
}

#[inline]
fn folddown_frame_bs775(layout: SpatialChannelLayout, frame: &[f32]) -> (f64, f64) {
    let k = ITU_BS775_COEFF;
    match layout {
        SpatialChannelLayout::Stereo2_0 => (f64::from(frame[0]), f64::from(frame[1])),
        SpatialChannelLayout::Surround5_1 => {
            let l = f64::from(frame[0]);
            let r = f64::from(frame[1]);
            let c = f64::from(frame[2]);
            let ls = f64::from(frame[4]);
            let rs = f64::from(frame[5]);
            (l + k * c + k * ls, r + k * c + k * rs)
        }
        SpatialChannelLayout::Atmos7_1_4 => {
            let l = f64::from(frame[0]);
            let r = f64::from(frame[1]);
            let c = f64::from(frame[2]);
            let lss = f64::from(frame[4]);
            let rss = f64::from(frame[5]);
            let lrs = f64::from(frame[6]);
            let rrs = f64::from(frame[7]);
            let ltf = f64::from(frame[8]);
            let rtf = f64::from(frame[9]);
            let ltr = f64::from(frame[10]);
            let rtr = f64::from(frame[11]);
            (
                l + k * (c + lss + lrs + ltf + ltr),
                r + k * (c + rss + rrs + rtf + rtr),
            )
        }
    }
}

#[inline]
fn compute_delta_db(rms_out: f64, rms_in: f64) -> f64 {
    if rms_in <= RMS_ENERGY_EPS {
        0.0
    } else if rms_out <= RMS_ENERGY_EPS {
        SILENCE_DELTA_FLOOR_DB
    } else {
        (20.0 * (rms_out / rms_in).log10()).clamp(SILENCE_DELTA_FLOOR_DB, -SILENCE_DELTA_FLOOR_DB)
    }
}

#[inline]
fn sample_hermite_zero_pad(input: &[f32], pos: f64) -> f64 {
    let base = pos.floor() as isize;
    let frac = pos - pos.floor();
    let get = |idx: isize| -> f64 {
        if idx < 0 || idx >= input.len() as isize {
            0.0
        } else {
            f64::from(input[idx as usize])
        }
    };
    if frac == 0.0 {
        return get(base);
    }
    let y0 = get(base - 1);
    let y1 = get(base);
    let y2 = get(base + 1);
    let y3 = get(base + 2);
    // Catmull-Rom 4-point cubic Hermite interpolation.
    let c0 = y1;
    let c1 = 0.5 * (y2 - y0);
    let c2 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
    let c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
    ((c3 * frac + c2) * frac + c1) * frac + c0
}

fn validate_finite_pcm(samples: &[f32], label: &str) -> Result<(), AudioDspError> {
    if let Some((idx, &val)) = samples.iter().enumerate().find(|(_, s)| !s.is_finite()) {
        return Err(AudioDspError::InvalidConfig(format!(
            "{label} contains non-finite PCM sample at index {idx}: {val}"
        )));
    }
    Ok(())
}

#[inline]
fn sanitize_f32(value: f64) -> Result<f32, AudioDspError> {
    if !value.is_finite() {
        return Err(AudioDspError::ProcessingFailed(
            "non-finite output sample produced during spatial DSP rendering".to_string(),
        ));
    }
    let out = normalize_neg_zero_f32(value as f32);
    if !out.is_finite() {
        return Err(AudioDspError::ProcessingFailed(
            "output sample overflowed f32 range during spatial DSP rendering".to_string(),
        ));
    }
    Ok(out)
}
