use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Clone, Error, PartialEq, Eq)]
pub enum AgentBridgeError {
    #[error("Invalid agent bridge request: {0}")]
    InvalidRequest(String),
    #[error("Sync channel failure: {0}")]
    SyncFailure(String),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentSyncEvent {
    pub project_id: String,
    pub revision: u32,
    pub source: String,
    pub summary: String,
    pub occurred_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentBridgeStatus {
    pub mcp_ready: bool,
    pub cli_ready: bool,
    pub live_sync_enabled: bool,
    pub connected_project_id: Option<String>,
    pub last_revision: u32,
    pub recent_event_count: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct McpToolDescriptor {
    pub name: String,
    pub description: String,
}

pub fn default_mcp_tools() -> Vec<McpToolDescriptor> {
    vec![
        McpToolDescriptor {
            name: "project_create".to_string(),
            description: "Create a new non-destructive Shitateya project".to_string(),
        },
        McpToolDescriptor {
            name: "project_get".to_string(),
            description: "Inspect current project layers, adjustments, and timeline summary"
                .to_string(),
        },
        McpToolDescriptor {
            name: "photo_edit_layer".to_string(),
            description: "Add, reorder, or adjust layers and color settings non-destructively"
                .to_string(),
        },
        McpToolDescriptor {
            name: "timeline_configure".to_string(),
            description:
                "Add clips, transitions, lyrics, ducking rules, or switch FullMix/MusicOnly presets"
                    .to_string(),
        },
        McpToolDescriptor {
            name: "preview_render".to_string(),
            description: "Render a visual preview artifact for agent inspection".to_string(),
        },
        McpToolDescriptor {
            name: "artifact_export".to_string(),
            description: "Export still image or timeline video output".to_string(),
        },
    ]
}
