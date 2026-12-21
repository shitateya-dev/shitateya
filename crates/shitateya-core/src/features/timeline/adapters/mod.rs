use std::collections::HashMap;
use std::sync::RwLock;

use crate::features::timeline::application::ports::{TimelineRepositoryPort, VideoExporterPort};
use crate::features::timeline::domain::{
    AudioMixPreset, TimelineError, TimelineSequence, VideoExportOutcome, VideoExportSpec,
};

pub struct InMemoryTimelineRepository {
    store: RwLock<HashMap<String, TimelineSequence>>,
}

impl Default for InMemoryTimelineRepository {
    fn default() -> Self {
        Self {
            store: RwLock::new(HashMap::new()),
        }
    }
}

impl TimelineRepositoryPort for InMemoryTimelineRepository {
    fn save(&self, sequence: TimelineSequence) -> Result<(), TimelineError> {
        let mut guard = self
            .store
            .write()
            .map_err(|_| TimelineError::Storage("Timeline store lock poisoned".to_string()))?;
        guard.insert(sequence.project_id.clone(), sequence);
        Ok(())
    }

    fn load(&self, project_id: &str) -> Result<TimelineSequence, TimelineError> {
        let guard = self
            .store
            .read()
            .map_err(|_| TimelineError::Storage("Timeline store lock poisoned".to_string()))?;
        guard
            .get(project_id)
            .cloned()
            .ok_or_else(|| TimelineError::NotFound(project_id.to_string()))
    }
}

/// Builds a deterministic FFmpeg filter-graph summary for v0 walking skeleton
/// verification; Issue #3 extends this adapter to invoke the `ffmpeg` binary.
#[derive(Default)]
pub struct WalkingSkeletonVideoExporter;

impl VideoExporterPort for WalkingSkeletonVideoExporter {
    fn export_video(
        &self,
        sequence: &TimelineSequence,
        spec: &VideoExportSpec,
    ) -> Result<VideoExportOutcome, TimelineError> {
        let audible_track_ids = sequence.audible_track_ids(spec.mix_preset);
        let active_ducking = if spec.mix_preset == AudioMixPreset::FullMix {
            sequence.ducking_rules.iter().filter(|r| r.enabled).count()
        } else {
            0
        };
        let preset_label = match spec.mix_preset {
            AudioMixPreset::FullMix => "full_mix",
            AudioMixPreset::MusicOnly => "music_only",
            AudioMixPreset::VoiceOnly => "voice_only",
        };
        let summary = format!(
            "scale={}x{},fps={},preset={preset_label},audible_tracks={},ducking_rules={},lyrics={}",
            spec.width,
            spec.height,
            spec.fps,
            audible_track_ids.len(),
            active_ducking,
            spec.include_lyrics
        );
        Ok(VideoExportOutcome {
            output_path: spec.output_path.clone(),
            mix_preset: spec.mix_preset,
            duration_ms: sequence.total_duration_ms(),
            audible_track_ids,
            ffmpeg_filter_summary: summary,
        })
    }
}
