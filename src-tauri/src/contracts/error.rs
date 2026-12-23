use serde::{Deserialize, Serialize};
use shitateya_core::app::CoreError;
use shitateya_core::features::agent_bridge::domain::AgentBridgeError;
use shitateya_core::features::asset_library::domain::AssetLibraryError;
use shitateya_core::features::audio_dsp::domain::AudioDspError;
use shitateya_core::features::presets::domain::PresetError;
use shitateya_core::features::project::domain::ProjectError;
use shitateya_core::features::render::domain::RenderError;
use shitateya_core::features::timeline::domain::TimelineError;
use specta::Type;
use thiserror::Error;

#[derive(Debug, Clone, Error, Serialize, Deserialize, Type)]
#[serde(tag = "code", content = "message", rename_all = "snake_case")]
pub enum AppError {
    #[error("Not found: {0}")]
    NotFound(String),
    #[error("Invalid input: {0}")]
    InvalidInput(String),
    #[error("History unavailable: {0}")]
    HistoryUnavailable(String),
    #[error("Render error: {0}")]
    RenderError(String),
    #[error("Timeline export error: {0}")]
    ExportError(String),
    #[error("I/O error: {0}")]
    IoError(String),
}

impl From<CoreError> for AppError {
    fn from(err: CoreError) -> Self {
        match err {
            CoreError::Project(e) => match e {
                ProjectError::NotFound(msg)
                | ProjectError::LayerNotFound(msg)
                | ProjectError::MediaAssetNotFound(msg) => Self::NotFound(msg),
                ProjectError::InvalidSpec(msg)
                | ProjectError::PsdImport(msg)
                | ProjectError::MediaProbe(msg) => Self::InvalidInput(msg),
                ProjectError::NothingToUndo => Self::HistoryUnavailable("Nothing to undo".into()),
                ProjectError::NothingToRedo => Self::HistoryUnavailable("Nothing to redo".into()),
                ProjectError::Storage(msg) => Self::IoError(msg),
            },
            CoreError::Render(e) => match e {
                RenderError::InvalidRequest(msg) => Self::InvalidInput(msg),
                RenderError::Backend(msg) => Self::RenderError(msg),
            },
            CoreError::Timeline(e) => match e {
                TimelineError::NotFound(msg)
                | TimelineError::TrackNotFound(msg)
                | TimelineError::ClipNotFound(msg)
                | TimelineError::KeyframeNotFound(msg)
                | TimelineError::EffectNotFound(msg)
                | TimelineError::SubtitleCueNotFound(msg) => Self::NotFound(msg),
                TimelineError::InvalidSpec(msg) => Self::InvalidInput(msg),
                TimelineError::Storage(msg) => Self::IoError(msg),
                TimelineError::Export(msg) => Self::ExportError(msg),
                TimelineError::Preview(msg) => Self::RenderError(msg),
            },
            CoreError::Preset(e) => match e {
                PresetError::NotFound(msg) => Self::NotFound(msg),
                PresetError::AlreadyExists(msg)
                | PresetError::BuiltinProtected(msg)
                | PresetError::InvalidSpec(msg) => Self::InvalidInput(msg),
                PresetError::Storage(msg) => Self::IoError(msg),
            },
            CoreError::AgentBridge(e) => match e {
                AgentBridgeError::InvalidRequest(msg) => Self::InvalidInput(msg),
                AgentBridgeError::SyncFailure(msg) => Self::IoError(msg),
                err @ AgentBridgeError::BatchRolledBack { .. } => {
                    Self::InvalidInput(err.to_string())
                }
            },
            CoreError::AssetLibrary(e) => match e {
                AssetLibraryError::NotFound(msg) => Self::NotFound(msg),
                AssetLibraryError::InvalidSpec(msg) => Self::InvalidInput(msg),
                AssetLibraryError::Storage(msg) => Self::IoError(msg),
            },
            CoreError::AudioDsp(e) => match e {
                AudioDspError::InvalidConfig(msg) => Self::InvalidInput(msg),
                AudioDspError::PresetNotFound(msg) => Self::NotFound(msg),
                AudioDspError::EngineUnavailable(msg) => Self::IoError(msg),
                AudioDspError::ProcessingFailed(msg) => Self::ExportError(msg),
            },
        }
    }
}
