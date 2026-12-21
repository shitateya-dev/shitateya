use crate::features::agent_bridge::application::ports::SyncEventBusPort;
use crate::features::agent_bridge::domain::{
    default_mcp_tools, AgentBridgeError, AgentBridgeStatus, AgentSyncEvent, McpToolDescriptor,
};

pub struct AgentBridgeFlows<'a> {
    bus: &'a dyn SyncEventBusPort,
}

impl<'a> AgentBridgeFlows<'a> {
    pub fn new(bus: &'a dyn SyncEventBusPort) -> Self {
        Self { bus }
    }

    pub fn publish_sync_event(&self, event: AgentSyncEvent) -> Result<(), AgentBridgeError> {
        if event.project_id.trim().is_empty() {
            return Err(AgentBridgeError::InvalidRequest(
                "Sync event project_id must not be empty".to_string(),
            ));
        }
        self.bus.publish(event)
    }

    pub fn recent_events(&self) -> Result<Vec<AgentSyncEvent>, AgentBridgeError> {
        self.bus.list_recent()
    }

    pub fn status(&self) -> Result<AgentBridgeStatus, AgentBridgeError> {
        let events = self.bus.list_recent()?;
        let latest = events.last();
        let count = u32::try_from(events.len()).unwrap_or(u32::MAX);
        Ok(AgentBridgeStatus {
            mcp_ready: true,
            cli_ready: true,
            live_sync_enabled: true,
            connected_project_id: latest.map(|e| e.project_id.clone()),
            last_revision: latest.map_or(0, |e| e.revision),
            recent_event_count: count,
        })
    }

    pub fn list_mcp_tools(&self) -> Vec<McpToolDescriptor> {
        default_mcp_tools()
    }
}
