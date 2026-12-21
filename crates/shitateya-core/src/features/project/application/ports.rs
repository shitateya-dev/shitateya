use crate::features::project::domain::{Layer, ProjectDocument, ProjectError, ProjectHistory};

pub trait ProjectRepositoryPort: Send + Sync {
    fn save_history(&self, history: ProjectHistory) -> Result<(), ProjectError>;
    fn load_history(&self, project_id: &str) -> Result<ProjectHistory, ProjectError>;
    fn save_document_to_path(
        &self,
        document: &ProjectDocument,
        path: &str,
    ) -> Result<(), ProjectError>;
    fn load_document_from_path(&self, path: &str) -> Result<ProjectDocument, ProjectError>;
    fn list_project_ids(&self) -> Result<Vec<String>, ProjectError>;
}

pub trait PsdImporterPort: Send + Sync {
    fn import_layers(&self, psd_path: &str) -> Result<Vec<Layer>, ProjectError>;
}

pub trait ClockPort: Send + Sync {
    fn now_iso8601(&self) -> String;
}

pub trait IdGeneratorPort: Send + Sync {
    fn next_id(&self, prefix: &str) -> String;
}
