use crate::features::project::domain::hub::{
    DiscoveredProjectFile, ProjectHubConfig, ProjectSourceKind,
};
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

/// 素材ファイルの置き場所を調べ、複写する。
pub trait AssetFileStorePort: Send + Sync {
    /// 完全な場所に直す。実在すればシンボリックリンクをたどった実体の場所にする。
    fn absolute_path(&self, path: &str) -> Result<String, ProjectError>;
    fn is_file(&self, path: &str) -> bool;
    fn file_size(&self, path: &str) -> Option<u64>;
    fn same_content(&self, left: &str, right: &str) -> Result<bool, ProjectError>;
    /// 途中で失敗しても複写先に中途半端なファイルを残さない。
    fn copy_file(&self, from: &str, to: &str) -> Result<(), ProjectError>;
    /// 素材ファイルの内容をそのまま読み込む（`.gltf`/`.obj` の参照ファイル探索などに使う）。
    fn read_bytes(&self, path: &str) -> Result<Vec<u8>, ProjectError>;
    /// フォルダの下（下位のフォルダを含む）のファイルとその大きさ。
    fn list_files(&self, dir: &str, limit: usize) -> Result<Vec<(String, u64)>, ProjectError>;
}

/// 作品の既定の保存先・登録済み案件フォルダ・最近開いた作品・用途別ダイアログ記憶の永続化と探索。
pub trait ProjectHubStorePort: Send + Sync {
    fn load_config(&self) -> Result<ProjectHubConfig, ProjectError>;
    fn save_config(&self, config: &ProjectHubConfig) -> Result<(), ProjectError>;
    fn system_default_projects_dir(&self) -> String;
    fn ensure_directory(&self, dir: &str) -> Result<(), ProjectError>;
    fn canonicalize_path(&self, path: &str) -> String;
    fn path_exists_file(&self, path: &str) -> bool;
    fn scan_project_folder(
        &self,
        root_dir: &str,
        source_kind: ProjectSourceKind,
        source_folder_id: Option<&str>,
        source_folder_label: &str,
        max_depth: usize,
        max_entries: usize,
    ) -> Result<Vec<DiscoveredProjectFile>, ProjectError>;
    fn peek_project_file(
        &self,
        path: &str,
        source_kind: ProjectSourceKind,
        source_folder_id: Option<&str>,
        source_folder_label: &str,
        source_folder_path: &str,
    ) -> Option<DiscoveredProjectFile>;
}
