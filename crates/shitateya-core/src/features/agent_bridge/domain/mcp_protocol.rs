use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::McpToolDescriptor;

pub const MCP_PROTOCOL_VERSION: &str = "2024-11-05";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileFingerprint {
    pub modified_unix_nanos: u128,
    pub size_bytes: u64,
}

impl FileFingerprint {
    pub fn has_changed_from(&self, previous: Option<&FileFingerprint>) -> bool {
        match previous {
            Some(prev) => {
                prev.modified_unix_nanos != self.modified_unix_nanos
                    || prev.size_bytes != self.size_bytes
            }
            None => true,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum McpRequestKind {
    Initialize,
    InitializedNotification,
    Ping,
    ToolsList,
    ToolsCall { name: String, arguments: Value },
    Unknown(String),
}

#[derive(Debug, Clone, PartialEq)]
pub struct ParsedMcpMessage {
    pub id: Option<Value>,
    pub kind: McpRequestKind,
}

pub fn parse_mcp_message(raw: &str) -> Result<ParsedMcpMessage, Value> {
    let parsed: Value = serde_json::from_str(raw)
        .map_err(|err| jsonrpc_error(Value::Null, -32700, format!("Parse error: {err}")))?;

    let Some(obj) = parsed.as_object() else {
        return Err(jsonrpc_error(
            Value::Null,
            -32600,
            "Invalid Request: JSON-RPC payload must be an object",
        ));
    };

    let id = match obj.get("id") {
        None => None,
        Some(val @ (Value::Null | Value::String(_) | Value::Number(_))) => Some(val.clone()),
        Some(_) => {
            return Err(jsonrpc_error(
                Value::Null,
                -32600,
                "Invalid Request: 'id' must be a string, number, or null",
            ));
        }
    };
    let err_id = id.clone().unwrap_or(Value::Null);

    if obj.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
        return Err(jsonrpc_error(
            err_id,
            -32600,
            "Invalid Request: 'jsonrpc' must be strictly \"2.0\"",
        ));
    }

    let Some(method) = obj.get("method").and_then(Value::as_str) else {
        return Err(jsonrpc_error(
            err_id,
            -32600,
            "Invalid Request: missing string 'method'",
        ));
    };
    if method.trim().is_empty() {
        return Err(jsonrpc_error(
            err_id,
            -32600,
            "Invalid Request: 'method' must not be empty",
        ));
    }

    if let Some(params_val) = obj.get("params") {
        if !params_val.is_object() && !params_val.is_array() {
            return Err(jsonrpc_error(
                err_id,
                -32600,
                "Invalid Request: 'params' must be an object or array when present",
            ));
        }
    }

    let kind = match method {
        "initialize" => McpRequestKind::Initialize,
        "notifications/initialized" => McpRequestKind::InitializedNotification,
        "ping" => McpRequestKind::Ping,
        "tools/list" => McpRequestKind::ToolsList,
        "tools/call" => {
            let params = obj
                .get("params")
                .and_then(Value::as_object)
                .ok_or_else(|| {
                    jsonrpc_error(
                        id.clone().unwrap_or(Value::Null),
                        -32602,
                        "Invalid params: tools/call requires an object 'params'",
                    )
                })?;
            let name = params
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    jsonrpc_error(
                        id.clone().unwrap_or(Value::Null),
                        -32602,
                        "Invalid params: tools/call requires non-empty string 'name'",
                    )
                })?
                .to_string();
            let arguments = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            if !arguments.is_object() {
                return Err(jsonrpc_error(
                    id.unwrap_or(Value::Null),
                    -32602,
                    "Invalid params: tools/call 'arguments' must be a JSON object",
                ));
            }
            McpRequestKind::ToolsCall { name, arguments }
        }
        other => McpRequestKind::Unknown(other.to_string()),
    };

    Ok(ParsedMcpMessage { id, kind })
}

pub fn jsonrpc_result(id: Value, result: Value) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result
    })
}

pub fn jsonrpc_error(id: Value, code: i32, message: impl Into<String>) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {
            "code": code,
            "message": message.into()
        }
    })
}

pub fn build_initialize_response(id: Value, server_name: &str, version: &str) -> Value {
    jsonrpc_result(
        id,
        json!({
            "protocolVersion": MCP_PROTOCOL_VERSION,
            "serverInfo": {
                "name": server_name,
                "version": version
            },
            "capabilities": {
                "tools": {
                    "listChanged": false
                }
            }
        }),
    )
}

pub fn build_tools_list_response(id: Value, tools: &[McpToolDescriptor]) -> Value {
    let listed: Vec<Value> = tools
        .iter()
        .map(|tool| {
            json!({
                "name": tool.name,
                "description": tool.description,
                "inputSchema": tool.input_schema
            })
        })
        .collect();
    jsonrpc_result(id, json!({ "tools": listed }))
}

pub fn build_tool_call_success(id: Value, payload: &Value) -> Value {
    let text = serde_json::to_string_pretty(payload).unwrap_or_else(|_| payload.to_string());
    jsonrpc_result(
        id,
        json!({
            "content": [
                {
                    "type": "text",
                    "text": text
                }
            ],
            "structuredContent": payload,
            "isError": false
        }),
    )
}

pub fn build_tool_call_error(id: Value, message: &str) -> Value {
    jsonrpc_result(
        id,
        json!({
            "content": [
                {
                    "type": "text",
                    "text": message
                }
            ],
            "isError": true
        }),
    )
}

pub fn build_tool_call_error_with_structured(
    id: Value,
    message: &str,
    structured: &Value,
) -> Value {
    jsonrpc_result(
        id,
        json!({
            "content": [
                {
                    "type": "text",
                    "text": message
                }
            ],
            "structuredContent": structured,
            "isError": true
        }),
    )
}
