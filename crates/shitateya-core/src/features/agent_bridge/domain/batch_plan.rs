use std::cmp::Ordering;

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Number, Value};

use super::catalog_discovery::is_discovery_meta_tool;
use super::error_hints::{
    format_missing_id_hint, format_out_of_range_hint, format_unknown_parameter_hint,
    suggest_candidates,
};
use super::{accepted_tool_keys, validate_tool_unknown_keys, AgentBridgeError, McpToolDescriptor};

/// Upper bound on steps allowed in a single `batch_edit` MCP call.
pub const MAX_BATCH_STEPS: usize = 64;

const MAX_COMPACT_SUMMARY_CHARS: usize = 160;
const MAX_ERROR_PREVIEW_CHARS: usize = 80;

fn is_disallowed_control_or_format(ch: char) -> bool {
    ch.is_control() || matches!(ch, '\u{2028}' | '\u{2029}' | '\u{feff}')
}

fn is_disallowed_multiline_char(ch: char) -> bool {
    !matches!(ch, '\n' | '\r' | '\t') && is_disallowed_control_or_format(ch)
}

fn is_blank_or_format(raw: &str) -> bool {
    raw.chars().all(|ch| ch.is_whitespace() || ch == '\u{feff}')
}

fn is_ascii_space_only(raw: &str) -> bool {
    raw.bytes().all(|b| b == b' ')
}

fn has_non_ascii_outer_whitespace(raw: &str) -> bool {
    let inner = raw.trim_matches(' ');
    inner.chars().next().is_some_and(char::is_whitespace)
        || inner.chars().next_back().is_some_and(char::is_whitespace)
}

fn sanitize_error_preview(raw: &str) -> String {
    let mut out = String::new();
    let mut used_chars = 0usize;
    let mut truncated = false;

    for ch in raw.chars() {
        let chunk = if is_disallowed_control_or_format(ch) {
            format!("\\u{{{:x}}}", ch as u32)
        } else {
            ch.to_string()
        };
        let chunk_chars = chunk.chars().count();
        if used_chars + chunk_chars > MAX_ERROR_PREVIEW_CHARS {
            truncated = true;
            break;
        }
        out.push_str(&chunk);
        used_chars += chunk_chars;
    }

    if truncated {
        out.push('…');
    }
    out
}

fn sanitize_json_value_preview(value: &Value) -> String {
    match value {
        Value::String(s) => format!("\"{}\"", sanitize_error_preview(s)),
        other => sanitize_error_preview(&other.to_string()),
    }
}

fn sanitize_compact_text(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if matches!(ch, '\n' | '\r' | '\t') {
            out.push(' ');
        } else if !is_disallowed_control_or_format(ch) {
            out.push(ch);
        }
    }
    out.trim().to_string()
}

fn is_multiline_allowed_field(field: &str) -> bool {
    matches!(
        field,
        "content"
            | "cube_text"
            | "description"
            | "new_description"
            | "note"
            | "prompt"
            | "quality_notes"
            | "raw_json"
            | "reason"
            | "script"
            | "srt"
            | "style_summary"
            | "text"
            | "xdts_text"
    )
}

fn format_safe_unknown_parameter_hint(
    context: &str,
    unknown_key: &str,
    accepted_keys: &[&str],
) -> String {
    if unknown_key.chars().any(is_disallowed_control_or_format)
        || unknown_key.chars().count() > MAX_ERROR_PREVIEW_CHARS
    {
        let mut sorted: Vec<&str> = accepted_keys.to_vec();
        sorted.sort_unstable();
        sorted.dedup();
        return format!(
            "Unknown parameter '{}' for {context} (accepted parameters: [{}])",
            sanitize_error_preview(unknown_key),
            sorted.join(", ")
        );
    }
    format_unknown_parameter_hint(context, unknown_key, accepted_keys)
}

fn normalize_json_negative_zero(value: &mut Value) {
    match value {
        Value::Number(num) => {
            if num.is_f64() {
                if let Some(f) = num.as_f64() {
                    if f == 0.0 && f.is_sign_negative() {
                        if let Some(pos_zero) = Number::from_f64(0.0) {
                            *num = pos_zero;
                        }
                    }
                }
            }
        }
        Value::Array(items) => {
            for item in items {
                normalize_json_negative_zero(item);
            }
        }
        Value::Object(map) => {
            for v in map.values_mut() {
                normalize_json_negative_zero(v);
            }
        }
        Value::Null | Value::Bool(_) | Value::String(_) => {}
    }
}

