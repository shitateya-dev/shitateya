//! Smart Render Cache Composition Root bridge on [`ShitateyaApp`].

use std::path::PathBuf;

use super::{CoreError, ShitateyaApp};
use crate::features::timeline::adapters::PreviewCachePruneOutcome;
use crate::features::timeline::domain::{PreviewCachePlan, PreviewCacheScale};

impl ShitateyaApp {
    /// Inspects the current Smart Render Cache plan for `project_id` without spawning renders.
    pub fn inspect_preview_cache(
        &self,
        project_id: &str,
        preview_scale: Option<&str>,
    ) -> Result<PreviewCachePlan, CoreError> {
        let sequence = self.timeline_flows().get_timeline(project_id)?;
        let bg_hex = self.project_background_hex(project_id);
        let scale = PreviewCacheScale::parse_key(preview_scale);
        Ok(self
            .preview_cache
            .inspect_plan(&sequence, scale, Some(bg_hex.as_str())))
    }

    /// Kicks off non-blocking parallel background rendering for dirty 2-second preview cache
    /// segments prioritized from `priority_ms` forward, returning the immediate plan snapshot.
    pub fn prepare_preview_cache(
        &self,
        project_id: &str,
        preview_scale: Option<&str>,
        priority_ms: Option<u32>,
    ) -> Result<PreviewCachePlan, CoreError> {
        let sequence = self.timeline_flows().get_timeline(project_id)?;
        let bg_hex = self.project_background_hex(project_id);
        let scale = PreviewCacheScale::parse_key(preview_scale);
        Ok(self.preview_cache.prepare_async(
            sequence,
            scale,
            Some(bg_hex),
            priority_ms.unwrap_or(0),
        ))
    }

    /// Cancels any in-flight background preview cache render jobs for `project_id`.
    pub fn cancel_preview_cache(&self, project_id: &str) -> Result<bool, CoreError> {
        Ok(self.preview_cache.cancel(project_id))
    }

    /// Resolves a validated, existing cached preview segment MP4 path for `shitateya-media://`.
    pub fn resolve_preview_cache_segment_path(
        &self,
        project_id: &str,
        hash: &str,
    ) -> Option<PathBuf> {
        self.preview_cache.resolve_segment_file(project_id, hash)
    }

    /// Synchronously renders all dirty preview segments in parallel for deterministic testing.
    pub fn render_preview_cache_blocking(
        &self,
        project_id: &str,
        preview_scale: Option<&str>,
        priority_ms: Option<u32>,
    ) -> Result<PreviewCachePlan, CoreError> {
        let sequence = self.timeline_flows().get_timeline(project_id)?;
        let bg_hex = self.project_background_hex(project_id);
        let scale = PreviewCacheScale::parse_key(preview_scale);
        Ok(self.preview_cache.render_all_dirty_blocking(
            &sequence,
            scale,
            Some(bg_hex.as_str()),
            priority_ms.unwrap_or(0),
        )?)
    }

    /// Prunes orphaned cache segment files and enforces `max_bytes` disk budget for `project_id`.
    pub fn prune_preview_cache(
        &self,
        project_id: &str,
        preview_scale: Option<&str>,
        max_bytes: u64,
    ) -> Result<PreviewCachePruneOutcome, CoreError> {
        let sequence = self.timeline_flows().get_timeline(project_id)?;
        let bg_hex = self.project_background_hex(project_id);
        let scale = PreviewCacheScale::parse_key(preview_scale);
        Ok(self.preview_cache.prune_project_cache(
            &sequence,
            scale,
            Some(bg_hex.as_str()),
            max_bytes,
        )?)
    }
}
