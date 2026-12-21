use crate::features::agent_bridge::domain::{AgentBridgeError, AgentSyncEvent};

pub trait SyncEventBusPort: Send + Sync {
    fn publish(&self, event: AgentSyncEvent) -> Result<(), AgentBridgeError>;
    fn list_recent(&self) -> Result<Vec<AgentSyncEvent>, AgentBridgeError>;
}