fn number_to_i128(n: &Number) -> Option<i128> {
    if let Some(u) = n.as_u64() {
        Some(i128::from(u))
    } else {
        n.as_i64().map(i128::from)
    }
}

fn cmp_i128_f64(i: i128, f: f64) -> Option<Ordering> {
    if !f.is_finite() {
        return None;
    }
    // 2^127 is exactly representable in f64; i128 covers [-2^127, 2^127 - 1].
    const TWO_POW_127: f64 = 170141183460469231731687303715884105728.0;
    if f >= TWO_POW_127 {
        return Some(Ordering::Less);
    }
    if f < -TWO_POW_127 {
        return Some(Ordering::Greater);
    }
    let trunc = f.trunc();
    let ti = trunc as i128;
    match i.cmp(&ti) {
        Ordering::Equal => {
            let frac = f.fract();
            if frac > 0.0 {
                Some(Ordering::Less)
            } else if frac < 0.0 {
                Some(Ordering::Greater)
            } else {
                Some(Ordering::Equal)
            }
        }
        ord => Some(ord),
    }
}

fn cmp_json_numbers(a: &Number, b: &Number) -> Option<Ordering> {
    match (number_to_i128(a), number_to_i128(b)) {
        (Some(ia), Some(ib)) => Some(ia.cmp(&ib)),
        (Some(ia), None) => cmp_i128_f64(ia, b.as_f64()?),
        (None, Some(ib)) => cmp_i128_f64(ib, a.as_f64()?).map(Ordering::reverse),
        (None, None) => {
            let fa = a.as_f64()?;
            let fb = b.as_f64()?;
            if fa.is_finite() && fb.is_finite() {
                fa.partial_cmp(&fb)
            } else {
                None
            }
        }
    }
}

fn format_exact_bound(n: &Number) -> String {
    if let Some(i) = number_to_i128(n) {
        return i.to_string();
    }
    n.to_string()
}

fn has_exact_integer_precision_loss(n: &Number) -> bool {
    const MAX_EXACT_F64_INT: i128 = 1_i128 << 53;
    number_to_i128(n).is_some_and(|i| i.unsigned_abs() > MAX_EXACT_F64_INT as u128)
}

