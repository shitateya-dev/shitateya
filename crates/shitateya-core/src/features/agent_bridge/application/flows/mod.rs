use std::collections::HashMap;

use serde_json::{json, Value};

use crate::features::agent_bridge::application::ports::{
    AssetExistencePort, FileMetadataReaderPort, McpToolExecutorPort, SyncEventBusPort,
};
use crate::features::agent_bridge::domain::{
    build_editing_recipes, build_initialize_response, build_tool_call_error,
    build_tool_call_error_with_structured, build_tool_call_success, build_tools_list_response,
    default_mcp_tools, format_batch_step_entry, format_unknown_parameter_hint, jsonrpc_error,
    jsonrpc_result, parse_mcp_message, run_preflight, suggest_candidates,
    validate_batch_edit_envelope, validate_batch_plan, AgentBridgeError, AgentBridgeStatus,
    AgentSyncEvent, BatchOperationPlan, EditingRecipeCategory, FileFingerprint, McpRequestKind,
    McpToolDescriptor, PreflightProject, PreflightReport,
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
                    let known: Vec<&str> = self.tools.iter().map(|t| t.name.as_str()).collect();
                    let suggestions = suggest_candidates(&name, &known, 3);
                    let msg = if suggestions.is_empty() {
                        format!("Unknown MCP tool: {name}")
                    } else {
                        format!(
                            "Unknown MCP tool: {name} (closest tools: {})",
                            suggestions.join(", ")
                        )
                    };
                    return Some(build_tool_call_error(id, &msg));
                }
                let outcome = match name.as_str() {
                    "get_editing_recipes" => self.execute_get_editing_recipes(&arguments),
                    "batch_edit" => self
                        .executor
                        .execute_batch_edit(&arguments)
                        .unwrap_or_else(|| self.execute_batch_edit(&arguments)),
                    _ => self.executor.execute_tool(&name, &arguments),
                };
                match outcome {
                    Ok(payload) => Some(build_tool_call_success(id, &payload)),
                    Err(
                        ref err @ AgentBridgeError::BatchRolledBack {
                            failed_step_index,
                            ref failed_tool,
                            rolled_back_steps,
                            ref error,
                        },
                    ) => Some(build_tool_call_error_with_structured(
                        id,
                        &err.to_string(),
                        &json!({
                            "committed": false,
                            "rolled_back": true,
                            "failed_step_index": failed_step_index,
                            "failed_tool": failed_tool,
                            "rolled_back_steps": rolled_back_steps,
                            "error": error,
                        }),
                    )),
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

    fn execute_get_editing_recipes(&self, arguments: &Value) -> Result<Value, AgentBridgeError> {
        let args = arguments.as_object().ok_or_else(|| {
            AgentBridgeError::InvalidRequest("Tool arguments must be a JSON object".to_string())
        })?;
        const ALLOWED_KEYS: &[&str] = &["category", "recipe_id"];
        let mut keys: Vec<&str> = args.keys().map(String::as_str).collect();
        keys.sort_unstable();
        for key in keys {
            if !ALLOWED_KEYS.contains(&key) {
                return Err(AgentBridgeError::InvalidRequest(
                    format_unknown_parameter_hint("tool 'get_editing_recipes'", key, ALLOWED_KEYS),
                ));
            }
        }
        let mut recipes = build_editing_recipes();

        if let Some(category_val) = args.get("category") {
            if !category_val.is_null() {
                let category_raw = category_val.as_str().ok_or_else(|| {
                    AgentBridgeError::InvalidRequest(format!(
                        "parameter 'category' must be a string, got {category_val}"
                    ))
                })?;
                let trimmed = category_raw.trim();
                if !trimmed.is_empty() {
                    let category = EditingRecipeCategory::parse_key(trimmed).ok_or_else(|| {
                        AgentBridgeError::InvalidRequest(format!(
                            "Invalid recipe category '{trimmed}'; expected photo, timeline, audio, or subtitle"
                        ))
                    })?;
                    recipes.retain(|recipe| recipe.category == category);
                }
            }
        }

        if let Some(recipe_id_val) = args.get("recipe_id") {
            if !recipe_id_val.is_null() {
                let recipe_id_raw = recipe_id_val.as_str().ok_or_else(|| {
                    AgentBridgeError::InvalidRequest(format!(
                        "parameter 'recipe_id' must be a string, got {recipe_id_val}"
                    ))
                })?;
                let trimmed = recipe_id_raw.trim();
                if !trimmed.is_empty() {
                    recipes.retain(|recipe| recipe.id == trimmed);
                    if recipes.is_empty() {
                        return Err(AgentBridgeError::InvalidRequest(format!(
                            "Unknown editing recipe_id '{trimmed}'"
                        )));
                    }
                }
            }
        }

        Ok(json!({
            "recipe_count": recipes.len(),
            "recipes": recipes,
        }))
    }

    fn execute_batch_edit(&self, arguments: &Value) -> Result<Value, AgentBridgeError> {
        let response_mode = validate_batch_edit_envelope(arguments)?;

        let plan: BatchOperationPlan =
            serde_json::from_value(arguments.clone()).map_err(|err| {
                AgentBridgeError::InvalidRequest(format!("Invalid batch_edit plan: {err}"))
            })?;
        let validated = validate_batch_plan(&plan, &self.tools)?;

        if validated.dry_run {
            return Ok(json!({
                "dry_run": true,
                "valid": true,
                "project_path": validated.project_path,
                "stop_on_error": validated.stop_on_error,
                "response_mode": response_mode,
                "step_count": validated.step_count,
                "steps": validated.steps,
            }));
        }

        let mut results = Vec::with_capacity(validated.steps.len());
        let mut succeeded_count = 0usize;
        let mut failed_count = 0usize;

        for step in &validated.steps {
            let outcome = if step.tool == "get_editing_recipes" {
                self.execute_get_editing_recipes(&step.arguments)
            } else {
                self.executor.execute_tool(&step.tool, &step.arguments)
            };

            match outcome {
                Ok(payload) => {
                    succeeded_count += 1;
                    results.push(format_batch_step_entry(
                        response_mode,
                        step.index,
                        step.label.as_deref(),
                        &step.tool,
                        &payload,
                    ));
                }
                Err(err) => {
                    failed_count += 1;
                    if validated.stop_on_error {
                        return Err(AgentBridgeError::SyncFailure(format!(
                            "Batch aborted at step {} ({}): {err}",
                            step.index, step.tool
                        )));
                    }
                    results.push(json!({
                        "index": step.index,
                        "label": step.label,
                        "tool": step.tool,
                        "status": "error",
                        "error": err.to_string(),
                    }));
                }
            }
        }

        Ok(json!({
            "dry_run": false,
            "response_mode": response_mode,
            "project_path": validated.project_path,
            "step_count": validated.step_count,
            "executed_count": results.len(),
            "succeeded_count": succeeded_count,
            "failed_count": failed_count,
            "results": results,
        }))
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

/// Application flow for pre-export project preflight inspection.
///
/// Deduplicates repeated path existence queries against `AssetExistencePort`
/// so media pool entries, photo layers, and timeline clips referencing the same
/// source file only probe the underlying adapter once per inspection run.
pub fn run_preflight_check(
    project: &PreflightProject,
    asset_checker: &dyn AssetExistencePort,
) -> PreflightReport {
    let mut cache: HashMap<String, bool> = HashMap::new();
    run_preflight(project, |path| {
        if let Some(&exists) = cache.get(path) {
            return exists;
        }
        let exists = asset_checker.asset_exists(path);
        cache.insert(path.to_string(), exists);
        exists
    })
}
