//! Idempotent automated edit transaction MCP tools (Issue #481):
//! `execute_idempotent_transaction`, `list_edit_transactions`, and `undo_edit_transaction`.

use serde_json::{json, Map, Value};
use shitateya_core::features::agent_bridge::domain::AgentBridgeError;
use shitateya_core::features::timeline::domain::idempotent_tx::{
    EditTransactionStep, ExecuteIdempotentTransactionRequest,
};
use std::collections::BTreeMap;

use super::args::{opt_bool, opt_str, required_str};
use super::ShitateyaMcpExecutor;

pub(super) fn try_execute(
    executor: &ShitateyaMcpExecutor<'_>,
    tool_name: &str,
    project_path: &str,
    args: &Map<String, Value>,
) -> Option<Result<Value, AgentBridgeError>> {
    Some(match tool_name {
        "execute_idempotent_transaction" => {
            executor.tool_execute_idempotent_transaction(project_path, args)
        }
        "list_edit_transactions" => executor.tool_list_edit_transactions(project_path),
        "undo_edit_transaction" => executor.tool_undo_edit_transaction(project_path, args),
        _ => return None,
    })
}

impl ShitateyaMcpExecutor<'_> {
    fn tool_execute_idempotent_transaction(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let steps_val = args
            .get("steps")
            .cloned()
            .ok_or_else(|| AgentBridgeError::InvalidRequest("Missing 'steps'".to_string()))?;
        let steps: Vec<EditTransactionStep> = serde_json::from_value(steps_val)
            .map_err(|err| AgentBridgeError::InvalidRequest(format!("Invalid steps: {err}")))?;
        let expected_target_hashes: BTreeMap<String, String> = args
            .get("expected_target_hashes")
            .cloned()
            .map(serde_json::from_value)
            .transpose()
            .map_err(|err| {
                AgentBridgeError::InvalidRequest(format!("Invalid expected_target_hashes: {err}"))
            })?
            .unwrap_or_default();
        let req = ExecuteIdempotentTransactionRequest {
            idempotency_key: opt_str(args, "idempotency_key")?.map(str::to_string),
            expected_project_id: opt_str(args, "expected_project_id")?.map(str::to_string),
            label: opt_str(args, "label")?.unwrap_or("自動編集").to_string(),
            source_label: opt_str(args, "source_label")?
                .unwrap_or("CLI / MCP")
                .to_string(),
            steps,
            expected_target_hashes,
        };
        let outcome = self
            .app
            .execute_idempotent_transaction(&project_id, req)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        if !outcome.deduplicated {
            self.persist_session(project_path, &project_id)?;
        }
        serde_json::to_value(outcome)
            .map_err(|err| AgentBridgeError::SyncFailure(format!("Serialize tx outcome: {err}")))
    }

    fn tool_list_edit_transactions(&self, project_path: &str) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let records = self
            .app
            .list_edit_transactions(&project_id)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        Ok(json!({ "transactions": records }))
    }

    fn tool_undo_edit_transaction(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let tx_id = required_str(args, "tx_id")?.to_string();
        let force = opt_bool(args, "force")?.unwrap_or(false);
        let record = self
            .app
            .undo_edit_transaction(&project_id, &tx_id, force)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        self.persist_session(project_path, &project_id)?;
        Ok(json!({ "record": record }))
    }
}
