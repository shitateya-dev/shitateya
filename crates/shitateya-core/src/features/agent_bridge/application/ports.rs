use serde_json::Value;

use crate::features::agent_bridge::domain::{AgentBridgeError, AgentSyncEvent, FileFingerprint};

pub trait SyncEventBusPort: Send + Sync {
    fn publish(&self, event: AgentSyncEvent) -> Result<(), AgentBridgeError>;
    fn list_recent(&self) -> Result<Vec<AgentSyncEvent>, AgentBridgeError>;
}

pub trait McpToolExecutorPort: Send + Sync {
    fn execute_tool(&self, tool_name: &str, arguments: &Value) -> Result<Value, AgentBridgeError>;
}

pub trait FileMetadataReaderPort: Send + Sync {
    fn read_fingerprint(&self, path: &str) -> Result<Option<FileFingerprint>, AgentBridgeError>;
}

pub trait AssetExistencePort: Send + Sync {
    fn asset_exists(&self, path: &str) -> bool;
}
