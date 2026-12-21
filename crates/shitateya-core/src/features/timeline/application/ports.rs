use crate::features::timeline::domain::{
    RenderedTimelineFrame, TimelineError, TimelineFrameSpec, TimelineRenderPlan, TimelineSequence,
    VideoExportOutcome,
};

pub trait TimelineRepositoryPort: Send + Sync {
    fn save(&self, sequence: TimelineSequence) -> Result<(), TimelineError>;
    fn load(&self, project_id: &str) -> Result<TimelineSequence, TimelineError>;
}

pub trait VideoExporterPort: Send + Sync {
    fn export_video(&self, plan: &TimelineRenderPlan) -> Result<VideoExportOutcome, TimelineError>;
}

pub trait TimelineFrameRendererPort: Send + Sync {
    fn render_frame(
        &self,
        spec: &TimelineFrameSpec,
    ) -> Result<RenderedTimelineFrame, TimelineError>;
}
