mod adjustment_clip_renderer;
mod audio_decoder;
mod beat_detector;
mod export_finishing;
mod ffmpeg_exporter;
mod frame_rate_probe;
mod frame_renderer;
mod smooth_zoom_renderer;
mod styled_transition_renderer;
mod subtitle_renderer;

use std::collections::HashMap;
use std::sync::{Arc, RwLock};

use crate::features::timeline::application::ports::{TimelineRepositoryPort, VideoExporterPort};
use crate::features::timeline::domain::{
    ResolvedVideoEncoding, TimelineError, TimelineRenderPlan, TimelineSequence, VideoExportOutcome,
    VideoExportProgress,
};

pub use audio_decoder::FfmpegAudioClipDecoder;
pub use beat_detector::BeatDetectionAdapter;
pub use ffmpeg_exporter::FfmpegVideoExporter;
pub use frame_rate_probe::FfprobeFrameRateProbe;
pub use frame_renderer::RealTimelineFrameRenderer;
pub use subtitle_renderer::{resolve_subtitle_font, resolve_subtitle_font_with_weight};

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

/// Composition-root compatible unit exporter delegating to `FfmpegVideoExporter`,
/// sharing the unified `FfmpegAudioClipDecoder` cache with preview playback.
#[derive(Default)]
pub struct WalkingSkeletonVideoExporter {
    audio_decoder: Arc<FfmpegAudioClipDecoder>,
}

impl WalkingSkeletonVideoExporter {
    pub fn with_audio_decoder(audio_decoder: Arc<FfmpegAudioClipDecoder>) -> Self {
        Self { audio_decoder }
    }
}

impl VideoExporterPort for WalkingSkeletonVideoExporter {
    fn export_video_encoded(
        &self,
        plan: &TimelineRenderPlan,
        encoding: &ResolvedVideoEncoding,
    ) -> Result<VideoExportOutcome, TimelineError> {
        FfmpegVideoExporter.export_video_encoded_with_decoder(plan, encoding, &self.audio_decoder)
    }

    fn export_video_encoded_with_progress(
        &self,
        plan: &TimelineRenderPlan,
        encoding: &ResolvedVideoEncoding,
        on_progress: &mut (dyn FnMut(VideoExportProgress) + Send),
    ) -> Result<VideoExportOutcome, TimelineError> {
        FfmpegVideoExporter.export_video_encoded_with_decoder_and_progress(
            plan,
            encoding,
            &self.audio_decoder,
            on_progress,
        )
    }
}
