use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use super::catalog_discovery::is_discovery_meta_tool;
use super::error_hints::{
    format_missing_id_hint, format_out_of_range_hint, format_unknown_parameter_hint,
    suggest_candidates,
};
use super::{validate_tool_unknown_keys, AgentBridgeError, McpToolDescriptor};

/// Upper bound on steps allowed in a single `batch_edit` MCP call.
pub const MAX_BATCH_STEPS: usize = 64;

const MAX_COMPACT_SUMMARY_CHARS: usize = 160;

/// Response verbosity mode for `batch_edit` execution payloads.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BatchResponseMode {
    /// Return every step's full JSON tool response payload.
    #[default]
    Full,
    /// Return a compact one-line summary per step without duplicating full project payloads.
    Compact,
}

impl BatchResponseMode {
    pub fn parse_key(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "full" => Some(Self::Full),
            "compact" => Some(Self::Compact),
            _ => None,
        }
    }
}

/// Compact per-step summary entry emitted when `BatchResponseMode::Compact` is selected.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CompactStepSummary {
    pub index: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    pub tool: String,
    pub status: String,
    pub summary: String,
}

/// Result recorded for a single step inside `execute_atomic_batch`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AtomicStepResult<R> {
    pub index: usize,
    pub output: R,
}

/// Failure metadata returned when `execute_atomic_batch` rolls back to the initial snapshot.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AtomicBatchFailure<E> {
    pub failed_step_index: usize,
    pub rolled_back_steps: usize,
    pub error: E,
    pub rolled_back: bool,
}

/// Transactional execution outcome returned by `execute_atomic_batch`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AtomicBatchOutcome<R, E> {
    pub committed: bool,
    pub total_steps: usize,
    pub completed_steps: Vec<AtomicStepResult<R>>,
    pub failure: Option<AtomicBatchFailure<E>>,
}

/// Executes a sequence of state transitions transactionally against a cloned
/// working copy of `state`.
///
/// If every step succeeds, `*state` is atomically replaced with the updated copy.
/// If any step fails, `*state` remains completely unchanged at its pre-batch
/// snapshot and the returned outcome reports the failing step index, underlying
/// error, count of rolled-back steps, and `rolled_back == true`.
pub fn execute_atomic_batch<S, T, R, E, F>(
    state: &mut S,
    steps: &[T],
    mut apply_step: F,
) -> AtomicBatchOutcome<R, E>
where
    S: Clone,
    F: FnMut(&mut S, usize, &T) -> Result<R, E>,
{
    let mut working = state.clone();
    let mut completed = Vec::with_capacity(steps.len());

    for (index, step) in steps.iter().enumerate() {
        match apply_step(&mut working, index, step) {
            Ok(output) => completed.push(AtomicStepResult { index, output }),
            Err(error) => {
                return AtomicBatchOutcome {
                    committed: false,
                    total_steps: steps.len(),
                    completed_steps: Vec::new(),
                    failure: Some(AtomicBatchFailure {
                        failed_step_index: index,
                        rolled_back_steps: completed.len(),
                        error,
                        rolled_back: true,
                    }),
                };
            }
        }
    }

    *state = working;
    AtomicBatchOutcome {
        committed: true,
        total_steps: steps.len(),
        completed_steps: completed,
        failure: None,
    }
}

