//! Pure domain model and invariants for series, episodes, deliverables
//! (Main / Trailer / Teaser / Digest / Bonus / Standalone), and strictly
//! isolated shared-settings scopes (Issue #506).

use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use super::ProjectError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProductionDeliverableKind {
    #[default]
    Standalone,
    Main,
    Trailer,
    Teaser,
    Digest,
    Bonus,
}

impl ProductionDeliverableKind {
    pub fn label_ja(self) -> &'static str {
        match self {
            Self::Standalone => "単発",
            Self::Main => "本編",
            Self::Trailer => "予告",
            Self::Teaser => "特報",
            Self::Digest => "総集編",
            Self::Bonus => "特典",
        }
    }

    pub fn sort_rank(self) -> u8 {
        match self {
            Self::Main => 0,
            Self::Trailer => 1,
            Self::Teaser => 2,
            Self::Digest => 3,
            Self::Bonus => 4,
            Self::Standalone => 5,
        }
    }

    pub fn is_standalone(self) -> bool {
        matches!(self, Self::Standalone)
    }
}

/// Optional production membership embedded inside a `.sht` project document.
///
/// Legacy `.sht` files and standalone videos omit this field (`None`), requiring
/// zero series registration to open, edit, save, or export.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectProductionContext {
    /// Immutable unique identifier for this work across title renames and file moves.
    pub production_uid: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub series_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub series_title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub episode_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub episode_number: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub episode_order: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub episode_title: Option<String>,
    #[serde(default)]
    pub deliverable_kind: ProductionDeliverableKind,
    /// Explicit shared-settings boundary ID. Strictly isolated to members of the
    /// same series; standalone works must always have `None`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shared_scope_id: Option<String>,
}

impl ProjectProductionContext {
    pub fn validate(&self) -> Result<(), ProjectError> {
        if self.production_uid.trim().is_empty() {
            return Err(ProjectError::InvalidSpec(
                "production_uid must not be empty".to_string(),
            ));
        }

        match self.series_id.as_deref() {
            None => {
                if self.episode_id.is_some()
                    || self.episode_number.is_some()
                    || self.episode_order.is_some()
                    || self.episode_title.is_some()
                    || self.series_title.is_some()
                {
                    return Err(ProjectError::InvalidSpec(
                        "Standalone project cannot carry series or episode metadata".to_string(),
                    ));
                }
                if self.shared_scope_id.is_some() {
                    return Err(ProjectError::InvalidSpec(
                        "Standalone project cannot join a shared series scope".to_string(),
                    ));
                }
            }
            Some(series_id) => {
                if series_id.trim().is_empty() {
                    return Err(ProjectError::InvalidSpec(
                        "series_id must not be empty when present".to_string(),
                    ));
                }
                if let Some(ref episode_id) = self.episode_id {
                    if episode_id.trim().is_empty() {
                        return Err(ProjectError::InvalidSpec(
                            "episode_id must not be empty when present".to_string(),
                        ));
                    }
                }
                if let Some(num) = self.episode_number {
                    if num == 0 {
                        return Err(ProjectError::InvalidSpec(
                            "episode_number must be at least 1".to_string(),
                        ));
                    }
                }
                if let Some(order) = self.episode_order {
                    if order == 0 {
                        return Err(ProjectError::InvalidSpec(
                            "episode_order must be at least 1".to_string(),
                        ));
                    }
                }
                if let Some(ref scope_id) = self.shared_scope_id {
                    if scope_id.trim().is_empty() {
                        return Err(ProjectError::InvalidSpec(
                            "shared_scope_id must not be empty when present".to_string(),
                        ));
                    }
                }
            }
        }
        Ok(())
    }

