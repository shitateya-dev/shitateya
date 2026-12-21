use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::{AgentBridgeError, McpToolDescriptor};

/// Upper bound on steps allowed in a single `batch_edit` MCP call.
pub const MAX_BATCH_STEPS: usize = 64;

fn default_stop_on_error() -> bool {
    true
}

/// A single editing step inside a `BatchOperationPlan`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BatchStepSpec {
    /// Optional human- or agent-readable label identifying this step in reports.
    #[serde(default)]
    pub label: Option<String>,
    /// Target MCP tool name (must exist in `default_mcp_tools()` and cannot be `batch_edit`).
    pub tool: String,
    /// JSON object arguments for the target tool.
    #[serde(default)]
    pub arguments: Value,
}

/// Multi-step editing plan submitted to the `batch_edit` MCP tool.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BatchOperationPlan {
    /// Optional default `.sht` project path inherited by steps that require `project_path`
    /// and omit it in their own `arguments`.
    #[serde(default)]
    pub project_path: Option<String>,
    /// Ordered sequence of MCP editing operations.
    #[serde(default)]
    pub steps: Vec<BatchStepSpec>,
    /// When true, validate every step and return the resolved plan without mutating anything.
    #[serde(default)]
    pub dry_run: bool,
    /// When true (default), stop executing further steps as soon as a step fails.
    #[serde(default = "default_stop_on_error")]
    pub stop_on_error: bool,
}

/// Fully validated and normalized step ready for dry-run inspection or execution.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ValidatedBatchStep {
    pub index: usize,
    pub label: Option<String>,
    pub tool: String,
    pub arguments: Value,
    pub required_fields: Vec<String>,
}

/// Normalized batch plan returned after all steps pass domain validation.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ValidatedBatchPlan {
    pub project_path: Option<String>,
    pub dry_run: bool,
    pub stop_on_error: bool,
    pub step_count: usize,
    pub steps: Vec<ValidatedBatchStep>,
}

/// Pure domain validator for `BatchOperationPlan`.
///
/// Validates step count bounds, rejects empty or recursive plans, verifies every
/// step's tool exists in `available_tools`, injects the shared `project_path`
/// when appropriate, and checks required arguments and declared JSON Schema
/// primitive/enum constraints before any tool executes.
pub fn validate_batch_plan(
    plan: &BatchOperationPlan,
    available_tools: &[McpToolDescriptor],
) -> Result<ValidatedBatchPlan, AgentBridgeError> {
    if plan.steps.is_empty() {
        return Err(AgentBridgeError::InvalidRequest(
            "Batch plan must contain at least one step".to_string(),
        ));
    }

    if plan.steps.len() > MAX_BATCH_STEPS {
        return Err(AgentBridgeError::InvalidRequest(format!(
            "Batch plan exceeds maximum allowed steps ({MAX_BATCH_STEPS}): got {}",
            plan.steps.len()
        )));
    }

    let shared_project_path = match &plan.project_path {
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Err(AgentBridgeError::InvalidRequest(
                    "Batch plan 'project_path' must not be empty when provided".to_string(),
                ));
            }
            Some(trimmed.to_string())
        }
        None => None,
    };

    let mut validated_steps = Vec::with_capacity(plan.steps.len());
    let mut issues = Vec::new();

    for (index, step) in plan.steps.iter().enumerate() {
        match validate_single_step(index, step, shared_project_path.as_deref(), available_tools) {
            Ok(valid) => validated_steps.push(valid),
            Err(step_issues) => issues.extend(step_issues),
        }
    }

    if !issues.is_empty() {
        return Err(AgentBridgeError::InvalidRequest(issues.join("; ")));
    }

    Ok(ValidatedBatchPlan {
        project_path: shared_project_path,
        dry_run: plan.dry_run,
        stop_on_error: plan.stop_on_error,
        step_count: validated_steps.len(),
        steps: validated_steps,
    })
}

