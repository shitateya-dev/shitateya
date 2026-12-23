//! Pure domain model for Kitsu/Gazu-grade World Bible sync, effective context resolution,
//! idempotent change proposals with diff & human-edit conflict detection, and strict
//! external-send scope control (Issue #510).
//!
//! Shared identically by desktop UI, headless CLI, and stdio MCP server through `.sht` persistence.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use super::ProjectError;

pub const BIBLE_SCHEMA_VERSION: u32 = 1;

pub const CASTING_SCOPE_PRIORITY: [BibleCastingScopeLevel; 5] = [
    BibleCastingScopeLevel::Cut,
    BibleCastingScopeLevel::Scene,
    BibleCastingScopeLevel::Episode,
    BibleCastingScopeLevel::Project,
    BibleCastingScopeLevel::Series,
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BibleEntryKind {
    Character,
    Organization,
    Nation,
    Culture,
    WorldRule,
    Location,
    Costume,
    Prop,
    Product,
    ArtStyle,
    BrandRule,
    Custom,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BibleEntryScope {
    Series,
    Project,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BibleVisibility {
    #[default]
    Public,
    Internal,
    Restricted,
}

impl BibleVisibility {
    pub fn label_ja(self) -> &'static str {
        match self {
            Self::Public => "公開可",
            Self::Internal => "内部メモ",
            Self::Restricted => "未公開・制限",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BibleAdoptionScopeKind {
    Project,
    Episode,
    Scene,
    Cut,
}

impl BibleAdoptionScopeKind {
    pub fn label_ja(self) -> &'static str {
        match self {
            Self::Project => "作品",
            Self::Episode => "各話",
            Self::Scene => "場面",
            Self::Cut => "カット",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BibleCastingScopeLevel {
    Series,
    Project,
    Episode,
    Scene,
    Cut,
}

impl BibleCastingScopeLevel {
    pub fn label_ja(self) -> &'static str {
        match self {
            Self::Series => "シリーズ",
            Self::Project => "作品",
            Self::Episode => "各話",
            Self::Scene => "場面",
            Self::Cut => "カット例外",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BibleCastingSlot {
    Character,
    Age,
    Costume,
    Prop,
    Location,
    TimeOfDay,
    Weather,
    Product,
    BrandNote,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BibleCastingMode {
    Set,
    Exclude,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BibleScopeMetadata {
    pub project_id: String,
    #[serde(default)]
    pub project_title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub series_id: Option<String>,
    #[serde(default)]
    pub series_title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shared_scope_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub episode_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub episode_number: Option<u32>,
    #[serde(default)]
    pub episode_title: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BibleEntrySnapshot {
    pub entry_id: String,
    pub kind: BibleEntryKind,
    pub scope: BibleEntryScope,
    pub owner_project_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner_series_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shared_scope_id: Option<String>,
    pub title: String,
    #[serde(default)]
    pub disambiguation_tag: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub rules: Vec<String>,
    #[serde(default)]
    pub details: String,
    #[serde(default)]
    pub visibility: BibleVisibility,
    #[serde(default = "default_version_one")]
    pub current_version_number: u32,
    #[serde(default)]
    pub updated_at_iso: String,
    #[serde(default)]
    pub revision_hash: String,
}

fn default_version_one() -> u32 {
    1
}

fn has_invalid_single_line_char(text: &str) -> bool {
    text.chars()
        .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}' | '\u{feff}'))
}

fn has_invalid_multiline_char(text: &str) -> bool {
    text.chars().any(|c| {
        (c.is_control() && !matches!(c, '\n' | '\r' | '\t')) || matches!(c, '\u{2028}' | '\u{2029}')
    })
}

fn validate_single_line_field(field: &str, value: &str) -> Result<(), ProjectError> {
    if has_invalid_single_line_char(value) {
        return Err(ProjectError::InvalidSpec(format!(
            "{field} に使用できない制御文字・行区切り文字・BOM が含まれています"
        )));
    }
    Ok(())
}

fn validate_multiline_field(field: &str, value: &str) -> Result<(), ProjectError> {
    if has_invalid_multiline_char(value) {
        return Err(ProjectError::InvalidSpec(format!(
            "{field} に使用できない制御文字または行区切り文字が含まれています"
        )));
    }
    Ok(())
}

fn normalize_optional_non_empty(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|s| !s.is_empty())
}

fn validate_proposal_payload_hygiene(
    payload: &BibleProposalPayload,
    require_valid_title: bool,
) -> Result<(), ProjectError> {
    if let Some(ref title) = payload.title {
        validate_single_line_field("title", title)?;
        if require_valid_title && title.trim().is_empty() {
            return Err(ProjectError::InvalidSpec(
                "名称（title）は空白のみにできません".to_string(),
            ));
        }
    }
    if let Some(ref tag) = payload.disambiguation_tag {
        validate_single_line_field("disambiguation_tag", tag)?;
    }
    if let Some(ref summary) = payload.summary {
        validate_multiline_field("summary", summary)?;
    }
    if let Some(ref rules) = payload.rules {
        for rule in rules {
            validate_multiline_field("rules", rule)?;
        }
    }
    if let Some(ref details) = payload.details {
        validate_multiline_field("details", details)?;
    }
    if let Some(ref casting_value) = payload.casting_value {
        validate_single_line_field("casting_value", casting_value)?;
    }
    Ok(())
}

impl BibleEntrySnapshot {
    pub fn recompute_hash(&mut self) {
        self.revision_hash = compute_entry_revision_hash(self);
    }

    pub fn is_visible_to_project(&self, active_scope: &BibleScopeMetadata) -> bool {
        let owner_pid = self.owner_project_id.trim();
        let active_pid = active_scope.project_id.trim();
        if !owner_pid.is_empty() && !active_pid.is_empty() && owner_pid == active_pid {
            return true;
        }
        if self.scope != BibleEntryScope::Series {
            return false;
        }
        let shared_matches = match (
            normalize_optional_non_empty(self.shared_scope_id.as_deref()),
            normalize_optional_non_empty(active_scope.shared_scope_id.as_deref()),
        ) {
            (Some(a), Some(b)) => a == b,
            _ => false,
        };
        let series_matches = match (
            normalize_optional_non_empty(self.owner_series_id.as_deref()),
            normalize_optional_non_empty(active_scope.series_id.as_deref()),
        ) {
            (Some(a), Some(b)) => a == b,
            _ => false,
        };
        shared_matches || series_matches
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BibleRevisionSnapshot {
    pub version_id: String,
    pub entry_id: String,
    pub version_number: u32,
    pub label: String,
    #[serde(default)]
    pub change_reason: String,
    #[serde(default)]
    pub created_at_iso: String,
    pub title: String,
    #[serde(default)]
    pub disambiguation_tag: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub rules: Vec<String>,
    #[serde(default)]
    pub details: String,
    #[serde(default)]
    pub visibility: BibleVisibility,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BibleAdoptionSnapshot {
    pub entry_id: String,
    pub scope_kind: BibleAdoptionScopeKind,
    pub scope_id: String,
    pub adopted_version_number: u32,
    #[serde(default)]
    pub adopted_version_id: String,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub approved: bool,
    #[serde(default)]
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BibleCastingOverride {
    pub scope_kind: BibleCastingScopeLevel,
    pub scope_id: String,
    pub slot: BibleCastingSlot,
    pub mode: BibleCastingMode,
    #[serde(default)]
    pub value: String,
    #[serde(default)]
    pub reason: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub entry_id: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BibleProposalOperation {
    CreateEntry,
    UpdateEntry,
    SetAdoption,
    AddCastingOverride,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BibleProposalStatus {
    Pending,
    Conflicted,
    Applied,
    Rejected,
    Undone,
}

impl BibleProposalStatus {
    pub fn label_ja(self) -> &'static str {
        match self {
            Self::Pending => "確認待ち",
            Self::Conflicted => "要再確認（競合）",
            Self::Applied => "採用済み",
            Self::Rejected => "却下済み",
            Self::Undone => "取り消し済み",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BibleProposalDecision {
    Apply,
    Reject,
    Undo,
    RebaseAccept,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BibleFieldDiff {
    pub field: String,
    pub label_ja: String,
    pub before: String,
    pub after: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct BibleProposalPayload {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<BibleEntryKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<BibleEntryScope>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub disambiguation_tag: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rules: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub details: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visibility: Option<BibleVisibility>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub adopted_version_number: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub casting_slot: Option<BibleCastingSlot>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub casting_mode: Option<BibleCastingMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub casting_value: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BibleUndoSnapshot {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_entry_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_revision_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub previous_entry: Option<BibleEntrySnapshot>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub previous_adoption: Option<BibleAdoptionSnapshot>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub previous_override: Option<BibleCastingOverride>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub added_override_key: Option<(BibleCastingScopeLevel, String, BibleCastingSlot)>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub added_adoption_key: Option<(String, BibleAdoptionScopeKind, String)>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub applied_entry_version: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub applied_entry_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub applied_adoption: Option<BibleAdoptionSnapshot>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub applied_override: Option<BibleCastingOverride>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BibleChangeProposal {
    pub proposal_id: String,
    pub idempotency_key: String,
    pub operation: BibleProposalOperation,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_entry_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_scope_kind: Option<BibleCastingScopeLevel>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_scope_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_revision_hash: Option<String>,
    pub payload: BibleProposalPayload,
    #[serde(default)]
    pub reason: String,
    #[serde(default)]
    pub source_label: String,
    pub status: BibleProposalStatus,
    #[serde(default)]
    pub diff_fields: Vec<BibleFieldDiff>,
    #[serde(default)]
    pub conflict_fields: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conflict_detail: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub decision_note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub undo_snapshot: Option<BibleUndoSnapshot>,
    #[serde(default)]
    pub created_at_iso: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_at_iso: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct BibleExternalSendPolicy {
    #[serde(default)]
    pub allow_external_send: bool,
    #[serde(default)]
    pub selected_entry_ids: Vec<String>,
    #[serde(default)]
    pub include_internal_notes: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectBibleDocument {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    pub scope: BibleScopeMetadata,
    #[serde(default)]
    pub entries: Vec<BibleEntrySnapshot>,
    #[serde(default)]
    pub revisions: Vec<BibleRevisionSnapshot>,
    #[serde(default)]
    pub adoptions: Vec<BibleAdoptionSnapshot>,
    #[serde(default)]
    pub casting_overrides: Vec<BibleCastingOverride>,
    #[serde(default)]
    pub proposals: Vec<BibleChangeProposal>,
    #[serde(default)]
    pub external_send_policy: BibleExternalSendPolicy,
    #[serde(default = "default_proposal_seq")]
    pub next_proposal_seq: u64,
    #[serde(default = "default_proposal_seq")]
    pub next_entry_seq: u64,
}

fn default_schema_version() -> u32 {
    BIBLE_SCHEMA_VERSION
}

fn default_proposal_seq() -> u64 {
    1
}

impl ProjectBibleDocument {
    pub fn new(project_id: String, project_title: String) -> Self {
        Self {
            schema_version: BIBLE_SCHEMA_VERSION,
            scope: BibleScopeMetadata {
                project_id,
                project_title,
                series_id: None,
                series_title: String::new(),
                shared_scope_id: None,
                episode_id: None,
                episode_number: None,
                episode_title: String::new(),
            },
            entries: Vec::new(),
            revisions: Vec::new(),
            adoptions: Vec::new(),
            casting_overrides: Vec::new(),
            proposals: Vec::new(),
            external_send_policy: BibleExternalSendPolicy::default(),
            next_proposal_seq: 1,
            next_entry_seq: 1,
        }
    }

    pub fn normalize(&mut self) {
        for entry in &mut self.entries {
            entry.revision_hash = compute_entry_revision_hash(entry);
        }
    }

    pub fn validate(&self) -> Result<(), ProjectError> {
        if self.scope.project_id.trim().is_empty() {
            return Err(ProjectError::InvalidSpec(
                "Bible scope project_id must not be empty".to_string(),
            ));
        }
        validate_single_line_field("scope.project_id", &self.scope.project_id)?;
        if let Some(ref sid) = self.scope.series_id {
            validate_single_line_field("scope.series_id", sid)?;
        }
        if let Some(ref sid) = self.scope.shared_scope_id {
            validate_single_line_field("scope.shared_scope_id", sid)?;
        }
        if let Some(ref eid) = self.scope.episode_id {
            validate_single_line_field("scope.episode_id", eid)?;
        }

        let mut seen_entries = BTreeSet::new();
        for entry in &self.entries {
            let trimmed_entry_id = entry.entry_id.trim();
            if trimmed_entry_id.is_empty() || entry.title.trim().is_empty() {
                return Err(ProjectError::InvalidSpec(
                    "Bible entry id and title must not be empty".to_string(),
                ));
            }
            validate_single_line_field("entry.entry_id", &entry.entry_id)?;
            validate_single_line_field("entry.owner_project_id", &entry.owner_project_id)?;
            if let Some(ref sid) = entry.owner_series_id {
                validate_single_line_field("entry.owner_series_id", sid)?;
            }
            if let Some(ref sid) = entry.shared_scope_id {
                validate_single_line_field("entry.shared_scope_id", sid)?;
            }
            validate_single_line_field("entry.title", &entry.title)?;
            validate_single_line_field("entry.disambiguation_tag", &entry.disambiguation_tag)?;
            validate_multiline_field("entry.summary", &entry.summary)?;
            validate_multiline_field("entry.details", &entry.details)?;
            for rule in &entry.rules {
                validate_multiline_field("entry.rules", rule)?;
            }
            if entry.current_version_number == 0 {
                return Err(ProjectError::InvalidSpec(format!(
                    "Bible entry '{}' current_version_number must be >= 1",
                    trimmed_entry_id
                )));
            }
            if !seen_entries.insert(trimmed_entry_id) {
                return Err(ProjectError::InvalidSpec(format!(
                    "Duplicate bible entry id: {}",
                    entry.entry_id
                )));
            }
        }

        let mut seen_revisions = BTreeSet::new();
        for rev in &self.revisions {
            let trimmed_vid = rev.version_id.trim();
            if trimmed_vid.is_empty() || rev.entry_id.trim().is_empty() {
                return Err(ProjectError::InvalidSpec(
                    "Bible revision version_id and entry_id must not be empty".to_string(),
                ));
            }
            if rev.version_number == 0 {
                return Err(ProjectError::InvalidSpec(format!(
                    "Bible revision '{}' version_number must be >= 1",
                    trimmed_vid
                )));
            }
            validate_single_line_field("revision.version_id", &rev.version_id)?;
            validate_single_line_field("revision.entry_id", &rev.entry_id)?;
            validate_single_line_field("revision.title", &rev.title)?;
            validate_single_line_field("revision.disambiguation_tag", &rev.disambiguation_tag)?;
            validate_multiline_field("revision.summary", &rev.summary)?;
            validate_multiline_field("revision.details", &rev.details)?;
            for rule in &rev.rules {
                validate_multiline_field("revision.rules", rule)?;
            }
            if !seen_revisions.insert(trimmed_vid) {
                return Err(ProjectError::InvalidSpec(format!(
                    "Duplicate bible revision version_id: {}",
                    rev.version_id
                )));
            }
        }

        let mut seen_proposals = BTreeSet::new();
        for proposal in &self.proposals {
            let trimmed_pid = proposal.proposal_id.trim();
            if trimmed_pid.is_empty() {
                return Err(ProjectError::InvalidSpec(
                    "Bible proposal_id must not be empty".to_string(),
                ));
            }
            validate_single_line_field("proposal.proposal_id", &proposal.proposal_id)?;
            validate_single_line_field("proposal.idempotency_key", &proposal.idempotency_key)?;
            if let Some(ref tid) = proposal.target_entry_id {
                validate_single_line_field("proposal.target_entry_id", tid)?;
            }
            if let Some(ref sid) = proposal.target_scope_id {
                validate_single_line_field("proposal.target_scope_id", sid)?;
            }
            if let Some(ref bh) = proposal.base_revision_hash {
                validate_single_line_field("proposal.base_revision_hash", bh)?;
            }
            validate_multiline_field("proposal.reason", &proposal.reason)?;
            validate_multiline_field("proposal.source_label", &proposal.source_label)?;
            if let Some(ref note) = proposal.decision_note {
                validate_multiline_field("proposal.decision_note", note)?;
            }
            validate_multiline_field("proposal.created_at_iso", &proposal.created_at_iso)?;
            if let Some(ref resolved) = proposal.resolved_at_iso {
                validate_multiline_field("proposal.resolved_at_iso", resolved)?;
            }
            validate_proposal_payload_hygiene(&proposal.payload, false)?;
            if !seen_proposals.insert(trimmed_pid) {
                return Err(ProjectError::InvalidSpec(format!(
                    "Duplicate bible proposal id: {}",
                    proposal.proposal_id
                )));
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct BibleContextQuery {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub episode_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scene_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cut_id: Option<String>,
    #[serde(default)]
    pub include_internal: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResolvedBibleEntryContext {
    pub entry_id: String,
    pub kind: BibleEntryKind,
    pub scope: BibleEntryScope,
    pub title: String,
    pub disambiguation_tag: String,
    pub summary: String,
    pub rules: Vec<String>,
    pub details: String,
    pub visibility: BibleVisibility,
    pub adopted_version_number: u32,
    pub adopted_version_id: String,
    pub adoption_source_kind: String,
    pub pinned: bool,
    pub approved: bool,
    pub revision_hash: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResolvedBibleCastingSlot {
    pub slot: BibleCastingSlot,
    pub status: String,
    pub value: Option<String>,
    pub source_level: Option<BibleCastingScopeLevel>,
    pub source_label_ja: String,
    pub reason: String,
    pub entry_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResolvedBibleContext {
    pub project_id: String,
    pub episode_id: Option<String>,
    pub scene_id: Option<String>,
    pub cut_id: Option<String>,
    pub entries: Vec<ResolvedBibleEntryContext>,
    pub casting: Vec<ResolvedBibleCastingSlot>,
    pub filtered_out_count: usize,
    pub filtered_out_reasons: BTreeMap<String, usize>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProposeBibleChangeRequest {
    pub operation: BibleProposalOperation,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_entry_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_scope_kind: Option<BibleCastingScopeLevel>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_scope_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_revision_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub idempotency_key: Option<String>,
    pub payload: BibleProposalPayload,
    #[serde(default)]
    pub reason: String,
    #[serde(default)]
    pub source_label: String,
    #[serde(default)]
    pub now_iso: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProposeBibleChangeOutcome {
    pub proposal: BibleChangeProposal,
    pub deduplicated: bool,
    pub applied_immediately: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DecideBibleProposalRequest {
    pub proposal_id: String,
    pub decision: BibleProposalDecision,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub allow_unpin: bool,
    #[serde(default)]
    pub now_iso: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExternalSendPreviewRequest {
    pub selected_entry_ids: Vec<String>,
    #[serde(default)]
    pub include_internal_notes: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub episode_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scene_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cut_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExternalSendExcludedItem {
    pub entry_id: String,
    pub reason: String,
    pub label_ja: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExternalSendPreviewResult {
    pub allow_external_send: bool,
    pub external_send_performed: bool,
    pub outgoing_entries: Vec<ResolvedBibleEntryContext>,
    pub excluded_items: Vec<ExternalSendExcludedItem>,
}

fn fnv1a_hex(parts: &[&str]) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for part in parts {
        for b in part.as_bytes() {
            hash ^= u64::from(*b);
            hash = hash.wrapping_mul(0x0100_0000_01b3);
        }
        hash ^= 0xff;
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{hash:016x}")
}

pub fn compute_entry_revision_hash(entry: &BibleEntrySnapshot) -> String {
    let vis = match entry.visibility {
        BibleVisibility::Public => "public",
        BibleVisibility::Internal => "internal",
        BibleVisibility::Restricted => "restricted",
    };
    let ver = entry.current_version_number.to_string();
    // Preserve exact legacy hash when rules contain no newlines; otherwise append a
    // domain tag and hash each rule separately so `0xff` separator count strictly exceeds 8
    // and `["a\nb"]` can never collide with `["a", "b"]`.
    if entry.rules.iter().any(|r| r.contains('\n')) {
        let mut parts: Vec<&str> = Vec::with_capacity(8 + entry.rules.len());
        parts.extend([
            entry.entry_id.as_str(),
            entry.title.as_str(),
            entry.disambiguation_tag.as_str(),
            entry.summary.as_str(),
            "__rules_v2__",
        ]);
        for rule in &entry.rules {
            parts.push(rule.as_str());
        }
        parts.extend([entry.details.as_str(), vis, ver.as_str()]);
        fnv1a_hex(&parts)
    } else {
        let rules_joined = entry.rules.join("\n");
        fnv1a_hex(&[
            &entry.entry_id,
            &entry.title,
            &entry.disambiguation_tag,
            &entry.summary,
            &rules_joined,
            &entry.details,
            vis,
            &ver,
        ])
    }
}

pub fn compute_proposal_idempotency_key(req: &ProposeBibleChangeRequest) -> String {
    if let Some(trimmed) = normalize_optional_non_empty(req.idempotency_key.as_deref()) {
        return trimmed.to_string();
    }
    let op = format!("{:?}", req.operation);
    let target = req.target_entry_id.as_deref().map(str::trim).unwrap_or("");
    let scope_k = req
        .target_scope_kind
        .map(|k| format!("{k:?}"))
        .unwrap_or_default();
    let scope_id = req.target_scope_id.as_deref().map(str::trim).unwrap_or("");
    let payload_json = serde_json::to_string(&req.payload).unwrap_or_default();
    format!(
        "idem_{}",
        fnv1a_hex(&[&op, target, &scope_k, scope_id, &payload_json])
    )
}

fn find_effective_adoption<'a>(
    bible: &'a ProjectBibleDocument,
    entry_id: &str,
    episode_id: Option<&str>,
    scene_id: Option<&str>,
    cut_id: Option<&str>,
) -> Option<&'a BibleAdoptionSnapshot> {
    let target_entry_id = entry_id.trim();
    let lookup = [
        (
            BibleAdoptionScopeKind::Cut,
            normalize_optional_non_empty(cut_id),
        ),
        (
            BibleAdoptionScopeKind::Scene,
            normalize_optional_non_empty(scene_id),
        ),
        (
            BibleAdoptionScopeKind::Episode,
            normalize_optional_non_empty(episode_id),
        ),
        (
            BibleAdoptionScopeKind::Project,
            normalize_optional_non_empty(Some(bible.scope.project_id.as_str())),
        ),
    ];
    for (kind, id_opt) in lookup {
        if let Some(sid) = id_opt {
            if let Some(found) = bible.adoptions.iter().find(|a| {
                a.entry_id.trim() == target_entry_id
                    && a.scope_kind == kind
                    && a.scope_id.trim() == sid
            }) {
                return Some(found);
            }
        }
    }
    None
}

fn resolve_entry_for_scope(
    bible: &ProjectBibleDocument,
    entry: &BibleEntrySnapshot,
    episode_id: Option<&str>,
    scene_id: Option<&str>,
    cut_id: Option<&str>,
) -> ResolvedBibleEntryContext {
    let adoption = find_effective_adoption(bible, &entry.entry_id, episode_id, scene_id, cut_id);
    let target_ver = adoption.map_or(entry.current_version_number, |a| a.adopted_version_number);
    let rev = bible
        .revisions
        .iter()
        .find(|r| r.entry_id.trim() == entry.entry_id.trim() && r.version_number == target_ver);

    let (title, tag, summary, rules, details, visibility, ver_id) = if let Some(r) = rev {
        (
            r.title.clone(),
            r.disambiguation_tag.clone(),
            r.summary.clone(),
            r.rules.clone(),
            r.details.clone(),
            r.visibility,
            r.version_id.clone(),
        )
    } else {
        (
            entry.title.clone(),
            entry.disambiguation_tag.clone(),
            entry.summary.clone(),
            entry.rules.clone(),
            entry.details.clone(),
            entry.visibility,
            format!("v{target_ver}"),
        )
    };

    ResolvedBibleEntryContext {
        entry_id: entry.entry_id.clone(),
        kind: entry.kind,
        scope: entry.scope,
        title,
        disambiguation_tag: tag,
        summary,
        rules,
        details,
        visibility,
        adopted_version_number: target_ver,
        adopted_version_id: ver_id,
        adoption_source_kind: adoption
            .map(|a| a.scope_kind.label_ja().to_string())
            .unwrap_or_else(|| "既定版".to_string()),
        pinned: adoption.is_some_and(|a| a.pinned),
        approved: adoption.is_some_and(|a| a.approved),
        revision_hash: compute_entry_revision_hash(entry),
    }
}

pub fn resolve_effective_bible_context(
    bible: &ProjectBibleDocument,
    query: &BibleContextQuery,
) -> ResolvedBibleContext {
    let episode_id = normalize_optional_non_empty(query.episode_id.as_deref())
        .or_else(|| normalize_optional_non_empty(bible.scope.episode_id.as_deref()));
    let scene_id = normalize_optional_non_empty(query.scene_id.as_deref());
    let cut_id = normalize_optional_non_empty(query.cut_id.as_deref());

    let mut entries = Vec::new();
    let mut filtered_out_count = 0_usize;
    let mut filtered_out_reasons: BTreeMap<String, usize> = BTreeMap::new();

    for entry in &bible.entries {
        if !entry.is_visible_to_project(&bible.scope) {
            filtered_out_count += 1;
            *filtered_out_reasons
                .entry("cross_project".to_string())
                .or_insert(0) += 1;
            continue;
        }
        let resolved = resolve_entry_for_scope(bible, entry, episode_id, scene_id, cut_id);
        match resolved.visibility {
            BibleVisibility::Restricted => {
                filtered_out_count += 1;
                *filtered_out_reasons
                    .entry("restricted_unreleased".to_string())
                    .or_insert(0) += 1;
                continue;
            }
            BibleVisibility::Internal if !query.include_internal => {
                filtered_out_count += 1;
                *filtered_out_reasons
                    .entry("internal_excluded".to_string())
                    .or_insert(0) += 1;
                continue;
            }
            _ => {}
        }
        entries.push(resolved);
    }

    let visible_entry_ids: BTreeSet<&str> = entries.iter().map(|e| e.entry_id.trim()).collect();

    let all_slots = [
        BibleCastingSlot::Character,
        BibleCastingSlot::Age,
        BibleCastingSlot::Costume,
        BibleCastingSlot::Prop,
        BibleCastingSlot::Location,
        BibleCastingSlot::TimeOfDay,
        BibleCastingSlot::Weather,
        BibleCastingSlot::Product,
        BibleCastingSlot::BrandNote,
    ];

    let mut casting = Vec::new();
    for slot in all_slots {
        let mut resolved: Option<&BibleCastingOverride> = None;
        for level in CASTING_SCOPE_PRIORITY {
            let scope_id_opt = match level {
                BibleCastingScopeLevel::Cut => cut_id,
                BibleCastingScopeLevel::Scene => scene_id,
                BibleCastingScopeLevel::Episode => episode_id,
                BibleCastingScopeLevel::Project => {
                    normalize_optional_non_empty(Some(bible.scope.project_id.as_str()))
                }
                BibleCastingScopeLevel::Series => {
                    normalize_optional_non_empty(bible.scope.shared_scope_id.as_deref())
                        .or_else(|| normalize_optional_non_empty(bible.scope.series_id.as_deref()))
                }
            };
            let Some(sid) = scope_id_opt else {
                continue;
            };
            if let Some(ov) = bible.casting_overrides.iter().find(|o| {
                o.scope_kind == level
                    && o.scope_id.trim() == sid
                    && o.slot == slot
                    && o.entry_id
                        .as_deref()
                        .is_none_or(|eid| visible_entry_ids.contains(eid.trim()))
            }) {
                resolved = Some(ov);
                break;
            }
        }
        match resolved {
            Some(ov) => {
                let status = match ov.mode {
                    BibleCastingMode::Set => "override",
                    BibleCastingMode::Exclude => "excluded",
                };
                let value = match ov.mode {
                    BibleCastingMode::Set => Some(ov.value.clone()),
                    BibleCastingMode::Exclude => None,
                };
                casting.push(ResolvedBibleCastingSlot {
                    slot,
                    status: status.to_string(),
                    value,
                    source_level: Some(ov.scope_kind),
                    source_label_ja: ov.scope_kind.label_ja().to_string(),
                    reason: ov.reason.clone(),
                    entry_id: ov.entry_id.clone(),
                });
            }
            None => {
                casting.push(ResolvedBibleCastingSlot {
                    slot,
                    status: "inherited".to_string(),
                    value: None,
                    source_level: None,
                    source_label_ja: "未指定（継承なし）".to_string(),
                    reason: String::new(),
                    entry_id: None,
                });
            }
        }
    }

    ResolvedBibleContext {
        project_id: bible.scope.project_id.clone(),
        episode_id: episode_id.map(str::to_string),
        scene_id: scene_id.map(str::to_string),
        cut_id: cut_id.map(str::to_string),
        entries,
        casting,
        filtered_out_count,
        filtered_out_reasons,
    }
}

fn compute_diff_for_entry(
    entry: &BibleEntrySnapshot,
    payload: &BibleProposalPayload,
) -> Vec<BibleFieldDiff> {
    let mut diffs = Vec::new();
    if let Some(ref title) = payload.title {
        if title != &entry.title {
            diffs.push(BibleFieldDiff {
                field: "title".to_string(),
                label_ja: "名称".to_string(),
                before: entry.title.clone(),
                after: title.clone(),
            });
        }
    }
    if let Some(ref tag) = payload.disambiguation_tag {
        if tag != &entry.disambiguation_tag {
            diffs.push(BibleFieldDiff {
                field: "disambiguation_tag".to_string(),
                label_ja: "区別タグ".to_string(),
                before: entry.disambiguation_tag.clone(),
                after: tag.clone(),
            });
        }
    }
    if let Some(ref summary) = payload.summary {
        if summary != &entry.summary {
            diffs.push(BibleFieldDiff {
                field: "summary".to_string(),
                label_ja: "要点".to_string(),
                before: entry.summary.clone(),
                after: summary.clone(),
            });
        }
    }
    if let Some(ref rules) = payload.rules {
        if rules != &entry.rules {
            diffs.push(BibleFieldDiff {
                field: "rules".to_string(),
                label_ja: "決まり".to_string(),
                before: entry.rules.join(" / "),
                after: rules.join(" / "),
            });
        }
    }
    if let Some(ref details) = payload.details {
        if details != &entry.details {
            diffs.push(BibleFieldDiff {
                field: "details".to_string(),
                label_ja: "詳細説明".to_string(),
                before: entry.details.clone(),
                after: details.clone(),
            });
        }
    }
    if let Some(vis) = payload.visibility {
        if vis != entry.visibility {
            diffs.push(BibleFieldDiff {
                field: "visibility".to_string(),
                label_ja: "公開範囲".to_string(),
                before: entry.visibility.label_ja().to_string(),
                after: vis.label_ja().to_string(),
            });
        }
    }
    diffs
}

fn scope_level_to_adoption_kind(level: BibleCastingScopeLevel) -> BibleAdoptionScopeKind {
    match level {
        BibleCastingScopeLevel::Cut => BibleAdoptionScopeKind::Cut,
        BibleCastingScopeLevel::Scene => BibleAdoptionScopeKind::Scene,
        BibleCastingScopeLevel::Episode => BibleAdoptionScopeKind::Episode,
        BibleCastingScopeLevel::Project | BibleCastingScopeLevel::Series => {
            BibleAdoptionScopeKind::Project
        }
    }
}

fn resolve_adoption_scope_id(
    bible: &ProjectBibleDocument,
    adopt_kind: BibleAdoptionScopeKind,
    explicit_scope_id: Option<&str>,
) -> String {
    if let Some(sid) = normalize_optional_non_empty(explicit_scope_id) {
        return sid.to_string();
    }
    match adopt_kind {
        BibleAdoptionScopeKind::Episode => {
            normalize_optional_non_empty(bible.scope.episode_id.as_deref())
                .unwrap_or_else(|| bible.scope.project_id.trim())
                .to_string()
        }
        BibleAdoptionScopeKind::Project
        | BibleAdoptionScopeKind::Scene
        | BibleAdoptionScopeKind::Cut => bible.scope.project_id.trim().to_string(),
    }
}

fn resolve_target_scope_id(
    bible: &ProjectBibleDocument,
    scope_level: BibleCastingScopeLevel,
    explicit_scope_id: Option<&str>,
) -> String {
    if let Some(sid) = normalize_optional_non_empty(explicit_scope_id) {
        return sid.to_string();
    }
    match scope_level {
        BibleCastingScopeLevel::Episode => {
            normalize_optional_non_empty(bible.scope.episode_id.as_deref())
                .unwrap_or_else(|| bible.scope.project_id.trim())
                .to_string()
        }
        BibleCastingScopeLevel::Series => {
            normalize_optional_non_empty(bible.scope.shared_scope_id.as_deref())
                .or_else(|| normalize_optional_non_empty(bible.scope.series_id.as_deref()))
                .unwrap_or_else(|| bible.scope.project_id.trim())
                .to_string()
        }
        BibleCastingScopeLevel::Project
        | BibleCastingScopeLevel::Scene
        | BibleCastingScopeLevel::Cut => bible.scope.project_id.trim().to_string(),
    }
}

fn allocate_next_proposal_id(bible: &mut ProjectBibleDocument) -> Result<String, ProjectError> {
    let mut seq = bible.next_proposal_seq.max(1);
    loop {
        let candidate = format!("prop_{seq}");
        let exists = bible
            .proposals
            .iter()
            .any(|p| p.proposal_id.trim() == candidate);
        if !exists {
            bible.next_proposal_seq = seq.saturating_add(1);
            return Ok(candidate);
        }
        seq = seq.checked_add(1).ok_or_else(|| {
            ProjectError::InvalidSpec(
                "変更提案識別子の採番上限に到達したため新規作成できません".to_string(),
            )
        })?;
    }
}

fn allocate_next_entry_id(bible: &mut ProjectBibleDocument) -> Result<String, ProjectError> {
    let mut seq = bible.next_entry_seq.max(1);
    loop {
        let candidate = format!("entry_{seq}");
        let rev_candidate = format!("{candidate}_v1");
        let exists = bible.entries.iter().any(|e| e.entry_id.trim() == candidate)
            || bible
                .revisions
                .iter()
                .any(|r| r.version_id.trim() == rev_candidate || r.entry_id.trim() == candidate);
        if !exists {
            bible.next_entry_seq = seq.saturating_add(1);
            return Ok(candidate);
        }
        seq = seq.checked_add(1).ok_or_else(|| {
            ProjectError::InvalidSpec(
                "設定資料識別子の採番上限に到達したため新規作成できません".to_string(),
            )
        })?;
    }
}

fn validate_adoption_version_exists(
    bible: &ProjectBibleDocument,
    entry: &BibleEntrySnapshot,
    target_ver: u32,
) -> Result<(), ProjectError> {
    if target_ver == 0 {
        return Err(ProjectError::InvalidSpec(
            "採用版番号は 1 以上で指定してください".to_string(),
        ));
    }
    let exists = target_ver == entry.current_version_number
        || bible
            .revisions
            .iter()
            .any(|r| r.entry_id.trim() == entry.entry_id.trim() && r.version_number == target_ver);
    if !exists {
        return Err(ProjectError::InvalidSpec(format!(
            "対象設定 '{}' に版 v{target_ver} は存在しません",
            entry.entry_id
        )));
    }
    Ok(())
}

fn parse_revision_version_suffix(version_id: &str) -> Option<u32> {
    version_id
        .rsplit_once("_v")
        .filter(|(_, num)| !num.is_empty() && num.bytes().all(|b| b.is_ascii_digit()))
        .and_then(|(_, num)| num.parse::<u32>().ok())
        .filter(|&ver| ver > 0)
}

pub fn propose_bible_change(
    bible: &mut ProjectBibleDocument,
    mut req: ProposeBibleChangeRequest,
) -> Result<ProposeBibleChangeOutcome, ProjectError> {
    if let Some(ref key) = req.idempotency_key {
        validate_single_line_field("idempotency_key", key)?;
    }
    if let Some(ref tid) = req.target_entry_id {
        validate_single_line_field("target_entry_id", tid)?;
        let trimmed = tid.trim();
        if trimmed.is_empty() {
            return Err(ProjectError::InvalidSpec(
                "target_entry_id は空白のみにできません".to_string(),
            ));
        }
        req.target_entry_id = Some(trimmed.to_string());
    }
    if let Some(ref sid) = req.target_scope_id {
        validate_single_line_field("target_scope_id", sid)?;
        req.target_scope_id = normalize_optional_non_empty(Some(sid.as_str())).map(str::to_string);
    }
    if let Some(ref bh) = req.base_revision_hash {
        validate_single_line_field("base_revision_hash", bh)?;
        let trimmed = bh.trim();
        if trimmed.is_empty() {
            return Err(ProjectError::InvalidSpec(
                "base_revision_hash は空白のみにできません".to_string(),
            ));
        }
        req.base_revision_hash = Some(trimmed.to_string());
    }
    validate_multiline_field("reason", &req.reason)?;
    validate_multiline_field("source_label", &req.source_label)?;
    validate_multiline_field("now_iso", &req.now_iso)?;
    validate_proposal_payload_hygiene(
        &req.payload,
        matches!(
            req.operation,
            BibleProposalOperation::CreateEntry | BibleProposalOperation::UpdateEntry
        ),
    )?;
    if let Some(ref mut title) = req.payload.title {
        *title = title.trim().to_string();
    }

    let idem_key = compute_proposal_idempotency_key(&req);
    if let Some(existing) = bible.proposals.iter().find(|p| {
        p.idempotency_key.trim() == idem_key
            && matches!(
                p.status,
                BibleProposalStatus::Pending
                    | BibleProposalStatus::Conflicted
                    | BibleProposalStatus::Applied
            )
    }) {
        return Ok(ProposeBibleChangeOutcome {
            proposal: existing.clone(),
            deduplicated: true,
            applied_immediately: false,
        });
    }

    let mut status = BibleProposalStatus::Pending;
    let mut diff_fields = Vec::new();
    let mut conflict_fields = Vec::new();
    let mut conflict_detail = None;
    let mut base_hash = req.base_revision_hash.clone();

    match req.operation {
        BibleProposalOperation::CreateEntry => {
            let title = req
                .payload
                .title
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    ProjectError::InvalidSpec("新規登録提案には名称（title）が必要です".to_string())
                })?;
            diff_fields.push(BibleFieldDiff {
                field: "title".to_string(),
                label_ja: "名称（新規）".to_string(),
                before: "（未登録）".to_string(),
                after: title.to_string(),
            });
            if let Some(ref s) = req.payload.summary {
                diff_fields.push(BibleFieldDiff {
                    field: "summary".to_string(),
                    label_ja: "要点".to_string(),
                    before: String::new(),
                    after: s.clone(),
                });
            }
        }
        BibleProposalOperation::UpdateEntry => {
            let target_id = req.target_entry_id.as_deref().ok_or_else(|| {
                ProjectError::InvalidSpec(
                    "更新提案には対象設定（target_entry_id）が必要です".to_string(),
                )
            })?;
            let entry = bible
                .entries
                .iter()
                .find(|e| e.entry_id.trim() == target_id)
                .ok_or_else(|| {
                    ProjectError::InvalidSpec(format!("対象の設定が見つかりません: {target_id}"))
                })?;
            if !entry.is_visible_to_project(&bible.scope) {
                return Err(ProjectError::InvalidSpec(
                    "別作品の設定資料は変更提案の対象にできません".to_string(),
                ));
            }
            let live_hash = compute_entry_revision_hash(entry);
            diff_fields = compute_diff_for_entry(entry, &req.payload);
            if let Some(ref supplied_hash) = req.base_revision_hash {
                if supplied_hash != &live_hash {
                    status = BibleProposalStatus::Conflicted;
                    conflict_fields = diff_fields.iter().map(|d| d.label_ja.clone()).collect();
                    conflict_detail = Some(
                        "提案作成の基準版から人が先に内容を編集しています。最新内容で差分を再確認してください。"
                            .to_string(),
                    );
                }
            } else {
                base_hash = Some(live_hash);
            }
        }
        BibleProposalOperation::SetAdoption => {
            let target_id = req.target_entry_id.as_deref().ok_or_else(|| {
                ProjectError::InvalidSpec(
                    "採用版変更提案には target_entry_id が必要です".to_string(),
                )
            })?;
            let entry = bible
                .entries
                .iter()
                .find(|e| e.entry_id.trim() == target_id)
                .ok_or_else(|| {
                    ProjectError::InvalidSpec(format!("対象の設定が見つかりません: {target_id}"))
                })?;
            if !entry.is_visible_to_project(&bible.scope) {
                return Err(ProjectError::InvalidSpec(
                    "別作品の設定資料の採用版は変更できません".to_string(),
                ));
            }
            let target_ver = req.payload.adopted_version_number.ok_or_else(|| {
                ProjectError::InvalidSpec(
                    "採用版変更提案には adopted_version_number が必要です".to_string(),
                )
            })?;
            validate_adoption_version_exists(bible, entry, target_ver)?;
            let scope_level = req
                .target_scope_kind
                .unwrap_or(BibleCastingScopeLevel::Episode);
            let adopt_kind = scope_level_to_adoption_kind(scope_level);
            let scope_id =
                resolve_adoption_scope_id(bible, adopt_kind, req.target_scope_id.as_deref());
            let prev = bible.adoptions.iter().find(|a| {
                a.entry_id.trim() == target_id
                    && a.scope_kind == adopt_kind
                    && a.scope_id.trim() == scope_id
            });
            let before_str = prev
                .map(|a| format!("v{}", a.adopted_version_number))
                .unwrap_or_else(|| format!("v{}", entry.current_version_number));
            diff_fields.push(BibleFieldDiff {
                field: "adopted_version_number".to_string(),
                label_ja: "採用版".to_string(),
                before: before_str,
                after: format!("v{target_ver}"),
            });
        }
        BibleProposalOperation::AddCastingOverride => {
            if let Some(ref target_id) = req.target_entry_id {
                let entry = bible
                    .entries
                    .iter()
                    .find(|e| e.entry_id.trim() == target_id.as_str())
                    .ok_or_else(|| {
                        ProjectError::InvalidSpec(format!(
                            "対象の設定が見つかりません: {target_id}"
                        ))
                    })?;
                if !entry.is_visible_to_project(&bible.scope) {
                    return Err(ProjectError::InvalidSpec(
                        "別作品の設定資料を参照する場面例外は作成できません".to_string(),
                    ));
                }
            }
            let slot = req.payload.casting_slot.ok_or_else(|| {
                ProjectError::InvalidSpec("場面例外提案には casting_slot が必要です".to_string())
            })?;
            let mode = req.payload.casting_mode.unwrap_or(BibleCastingMode::Set);
            let after_val = match mode {
                BibleCastingMode::Set => req
                    .payload
                    .casting_value
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| {
                        ProjectError::InvalidSpec(
                            "場面例外（上書き指定）には casting_value が必要です".to_string(),
                        )
                    })?
                    .to_string(),
                BibleCastingMode::Exclude => "（意図的に除外）".to_string(),
            };
            diff_fields.push(BibleFieldDiff {
                field: format!("casting_{slot:?}"),
                label_ja: "場面・カット指定".to_string(),
                before: "（上位を継承）".to_string(),
                after: after_val,
            });
        }
    }

    let proposal_id = allocate_next_proposal_id(bible)?;
    let proposal = BibleChangeProposal {
        proposal_id,
        idempotency_key: idem_key,
        operation: req.operation,
        target_entry_id: req.target_entry_id,
        target_scope_kind: req.target_scope_kind,
        target_scope_id: req.target_scope_id,
        base_revision_hash: base_hash,
        payload: req.payload,
        reason: req.reason,
        source_label: if req.source_label.trim().is_empty() {
            "CLI / MCP".to_string()
        } else {
            req.source_label
        },
        status,
        diff_fields,
        conflict_fields,
        conflict_detail,
        decision_note: None,
        undo_snapshot: None,
        created_at_iso: req.now_iso,
        resolved_at_iso: None,
    };
    bible.proposals.push(proposal.clone());
    Ok(ProposeBibleChangeOutcome {
        proposal,
        deduplicated: false,
        applied_immediately: false,
    })
}

pub fn decide_bible_proposal(
    bible: &mut ProjectBibleDocument,
    req: DecideBibleProposalRequest,
) -> Result<BibleChangeProposal, ProjectError> {
    validate_single_line_field("proposal_id", &req.proposal_id)?;
    validate_multiline_field("note", &req.note)?;
    validate_multiline_field("now_iso", &req.now_iso)?;
    let target_proposal_id = req.proposal_id.trim();
    if target_proposal_id.is_empty() {
        return Err(ProjectError::InvalidSpec(
            "proposal_id は空白のみにできません".to_string(),
        ));
    }
    let idx = bible
        .proposals
        .iter()
        .position(|p| p.proposal_id.trim() == target_proposal_id)
        .ok_or_else(|| {
            ProjectError::InvalidSpec(format!("変更提案が見つかりません: {target_proposal_id}"))
        })?;

    let current_status = bible.proposals[idx].status;
    match req.decision {
        BibleProposalDecision::Reject => {
            if !matches!(
                current_status,
                BibleProposalStatus::Pending | BibleProposalStatus::Conflicted
            ) {
                return Err(ProjectError::InvalidSpec(format!(
                    "状態「{}」の提案は却下できません",
                    current_status.label_ja()
                )));
            }
            let p = &mut bible.proposals[idx];
            p.status = BibleProposalStatus::Rejected;
            p.decision_note = Some(req.note);
            p.resolved_at_iso = Some(req.now_iso);
            Ok(p.clone())
        }
        BibleProposalDecision::RebaseAccept => {
            if current_status != BibleProposalStatus::Conflicted {
                return Err(ProjectError::InvalidSpec(
                    "再確認（競合解消）は「要再確認（競合）」状態の提案に対してのみ実行できます"
                        .to_string(),
                ));
            }
            let (new_hash, new_diffs) = if bible.proposals[idx].operation
                == BibleProposalOperation::UpdateEntry
            {
                let tid = bible.proposals[idx]
                    .target_entry_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| ProjectError::InvalidSpec("対象設定がありません".to_string()))?;
                let entry = bible
                    .entries
                    .iter()
                    .find(|e| e.entry_id.trim() == tid)
                    .ok_or_else(|| {
                        ProjectError::InvalidSpec(format!("対象の設定が見つかりません: {tid}"))
                    })?;
                if !entry.is_visible_to_project(&bible.scope) {
                    return Err(ProjectError::InvalidSpec(
                        "別作品の設定資料は再確認（競合解消）の対象にできません".to_string(),
                    ));
                }
                (
                    Some(compute_entry_revision_hash(entry)),
                    compute_diff_for_entry(entry, &bible.proposals[idx].payload),
                )
            } else {
                (
                    bible.proposals[idx].base_revision_hash.clone(),
                    bible.proposals[idx].diff_fields.clone(),
                )
            };
            let p = &mut bible.proposals[idx];
            p.base_revision_hash = new_hash;
            p.diff_fields = new_diffs;
            p.conflict_fields.clear();
            p.conflict_detail = None;
            p.status = BibleProposalStatus::Pending;
            p.decision_note = Some(req.note);
            Ok(p.clone())
        }
        BibleProposalDecision::Apply => {
            if current_status == BibleProposalStatus::Conflicted {
                return Err(ProjectError::InvalidSpec(
                    "この提案は人の先行編集と競合しています。最新内容で再確認してから採用してください。"
                        .to_string(),
                ));
            }
            if current_status != BibleProposalStatus::Pending {
                return Err(ProjectError::InvalidSpec(format!(
                    "状態「{}」の提案はそのまま採用できません（再度適用するには新しい提案を作成してください）",
                    current_status.label_ja()
                )));
            }

            let op = bible.proposals[idx].operation;
            let mut payload = bible.proposals[idx].payload.clone();
            let target_entry_id = match bible.proposals[idx].target_entry_id.as_deref() {
                Some(raw) => {
                    validate_single_line_field("target_entry_id", raw)?;
                    let trimmed = raw.trim();
                    if trimmed.is_empty() {
                        return Err(ProjectError::InvalidSpec(
                            "target_entry_id は空白のみにできません".to_string(),
                        ));
                    }
                    Some(trimmed.to_string())
                }
                None => None,
            };
            let target_scope_kind = bible.proposals[idx].target_scope_kind;
            let target_scope_id = match bible.proposals[idx].target_scope_id.as_deref() {
                Some(raw) => {
                    validate_single_line_field("target_scope_id", raw)?;
                    normalize_optional_non_empty(Some(raw)).map(str::to_string)
                }
                None => None,
            };
            let base_hash = match bible.proposals[idx].base_revision_hash.as_deref() {
                Some(raw) => {
                    validate_single_line_field("base_revision_hash", raw)?;
                    let trimmed = raw.trim();
                    if trimmed.is_empty() {
                        return Err(ProjectError::InvalidSpec(
                            "base_revision_hash は空白のみにできません".to_string(),
                        ));
                    }
                    Some(trimmed.to_string())
                }
                None => None,
            };
            let reason = bible.proposals[idx].reason.clone();
            validate_multiline_field("reason", &reason)?;
            validate_proposal_payload_hygiene(
                &payload,
                matches!(
                    op,
                    BibleProposalOperation::CreateEntry | BibleProposalOperation::UpdateEntry
                ),
            )?;
            if let Some(ref mut title) = payload.title {
                *title = title.trim().to_string();
            }

            let undo_snapshot = match op {
                BibleProposalOperation::CreateEntry => {
                    let title = payload
                        .title
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .ok_or_else(|| {
                            ProjectError::InvalidSpec(
                                "新規登録提案には名称（title）が必要です".to_string(),
                            )
                        })?
                        .to_string();
                    let entry_id = allocate_next_entry_id(bible)?;
                    let mut created = BibleEntrySnapshot {
                        entry_id: entry_id.clone(),
                        kind: payload.kind.unwrap_or(BibleEntryKind::Custom),
                        scope: payload.scope.unwrap_or(BibleEntryScope::Project),
                        owner_project_id: bible.scope.project_id.clone(),
                        owner_series_id: bible.scope.series_id.clone(),
                        shared_scope_id: bible.scope.shared_scope_id.clone(),
                        title,
                        disambiguation_tag: payload.disambiguation_tag.clone().unwrap_or_default(),
                        summary: payload.summary.clone().unwrap_or_default(),
                        rules: payload.rules.clone().unwrap_or_default(),
                        details: payload.details.clone().unwrap_or_default(),
                        visibility: payload.visibility.unwrap_or(BibleVisibility::Public),
                        current_version_number: 1,
                        updated_at_iso: req.now_iso.clone(),
                        revision_hash: String::new(),
                    };
                    created.recompute_hash();
                    let rev_id = format!("{entry_id}_v1");
                    bible.revisions.push(BibleRevisionSnapshot {
                        version_id: rev_id.clone(),
                        entry_id: entry_id.clone(),
                        version_number: 1,
                        label: "v1".to_string(),
                        change_reason: reason,
                        created_at_iso: req.now_iso.clone(),
                        title: created.title.clone(),
                        disambiguation_tag: created.disambiguation_tag.clone(),
                        summary: created.summary.clone(),
                        rules: created.rules.clone(),
                        details: created.details.clone(),
                        visibility: created.visibility,
                    });
                    let created_hash = created.revision_hash.clone();
                    bible.entries.push(created);
                    BibleUndoSnapshot {
                        created_entry_id: Some(entry_id),
                        created_revision_id: Some(rev_id),
                        previous_entry: None,
                        previous_adoption: None,
                        previous_override: None,
                        added_override_key: None,
                        added_adoption_key: None,
                        applied_entry_version: Some(1),
                        applied_entry_hash: Some(created_hash),
                        applied_adoption: None,
                        applied_override: None,
                    }
                }
                BibleProposalOperation::UpdateEntry => {
                    let tid = target_entry_id.as_deref().ok_or_else(|| {
                        ProjectError::InvalidSpec("更新対象がありません".to_string())
                    })?;
                    let e_idx = bible
                        .entries
                        .iter()
                        .position(|e| e.entry_id.trim() == tid)
                        .ok_or_else(|| {
                            ProjectError::InvalidSpec(format!("対象の設定が見つかりません: {tid}"))
                        })?;
                    if !bible.entries[e_idx].is_visible_to_project(&bible.scope) {
                        return Err(ProjectError::InvalidSpec(
                            "別作品の設定資料は変更提案を適用できません".to_string(),
                        ));
                    }
                    let live_hash = compute_entry_revision_hash(&bible.entries[e_idx]);
                    if let Some(ref bh) = base_hash {
                        if bh != &live_hash {
                            let p = &mut bible.proposals[idx];
                            p.status = BibleProposalStatus::Conflicted;
                            p.conflict_fields =
                                p.diff_fields.iter().map(|d| d.label_ja.clone()).collect();
                            p.conflict_detail = Some(
                                "採用直前に人の先行編集が検出されました。自動上書きを停止しました。"
                                    .to_string(),
                            );
                            return Ok(p.clone());
                        }
                    }
                    let previous_entry = bible.entries[e_idx].clone();
                    let next_ver = previous_entry
                        .current_version_number
                        .checked_add(1)
                        .ok_or_else(|| {
                            ProjectError::InvalidSpec(
                                "設定資料の版番号が上限に到達しているため更新できません"
                                    .to_string(),
                            )
                        })?;
                    let entry = &mut bible.entries[e_idx];
                    if let Some(v) = payload.title {
                        entry.title = v;
                    }
                    if let Some(v) = payload.disambiguation_tag {
                        entry.disambiguation_tag = v;
                    }
                    if let Some(v) = payload.summary {
                        entry.summary = v;
                    }
                    if let Some(v) = payload.rules {
                        entry.rules = v;
                    }
                    if let Some(v) = payload.details {
                        entry.details = v;
                    }
                    if let Some(v) = payload.visibility {
                        entry.visibility = v;
                    }
                    entry.current_version_number = next_ver;
                    entry.updated_at_iso = req.now_iso.clone();
                    entry.recompute_hash();
                    let rev_id = format!("{tid}_v{next_ver}");
                    let applied_entry_hash = entry.revision_hash.clone();
                    let snapshot_entry = entry.clone();
                    bible.revisions.push(BibleRevisionSnapshot {
                        version_id: rev_id.clone(),
                        entry_id: tid.to_string(),
                        version_number: next_ver,
                        label: format!("v{next_ver}"),
                        change_reason: reason,
                        created_at_iso: req.now_iso.clone(),
                        title: snapshot_entry.title,
                        disambiguation_tag: snapshot_entry.disambiguation_tag,
                        summary: snapshot_entry.summary,
                        rules: snapshot_entry.rules,
                        details: snapshot_entry.details,
                        visibility: snapshot_entry.visibility,
                    });
                    BibleUndoSnapshot {
                        created_entry_id: None,
                        created_revision_id: Some(rev_id),
                        previous_entry: Some(previous_entry),
                        previous_adoption: None,
                        previous_override: None,
                        added_override_key: None,
                        added_adoption_key: None,
                        applied_entry_version: Some(next_ver),
                        applied_entry_hash: Some(applied_entry_hash),
                        applied_adoption: None,
                        applied_override: None,
                    }
                }
                BibleProposalOperation::SetAdoption => {
                    let tid = target_entry_id.as_deref().ok_or_else(|| {
                        ProjectError::InvalidSpec("採用版変更対象がありません".to_string())
                    })?;
                    let entry = bible
                        .entries
                        .iter()
                        .find(|e| e.entry_id.trim() == tid)
                        .ok_or_else(|| {
                            ProjectError::InvalidSpec(format!("対象の設定が見つかりません: {tid}"))
                        })?;
                    if !entry.is_visible_to_project(&bible.scope) {
                        return Err(ProjectError::InvalidSpec(
                            "別作品の設定資料の採用版は変更できません".to_string(),
                        ));
                    }
                    let target_ver = payload.adopted_version_number.ok_or_else(|| {
                        ProjectError::InvalidSpec("採用版番号がありません".to_string())
                    })?;
                    validate_adoption_version_exists(bible, entry, target_ver)?;
                    let scope_level = target_scope_kind.unwrap_or(BibleCastingScopeLevel::Episode);
                    let adopt_kind = scope_level_to_adoption_kind(scope_level);
                    let scope_id =
                        resolve_adoption_scope_id(bible, adopt_kind, target_scope_id.as_deref());

                    let existing_pos = bible.adoptions.iter().position(|a| {
                        a.entry_id.trim() == tid
                            && a.scope_kind == adopt_kind
                            && a.scope_id.trim() == scope_id
                    });
                    let previous_adoption = existing_pos.map(|i| bible.adoptions[i].clone());
                    if previous_adoption.as_ref().is_some_and(|a| a.pinned) && !req.allow_unpin {
                        return Err(ProjectError::InvalidSpec(
                            "承認済み固定（保護ロック）されている話の採用版は、固定解除なしには変更できません"
                                .to_string(),
                        ));
                    }
                    let new_adoption = BibleAdoptionSnapshot {
                        entry_id: tid.to_string(),
                        scope_kind: adopt_kind,
                        scope_id: scope_id.clone(),
                        adopted_version_number: target_ver,
                        adopted_version_id: format!("{tid}_v{target_ver}"),
                        pinned: previous_adoption.as_ref().is_some_and(|a| a.pinned)
                            && !req.allow_unpin,
                        approved: previous_adoption.as_ref().is_some_and(|a| a.approved),
                        reason,
                    };
                    if let Some(i) = existing_pos {
                        bible.adoptions[i] = new_adoption.clone();
                    } else {
                        bible.adoptions.push(new_adoption.clone());
                    }
                    BibleUndoSnapshot {
                        created_entry_id: None,
                        created_revision_id: None,
                        previous_entry: None,
                        previous_adoption,
                        previous_override: None,
                        added_override_key: None,
                        added_adoption_key: Some((tid.to_string(), adopt_kind, scope_id)),
                        applied_entry_version: None,
                        applied_entry_hash: None,
                        applied_adoption: Some(new_adoption),
                        applied_override: None,
                    }
                }
                BibleProposalOperation::AddCastingOverride => {
                    if let Some(ref tid) = target_entry_id {
                        let entry = bible
                            .entries
                            .iter()
                            .find(|e| e.entry_id.trim() == tid.as_str())
                            .ok_or_else(|| {
                                ProjectError::InvalidSpec(format!(
                                    "対象の設定が見つかりません: {tid}"
                                ))
                            })?;
                        if !entry.is_visible_to_project(&bible.scope) {
                            return Err(ProjectError::InvalidSpec(
                                "別作品の設定資料を参照する場面例外は適用できません".to_string(),
                            ));
                        }
                    }
                    let slot = payload.casting_slot.ok_or_else(|| {
                        ProjectError::InvalidSpec("場面例外の項目がありません".to_string())
                    })?;
                    let mode = payload.casting_mode.unwrap_or(BibleCastingMode::Set);
                    let value = match mode {
                        BibleCastingMode::Set => payload
                            .casting_value
                            .as_deref()
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .ok_or_else(|| {
                                ProjectError::InvalidSpec(
                                    "場面例外（上書き指定）には casting_value が必要です"
                                        .to_string(),
                                )
                            })?
                            .to_string(),
                        BibleCastingMode::Exclude => payload.casting_value.unwrap_or_default(),
                    };
                    let level = target_scope_kind.unwrap_or(BibleCastingScopeLevel::Cut);
                    let scope_id =
                        resolve_target_scope_id(bible, level, target_scope_id.as_deref());
                    let existing_pos = bible.casting_overrides.iter().position(|o| {
                        o.scope_kind == level && o.scope_id.trim() == scope_id && o.slot == slot
                    });
                    let previous_override =
                        existing_pos.map(|i| bible.casting_overrides[i].clone());
                    let next_ov = BibleCastingOverride {
                        scope_kind: level,
                        scope_id: scope_id.clone(),
                        slot,
                        mode,
                        value,
                        reason,
                        entry_id: target_entry_id,
                    };
                    if let Some(i) = existing_pos {
                        bible.casting_overrides[i] = next_ov.clone();
                    } else {
                        bible.casting_overrides.push(next_ov.clone());
                    }
                    BibleUndoSnapshot {
                        created_entry_id: None,
                        created_revision_id: None,
                        previous_entry: None,
                        previous_adoption: None,
                        previous_override,
                        added_override_key: Some((level, scope_id, slot)),
                        added_adoption_key: None,
                        applied_entry_version: None,
                        applied_entry_hash: None,
                        applied_adoption: None,
                        applied_override: Some(next_ov),
                    }
                }
            };

            let p = &mut bible.proposals[idx];
            p.status = BibleProposalStatus::Applied;
            p.undo_snapshot = Some(undo_snapshot);
            p.decision_note = Some(req.note);
            p.resolved_at_iso = Some(req.now_iso);
            Ok(p.clone())
        }
        BibleProposalDecision::Undo => {
            if current_status != BibleProposalStatus::Applied {
                return Err(ProjectError::InvalidSpec(format!(
                    "状態「{}」の提案は取り消しできません",
                    current_status.label_ja()
                )));
            }
            let snap = bible.proposals[idx].undo_snapshot.clone().ok_or_else(|| {
                ProjectError::InvalidSpec(
                    "取り消し用の直前スナップショットがありません".to_string(),
                )
            })?;
            // 変更適用後に後続の編集・固定・上書きが起きている場合は、黙って破壊せず拒否する。
            if let Some(ref created_eid) = snap.created_entry_id {
                if let Some(live) = bible.entries.iter().find(|e| e.entry_id == *created_eid) {
                    let expected_ver = snap.applied_entry_version.unwrap_or(1);
                    if live.current_version_number != expected_ver {
                        return Err(ProjectError::InvalidSpec(
                            "新規登録した設定の後に改訂が加えられているため、作成提案は取り消せません"
                                .to_string(),
                        ));
                    }
                    if let Some(ref expected_hash) = snap.applied_entry_hash {
                        if compute_entry_revision_hash(live) != *expected_hash {
                            return Err(ProjectError::InvalidSpec(
                                "新規登録した設定の後に手動編集が加えられているため、作成提案は取り消せません"
                                    .to_string(),
                            ));
                        }
                    }
                }
                if bible
                    .adoptions
                    .iter()
                    .any(|a| a.entry_id == *created_eid && a.pinned)
                {
                    return Err(ProjectError::InvalidSpec(
                        "新規登録した設定が承認済み固定の採用版から参照されているため、作成提案は取り消せません（先に採用版の固定と参照を解除してください）"
                            .to_string(),
                    ));
                }
                if bible.adoptions.iter().any(|a| a.entry_id == *created_eid) {
                    return Err(ProjectError::InvalidSpec(
                        "新規登録した設定が採用版から参照されているため、作成提案は取り消せません（先に採用版の参照を解除してください）"
                            .to_string(),
                    ));
                }
                if bible
                    .casting_overrides
                    .iter()
                    .any(|o| o.entry_id.as_deref() == Some(created_eid.as_str()))
                {
                    return Err(ProjectError::InvalidSpec(
                        "新規登録した設定が場面・カット例外から参照されているため、作成提案は取り消せません（先に場面・カット例外の参照を解除してください）"
                            .to_string(),
                    ));
                }
            }
            if let Some(ref prev_entry) = snap.previous_entry {
                if let Some(live) = bible
                    .entries
                    .iter()
                    .find(|e| e.entry_id == prev_entry.entry_id)
                {
                    let expected_ver = snap.applied_entry_version.or_else(|| {
                        snap.created_revision_id
                            .as_deref()
                            .and_then(parse_revision_version_suffix)
                    });
                    if expected_ver.is_none() && snap.applied_entry_hash.is_none() {
                        return Err(ProjectError::InvalidSpec(
                            "取り消し用の適用版番号およびハッシュを確認できないため、安全のため取り消しを停止しました"
                                .to_string(),
                        ));
                    }
                    if let Some(ver) = expected_ver {
                        if live.current_version_number != ver {
                            return Err(ProjectError::InvalidSpec(
                                "この変更の後に新しい改訂が加えられているため、古い提案は取り消せません（新しい提案から順に取り消してください）"
                                    .to_string(),
                            ));
                        }
                    }
                    if let Some(ref expected_hash) = snap.applied_entry_hash {
                        if compute_entry_revision_hash(live) != *expected_hash {
                            return Err(ProjectError::InvalidSpec(
                                "この変更の後に手動編集が加えられているため、古い提案は取り消せません"
                                    .to_string(),
                            ));
                        }
                    }
                }
            }
            if let Some((ref eid, kind, ref sid)) = snap.added_adoption_key {
                if let Some(current) = bible
                    .adoptions
                    .iter()
                    .find(|a| a.entry_id == *eid && a.scope_kind == kind && a.scope_id == *sid)
                {
                    if current.pinned && !req.allow_unpin {
                        return Err(ProjectError::InvalidSpec(
                            "承認済み固定（保護ロック）されている話の採用版は、固定解除なしには取り消せません"
                                .to_string(),
                        ));
                    }
                    if let Some(ref applied) = snap.applied_adoption {
                        let differs_beyond_unpin = if req.allow_unpin {
                            current.adopted_version_number != applied.adopted_version_number
                                || current.adopted_version_id != applied.adopted_version_id
                                || current.reason != applied.reason
                        } else {
                            current != applied
                        };
                        if differs_beyond_unpin {
                            return Err(ProjectError::InvalidSpec(
                                "この採用版の後に別の変更が加えられているため、古い提案は取り消せません"
                                    .to_string(),
                            ));
                        }
                    }
                }
            }
            if let Some((level, ref sid, slot)) = snap.added_override_key {
                if let Some(current) = bible
                    .casting_overrides
                    .iter()
                    .find(|o| o.scope_kind == level && o.scope_id == *sid && o.slot == slot)
                {
                    if let Some(ref applied) = snap.applied_override {
                        if current != applied {
                            return Err(ProjectError::InvalidSpec(
                                "この場面例外の後に別の変更が加えられているため、古い提案は取り消せません"
                                    .to_string(),
                            ));
                        }
                    }
                }
            }
            if let Some(ref created_eid) = snap.created_entry_id {
                bible.entries.retain(|e| e.entry_id != *created_eid);
            }
            if let Some(ref created_rid) = snap.created_revision_id {
                bible.revisions.retain(|r| r.version_id != *created_rid);
            }
            if let Some(prev_entry) = snap.previous_entry {
                if let Some(slot) = bible
                    .entries
                    .iter_mut()
                    .find(|e| e.entry_id == prev_entry.entry_id)
                {
                    *slot = prev_entry;
                }
            }
            if let Some((eid, kind, sid)) = snap.added_adoption_key {
                bible
                    .adoptions
                    .retain(|a| !(a.entry_id == eid && a.scope_kind == kind && a.scope_id == sid));
                if let Some(prev_a) = snap.previous_adoption {
                    bible.adoptions.push(prev_a);
                }
            }
            if let Some((level, sid, slot)) = snap.added_override_key {
                bible
                    .casting_overrides
                    .retain(|o| !(o.scope_kind == level && o.scope_id == sid && o.slot == slot));
                if let Some(prev_o) = snap.previous_override {
                    bible.casting_overrides.push(prev_o);
                }
            }

            let p = &mut bible.proposals[idx];
            p.status = BibleProposalStatus::Undone;
            p.undo_snapshot = None;
            p.decision_note = Some(req.note);
            p.resolved_at_iso = Some(req.now_iso);
            Ok(p.clone())
        }
    }
}

pub fn preview_bible_external_send(
    bible: &ProjectBibleDocument,
    req: &ExternalSendPreviewRequest,
) -> Result<ExternalSendPreviewResult, ProjectError> {
    let selected: BTreeSet<&str> = req
        .selected_entry_ids
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect();
    if selected.is_empty() {
        return Err(ProjectError::InvalidSpec(
            "外部送信の対象が 0 件です。送信する項目を 1 件以上明示選択してください。".to_string(),
        ));
    }

    let episode_id = normalize_optional_non_empty(req.episode_id.as_deref())
        .or_else(|| normalize_optional_non_empty(bible.scope.episode_id.as_deref()));
    let scene_id = normalize_optional_non_empty(req.scene_id.as_deref());
    let cut_id = normalize_optional_non_empty(req.cut_id.as_deref());

    let mut outgoing_entries = Vec::new();
    let mut excluded_items = Vec::new();
    let mut matched_selected_ids: BTreeSet<&str> = BTreeSet::new();

    for entry in &bible.entries {
        let trimmed_entry_id = entry.entry_id.trim();
        let is_selected = selected.contains(trimmed_entry_id);
        if is_selected {
            matched_selected_ids.insert(trimmed_entry_id);
        }
        if !entry.is_visible_to_project(&bible.scope) {
            excluded_items.push(ExternalSendExcludedItem {
                entry_id: entry.entry_id.clone(),
                reason: "cross_project".to_string(),
                label_ja: "別作品の資料のため送信不可".to_string(),
            });
            continue;
        }
        let resolved = resolve_entry_for_scope(bible, entry, episode_id, scene_id, cut_id);
        if resolved.visibility == BibleVisibility::Restricted {
            excluded_items.push(ExternalSendExcludedItem {
                entry_id: entry.entry_id.clone(),
                reason: "restricted_unreleased".to_string(),
                label_ja: "未公開・制限設定のため送信不可".to_string(),
            });
            continue;
        }
        if resolved.visibility == BibleVisibility::Internal && !req.include_internal_notes {
            excluded_items.push(ExternalSendExcludedItem {
                entry_id: entry.entry_id.clone(),
                reason: "internal_excluded".to_string(),
                label_ja: "内部メモ除外（既定オフ）".to_string(),
            });
            continue;
        }
        if !is_selected {
            excluded_items.push(ExternalSendExcludedItem {
                entry_id: entry.entry_id.clone(),
                reason: "not_selected".to_string(),
                label_ja: "未選択".to_string(),
            });
            continue;
        }
        outgoing_entries.push(resolved);
    }

    for selected_id in selected {
        if !matched_selected_ids.contains(selected_id) {
            excluded_items.push(ExternalSendExcludedItem {
                entry_id: selected_id.to_string(),
                reason: "not_found".to_string(),
                label_ja: "該当する設定資料が見つかりません".to_string(),
            });
        }
    }

    Ok(ExternalSendPreviewResult {
        allow_external_send: !outgoing_entries.is_empty(),
        external_send_performed: false,
        outgoing_entries,
        excluded_items,
    })
}
