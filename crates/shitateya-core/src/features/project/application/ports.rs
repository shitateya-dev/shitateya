use crate::features::project::domain::{
    Layer, ProbedMediaMetadata, ProjectDocument, ProjectError, ProjectHistory,
};

pub trait ProjectRepositoryPort: Send + Sync {
    fn save_history(&self, history: ProjectHistory) -> Result<(), ProjectError>;
    fn load_history(&self, project_id: &str) -> Result<ProjectHistory, ProjectError>;
    fn save_document_to_path(
        &self,
        document: &ProjectDocument,
        path: &str,
    ) -> Result<(), ProjectError>;
    fn load_document_from_path(&self, path: &str) -> Result<ProjectDocument, ProjectError>;
    fn save_raw_bundle_to_path(&self, content: &str, path: &str) -> Result<(), ProjectError>;
    fn load_raw_bundle_from_path(&self, path: &str) -> Result<String, ProjectError>;
    fn list_project_ids(&self) -> Result<Vec<String>, ProjectError>;
}

pub trait PsdImporterPort: Send + Sync {
    fn import_layers(&self, psd_path: &str) -> Result<Vec<Layer>, ProjectError>;
}

pub trait MediaProbePort: Send + Sync {
    fn probe_media(&self, path: &str) -> Result<ProbedMediaMetadata, ProjectError>;
    fn render_thumbnail_png(
        &self,
        path: &str,
        max_width: u32,
        max_height: u32,
    ) -> Result<Vec<u8>, ProjectError>;
}

pub trait ClockPort: Send + Sync {
    fn now_iso8601(&self) -> String;
}

pub trait IdGeneratorPort: Send + Sync {
    fn next_id(&self, prefix: &str) -> String;
}
