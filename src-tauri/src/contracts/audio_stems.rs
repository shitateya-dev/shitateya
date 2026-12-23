use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use specta::Type;

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportAudioStemsInput {
    pub project_id: String,
    pub output_dir: String,
    pub preset: Option<String>,
    pub stems: Option<Vec<String>>,
    pub bit_depth: Option<u32>,
    pub sample_rate_hz: Option<u32>,
    pub solo_policy: Option<String>,
    pub ducking_mode: Option<String>,
    pub keep_ducking_when_dialogue_excluded: Option<bool>,
    pub normalize_enabled: Option<bool>,
    pub target_lufs: Option<f64>,
    pub lufs_tolerance_db: Option<f64>,
    pub limiter_enabled: Option<bool>,
    pub ceiling_dbtp: Option<f64>,
    pub filename_template: Option<String>,
    pub checksheet_base_name: Option<String>,
    pub checksheet_formats: Option<Vec<String>>,
    pub role_overrides: Option<BTreeMap<String, String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StemTrackClassificationDto {
    pub track_id: String,
    pub track_name: String,
    pub role: String,
    pub manual_override: bool,
    pub ambiguous_match: bool,
    pub fallback_unclassified: bool,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StemRenderReportDto {
    pub role: String,
    pub role_label_ja: String,
    pub file_name: String,
    pub bit_depth: u16,
    pub sample_rate_hz: u32,
    pub frames: f64,
    pub duration_sec: f64,
    pub active_track_count: u32,
    pub applied_gain_db: f64,
    pub pre_quant_lufs: Option<f64>,
    pub pre_quant_true_peak_dbtp: Option<f64>,
    pub post_quant_lufs: Option<f64>,
    pub post_quant_ungated_k_rms_db: Option<f64>,
    pub post_quant_sample_peak_dbfs: Option<f64>,
    pub post_quant_true_peak_dbtp: Option<f64>,
    pub target_lufs: Option<f64>,
    pub lufs_delta_db: Option<f64>,
    pub lufs_pass: bool,
    pub ceiling_dbtp: Option<f64>,
    pub ceiling_pass: bool,
    pub leakage_max_abs: f64,
    pub is_silent: bool,
    pub is_short_ungated: bool,
    pub warnings: Vec<String>,
    pub failure_reasons: Vec<String>,
    pub pass: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StemCheckSheetDto {
    pub schema_version: u32,
    pub project_name: String,
    pub preset_id: Option<String>,
    pub sample_rate_hz: u32,
    pub bit_depth: u16,
    pub solo_policy: String,
    pub ducking_mode: String,
    pub total_frames: f64,
    pub duration_sec: f64,
    pub me_mix_linear_sum_diff: Option<f64>,
    pub full_mix_linear_sum_diff: Option<f64>,
    pub global_warnings: Vec<String>,
    pub classifications: Vec<StemTrackClassificationDto>,
    pub stems: Vec<StemRenderReportDto>,
    pub overall_pass: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportAudioStemsResultDto {
    pub project_id: String,
    pub output_dir: String,
    pub rendered_wav_count: u32,
    pub written_wav_paths: Vec<String>,
    pub written_checksheet_paths: Vec<String>,
    pub checksheet: StemCheckSheetDto,
}