fn format_exact_range_error(
    field: &str,
    actual: &Number,
    min_bound: Option<&Number>,
    max_bound: Option<&Number>,
) -> String {
    match (min_bound, max_bound) {
        (Some(min), Some(max)) => format!(
            "パラメータ '{field}' の値 {} は許容範囲外です。許容範囲: [{}, {}]",
            format_exact_bound(actual),
            format_exact_bound(min),
            format_exact_bound(max)
        ),
        (Some(min), None) => format!(
            "parameter '{field}' must be >= {}, got {}",
            format_exact_bound(min),
            format_exact_bound(actual)
        ),
        (None, Some(max)) => format!(
            "parameter '{field}' must be <= {}, got {}",
            format_exact_bound(max),
            format_exact_bound(actual)
        ),
        (None, None) => unreachable!("checked above"),
    }
}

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
        if raw.chars().any(is_disallowed_control_or_format) || has_non_ascii_outer_whitespace(raw) {
            return None;
        }
        match raw.trim_matches(' ').to_ascii_lowercase().as_str() {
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
            parts.push(format!("out={}", sanitize_compact_text(out)));
        } else if parts.is_empty() {
            if let Some(id) = obj
                .get("project_id")
                .or_else(|| obj.get("id"))
                .and_then(Value::as_str)
            {
                parts.push(format!("id={}", sanitize_compact_text(id)));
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
        label: label.map(sanitize_compact_text).filter(|s| !s.is_empty()),
        tool: sanitize_compact_text(tool),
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
                format_safe_unknown_parameter_hint("tool 'batch_edit'", key, ALLOWED_TOP_KEYS),
            ));
        }
    }

    let response_mode = match obj.get("response_mode") {
        None | Some(Value::Null) => BatchResponseMode::Full,
        Some(Value::String(raw)) => BatchResponseMode::parse_key(raw).ok_or_else(|| {
            if raw.chars().any(is_disallowed_control_or_format)
                || raw.chars().count() > MAX_ERROR_PREVIEW_CHARS
            {
                AgentBridgeError::InvalidRequest(format!(
                    "response_mode '{}' が見つかりません。現在選べる一覧: [full, compact]",
                    sanitize_error_preview(raw)
                ))
            } else {
                AgentBridgeError::InvalidRequest(format_missing_id_hint(
                    "response_mode",
                    raw,
                    &["full", "compact"],
                    2,
                ))
            }
        })?,
        Some(other) => {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "parameter 'response_mode' must be a string ('full' or 'compact'), got {} {}",
                json_type_label(other),
                sanitize_json_value_preview(other)
            )));
        }
    };

    if let Some(project_path_val) = obj.get("project_path") {
        match project_path_val {
            Value::Null => {}
            Value::String(raw) => {
                if raw.chars().any(is_disallowed_control_or_format) {
                    return Err(AgentBridgeError::InvalidRequest(format!(
                        "parameter 'project_path' contains disallowed control or format characters: '{}'",
                        sanitize_error_preview(raw)
                    )));
                }
                if has_non_ascii_outer_whitespace(raw) || is_blank_or_format(raw) {
                    return Err(AgentBridgeError::InvalidRequest(format!(
                        "parameter 'project_path' must not be empty or contain non-ASCII outer whitespace: '{}'",
                        sanitize_error_preview(raw)
                    )));
                }
            }
            other => {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "parameter 'project_path' must be a string, got {} {}",
                    json_type_label(other),
                    sanitize_json_value_preview(other)
                )));
            }
        }
    }
    for flag in ["dry_run", "stop_on_error"] {
        if let Some(val) = obj.get(flag) {
            if !val.is_null() && !val.is_boolean() {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "parameter '{flag}' must be a boolean (true or false), got {} {}",
                    json_type_label(val),
                    sanitize_json_value_preview(val)
                )));
            }
        }
    }

    if let Some(steps_val) = obj.get("steps") {
        let Some(arr) = steps_val.as_array() else {
            return Err(AgentBridgeError::InvalidRequest(format!(
                "parameter 'steps' must be an array, got {} {}",
                json_type_label(steps_val),
                sanitize_json_value_preview(steps_val)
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
                    "parameter 'steps[{idx}]' must be a JSON object, got {} {}",
                    json_type_label(step),
                    sanitize_json_value_preview(step)
                )));
            };
            let mut step_keys: Vec<&str> = step_obj.keys().map(String::as_str).collect();
            step_keys.sort_unstable();
            for key in step_keys {
                if !ALLOWED_STEP_KEYS.contains(&key) {
                    return Err(AgentBridgeError::InvalidRequest(
                        format_safe_unknown_parameter_hint(
                            &format!("batch_edit step {idx}"),
                            key,
                            ALLOWED_STEP_KEYS,
                        ),
                    ));
                }
            }
            if let Some(label_val) = step_obj.get("label") {
                match label_val {
                    Value::Null => {}
                    Value::String(raw) => {
                        if raw.chars().any(is_disallowed_control_or_format) {
                            return Err(AgentBridgeError::InvalidRequest(format!(
                                "parameter 'steps[{idx}].label' contains disallowed control or format characters: '{}'",
                                sanitize_error_preview(raw)
                            )));
                        }
                    }
                    other => {
                        return Err(AgentBridgeError::InvalidRequest(format!(
                            "parameter 'steps[{idx}].label' must be a string, got {} {}",
                            json_type_label(other),
                            sanitize_json_value_preview(other)
                        )));
                    }
                }
            }
            if let Some(tool_val) = step_obj.get("tool") {
                match tool_val {
                    Value::String(raw) => {
                        if raw.chars().any(is_disallowed_control_or_format) {
                            return Err(AgentBridgeError::InvalidRequest(format!(
                                "parameter 'steps[{idx}].tool' contains disallowed control or format characters: '{}'",
                                sanitize_error_preview(raw)
                            )));
                        }
                        if has_non_ascii_outer_whitespace(raw) || is_blank_or_format(raw) {
                            return Err(AgentBridgeError::InvalidRequest(format!(
                                "parameter 'steps[{idx}].tool' must not be empty or contain non-ASCII outer whitespace: '{}'",
                                sanitize_error_preview(raw)
                            )));
                        }
                    }
                    other => {
                        return Err(AgentBridgeError::InvalidRequest(format!(
                            "parameter 'steps[{idx}].tool' must be a string, got {} {}",
                            json_type_label(other),
                            sanitize_json_value_preview(other)
                        )));
                    }
                }
            }
            if let Some(args_val) = step_obj.get("arguments") {
                if !args_val.is_null() && !args_val.is_object() {
                    return Err(AgentBridgeError::InvalidRequest(format!(
                        "parameter 'steps[{idx}].arguments' must be a JSON object, got {} {}",
                        json_type_label(args_val),
                        sanitize_json_value_preview(args_val)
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
            if raw.chars().any(is_disallowed_control_or_format) {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "Batch plan 'project_path' contains disallowed control or format characters: '{}'",
                    sanitize_error_preview(raw)
                )));
            }
            if has_non_ascii_outer_whitespace(raw) {
                return Err(AgentBridgeError::InvalidRequest(format!(
                    "Batch plan 'project_path' must not contain non-ASCII outer whitespace: '{}'",
                    sanitize_error_preview(raw)
                )));
            }
            let trimmed = raw.trim_matches(' ');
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
    if step.tool.chars().any(is_disallowed_control_or_format) {
        return Err(vec![format!(
            "Step {index}: 'tool' contains disallowed control or format characters: '{}'",
            sanitize_error_preview(&step.tool)
        )]);
    }
    if has_non_ascii_outer_whitespace(&step.tool) {
        return Err(vec![format!(
            "Step {index}: 'tool' must not contain non-ASCII outer whitespace: '{}'",
            sanitize_error_preview(&step.tool)
        )]);
    }
    if let Some(raw_label) = &step.label {
        if raw_label.chars().any(is_disallowed_control_or_format) {
            return Err(vec![format!(
                "Step {index}: 'label' contains disallowed control or format characters: '{}'",
                sanitize_error_preview(raw_label)
            )]);
        }
    }

    let tool_name = step.tool.trim_matches(' ');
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
        let preview = sanitize_error_preview(tool_name);
        let hint = if tool_name.chars().count() > MAX_ERROR_PREVIEW_CHARS {
            String::new()
        } else {
            let names: Vec<&str> = available_tools.iter().map(|t| t.name.as_str()).collect();
            let suggestions = suggest_candidates(tool_name, &names, 3);
            if suggestions.is_empty() {
                String::new()
            } else {
                format!(" (did you mean: {})", suggestions.join(", "))
            }
        };
        return Err(vec![format!(
            "Step {index}: unknown MCP tool '{preview}'{hint}"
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
            // Preserve #901 contract: empty or ASCII-space-only step project_path inherits shared path,
            // while disallowed control/format chars or non-ASCII whitespace must fail validation.
            Some(Value::String(value)) => value.is_empty() || is_ascii_space_only(value),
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

    let accepted = accepted_tool_keys(descriptor);
    let mut incoming_keys: Vec<&str> = resolved_args.keys().map(String::as_str).collect();
    incoming_keys.sort_unstable();
    let unknown_key = incoming_keys
        .into_iter()
        .find(|key| !accepted.iter().any(|allowed| allowed == key));
    if let Some(bad_key) = unknown_key {
        if bad_key.chars().any(is_disallowed_control_or_format)
            || bad_key.chars().count() > MAX_ERROR_PREVIEW_CHARS
        {
            let schema_keys: Vec<&str> = properties
                .map(|props| props.keys().map(String::as_str).collect())
                .unwrap_or_default();
            step_issues.push(format!(
                "Step {index} ({tool_name}): {}",
                format_safe_unknown_parameter_hint(
                    &format!("tool '{tool_name}'"),
                    bad_key,
                    &schema_keys,
                )
            ));
        } else if let Err(AgentBridgeError::InvalidRequest(msg)) =
            validate_tool_unknown_keys(descriptor, &resolved_args)
        {
            step_issues.push(format!("Step {index} ({tool_name}): {msg}"));
        }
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

    let mut normalized_args = Value::Object(resolved_args);
    normalize_json_negative_zero(&mut normalized_args);

    Ok(ValidatedBatchStep {
        index,
        label: step
            .label
            .as_deref()
            .map(|s| s.trim_matches(' '))
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        tool: tool_name.to_string(),
        arguments: normalized_args,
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

fn validate_string_value(field: &str, s: &str) -> Option<String> {
    let disallowed = if is_multiline_allowed_field(field) {
        is_disallowed_multiline_char
    } else {
        is_disallowed_control_or_format
    };
    if s.chars().any(disallowed) {
        return Some(format!(
            "parameter '{field}' contains disallowed control or format characters: '{}'",
            sanitize_error_preview(s)
        ));
    }
    if is_blank_or_format(s) || (field == "project_path" && has_non_ascii_outer_whitespace(s)) {
        return Some(format!(
            "parameter '{field}' must be a non-empty string, got \"{}\"",
            sanitize_error_preview(s)
        ));
    }
    None
}

fn validate_value_against_property(
    field: &str,
    value: &Value,
    prop_schema: &Value,
) -> Option<String> {
    if let Some(expected_type) = prop_schema.get("type").and_then(Value::as_str) {
        let valid_type = match expected_type {
            "string" => {
                if let Some(s) = value.as_str() {
                    if let Some(err) = validate_string_value(field, s) {
                        return Some(err);
                    }
                    true
                } else {
                    field == "easing" && value.is_object()
                }
            }
            "integer" => value.as_u64().is_some(),
            "number" => value.as_f64().is_some_and(f64::is_finite),
            "boolean" => value.is_boolean(),
            "array" => value.is_array(),
            "object" => {
                if field == "curve" {
                    if let Some(s) = value.as_str() {
                        if let Some(err) = validate_string_value(field, s) {
                            return Some(err);
                        }
                        true
                    } else {
                        value.is_object()
                    }
                } else {
                    value.is_object()
                }
            }
            _ => true,
        };
        if !valid_type {
            return Some(format!(
                "parameter '{field}' must be a valid {expected_type}, got {} {}",
                json_type_label(value),
                sanitize_json_value_preview(value)
            ));
        }
    }

    if let Some(actual_num) = value.as_number() {
        for bound_key in ["minimum", "maximum"] {
            if let Some(bound_val) = prop_schema.get(bound_key) {
                if bound_val.as_number().is_none() {
                    return Some(format!(
                        "parameter '{field}' has invalid schema {bound_key} bound: {}",
                        sanitize_json_value_preview(bound_val)
                    ));
                }
            }
        }
        let min_num = prop_schema.get("minimum").and_then(Value::as_number);
        let max_num = prop_schema.get("maximum").and_then(Value::as_number);
        if let (Some(min), Some(max)) = (min_num, max_num) {
            match cmp_json_numbers(min, max) {
                Some(Ordering::Greater) | None => {
                    return Some(format!(
                        "parameter '{field}' has invalid schema range [{}, {}]",
                        format_exact_bound(min),
                        format_exact_bound(max)
                    ));
                }
                Some(Ordering::Less | Ordering::Equal) => {}
            }
        }
        let below_min = min_num.is_some_and(|min| {
            matches!(
                cmp_json_numbers(actual_num, min),
                Some(Ordering::Less) | None
            )
        });
        let above_max = max_num.is_some_and(|max| {
            matches!(
                cmp_json_numbers(actual_num, max),
                Some(Ordering::Greater) | None
            )
        });
        if below_min || above_max {
            let needs_exact_int = has_exact_integer_precision_loss(actual_num)
                || min_num.is_some_and(has_exact_integer_precision_loss)
                || max_num.is_some_and(has_exact_integer_precision_loss);
            let msg = if needs_exact_int {
                format_exact_range_error(field, actual_num, min_num, max_num)
            } else if let (Some(min), Some(max)) = (
                min_num.and_then(Number::as_f64),
                max_num.and_then(Number::as_f64),
            ) {
                let actual = actual_num.as_f64().unwrap_or(f64::NAN);
                format_out_of_range_hint(field, actual, min, max, None)
            } else {
                format_exact_range_error(field, actual_num, min_num, max_num)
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
                if expected_item_type == "string" {
                    if let Some(s) = item.as_str() {
                        if let Some(err) = validate_string_value(&format!("{field}[{idx}]"), s) {
                            return Some(err);
                        }
                        continue;
                    }
                    return Some(format!(
                        "parameter '{field}[{idx}]' must be a string, got {} {}",
                        json_type_label(item),
                        sanitize_json_value_preview(item)
                    ));
                }
                let (valid, expected_label) = match expected_item_type {
                    "number" => (item.as_f64().is_some_and(f64::is_finite), "a finite number"),
                    "integer" => (item.as_u64().is_some(), "a non-negative integer"),
                    "boolean" => (item.is_boolean(), "a boolean"),
                    "object" => (item.is_object(), "an object"),
                    "array" => (item.is_array(), "an array"),
                    _ => (true, expected_item_type),
                };
                if !valid {
                    return Some(format!(
                        "parameter '{field}[{idx}]' must be {expected_label}, got {} {}",
                        json_type_label(item),
                        sanitize_json_value_preview(item)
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
                    "parameter '{field}' has invalid value {}; expected one of [{}]",
                    sanitize_json_value_preview(value),
                    choices.join(", ")
                ));
            }
        }
    }

    None
}
