//! Smart Render Cache Composition Root bridge on [`ShitateyaApp`].

use std::path::PathBuf;

use super::{CoreError, ShitateyaApp};
use crate::features::timeline::adapters::{
    measure_current_process_rss_mb, PreviewCachePruneOutcome,
};
use crate::features::timeline::domain::{
    CacheInvalidationReport, PreviewCachePlan, PreviewCachePlanner, PreviewCacheScale,
    SegmentSourceDependency, PREVIEW_CACHE_SEGMENT_DURATION_MS,
};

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

    /// Returns the preview cache root directory for strict canonical containment checks.
    pub fn preview_cache_root_dir(&self) -> PathBuf {
        self.preview_cache.root_dir().to_path_buf()
    }

    /// Resolves a validated, existing cached preview segment MP4 path for `shitateya-media://`.
    pub fn resolve_preview_cache_segment_path(
        &self,
        project_id: &str,
        hash: &str,
    ) -> Option<PathBuf> {
        let resolved = self.preview_cache.resolve_segment_file(project_id, hash);
        crate::shared::observability::record_cache_lookup(resolved.is_some());
        resolved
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

    /// Collects per-segment visual source dependencies (including expanded compound clips)
    /// for cache diagnostics and selective invalidation tracking.
    pub fn inspect_preview_cache_dependencies(
        &self,
        project_id: &str,
    ) -> Result<Vec<SegmentSourceDependency>, CoreError> {
        let sequence = self.timeline_flows().get_timeline(project_id)?;
        Ok(PreviewCachePlanner::collect_segment_dependencies(
            &sequence,
            PREVIEW_CACHE_SEGMENT_DURATION_MS,
        ))
    }

    /// Compares a previous cache plan against the current timeline and source file fingerprints,
    /// returning which segments were selectively invalidated vs reused.
    pub fn analyze_preview_cache_invalidation(
        &self,
        project_id: &str,
        before_plan: &PreviewCachePlan,
        preview_scale: Option<&str>,
        changed_source_paths: &[String],
    ) -> Result<CacheInvalidationReport, CoreError> {
        let sequence = self.timeline_flows().get_timeline(project_id)?;
        let bg_hex = self.project_background_hex(project_id);
        let scale = PreviewCacheScale::parse_key(preview_scale);
        let after_plan = self
            .preview_cache
            .inspect_plan(&sequence, scale, Some(bg_hex.as_str()));
        Ok(PreviewCachePlanner::analyze_invalidation(
            before_plan,
            &after_plan,
            &sequence,
            changed_source_paths,
        ))
    }

    /// Measures the current OS process resident memory (RSS) in MiB for cache benchmarking.
    pub fn measure_process_rss_mb(&self) -> f64 {
        measure_current_process_rss_mb()
    }
}
