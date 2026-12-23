use serde::{Deserialize, Serialize};
use specta::Type;

use super::timeline::AudioMixPresetDto;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum NativeAudioModeDto {
    Idle,
    Timeline,
    Library,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct NativeAudioMeterDto {
    pub rms_left: f32,
    pub rms_right: f32,
    pub peak_left: f32,
    pub peak_right: f32,
    pub rms_db_left: f32,
    pub rms_db_right: f32,
    pub peak_db_left: f32,
    pub peak_db_right: f32,
    pub clipping: bool,
    pub active: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct NativeAudioStatusDto {
    pub device_available: bool,
    pub device_error: Option<String>,
    pub mode: NativeAudioModeDto,
    pub is_playing: bool,
    pub position_ms: u32,
    pub duration_ms: u32,
    pub rate: f64,
    pub muted: bool,
    pub volume: f32,
    pub generation: u32,
    pub underrun_count: u32,
    pub active_entry_id: Option<String>,
    pub error: Option<String>,
    pub meter: NativeAudioMeterDto,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct NativeAudioStartTimelineInput {
    pub project_id: String,
    pub revision: u32,
    pub mix_preset: Option<AudioMixPresetDto>,
    pub start_ms: u32,
    pub duration_ms: u32,
    pub rate: f64,
    pub volume: f32,
    pub muted: bool,
    pub loop_playback: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct NativeAudioUpdateParamsInput {
    pub revision: u32,
    pub mix_preset: Option<AudioMixPresetDto>,
    pub rate: f64,
    pub volume: f32,
    pub muted: bool,
    pub loop_playback: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct NativeAudioSeekInput {
    pub position_ms: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct NativeLibraryAudioStartInput {
    pub entry_id: String,
    pub start_ms: Option<u32>,
}
