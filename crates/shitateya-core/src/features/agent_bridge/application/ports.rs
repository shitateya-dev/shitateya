use serde_json::Value;

use crate::features::agent_bridge::domain::{AgentBridgeError, AgentSyncEvent, FileFingerprint};

pub trait SyncEventBusPort: Send + Sync {
    fn publish(&self, event: AgentSyncEvent) -> Result<(), AgentBridgeError>;
    fn list_recent(&self) -> Result<Vec<AgentSyncEvent>, AgentBridgeError>;
}

pub trait McpToolExecutorPort: Send + Sync {
    fn execute_tool(&self, tool_name: &str, arguments: &Value) -> Result<Value, AgentBridgeError>;

    /// Optional transactional batch execution hook.
    ///
    /// Executors backed by persisted projects override this to snapshot and roll
    /// back project files and in-memory state atomically if any step fails.
    /// Returns `None` by default so simple executors fall back to
    /// `McpDispatchFlow`'s sequential runner.
    fn execute_batch_edit(&self, _arguments: &Value) -> Option<Result<Value, AgentBridgeError>> {
        None
    }
}

pub trait FileMetadataReaderPort: Send + Sync {
    fn read_fingerprint(&self, path: &str) -> Result<Option<FileFingerprint>, AgentBridgeError>;
}

pub trait AssetExistencePort: Send + Sync {
    fn asset_exists(&self, path: &str) -> bool;
}