fn validate_single_step(
    index: usize,
    step: &BatchStepSpec,
    shared_project_path: Option<&str>,
    available_tools: &[McpToolDescriptor],
) -> Result<ValidatedBatchStep, Vec<String>> {
    let tool_name = step.tool.trim();
    if tool_name.is_empty() {
        return Err(vec![format!("Step {index}: 'tool' must not be empty")]);
    }
    if tool_name == "batch_edit" {
        return Err(vec![format!(
            "Step {index}: nested 'batch_edit' is not allowed inside a batch plan"
        )]);
    }

    let Some(descriptor) = available_tools.iter().find(|t| t.name == tool_name) else {
        return Err(vec![format!(
            "Step {index}: unknown MCP tool '{tool_name}'"
        )]);
    };

    let mut resolved_args = match &step.arguments {
        Value::Null => Map::new(),
        Value::Object(map) => map.clone(),
        _ => {
            return Err(vec![format!(
                "Step {index} ({tool_name}): 'arguments' must be a JSON object"
            )]);
        }
    };

    let required_fields = extract_required_fields(&descriptor.input_schema);
    if required_fields.iter().any(|field| field == "project_path") {
        let missing_project_path = resolved_args
            .get("project_path")
            .and_then(Value::as_str)
            .is_none_or(|value| value.trim().is_empty());
        if missing_project_path {
            if let Some(default_path) = shared_project_path {
                resolved_args.insert(
                    "project_path".to_string(),
                    Value::String(default_path.to_string()),
                );
            }
        }
    }

    let properties = descriptor
        .input_schema
        .get("properties")
        .and_then(Value::as_object);
    let mut step_issues = Vec::new();

    for field in &required_fields {
        let Some(value) = resolved_args.get(field) else {
            step_issues.push(format!(
                "Step {index} ({tool_name}): missing required argument '{field}'"
            ));
            continue;
        };
        if value.is_null() {
            step_issues.push(format!(
                "Step {index} ({tool_name}): required argument '{field}' must not be null"
            ));
            continue;
        }
        if let Some(prop_schema) = properties.and_then(|props| props.get(field)) {
            if let Some(reason) = validate_value_against_property(field, value, prop_schema) {
                step_issues.push(format!("Step {index} ({tool_name}): {reason}"));
            }
        }
    }

    if let Some(props) = properties {
        for (field, value) in &resolved_args {
            if value.is_null() || required_fields.iter().any(|req| req == field) {
                continue;
            }
            if let Some(prop_schema) = props.get(field) {
                if let Some(reason) = validate_value_against_property(field, value, prop_schema) {
                    step_issues.push(format!("Step {index} ({tool_name}): {reason}"));
                }
            }
        }
    }

    if !step_issues.is_empty() {
        return Err(step_issues);
    }

    Ok(ValidatedBatchStep {
        index,
        label: step
            .label
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        tool: tool_name.to_string(),
        arguments: Value::Object(resolved_args),
        required_fields,
    })
}

fn extract_required_fields(schema: &Value) -> Vec<String> {
    schema
        .get("required")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn validate_value_against_property(
    field: &str,
    value: &Value,
    prop_schema: &Value,
) -> Option<String> {
    if let Some(expected_type) = prop_schema.get("type").and_then(Value::as_str) {
        let valid_type = match expected_type {
            "string" => value.as_str().is_some_and(|s| !s.trim().is_empty()),
            "integer" => value.as_i64().is_some() || value.as_u64().is_some(),
            "number" => value.is_number(),
            "boolean" => value.is_boolean(),
            "array" => value.is_array(),
            "object" => value.is_object(),
            _ => true,
        };
        if !valid_type {
            return Some(format!(
                "argument '{field}' must be a valid non-empty {expected_type}"
            ));
        }
    }

    if let Some(allowed) = prop_schema.get("enum").and_then(Value::as_array) {
        if !allowed.iter().any(|candidate| candidate == value) {
            let choices: Vec<String> = allowed
                .iter()
                .map(|c| c.as_str().map_or_else(|| c.to_string(), str::to_string))
                .collect();
            return Some(format!(
                "argument '{field}' has invalid value {value}; expected one of [{}]",
                choices.join(", ")
            ));
        }
    }

    None
}
