use std::path::Path;
use std::sync::RwLock;

use crate::features::agent_bridge::application::ports::{AssetExistencePort, SyncEventBusPort};
use crate::features::agent_bridge::domain::{AgentBridgeError, AgentSyncEvent};

const MAX_RECENT_EVENTS: usize = 64;

#[derive(Default)]
pub struct InMemorySyncEventBus {
    events: RwLock<Vec<AgentSyncEvent>>,
}

impl SyncEventBusPort for InMemorySyncEventBus {
    fn publish(&self, event: AgentSyncEvent) -> Result<(), AgentBridgeError> {
        let mut guard = self
            .events
            .write()
            .map_err(|_| AgentBridgeError::SyncFailure("Event bus lock poisoned".to_string()))?;
        guard.push(event);
        if guard.len() > MAX_RECENT_EVENTS {
            let overflow = guard.len() - MAX_RECENT_EVENTS;
            guard.drain(0..overflow);
        }
        Ok(())
    }

    fn list_recent(&self) -> Result<Vec<AgentSyncEvent>, AgentBridgeError> {
        let guard = self
            .events
            .read()
            .map_err(|_| AgentBridgeError::SyncFailure("Event bus lock poisoned".to_string()))?;
        Ok(guard.clone())
    }
}

/// Filesystem adapter verifying whether referenced media assets exist as regular files.
#[derive(Debug, Default, Clone, Copy)]
pub struct LocalAssetExistenceAdapter;

impl AssetExistencePort for LocalAssetExistenceAdapter {
    fn asset_exists(&self, path: &str) -> bool {
        let trimmed = path.trim();
        !trimmed.is_empty() && Path::new(trimmed).is_file()
    }
}
