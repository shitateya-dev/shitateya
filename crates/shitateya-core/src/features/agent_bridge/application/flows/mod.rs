use serde_json::{json, Value};

use crate::features::agent_bridge::application::ports::{
    FileMetadataReaderPort, McpToolExecutorPort, SyncEventBusPort,
};
use crate::features::agent_bridge::domain::{
    build_initialize_response, build_tool_call_error, build_tool_call_success,
    build_tools_list_response, default_mcp_tools, jsonrpc_error, jsonrpc_result, parse_mcp_message,
    AgentBridgeError, AgentBridgeStatus, AgentSyncEvent, FileFingerprint, McpRequestKind,
    McpToolDescriptor,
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

/// Orchestrates MCP JSON-RPC 2.0 protocol messages (`initialize`,
/// `notifications/initialized`, `ping`, `tools/list`, `tools/call`) while
/// delegating concrete tool execution to `McpToolExecutorPort`.
pub struct McpDispatchFlow<'a> {
    server_name: String,
    server_version: String,
    tools: Vec<McpToolDescriptor>,
    executor: &'a dyn McpToolExecutorPort,
}

impl<'a> McpDispatchFlow<'a> {
    pub fn new(
        server_name: impl Into<String>,
        server_version: impl Into<String>,
        executor: &'a dyn McpToolExecutorPort,
    ) -> Self {
        Self {
            server_name: server_name.into(),
            server_version: server_version.into(),
            tools: default_mcp_tools(),
            executor,
        }
    }

    /// Processes a single JSON-RPC 2.0 line. Returns `None` for notifications
    /// such as `notifications/initialized` that must not receive a response.
    pub fn handle_json_line(&self, raw: &str) -> Option<Value> {
        let parsed = match parse_mcp_message(raw) {
            Ok(msg) => msg,
            Err(err_response) => return Some(err_response),
        };

        let id = parsed.id.clone().unwrap_or(Value::Null);

        match parsed.kind {
            McpRequestKind::Initialize => Some(build_initialize_response(
                id,
                &self.server_name,
                &self.server_version,
            )),
            McpRequestKind::InitializedNotification => None,
            McpRequestKind::Ping => Some(jsonrpc_result(id, json!({}))),
            McpRequestKind::ToolsList => Some(build_tools_list_response(id, &self.tools)),
            McpRequestKind::ToolsCall { name, arguments } => {
                if !self.tools.iter().any(|tool| tool.name == name) {
                    return Some(build_tool_call_error(
                        id,
                        &format!("Unknown MCP tool: {name}"),
                    ));
                }
                match self.executor.execute_tool(&name, &arguments) {
                    Ok(payload) => Some(build_tool_call_success(id, &payload)),
                    Err(err) => Some(build_tool_call_error(id, &err.to_string())),
                }
            }
            McpRequestKind::Unknown(method) => {
                // Per JSON-RPC 2.0, unknown notifications (missing id) are ignored silently.
                parsed.id.as_ref()?;
                Some(jsonrpc_error(
                    id,
                    -32601,
                    format!("Method not found: {method}"),
                ))
            }
        }
    }
}

/// Pure application flow for polling project file metadata and reporting
/// external modifications without tying business logic to filesystem APIs.
pub struct ProjectWatchFlow<'a> {
    reader: &'a dyn FileMetadataReaderPort,
}

impl<'a> ProjectWatchFlow<'a> {
    pub fn new(reader: &'a dyn FileMetadataReaderPort) -> Self {
        Self { reader }
    }

    pub fn detect_external_change(
        &self,
        path: &str,
        last_seen: Option<&FileFingerprint>,
    ) -> Result<Option<FileFingerprint>, AgentBridgeError> {
        let Some(current) = self.reader.read_fingerprint(path)? else {
            return Ok(None);
        };
        if current.has_changed_from(last_seen) {
            Ok(Some(current))
        } else {
            Ok(None)
        }
    }
}
