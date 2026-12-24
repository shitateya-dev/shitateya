use serde::{Deserialize, Serialize};
use specta::Type;

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RestoreVoiceAudioInput {
    pub input_path: String,
    pub output_path: String,
    pub output_bit_depth: Option<String>,
    pub noise_profile_start_sec: Option<f64>,
    pub noise_profile_end_sec: Option<f64>,
    pub denoise_enabled: Option<bool>,
    pub fft_size: Option<u32>,
    pub reduction_db: Option<f64>,
    pub sensitivity: Option<f64>,
    pub smoothing: Option<f64>,
    pub spectral_floor_db: Option<f64>,
    pub auto_noise_floor: Option<bool>,
    pub auto_noise_percentile: Option<f64>,
    pub link_stereo_gain: Option<bool>,
    pub hum_enabled: Option<bool>,
    pub hum_frequency_hz: Option<u32>,
    pub hum_harmonics: Option<u32>,
    pub hum_q: Option<f64>,
    pub hum_stages: Option<u32>,
    pub de_plosive_enabled: Option<bool>,
    pub de_plosive_cutoff_hz: Option<f64>,
    pub de_plosive_threshold_db: Option<f64>,
    pub de_plosive_max_reduction_db: Option<f64>,
    pub de_plosive_attack_ms: Option<f64>,
    pub de_plosive_release_ms: Option<f64>,
    pub de_esser_enabled: Option<bool>,
    pub de_esser_low_hz: Option<f64>,
    pub de_esser_high_hz: Option<f64>,
    pub de_esser_threshold_db: Option<f64>,
    pub de_esser_ratio: Option<f64>,
    pub de_esser_max_reduction_db: Option<f64>,
    pub de_esser_attack_ms: Option<f64>,
    pub de_esser_release_ms: Option<f64>,
    pub overwrite: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RestoreVoiceAudioResultDto {
    pub output_path: String,
    pub sample_rate_hz: u32,
    pub channels: u32,
    pub frames: u32,
    pub output_bit_depth: String,
    pub processed_stft_frames: u32,
    pub used_auto_noise_profile: bool,
    pub noise_profile_frames: u32,
    pub applied_hum_harmonics_hz: Vec<f64>,
    pub max_de_plosive_reduction_db: f64,
    pub max_de_esser_reduction_db: f64,
    pub input_rms_db: f64,
    pub output_rms_db: f64,
    pub peak_db: f64,
}
