mod adjustment_clip_renderer;
mod audio_decoder;
mod beat_detector;
mod cel_timesheet_renderer;
mod depth_camera_renderer;
mod export_finishing;
mod ffmpeg_exporter;
mod frame_rate_probe;
mod frame_renderer;
mod image_sequence_io;
mod motion_analyzer;
mod particle_renderer;
mod preview_cache_renderer;
mod smooth_zoom_renderer;
mod styled_transition_renderer;
mod subtitle_renderer;
mod track_matte_renderer;
mod trim_path_renderer;

use std::collections::HashMap;
use std::sync::{Arc, RwLock};

use crate::features::timeline::application::ports::{
    TimelineModel3dRendererPort, TimelineRepositoryPort, VideoExporterPort,
};
use crate::features::timeline::domain::{
    ResolvedVideoEncoding, TimelineError, TimelineRenderPlan, TimelineSequence, VideoExportOutcome,
    VideoExportProgress,
};

pub use audio_decoder::{
    decode_audio_file_pcm, decode_audio_file_pcm_optional, FfmpegAudioClipDecoder,
};
pub use beat_detector::BeatDetectionAdapter;
pub use cel_timesheet_renderer::{
    composite_cel_timesheet_frame_rgba, export_cel_timesheet_mp4_with_speed,
};
pub use export_finishing::{parse_ebur128_summary, parse_loudnorm_json};
pub use ffmpeg_exporter::FfmpegVideoExporter;
pub use frame_rate_probe::FfprobeFrameRateProbe;
pub use frame_renderer::{Model3dAwareTimelineFrameRenderer, RealTimelineFrameRenderer};
pub use image_sequence_io::{
    export_timeline_png_sequence, scan_png_sequence_directory, validate_image_sequence_files_exist,
};
pub use motion_analyzer::FfmpegMotionAnalyzer;
pub use preview_cache_renderer::{
    measure_current_process_rss_mb, PreviewCacheManager, PreviewCachePruneOutcome,
};
pub use smooth_zoom_renderer::build_video_decoder_retime_filter;
pub use subtitle_renderer::{
    composite_subtitle, resolve_subtitle_font, resolve_subtitle_font_with_weight,
};

#[cfg(unix)]
pub(super) fn create_exclusive_temp_dir(
    prefix: &str,
    counter: &std::sync::atomic::AtomicU64,
    context: &str,
) -> Result<std::path::PathBuf, TimelineError> {
    const MAX_ATTEMPTS: usize = 1024;
    let pid = std::process::id();
    let temp_root = std::env::temp_dir();
    for _ in 0..MAX_ATTEMPTS {
        let seq = counter.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let dir = temp_root.join(format!("{prefix}_{pid}_{seq}"));
        match std::fs::create_dir(&dir) {
            Ok(()) => return Ok(dir),
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(err) => {
                return Err(TimelineError::Export(format!("{context}: {err}")));
            }
        }
    }
    Err(TimelineError::Export(format!(
        "{context}: 一時フォルダ名を確保できませんでした"
    )))
}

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
    model3d_renderer: Option<Arc<dyn TimelineModel3dRendererPort>>,
}

impl WalkingSkeletonVideoExporter {
    pub fn with_audio_decoder(audio_decoder: Arc<FfmpegAudioClipDecoder>) -> Self {
        Self {
            audio_decoder,
            model3d_renderer: None,
        }
    }

    pub fn with_model3d_renderer(
        mut self,
        model3d_renderer: Arc<dyn TimelineModel3dRendererPort>,
    ) -> Self {
        self.model3d_renderer = Some(model3d_renderer);
        self
    }
}

impl VideoExporterPort for WalkingSkeletonVideoExporter {
    fn export_sequence_with_progress(
        &self,
        sequence: &TimelineSequence,
        plan: &TimelineRenderPlan,
        encoding: &ResolvedVideoEncoding,
        on_progress: &mut (dyn FnMut(VideoExportProgress) + Send),
    ) -> Result<VideoExportOutcome, TimelineError> {
        FfmpegVideoExporter.export_project(
            Some(sequence),
            plan,
            encoding,
            &self.audio_decoder,
            self.model3d_renderer.clone(),
            on_progress,
        )
    }

    fn export_video_encoded(
        &self,
        plan: &TimelineRenderPlan,
        encoding: &ResolvedVideoEncoding,
    ) -> Result<VideoExportOutcome, TimelineError> {
        FfmpegVideoExporter.export_video_encoded_with_decoder_and_model3d(
            plan,
            encoding,
            &self.audio_decoder,
            self.model3d_renderer.clone(),
        )
    }

    fn export_video_encoded_with_progress(
        &self,
        plan: &TimelineRenderPlan,
        encoding: &ResolvedVideoEncoding,
        on_progress: &mut (dyn FnMut(VideoExportProgress) + Send),
    ) -> Result<VideoExportOutcome, TimelineError> {
        FfmpegVideoExporter.export_video_encoded_with_decoder_and_model3d_and_progress(
            plan,
            encoding,
            &self.audio_decoder,
            self.model3d_renderer.clone(),
            on_progress,
        )
    }
}
