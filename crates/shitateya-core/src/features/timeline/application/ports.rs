use crate::features::timeline::domain::{
    BeatDetectionOptions, DetectedBeats, RenderedTimelineFrame, ResolvedVideoEncoding,
    TimelineError, TimelineFrameSpec, TimelineRenderPlan, TimelineSequence, VideoExportOutcome,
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

pub trait BeatDetectionPort: Send + Sync {
    fn detect_beats(
        &self,
        audio_path: &str,
        options: &BeatDetectionOptions,
    ) -> Result<DetectedBeats, TimelineError>;
}
