use tauri::State;

use crate::commands::photo::MEDIA_PROTOCOL_SCHEME;
use crate::commands::AppState;
use crate::contracts::{
    AgentBridgeStatusDto, AgentSyncEventDto, AppError, AppInfoDto, ClientTelemetryEventInputDto,
    McpToolDescriptorDto,
};

#[tauri::command]
#[specta::specta]
pub fn get_app_info(state: State<'_, AppState>) -> AppInfoDto {
    AppInfoDto {
        name: "Shitateya".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        media_protocol_scheme: MEDIA_PROTOCOL_SCHEME.to_string(),
        media_base_url: state.media_base_url(),
        workspaces: vec!["photo".to_string(), "timeline".to_string()],
    }
}

#[tauri::command]
#[specta::specta]
pub fn get_launch_project_path(state: State<'_, AppState>) -> Option<String> {
    state
        .launch_project_path
        .lock()
        .ok()
        .and_then(|guard| guard.clone())
}

#[tauri::command]
#[specta::specta]
pub fn get_agent_bridge_status(
    state: State<'_, AppState>,
) -> Result<AgentBridgeStatusDto, AppError> {
    let status = state.core.agent_bridge_status()?;
    Ok(AgentBridgeStatusDto {
        mcp_ready: status.mcp_ready,
        cli_ready: status.cli_ready,
        live_sync_enabled: status.live_sync_enabled,
        connected_project_id: status.connected_project_id,
        last_revision: status.last_revision,
        recent_event_count: status.recent_event_count,
    })
}

#[tauri::command]
#[specta::specta]
pub fn list_recent_sync_events(
    state: State<'_, AppState>,
) -> Result<Vec<AgentSyncEventDto>, AppError> {
    let events = state.core.recent_sync_events()?;
    Ok(events
        .into_iter()
        .map(|ev| AgentSyncEventDto {
            project_id: ev.project_id,
            revision: ev.revision,
            source: ev.source,
            summary: ev.summary,
            occurred_at: ev.occurred_at,
        })
        .collect())
}

#[tauri::command]
#[specta::specta]
pub fn list_mcp_tools(state: State<'_, AppState>) -> Vec<McpToolDescriptorDto> {
    state
        .core
        .list_mcp_tools()
        .into_iter()
        .map(|tool| McpToolDescriptorDto {
            name: tool.name,
            description: tool.description,
        })
        .collect()
}

#[tauri::command]
#[specta::specta]
pub fn record_client_telemetry_event(input: ClientTelemetryEventInputDto) -> Result<(), AppError> {
    crate::observability::record_client_telemetry_event(input)
}