    pub fn is_standalone(&self) -> bool {
        self.series_id.is_none()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SeriesEpisodeRecord {
    pub id: String,
    pub episode_number: u32,
    pub episode_order: u32,
    pub title: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SeriesRecord {
    pub id: String,
    pub title: String,
    pub shared_scope_id: String,
    #[serde(default)]
    pub episodes: Vec<SeriesEpisodeRecord>,
    pub created_at: String,
    pub updated_at: String,
}

pub fn create_series_record(
    id: String,
    title: &str,
    shared_scope_id: String,
    now: String,
) -> Result<SeriesRecord, ProjectError> {
    let trimmed = title.trim();
    if trimmed.is_empty() {
        return Err(ProjectError::InvalidSpec(
            "Series title must not be empty".to_string(),
        ));
    }
    if id.trim().is_empty() || shared_scope_id.trim().is_empty() {
        return Err(ProjectError::InvalidSpec(
            "Series id and shared_scope_id must not be empty".to_string(),
        ));
    }
    Ok(SeriesRecord {
        id,
        title: trimmed.to_string(),
        shared_scope_id,
        episodes: Vec::new(),
        created_at: now.clone(),
        updated_at: now,
    })
}

pub fn rename_series_record(
    series: &mut SeriesRecord,
    new_title: &str,
    now: String,
) -> Result<(), ProjectError> {
    let trimmed = new_title.trim();
    if trimmed.is_empty() {
        return Err(ProjectError::InvalidSpec(
            "Series title must not be empty".to_string(),
        ));
    }
    series.title = trimmed.to_string();
    series.updated_at = now;
    Ok(())
}

pub fn add_episode_to_series(
    series: &mut SeriesRecord,
    episode_id: String,
    title: &str,
    episode_number: Option<u32>,
    now: String,
) -> Result<SeriesEpisodeRecord, ProjectError> {
    let trimmed = title.trim();
    if trimmed.is_empty() {
        return Err(ProjectError::InvalidSpec(
            "Episode title must not be empty".to_string(),
        ));
    }
    if episode_id.trim().is_empty() {
        return Err(ProjectError::InvalidSpec(
            "Episode id must not be empty".to_string(),
        ));
    }
    if series.episodes.iter().any(|ep| ep.id == episode_id) {
        return Err(ProjectError::InvalidSpec(format!(
            "Duplicate episode id '{episode_id}' in series '{}'",
            series.id
        )));
    }
    let next_order = u32::try_from(series.episodes.len() + 1).unwrap_or(u32::MAX);
    let resolved_number = match episode_number {
        Some(0) => {
            return Err(ProjectError::InvalidSpec(
                "Episode number must be at least 1".to_string(),
            ))
        }
        Some(n) => n,
        None => next_order,
    };

    let record = SeriesEpisodeRecord {
        id: episode_id,
        episode_number: resolved_number,
        episode_order: next_order,
        title: trimmed.to_string(),
        created_at: now.clone(),
        updated_at: now.clone(),
    };
    series.episodes.push(record.clone());
    series.updated_at = now;
    Ok(record)
}

pub fn rename_series_episode(
    series: &mut SeriesRecord,
    episode_id: &str,
    new_title: &str,
    now: String,
) -> Result<SeriesEpisodeRecord, ProjectError> {
    let trimmed = new_title.trim();
    if trimmed.is_empty() {
        return Err(ProjectError::InvalidSpec(
            "Episode title must not be empty".to_string(),
        ));
    }
    let episode = series
        .episodes
        .iter_mut()
        .find(|ep| ep.id == episode_id)
        .ok_or_else(|| {
            ProjectError::NotFound(format!(
                "Episode '{episode_id}' not found in series '{}'",
                series.id
            ))
        })?;
    episode.title = trimmed.to_string();
    episode.updated_at = now.clone();
    let updated = episode.clone();
    series.updated_at = now;
    Ok(updated)
}

/// Reorders episodes in a series by their immutable `episode_id` values.
/// Each episode keeps its immutable `id` and `title`, while `episode_order` and
/// `episode_number` are renumbered sequentially (`1..=N`).
pub fn reorder_series_episodes(
    series: &mut SeriesRecord,
    ordered_episode_ids: &[String],
    now: String,
) -> Result<(), ProjectError> {
    if ordered_episode_ids.len() != series.episodes.len() {
        return Err(ProjectError::InvalidSpec(
            "Episode reorder list must include every episode in the series exactly once"
                .to_string(),
        ));
    }
    let mut seen = HashSet::with_capacity(ordered_episode_ids.len());
    let mut reordered = Vec::with_capacity(series.episodes.len());
    for (idx, target_id) in ordered_episode_ids.iter().enumerate() {
        if !seen.insert(target_id.as_str()) {
            return Err(ProjectError::InvalidSpec(format!(
                "Duplicate episode id '{target_id}' in reorder list"
            )));
        }
        let mut ep = series
            .episodes
            .iter()
            .find(|item| item.id == *target_id)
            .cloned()
            .ok_or_else(|| {
                ProjectError::NotFound(format!(
                    "Episode '{target_id}' not found in series '{}'",
                    series.id
                ))
            })?;
        let next_pos = u32::try_from(idx + 1).unwrap_or(u32::MAX);
        ep.episode_order = next_pos;
        ep.episode_number = next_pos;
        ep.updated_at = now.clone();
        reordered.push(ep);
    }
    series.episodes = reordered;
    series.updated_at = now;
    Ok(())
}

/// Constructs a validated `ProjectProductionContext` binding a work to a series
/// (and optional episode within that same series). Preserves `existing_uid` so a
/// work's immutable identity never changes across renames or episode moves.
pub fn build_series_membership_context(
    existing_uid: Option<&str>,
    generated_uid: &str,
    series: &SeriesRecord,
    episode_id: Option<&str>,
    deliverable_kind: ProductionDeliverableKind,
    share_series_settings: bool,
) -> Result<ProjectProductionContext, ProjectError> {
    let uid = existing_uid
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| generated_uid.trim());
    if uid.is_empty() {
        return Err(ProjectError::InvalidSpec(
            "production_uid must not be empty".to_string(),
        ));
    }

    let episode = match episode_id.map(str::trim).filter(|s| !s.is_empty()) {
        Some(eid) => Some(
            series
                .episodes
                .iter()
                .find(|ep| ep.id == eid)
                .ok_or_else(|| {
                    ProjectError::NotFound(format!(
                        "Episode '{eid}' does not belong to series '{}'",
                        series.id
                    ))
                })?,
        ),
        None => None,
    };

    let resolved_kind = if deliverable_kind.is_standalone() {
        ProductionDeliverableKind::Main
    } else {
        deliverable_kind
    };

    let ctx = ProjectProductionContext {
        production_uid: uid.to_string(),
        series_id: Some(series.id.clone()),
        series_title: Some(series.title.clone()),
        episode_id: episode.map(|ep| ep.id.clone()),
        episode_number: episode.map(|ep| ep.episode_number),
        episode_order: episode.map(|ep| ep.episode_order),
        episode_title: episode.map(|ep| ep.title.clone()),
        deliverable_kind: resolved_kind,
        shared_scope_id: if share_series_settings {
            Some(series.shared_scope_id.clone())
        } else {
            None
        },
    };
    ctx.validate()?;
    Ok(ctx)
}

/// Reconciles cached series/episode display metadata inside `ctx` against the
/// authoritative series registry by matching immutable `series_id` and `episode_id`.
///
/// Guarantees that reordering episodes or renaming series/episodes never swaps
/// which work belongs to which episode, and strictly enforces shared-scope isolation.
pub fn reconcile_production_context(
    ctx: &mut ProjectProductionContext,
    series_list: &[SeriesRecord],
) {
    let Some(ref series_id) = ctx.series_id else {
        ctx.series_title = None;
        ctx.episode_id = None;
        ctx.episode_number = None;
        ctx.episode_order = None;
        ctx.episode_title = None;
        ctx.shared_scope_id = None;
        return;
    };

    if let Some(series) = series_list.iter().find(|item| item.id == *series_id) {
        ctx.series_title = Some(series.title.clone());
        if let Some(ref episode_id) = ctx.episode_id {
            if let Some(ep) = series.episodes.iter().find(|ep| ep.id == *episode_id) {
                ctx.episode_number = Some(ep.episode_number);
                ctx.episode_order = Some(ep.episode_order);
                ctx.episode_title = Some(ep.title.clone());
            }
        }
        // Strictly prevent foreign shared_scope_id contamination across series.
        if let Some(ref scope) = ctx.shared_scope_id {
            if scope != &series.shared_scope_id {
                ctx.shared_scope_id = Some(series.shared_scope_id.clone());
            }
        }
    }
}

/// Returns `true` if and only if both works explicitly belong to the same series
/// AND explicitly opt into the same shared settings scope.
/// Standalone works and works in different series always return `false`.
pub fn can_share_settings_between(
    left: Option<&ProjectProductionContext>,
    right: Option<&ProjectProductionContext>,
) -> bool {
    let (Some(a), Some(b)) = (left, right) else {
        return false;
    };
    let (Some(series_a), Some(series_b)) = (a.series_id.as_deref(), b.series_id.as_deref()) else {
        return false;
    };
    if series_a.trim().is_empty() || series_a != series_b {
        return false;
    }
    let (Some(scope_a), Some(scope_b)) = (
        a.shared_scope_id.as_deref().map(str::trim),
        b.shared_scope_id.as_deref().map(str::trim),
    ) else {
        return false;
    };
    !scope_a.is_empty() && scope_a == scope_b
}

pub fn is_standalone_production(ctx: Option<&ProjectProductionContext>) -> bool {
    ctx.is_none_or(ProjectProductionContext::is_standalone)
}