/// Summarizes an arbitrary tool response JSON payload into a lightweight
/// `CompactStepSummary` suitable for long multi-step AI agent sessions.
pub fn summarize_step_result(
    index: usize,
    label: Option<&str>,
    tool: &str,
    payload: &Value,
) -> CompactStepSummary {
    let mut parts: Vec<String> = Vec::new();

    if let Some(obj) = payload.as_object() {
        if let Some(rev) = obj
            .get("revision")
            .or_else(|| obj.get("document").and_then(|d| d.get("revision")))
            .and_then(Value::as_u64)
        {
            parts.push(format!("rev={rev}"));
        }

        if let Some(layers) = obj.get("layer_count").and_then(Value::as_u64).or_else(|| {
            obj.get("layers")
                .or_else(|| obj.get("document").and_then(|d| d.get("layers")))
                .or_else(|| obj.get("project").and_then(|p| p.get("layers")))
                .and_then(Value::as_array)
                .map(|arr| arr.len() as u64)
        }) {
            parts.push(format!("layers={layers}"));
        }

        if let Some(tracks) = obj.get("track_count").and_then(Value::as_u64).or_else(|| {
            obj.get("tracks")
                .or_else(|| obj.get("timeline").and_then(|t| t.get("tracks")))
                .and_then(Value::as_array)
                .map(|arr| arr.len() as u64)
        }) {
            parts.push(format!("tracks={tracks}"));
        }

        if let Some(dur) = obj
            .get("total_duration_ms")
            .or_else(|| obj.get("duration_ms"))
            .and_then(Value::as_u64)
        {
            parts.push(format!("duration_ms={dur}"));
        }

        if let Some(ok) = obj.get("ok").and_then(Value::as_bool) {
            parts.push(format!("ok={ok}"));
        }
        if let Some(errs) = obj.get("error_count").and_then(Value::as_u64) {
            parts.push(format!("errors={errs}"));
        }
        if let Some(warns) = obj.get("warning_count").and_then(Value::as_u64) {
            parts.push(format!("warnings={warns}"));
        }

        if let Some(out) = obj.get("output_path").and_then(Value::as_str) {
            parts.push(format!("out={out}"));
        } else if parts.is_empty() {
            if let Some(id) = obj
                .get("project_id")
                .or_else(|| obj.get("id"))
                .and_then(Value::as_str)
            {
                parts.push(format!("id={id}"));
            }
        }
    }

    let mut summary = if parts.is_empty() {
        "ok".to_string()
    } else {
        parts.join(" ")
    };

    if summary.chars().count() > MAX_COMPACT_SUMMARY_CHARS {
        let truncated: String = summary
            .chars()
            .take(MAX_COMPACT_SUMMARY_CHARS.saturating_sub(3))
            .collect();
        summary = format!("{truncated}...");
    }

    CompactStepSummary {
        index,
        label: label
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        tool: tool.to_string(),
        status: "ok".to_string(),
        summary,
    }
}

/// Formats a single batch step result according to `BatchResponseMode`.
pub fn format_batch_step_entry(
    mode: BatchResponseMode,
    index: usize,
    label: Option<&str>,
    tool: &str,
    payload: &Value,
) -> Value {
    match mode {
        BatchResponseMode::Full => json!({
            "index": index,
            "label": label,
            "tool": tool,
            "status": "ok",
            "result": payload,
        }),
        BatchResponseMode::Compact => {
            let summary = summarize_step_result(index, label, tool, payload);
            serde_json::to_value(summary).unwrap_or_else(|_| {
                json!({
                    "index": index,
                    "tool": tool,
                    "status": "ok",
                    "summary": "ok",
                })
            })
        }
    }
}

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

