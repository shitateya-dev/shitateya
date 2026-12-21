pub mod render_plan;
pub use render_plan::{
    AudioClipPlan, AudioTrackPlan, DuckingWindow, FfmpegInputSpec, TimelineRenderPlan,
    VideoLayerPlan,
};

use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Clone, Error, PartialEq, Eq)]
pub enum TimelineError {
    #[error("Timeline not found for project: {0}")]
    NotFound(String),
    #[error("Track not found: {0}")]
    TrackNotFound(String),
    #[error("Clip not found: {0}")]
    ClipNotFound(String),
    #[error("Invalid timeline specification: {0}")]
    InvalidSpec(String),
    #[error("Timeline storage failure: {0}")]
    Storage(String),
    #[error("Video export failure: {0}")]
    Export(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TrackKind {
    Video,
    AudioBgm,
    AudioAmbient,
    AudioSfx,
    Lyrics,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AudioMixPreset {
    FullMix,
    MusicOnly,
    VoiceOnly,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TransitionKind {
    CrossDissolve,
    Fade,
    DipToBlack,
    Slide,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TransitionSpec {
    pub kind: TransitionKind,
    pub duration_ms: u32,
}

impl TransitionSpec {
    pub fn validate(&self) -> Result<(), TimelineError> {
        if self.duration_ms == 0 || self.duration_ms > 10_000 {
            return Err(TimelineError::InvalidSpec(
                "Transition duration must be between 1 and 10000 ms".to_string(),
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ClipTransform {
    pub crop_x: f64,
    pub crop_y: f64,
    pub crop_width: f64,
    pub crop_height: f64,
    pub zoom: f64,
    pub pan_x: f64,
    pub pan_y: f64,
    pub opacity: f64,
}

impl Default for ClipTransform {
    fn default() -> Self {
        Self {
            crop_x: 0.0,
            crop_y: 0.0,
            crop_width: 1.0,
            crop_height: 1.0,
            zoom: 1.0,
            pan_x: 0.0,
            pan_y: 0.0,
            opacity: 1.0,
        }
    }
}

impl ClipTransform {
    pub fn validate(&self) -> Result<(), TimelineError> {
        if !(0.0..=1.0).contains(&self.crop_x)
            || !(0.0..=1.0).contains(&self.crop_y)
            || self.crop_width <= 0.0
            || self.crop_height <= 0.0
            || self.crop_x + self.crop_width > 1.000_1
            || self.crop_y + self.crop_height > 1.000_1
        {
            return Err(TimelineError::InvalidSpec(
                "Normalized clip crop bounds must remain within [0.0, 1.0]".to_string(),
            ));
        }
        if !self.zoom.is_finite() || !(0.1..=10.0).contains(&self.zoom) {
            return Err(TimelineError::InvalidSpec(
                "Clip zoom must be between 0.1 and 10.0".to_string(),
            ));
        }
        if !self.opacity.is_finite() || !(0.0..=1.0).contains(&self.opacity) {
            return Err(TimelineError::InvalidSpec(
                "Clip opacity must be between 0.0 and 1.0".to_string(),
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ClipColorAdjustment {
    pub exposure: f64,
    pub contrast: f64,
    pub highlights: f64,
    pub shadows: f64,
    pub saturation: f64,
    pub temperature: f64,
    pub tint: f64,
}

impl Default for ClipColorAdjustment {
    fn default() -> Self {
        Self {
            exposure: 0.0,
            contrast: 0.0,
            highlights: 0.0,
            shadows: 0.0,
            saturation: 0.0,
            temperature: 0.0,
            tint: 0.0,
        }
    }
}

impl ClipColorAdjustment {
    pub fn validate(&self) -> Result<(), TimelineError> {
        let fields = [
            ("exposure", self.exposure, -5.0, 5.0),
            ("contrast", self.contrast, -1.0, 1.0),
            ("highlights", self.highlights, -1.0, 1.0),
            ("shadows", self.shadows, -1.0, 1.0),
            ("saturation", self.saturation, -1.0, 1.0),
            ("temperature", self.temperature, -1.0, 1.0),
            ("tint", self.tint, -1.0, 1.0),
        ];
        for (name, val, min, max) in fields {
            if !val.is_finite() || val < min || val > max {
                return Err(TimelineError::InvalidSpec(format!(
                    "Clip adjustment {name} must be within [{min}, {max}]"
                )));
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TimelineClip {
    pub id: String,
    pub name: String,
    pub source_path: String,
    pub start_ms: u32,
    pub duration_ms: u32,
    pub source_in_ms: u32,
    pub transform: ClipTransform,
    pub adjustment: ClipColorAdjustment,
    pub transition_in: Option<TransitionSpec>,
    pub volume_db: f64,
    pub muted: bool,
}

impl TimelineClip {
    pub fn end_ms(&self) -> u32 {
        self.start_ms.saturating_add(self.duration_ms)
    }

    pub fn validate(&self) -> Result<(), TimelineError> {
        if self.name.trim().is_empty() || self.source_path.trim().is_empty() {
            return Err(TimelineError::InvalidSpec(
                "Clip name and source path must not be empty".to_string(),
            ));
        }
        if self.duration_ms == 0 {
            return Err(TimelineError::InvalidSpec(
                "Clip duration must be positive".to_string(),
            ));
        }
        self.transform.validate()?;
        self.adjustment.validate()?;
        if let Some(ref tr) = self.transition_in {
            tr.validate()?;
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LyricsCue {
    pub id: String,
    pub start_ms: u32,
    pub end_ms: u32,
    pub text: String,
}

impl LyricsCue {
    pub fn validate(&self) -> Result<(), TimelineError> {
        if self.end_ms <= self.start_ms {
            return Err(TimelineError::InvalidSpec(
                "Lyrics cue end_ms must be greater than start_ms".to_string(),
            ));
        }
        if self.text.trim().is_empty() {
            return Err(TimelineError::InvalidSpec(
                "Lyrics cue text must not be empty".to_string(),
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DuckingRule {
    pub id: String,
    pub trigger_track_id: String,
    pub target_track_id: String,
    pub attenuation_db: f64,
    pub attack_ms: u32,
    pub release_ms: u32,
    pub enabled: bool,
}

impl DuckingRule {
    pub fn validate(&self) -> Result<(), TimelineError> {
        if self.trigger_track_id == self.target_track_id {
            return Err(TimelineError::InvalidSpec(
                "Ducking trigger and target tracks must differ".to_string(),
            ));
        }
        if !self.attenuation_db.is_finite() || !(-48.0..=-1.0).contains(&self.attenuation_db) {
            return Err(TimelineError::InvalidSpec(
                "Ducking attenuation_db must be between -48.0 and -1.0 dB".to_string(),
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TimelineTrack {
    pub id: String,
    pub name: String,
    pub kind: TrackKind,
    pub muted: bool,
    pub solo: bool,
    pub volume_db: f64,
    pub clips: Vec<TimelineClip>,
    pub lyrics_cues: Vec<LyricsCue>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TimelineSequence {
    pub project_id: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub active_mix_preset: AudioMixPreset,
    pub tracks: Vec<TimelineTrack>,
    pub ducking_rules: Vec<DuckingRule>,
    pub revision: u32,
}

impl TimelineSequence {
    pub fn default_studio_layout(project_id: String, width: u32, height: u32, fps: u32) -> Self {
        let tracks = vec![
            new_track("v1", "Video 1 (Main)", TrackKind::Video),
            new_track("v2", "Video 2 (Overlay / PiP)", TrackKind::Video),
            new_track("lyrics_1", "Lyrics / Subtitles", TrackKind::Lyrics),
            new_track("a_bgm", "BGM (Music)", TrackKind::AudioBgm),
            new_track("a_ambient", "Ambient / Voice", TrackKind::AudioAmbient),
            new_track("a_sfx", "SFX", TrackKind::AudioSfx),
        ];
        Self {
            project_id,
            width,
            height,
            fps,
            active_mix_preset: AudioMixPreset::FullMix,
            tracks,
            ducking_rules: Vec::new(),
            revision: 1,
        }
    }

    pub fn total_duration_ms(&self) -> u32 {
        let max_clip = self
            .tracks
            .iter()
            .flat_map(|t| t.clips.iter().map(TimelineClip::end_ms))
            .max()
            .unwrap_or(0);
        let max_lyrics = self
            .tracks
            .iter()
            .flat_map(|t| t.lyrics_cues.iter().map(|c| c.end_ms))
            .max()
            .unwrap_or(0);
        max_clip.max(max_lyrics)
    }

    pub fn audible_track_ids(&self, preset: AudioMixPreset) -> Vec<String> {
        let any_solo = self.tracks.iter().any(|t| t.solo);
        self.tracks
            .iter()
            .filter(|track| {
                if !matches!(
                    track.kind,
                    TrackKind::AudioBgm | TrackKind::AudioAmbient | TrackKind::AudioSfx
                ) {
                    return false;
                }
                if track.muted || (any_solo && !track.solo) {
                    return false;
                }
                match preset {
                    AudioMixPreset::FullMix => true,
                    AudioMixPreset::MusicOnly => track.kind == TrackKind::AudioBgm,
                    AudioMixPreset::VoiceOnly => track.kind == TrackKind::AudioAmbient,
                }
            })
            .map(|track| track.id.clone())
            .collect()
    }

    pub fn active_ducking_rules(&self, preset: AudioMixPreset) -> Vec<&DuckingRule> {
        if preset != AudioMixPreset::FullMix {
            return Vec::new();
        }
        let audible = self.audible_track_ids(preset);
        self.ducking_rules
            .iter()
            .filter(|rule| {
                rule.enabled
                    && audible.contains(&rule.trigger_track_id)
                    && audible.contains(&rule.target_track_id)
            })
            .collect()
    }

    /// Computes effective track gain (dB) at `time_ms` for `preset`, returning
    /// `None` when the track is excluded by preset or muted/un-soloed.
    pub fn effective_audio_gain_db(
        &self,
        track_id: &str,
        time_ms: u32,
        preset: AudioMixPreset,
    ) -> Option<f64> {
        let audible = self.audible_track_ids(preset);
        if !audible.iter().any(|id| id == track_id) {
            return None;
        }
        let track = self.tracks.iter().find(|t| t.id == track_id)?;
        let active_rules = self.active_ducking_rules(preset);

        let mut deepest_attenuation = 0.0_f64;
        for rule in active_rules {
            if rule.target_track_id != track_id {
                continue;
            }
            let Some(trigger_track) = self.tracks.iter().find(|t| t.id == rule.trigger_track_id)
            else {
                continue;
            };
            for clip in trigger_track.clips.iter().filter(|c| !c.muted) {
                let window = DuckingWindow {
                    rule_id: rule.id.clone(),
                    trigger_track_id: trigger_track.id.clone(),
                    start_ms: clip.start_ms,
                    end_ms: clip.end_ms(),
                    attenuation_db: rule.attenuation_db,
                    attack_ms: rule.attack_ms,
                    release_ms: rule.release_ms,
                };
                deepest_attenuation = deepest_attenuation.min(window.attenuation_db_at(time_ms));
            }
        }

        Some(track.volume_db + deepest_attenuation)
    }

    pub fn build_render_plan(
        &self,
        spec: &VideoExportSpec,
    ) -> Result<TimelineRenderPlan, TimelineError> {
        TimelineRenderPlan::from_sequence(self, spec)
    }

    pub fn touch(&mut self) {
        self.revision = self.revision.saturating_add(1);
    }
}

fn new_track(id: &str, name: &str, kind: TrackKind) -> TimelineTrack {
    TimelineTrack {
        id: id.to_string(),
        name: name.to_string(),
        kind,
        muted: false,
        solo: false,
        volume_db: 0.0,
        clips: Vec::new(),
        lyrics_cues: Vec::new(),
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VideoExportSpec {
    pub output_path: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub mix_preset: AudioMixPreset,
    pub include_lyrics: bool,
}

impl VideoExportSpec {
    pub fn validate(&self) -> Result<(), TimelineError> {
        if self.output_path.trim().is_empty() {
            return Err(TimelineError::InvalidSpec(
                "Video export output path must not be empty".to_string(),
            ));
        }
        if self.width == 0 || self.height == 0 || self.fps == 0 {
            return Err(TimelineError::InvalidSpec(
                "Video export dimensions and FPS must be positive".to_string(),
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VideoExportOutcome {
    pub output_path: String,
    pub mix_preset: AudioMixPreset,
    pub duration_ms: u32,
    pub audible_track_ids: Vec<String>,
    pub ffmpeg_filter_summary: String,
    #[serde(default)]
    pub executed_ffmpeg: bool,
    #[serde(default)]
    pub ffmpeg_args: Vec<String>,
}
