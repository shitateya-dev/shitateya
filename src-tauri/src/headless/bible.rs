//! World Bible sync, effective context resolution, proposal review queue,
//! conflict detection, and external-send preview MCP tools (Issue #510):
//! `get_bible_context`, `propose_bible_change`, `list_bible_proposals`,
//! `decide_bible_proposal`, and `preview_bible_external_send`.

use serde_json::{json, Map, Value};
use shitateya_core::features::agent_bridge::domain::AgentBridgeError;
use shitateya_core::features::project::domain::bible_sync::{
    BibleCastingScopeLevel, BibleContextQuery, BibleProposalDecision, BibleProposalOperation,
    BibleProposalPayload, BibleProposalStatus, DecideBibleProposalRequest,
    ExternalSendPreviewRequest, ProposeBibleChangeRequest,
};

use super::args::{opt_bool, opt_str, req_string_vec, required_str};
use super::ShitateyaMcpExecutor;

pub(super) fn try_execute(
    executor: &ShitateyaMcpExecutor<'_>,
    tool_name: &str,
    project_path: &str,
    args: &Map<String, Value>,
) -> Option<Result<Value, AgentBridgeError>> {
    Some(match tool_name {
        "get_bible_context" => executor.tool_get_bible_context(project_path, args),
        "propose_bible_change" => executor.tool_propose_bible_change(project_path, args),
        "list_bible_proposals" => executor.tool_list_bible_proposals(project_path, args),
        "decide_bible_proposal" => executor.tool_decide_bible_proposal(project_path, args),
        "preview_bible_external_send" => {
            executor.tool_preview_bible_external_send(project_path, args)
        }
        _ => return None,
    })
}

impl ShitateyaMcpExecutor<'_> {
    fn tool_get_bible_context(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let query = BibleContextQuery {
            episode_id: opt_str(args, "episode_id")?.map(str::to_string),
            scene_id: opt_str(args, "scene_id")?.map(str::to_string),
            cut_id: opt_str(args, "cut_id")?.map(str::to_string),
            include_internal: opt_bool(args, "include_internal")?.unwrap_or(false),
        };
        let context = self
            .app
            .get_bible_context(&project_id, &query)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        serde_json::to_value(context)
            .map_err(|err| AgentBridgeError::SyncFailure(format!("Serialize bible context: {err}")))
    }

    fn tool_propose_bible_change(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let op_raw = required_str(args, "operation")?;
        let operation: BibleProposalOperation =
            serde_json::from_value(Value::String(op_raw.to_string())).map_err(|err| {
                AgentBridgeError::InvalidRequest(format!("Invalid operation '{op_raw}': {err}"))
            })?;
        let target_scope_kind = match opt_str(args, "target_scope_kind")? {
            Some(raw) => Some(
                serde_json::from_value::<BibleCastingScopeLevel>(Value::String(raw.to_string()))
                    .map_err(|err| {
                        AgentBridgeError::InvalidRequest(format!(
                            "Invalid target_scope_kind '{raw}': {err}"
                        ))
                    })?,
            ),
            None => None,
        };
        let payload_val = args
            .get("payload")
            .cloned()
            .ok_or_else(|| AgentBridgeError::InvalidRequest("Missing 'payload'".to_string()))?;
        let payload: BibleProposalPayload = serde_json::from_value(payload_val)
            .map_err(|err| AgentBridgeError::InvalidRequest(format!("Invalid payload: {err}")))?;
        let request = ProposeBibleChangeRequest {
            operation,
            target_entry_id: opt_str(args, "target_entry_id")?.map(str::to_string),
            target_scope_kind,
            target_scope_id: opt_str(args, "target_scope_id")?.map(str::to_string),
            base_revision_hash: opt_str(args, "base_revision_hash")?.map(str::to_string),
            idempotency_key: opt_str(args, "idempotency_key")?.map(str::to_string),
            payload,
            reason: opt_str(args, "reason")?.unwrap_or_default().to_string(),
            source_label: opt_str(args, "source_label")?
                .unwrap_or("CLI / MCP")
                .to_string(),
            now_iso: String::new(),
        };
        let (_snap, outcome) = self
            .app
            .propose_bible_change(&project_id, request)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        if !outcome.deduplicated {
            self.persist_session(project_path, &project_id)?;
        }
        serde_json::to_value(outcome).map_err(|err| {
            AgentBridgeError::SyncFailure(format!("Serialize proposal outcome: {err}"))
        })
    }

    fn tool_list_bible_proposals(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let status_filter = match opt_str(args, "status")? {
            Some(raw) => Some(
                serde_json::from_value::<BibleProposalStatus>(Value::String(raw.to_string()))
                    .map_err(|err| {
                        AgentBridgeError::InvalidRequest(format!("Invalid status '{raw}': {err}"))
                    })?,
            ),
            None => None,
        };
        let proposals = self
            .app
            .list_bible_proposals(&project_id, status_filter)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        Ok(json!({ "proposals": proposals }))
    }

    fn tool_decide_bible_proposal(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let proposal_id = required_str(args, "proposal_id")?.to_string();
        let dec_raw = required_str(args, "decision")?;
        let decision: BibleProposalDecision =
            serde_json::from_value(Value::String(dec_raw.to_string())).map_err(|err| {
                AgentBridgeError::InvalidRequest(format!("Invalid decision '{dec_raw}': {err}"))
            })?;
        let request = DecideBibleProposalRequest {
            proposal_id,
            decision,
            note: opt_str(args, "note")?.unwrap_or_default().to_string(),
            allow_unpin: opt_bool(args, "allow_unpin")?.unwrap_or(false),
            now_iso: String::new(),
        };
        let (_snap, proposal) = self
            .app
            .decide_bible_proposal(&project_id, request)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        self.persist_session(project_path, &project_id)?;
        Ok(json!({ "proposal": proposal }))
    }

    fn tool_preview_bible_external_send(
        &self,
        project_path: &str,
        args: &Map<String, Value>,
    ) -> Result<Value, AgentBridgeError> {
        let project_id = self.ensure_loaded(project_path)?;
        let selected_entry_ids = req_string_vec(args, "selected_entry_ids")?;
        let request = ExternalSendPreviewRequest {
            selected_entry_ids,
            include_internal_notes: opt_bool(args, "include_internal_notes")?.unwrap_or(false),
            episode_id: opt_str(args, "episode_id")?.map(str::to_string),
            scene_id: opt_str(args, "scene_id")?.map(str::to_string),
            cut_id: opt_str(args, "cut_id")?.map(str::to_string),
        };
        let preview = self
            .app
            .preview_bible_external_send(&project_id, &request)
            .map_err(|err| self.map_core_error(&project_id, err))?;
        serde_json::to_value(preview).map_err(|err| {
            AgentBridgeError::SyncFailure(format!("Serialize external send preview: {err}"))
        })
    }
}
