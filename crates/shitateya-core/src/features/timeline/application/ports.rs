use std::sync::Arc;

use crate::features::timeline::domain::{
    AudioClipPlan, BeatDetectionOptions, ClipMotionTrackSpec, ClipStabilizationSpec,
    DecodedClipAudio, DetectedBeats, Model3dClipSpec, MotionTrackAnalysisOptions,
    RenderedTimelineFrame, ResolvedVideoEncoding, StabilizationAnalysisOptions, TimelineError,
    TimelineFrameSpec, TimelineRenderPlan, TimelineSequence, VideoExportOutcome,
    VideoExportProgress,
};

pub trait TimelineRepositoryPort: Send + Sync {
    fn save(&self, sequence: TimelineSequence) -> Result<(), TimelineError>;
    fn load(&self, project_id: &str) -> Result<TimelineSequence, TimelineError>;
}

pub trait VideoExporterPort: Send + Sync {
    /// 合成の計画を、指定の仕上げ（画質・フレームレート・色・音の大きさ）で MP4 に書き出す。
    fn export_video_encoded(
        &self,
        plan: &TimelineRenderPlan,
        encoding: &ResolvedVideoEncoding,
    ) -> Result<VideoExportOutcome, TimelineError>;

    /// 合成の計画を書き出しながら、単調増加する進捗コールバック（0%〜100%）を通知する。
    fn export_video_encoded_with_progress(
        &self,
        plan: &TimelineRenderPlan,
        encoding: &ResolvedVideoEncoding,
        on_progress: &mut (dyn FnMut(VideoExportProgress) + Send),
    ) -> Result<VideoExportOutcome, TimelineError> {
        let total_ms = plan.export_duration_ms();
        on_progress(VideoExportProgress {
            percent: 0,
            stage: "書き出し準備中...".to_string(),
            eta_seconds: None,
            out_time_ms: 0,
            total_duration_ms: total_ms,
        });
        let outcome = self.export_video_encoded(plan, encoding)?;
        on_progress(VideoExportProgress {
            percent: 100,
            stage: "書き出し完了".to_string(),
            eta_seconds: Some(0.0),
            out_time_ms: total_ms,
            total_duration_ms: total_ms,
        });
        Ok(outcome)
    }

    /// 同じスナップショットから作った計画と作品を対にして渡す。逐次描画時にも再読み込みしない。
    fn export_sequence_with_progress(
        &self,
        _sequence: &TimelineSequence,
        plan: &TimelineRenderPlan,
        encoding: &ResolvedVideoEncoding,
        on_progress: &mut (dyn FnMut(VideoExportProgress) + Send),
    ) -> Result<VideoExportOutcome, TimelineError> {
        self.export_video_encoded_with_progress(plan, encoding, on_progress)
    }

    /// 何も指定しない書き出し（既定の画質・計画のフレームレート・音はミックスどおり）。
    fn export_video(&self, plan: &TimelineRenderPlan) -> Result<VideoExportOutcome, TimelineError> {
        self.export_video_encoded(plan, &ResolvedVideoEncoding::defaults_for(plan.fps))
    }
}

/// 素材ファイルの平均フレームレートを調べる（動画でなければ `None`）。
pub trait SourceFrameRateProbePort: Send + Sync {
    fn average_frame_rate(&self, source_path: &str) -> Option<f64>;
}

pub trait TimelineFrameRendererPort: Send + Sync {
    fn render_frame(
        &self,
        spec: &TimelineFrameSpec,
    ) -> Result<RenderedTimelineFrame, TimelineError>;
}

/// Software 3D model rasterizer boundary injected from the Composition Root so both
/// timeline preview frames and FFmpeg MP4 exports render keyframed `.glb`/`.obj` clips
/// through the exact same 3D engine with true alpha transparency.
pub trait TimelineModel3dRendererPort: Send + Sync {
    fn render_model3d_frame_rgba(
        &self,
        source_path: &str,
        spec: &Model3dClipSpec,
        local_time_ms: f64,
        width: u32,
        height: u32,
    ) -> Result<Vec<u8>, TimelineError>;

    /// Renders a batch of timestamps for the same 3D clip directly into caller-provided RGBA8
    /// buffers, resolving the mesh once and parallelizing frames across CPU workers.
    fn render_model3d_frame_batch_rgba_into(
        &self,
        source_path: &str,
        spec: &Model3dClipSpec,
        local_times_ms: &[f64],
        width: u32,
        height: u32,
        out_frames: &mut [Vec<u8>],
    ) -> Result<(), TimelineError> {
        for (&t_ms, dst) in local_times_ms.iter().zip(out_frames.iter_mut()) {
            *dst = self.render_model3d_frame_rgba(source_path, spec, t_ms, width, height)?;
        }
        Ok(())
    }
}

pub trait BeatDetectionPort: Send + Sync {
    fn detect_beats(
        &self,
        audio_path: &str,
        options: &BeatDetectionOptions,
    ) -> Result<DetectedBeats, TimelineError>;
}

pub trait MotionAnalyzerPort: Send + Sync {
    #[allow(clippy::too_many_arguments)]
    fn analyze_clip_stabilization(
        &self,
        source_path: &str,
        source_in_ms: u32,
        duration_ms: u32,
        fps: u32,
        ref_width: u32,
        ref_height: u32,
        options: &StabilizationAnalysisOptions,
    ) -> Result<ClipStabilizationSpec, TimelineError>;

    fn analyze_clip_motion_track(
        &self,
        source_path: &str,
        source_in_ms: u32,
        duration_ms: u32,
        fps: u32,
        options: &MotionTrackAnalysisOptions,
    ) -> Result<ClipMotionTrackSpec, TimelineError>;
}

/// Decodes one `AudioClipPlan` into 48 kHz stereo interleaved `f32` PCM
/// (applying source seek, duration trim, and pitch-preserving speed / speed-ramp retiming).
///
/// When `strict` is `false` (preview playback), missing or audio-less source files
/// return empty PCM so remaining tracks continue playing cleanly. When `strict` is
/// `true` (export), decode errors propagate to preserve existing export guarantees.
pub trait AudioClipDecoderPort: Send + Sync {
    fn decode_clip_pcm(
        &self,
        clip: &AudioClipPlan,
        strict: bool,
    ) -> Result<Arc<DecodedClipAudio>, TimelineError>;
}