/// Strictly validates the top-level `batch_edit` JSON envelope (unknown keys,
/// `response_mode` type/enum, and unknown keys on each step object) before
/// deserializing or executing any batch step.
pub fn validate_batch_edit_envelope(
    arguments: &Value,
) -> Result<BatchResponseMode, AgentBridgeError> {
    let obj = arguments.as_object().ok_or_else(|| {
        AgentBridgeError::InvalidRequest("Tool arguments must be a JSON object".to_string())
    })?;

    const ALLOWED_TOP_KEYS: &[&str] = &[
        "dry_run",
        "project_path",
        "response_mode",
        "steps",
        "stop_on_error",
    ];
    let mut keys: Vec<&str> = obj.keys().map(String::as_str).collect();
    keys.sort_unstable();
    for key in keys {
        if !ALLOWED_TOP_KEYS.contains(&key) {
            return Err(AgentBridgeError::InvalidRequest(
                format_unknown_parameter_hint("tool 'batch_edit'", key, ALLOWED_TOP_KEYS),
            ));
        }
    }

    let response_mode = match obj.get("response_mode") {
        None | Some(Value::Null) => BatchResponseMode::Full,
        Some(Value::String(raw)) => BatchResponseMode::parse_key(raw).ok_or_else(|| {
            AgentBridgeError::InvalidRequest(format_missing_id_hint(
                "response_mode",
                raw,
                &["full", "compact"],
                2,
            ))
        })?,
        Some(other) => {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "parameter 'response_mode' must be a string ('full' or 'compact'), got {} {other}",
                json_type_label(other)
            )));
        }
    };

    if let Some(project_path_val) = obj.get("project_path") {
        if !project_path_val.is_null() && !project_path_val.is_string() {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "parameter 'project_path' must be a string, got {} {project_path_val}",
                json_type_label(project_path_val)
            )));
        }
    }
    for flag in ["dry_run", "stop_on_error"] {
        if let Some(val) = obj.get(flag) {
            if !val.is_null() && !val.is_boolean() {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "parameter '{flag}' must be a boolean (true or false), got {} {val}",
                    json_type_label(val)
                )));
            }
        }
    }

    if let Some(steps_val) = obj.get("steps") {
        let Some(arr) = steps_val.as_array() else {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "parameter 'steps' must be an array, got {} {steps_val}",
                json_type_label(steps_val)
            )));
        };
        if arr.len() > MAX_BATCH_STEPS {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "Batch plan exceeds maximum allowed steps ({MAX_BATCH_STEPS}): got {}",
                arr.len()
            )));
        }
        const ALLOWED_STEP_KEYS: &[&str] = &["arguments", "label", "tool"];
        for (idx, step) in arr.iter().enumerate() {
            let Some(step_obj) = step.as_object() else {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "parameter 'steps[{idx}]' must be a JSON object, got {} {step}",
                    json_type_label(step)
                )));
            };
            let mut step_keys: Vec<&str> = step_obj.keys().map(String::as_str).collect();
            step_keys.sort_unstable();
            for key in step_keys {
                if !ALLOWED_STEP_KEYS.contains(&key) {
                    return Err(AgentBridgeError::InvalidRequest(
                        format_unknown_parameter_hint(
                            &format!("batch_edit step {idx}"),
                            key,
                            ALLOWED_STEP_KEYS,
                        ),
                    ));
                }
            }
            if let Some(label_val) = step_obj.get("label") {
                if !label_val.is_null() && !label_val.is_string() {
                    return Err(AgentBridgeError::InvalidRequest(format!(
                        "parameter 'steps[{idx}].label' must be a string, got {} {label_val}",
                        json_type_label(label_val)
                    )));
                }
            }
            if let Some(tool_val) = step_obj.get("tool") {
                if !tool_val.is_string() {
                    return Err(AgentBridgeError::InvalidRequest(format!(
                        "parameter 'steps[{idx}].tool' must be a string, got {} {tool_val}",
                        json_type_label(tool_val)
                    )));
                }
            }
            if let Some(args_val) = step_obj.get("arguments") {
                if !args_val.is_null() && !args_val.is_object() {
                    return Err(AgentBridgeError::InvalidRequest(format!(
                        "parameter 'steps[{idx}].arguments' must be a JSON object, got {} {args_val}",
                        json_type_label(args_val)
                    )));
                }
            }
        }
    }

    Ok(response_mode)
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
    if is_discovery_meta_tool(tool_name) {
        return Err(vec![format!(
            "Step {index}: 再帰的または発見用メタツール '{tool_name}' は batch_edit 内で呼び出せません"
        )]);
    }

    let Some(descriptor) = available_tools.iter().find(|t| t.name == tool_name) else {
        let names: Vec<&str> = available_tools.iter().map(|t| t.name.as_str()).collect();
        let suggestions = suggest_candidates(tool_name, &names, 3);
        let hint = if suggestions.is_empty() {
            String::new()
        } else {
            format!(" (did you mean: {})", suggestions.join(", "))
        };
        return Err(vec![format!(
            "Step {index}: unknown MCP tool '{tool_name}'{hint}"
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
    let properties = descriptor
        .input_schema
        .get("properties")
        .and_then(Value::as_object);
    let accepts_project_path = required_fields.iter().any(|field| field == "project_path")
        || properties.is_some_and(|props| props.contains_key("project_path"));
    if accepts_project_path {
        let should_inherit_project_path = match resolved_args.get("project_path") {
            None | Some(Value::Null) => true,
            Some(Value::String(value)) => value.trim().is_empty(),
            Some(_) => false,
        };
        if should_inherit_project_path {
            if let Some(default_path) = shared_project_path {
                resolved_args.insert(
                    "project_path".to_string(),
                    Value::String(default_path.to_string()),
                );
            }
        }
    }

    let mut step_issues = Vec::new();

    if let Err(AgentBridgeError::InvalidRequest(msg)) =
        validate_tool_unknown_keys(descriptor, &resolved_args)
    {
        step_issues.push(format!("Step {index} ({tool_name}): {msg}"));
    }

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

fn json_type_label(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}

fn validate_value_against_property(
    field: &str,
    value: &Value,
    prop_schema: &Value,
) -> Option<String> {
    if let Some(expected_type) = prop_schema.get("type").and_then(Value::as_str) {
        let valid_type = match expected_type {
            "string" => {
                value.as_str().is_some_and(|s| !s.trim().is_empty())
                    || (field == "easing" && value.is_object())
            }
            "integer" => value.as_u64().is_some(),
            "number" => value.as_f64().is_some_and(f64::is_finite),
            "boolean" => value.is_boolean(),
            "array" => value.is_array(),
            "object" => value.is_object() || (field == "curve" && value.is_string()),
            _ => true,
        };
        if !valid_type {
            return Some(format!(
                "parameter '{field}' must be a valid {expected_type}, got {} {value}",
                json_type_label(value)
            ));
        }
    }

    if let Some(actual) = value.as_f64() {
        let min_bound = prop_schema.get("minimum").and_then(Value::as_f64);
        let max_bound = prop_schema.get("maximum").and_then(Value::as_f64);
        let below_min = min_bound.is_some_and(|min| actual < min);
        let above_max = max_bound.is_some_and(|max| actual > max);
        if below_min || above_max {
            let msg = match (min_bound, max_bound) {
                (Some(min), Some(max)) => format_out_of_range_hint(field, actual, min, max, None),
                (Some(min), None) => {
                    format!("parameter '{field}' must be >= {min}, got {actual}")
                }
                (None, Some(max)) => {
                    format!("parameter '{field}' must be <= {max}, got {actual}")
                }
                (None, None) => unreachable!("checked above"),
            };
            return Some(msg);
        }
    }

    if let Some(arr) = value.as_array() {
        if let Some(min_items) = prop_schema.get("minItems").and_then(Value::as_u64) {
            if (arr.len() as u64) < min_items {
                return Some(format!(
                    "parameter '{field}' must contain at least {min_items} item(s), got {}",
                    arr.len()
                ));
            }
        }
        if let Some(max_items) = prop_schema.get("maxItems").and_then(Value::as_u64) {
            if (arr.len() as u64) > max_items {
                return Some(format!(
                    "parameter '{field}' must contain at most {max_items} item(s), got {}",
                    arr.len()
                ));
            }
        }

        let item_type = prop_schema
            .get("items")
            .and_then(|items| items.get("type"))
            .and_then(Value::as_str);
        if let Some(expected_item_type) = item_type {
            for (idx, item) in arr.iter().enumerate() {
                let (valid, expected_label) = match expected_item_type {
                    "string" => (item.is_string(), "a string"),
                    "number" => (item.as_f64().is_some_and(f64::is_finite), "a finite number"),
                    "integer" => (item.as_u64().is_some(), "a non-negative integer"),
                    "boolean" => (item.is_boolean(), "a boolean"),
                    "object" => (item.is_object(), "an object"),
                    "array" => (item.is_array(), "an array"),
                    _ => (true, expected_item_type),
                };
                if !valid {
                    return Some(format!(
                        "parameter '{field}[{idx}]' must be {expected_label}, got {} {item}",
                        json_type_label(item)
                    ));
                }
            }
        }
    }

    if !(field == "easing" && value.is_object()) {
        if let Some(allowed) = prop_schema.get("enum").and_then(Value::as_array) {
            if !allowed.iter().any(|candidate| candidate == value) {
                let choices: Vec<String> = allowed
                    .iter()
                    .map(|c| c.as_str().map_or_else(|| c.to_string(), str::to_string))
                    .collect();
                return Some(format!(
                    "parameter '{field}' has invalid value {value}; expected one of [{}]",
                    choices.join(", ")
                ));
            }
        }
    }

    None
}
