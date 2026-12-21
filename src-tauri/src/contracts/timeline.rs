use serde::{Deserialize, Serialize};
use specta::Type;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum TrackKindDto {
    Video,
    AudioBgm,
    AudioAmbient,
    AudioSfx,
    Lyrics,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum AudioMixPresetDto {
    FullMix,
    MusicOnly,
    VoiceOnly,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum TransitionKindDto {
    CrossDissolve,
    Fade,
    DipToBlack,
    Slide,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TransitionSpecDto {
    pub kind: TransitionKindDto,
    pub duration_ms: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ClipTransformDto {
    pub crop_x: f64,
    pub crop_y: f64,
    pub crop_width: f64,
    pub crop_height: f64,
    pub zoom: f64,
    pub pan_x: f64,
    pub pan_y: f64,
    pub opacity: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ClipColorAdjustmentDto {
    pub exposure: f64,
    pub contrast: f64,
    pub highlights: f64,
    pub shadows: f64,
    pub saturation: f64,
    pub temperature: f64,
    pub tint: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TimelineClipDto {
    pub id: String,
    pub name: String,
    pub source_path: String,
    pub start_ms: u32,
    pub duration_ms: u32,
    pub source_in_ms: u32,
    pub transform: ClipTransformDto,
    pub adjustment: ClipColorAdjustmentDto,
    pub transition_in: Option<TransitionSpecDto>,
    pub volume_db: f64,
    pub muted: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LyricsCueDto {
    pub id: String,
    pub start_ms: u32,
    pub end_ms: u32,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DuckingRuleDto {
    pub id: String,
    pub trigger_track_id: String,
    pub target_track_id: String,
    pub attenuation_db: f64,
    pub attack_ms: u32,
    pub release_ms: u32,
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TimelineTrackDto {
    pub id: String,
    pub name: String,
    pub kind: TrackKindDto,
    pub muted: bool,
    pub solo: bool,
    pub volume_db: f64,
    pub clips: Vec<TimelineClipDto>,
    pub lyrics_cues: Vec<LyricsCueDto>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TimelineSnapshotDto {
    pub project_id: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub total_duration_ms: u32,
    pub active_mix_preset: AudioMixPresetDto,
    pub audible_track_ids: Vec<String>,
    pub tracks: Vec<TimelineTrackDto>,
    pub ducking_rules: Vec<DuckingRuleDto>,
    pub revision: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AddTrackInput {
    pub project_id: String,
    pub id: String,
    pub name: String,
    pub kind: TrackKindDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AddClipInput {
    pub project_id: String,
    pub track_id: String,
    pub clip: TimelineClipDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdateClipTransformInput {
    pub project_id: String,
    pub track_id: String,
    pub clip_id: String,
    pub transform: ClipTransformDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdateClipAdjustmentInput {
    pub project_id: String,
    pub track_id: String,
    pub clip_id: String,
    pub adjustment: ClipColorAdjustmentDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetTransitionInput {
    pub project_id: String,
    pub track_id: String,
    pub clip_id: String,
    pub transition: Option<TransitionSpecDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UpsertDuckingRuleInput {
    pub project_id: String,
    pub rule: DuckingRuleDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SetAudioMixPresetInput {
    pub project_id: String,
    pub preset: AudioMixPresetDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UpsertLyricsCueInput {
    pub project_id: String,
    pub track_id: String,
    pub cue: LyricsCueDto,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportVideoInput {
    pub project_id: String,
    pub output_path: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub mix_preset: AudioMixPresetDto,
    pub include_lyrics: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportVideoResultDto {
    pub output_path: String,
    pub mix_preset: AudioMixPresetDto,
    pub duration_ms: u32,
    pub audible_track_ids: Vec<String>,
    pub ffmpeg_filter_summary: String,
}
