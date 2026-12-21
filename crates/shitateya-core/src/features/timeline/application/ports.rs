use crate::features::timeline::domain::{
    TimelineError, TimelineSequence, VideoExportOutcome, VideoExportSpec,
};

pub trait TimelineRepositoryPort: Send + Sync {
    fn save(&self, sequence: TimelineSequence) -> Result<(), TimelineError>;
    fn load(&self, project_id: &str) -> Result<TimelineSequence, TimelineError>;
}

pub trait VideoExporterPort: Send + Sync {
    fn export_video(
        &self,
        sequence: &TimelineSequence,
        spec: &VideoExportSpec,
    ) -> Result<VideoExportOutcome, TimelineError>;
}
