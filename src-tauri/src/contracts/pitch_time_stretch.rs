use serde::{Deserialize, Serialize};
use specta::Type;

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PitchTimeStretchAudioInput {
    pub input_path: String,
    pub output_path: String,
    pub mode: Option<String>,
    pub time_ratio: Option<f64>,
    pub pitch_semitones: Option<f64>,
    pub fft_size: Option<u32>,
    pub preserve_transients: Option<bool>,
    pub transient_sensitivity: Option<f64>,
    pub dry_wet_mix: Option<f64>,
    pub limiter_ceiling_linear: Option<f64>,
    pub output_bit_depth: Option<String>,
    pub overwrite: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PitchTimeStretchAudioResultDto {
    pub output_path: String,
    pub sample_rate_hz: u32,
    pub channels: u32,
    pub input_frames: u32,
    pub output_frames: u32,
    pub input_duration_sec: f64,
    pub output_duration_sec: f64,
    pub actual_time_ratio: f64,
    pub output_bit_depth: String,
    pub requested_mode: String,
    pub resolved_algorithm: String,
    pub mode_selection_reason: String,
    pub time_ratio: f64,
    pub pitch_semitones: f64,
    pub pitch_factor: f64,
    pub processed_frames: u32,
    pub transient_resets: u32,
    pub limiter_engaged: bool,
    pub input_rms_db: f64,
    pub output_rms_db: f64,
    pub peak_linear: f64,
    pub peak_db: f64,
}
