use serde::{Deserialize, Serialize};
use specta::Type;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AgentSyncEventDto {
    pub project_id: String,
    pub revision: u32,
    pub source: String,
    pub summary: String,
    pub occurred_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AgentBridgeStatusDto {
    pub mcp_ready: bool,
    pub cli_ready: bool,
    pub live_sync_enabled: bool,
    pub connected_project_id: Option<String>,
    pub last_revision: u32,
    pub recent_event_count: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct McpToolDescriptorDto {
    pub name: String,
    pub description: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AppInfoDto {
    pub name: String,
    pub version: String,
    pub media_protocol_scheme: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub media_base_url: Option<String>,
    pub workspaces: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ClientTelemetryEventInputDto {
    pub kind: String,
    pub level: String,
    pub component: String,
    pub event: String,
    pub message: String,
    pub duration_ms: Option<f64>,
}
