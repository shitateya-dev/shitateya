//! Composition Root for Shitateya.
//!
//! This is the single module allowed to wire concrete feature adapters and
//! translate bounded-context types across `project`, `render`, `timeline`,
//! and `agent_bridge`.

use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::features::agent_bridge::adapters::InMemorySyncEventBus;
use crate::features::agent_bridge::application::flows::AgentBridgeFlows;
use crate::features::agent_bridge::domain::{
    AgentBridgeError, AgentBridgeStatus, AgentSyncEvent, McpToolDescriptor,
};
use crate::features::project::adapters::{
    HostMediaProbeAdapter, InMemoryProjectRepository, SequentialIdGenerator, SystemClock,
    WalkingSkeletonPsdImporter,
};
use crate::features::project::application::flows::{LayerPatch, ProjectFlows, ProjectSnapshot};
use crate::features::project::application::ports::{ClockPort, IdGeneratorPort};
use crate::features::project::domain::{
    BlendMode, CanvasSpec, ColorAdjustment, CropRect, LayerEffectEntry, LayerEffectKind, LayerKind,
    LayerTransform, MediaAsset, MediaAssetKind, ProjectDocument, ProjectError, ShapeLayerSpec,
    TextLayerSpec, WorkspaceMode,
};
use crate::features::render::adapters::WalkingSkeletonRenderer;
use crate::features::render::application::flows::RenderFlows;
use crate::features::render::domain::{
    ImageExportFormat, ImageExportResult, LayerEffectSpec, LayerTransformSpec, ProLayerSpec,
    ProRenderRequest, RenderAdjustment, RenderCropBounds, RenderError, RenderedPreview,
    RgbHistogram,
};
use crate::features::timeline::adapters::{
    InMemoryTimelineRepository, RealTimelineFrameRenderer, WalkingSkeletonVideoExporter,
};
use crate::features::timeline::application::flows::{
    BatchClipDraft, TimelineFlows, TrackStatePatch,
};
use crate::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipPlacementMode, ClipTransform, DuckingRule, EffectSpec,
    KeyframeSpec, RenderedTimelineFrame, SubtitleCue, TimelineClip, TimelineError,
    TimelineSequence, TrackKind, TransitionSpec, VideoExportOutcome, VideoExportSpec,
};

const SHT_FORMAT_MAGIC: &str = "shitateya-project";
const SHT_FORMAT_VERSION: u32 = 2;
const DEFAULT_STILL_CLIP_DURATION_MS: u32 = 3_000;

fn default_sht_format() -> String {
    SHT_FORMAT_MAGIC.to_string()
}

fn default_sht_version() -> u32 {
    SHT_FORMAT_VERSION
}

/// Complete `.sht` (and backward-compatible `.json`) persisted bundle containing
/// Photo (`ProjectDocument` + `media_pool`) and Timeline (`TimelineSequence`).
#[derive(Debug, Clone, Serialize, Deserialize)]
struct ShtProjectBundle {
    #[serde(default = "default_sht_format")]
    format: String,
    #[serde(default = "default_sht_version")]
    format_version: u32,
    #[serde(flatten)]
    document: ProjectDocument,
    #[serde(default)]
    timeline: Option<TimelineSequence>,
}

#[derive(Debug, Clone)]
pub struct AppendMediaClipRequest {
    pub asset_id: Option<String>,
    pub source_path: Option<String>,
    pub name: Option<String>,
    pub duration_ms: Option<u32>,
}

#[derive(Debug, Clone, Default)]
pub struct AppendMediaClipsOptions {
    pub track_id: Option<String>,
    pub placement_mode: ClipPlacementMode,
    pub start_ms: Option<u32>,
    pub default_image_duration_ms: Option<u32>,
}

#[derive(Debug, Clone, Default)]
pub struct ClipTrimPatch {
    pub start_ms: Option<u32>,
    pub duration_ms: Option<u32>,
    pub source_in_ms: Option<u32>,
}

#[derive(Debug, Error)]
pub enum CoreError {
    #[error(transparent)]
    Project(#[from] ProjectError),
    #[error(transparent)]
    Render(#[from] RenderError),
    #[error(transparent)]
    Timeline(#[from] TimelineError),
    #[error(transparent)]
    AgentBridge(#[from] AgentBridgeError),
}

pub struct ShitateyaApp {
    project_repo: InMemoryProjectRepository,
    psd_importer: WalkingSkeletonPsdImporter,
    media_probe: HostMediaProbeAdapter,
    clock: SystemClock,
    id_gen: SequentialIdGenerator,
    renderer: WalkingSkeletonRenderer,
    timeline_repo: InMemoryTimelineRepository,
    video_exporter: WalkingSkeletonVideoExporter,
    frame_renderer: RealTimelineFrameRenderer,
    sync_bus: InMemorySyncEventBus,
}

impl Default for ShitateyaApp {
    fn default() -> Self {
        Self::new()
    }
}

impl ShitateyaApp {
    pub fn new() -> Self {
        Self {
            project_repo: InMemoryProjectRepository::default(),
            psd_importer: WalkingSkeletonPsdImporter::default(),
            media_probe: HostMediaProbeAdapter,
            clock: SystemClock,
            id_gen: SequentialIdGenerator::default(),
            renderer: WalkingSkeletonRenderer,
            timeline_repo: InMemoryTimelineRepository::default(),
            video_exporter: WalkingSkeletonVideoExporter,
            frame_renderer: RealTimelineFrameRenderer,
            sync_bus: InMemorySyncEventBus::default(),
        }
    }

    pub fn project_flows(&self) -> ProjectFlows<'_> {
        ProjectFlows::new(
            &self.project_repo,
            &self.psd_importer,
            &self.media_probe,
            &self.clock,
            &self.id_gen,
        )
    }

    pub fn render_flows(&self) -> RenderFlows<'_> {
        RenderFlows::new(&self.renderer)
    }

    pub fn timeline_flows(&self) -> TimelineFlows<'_> {
        TimelineFlows::new(
            &self.timeline_repo,
            &self.video_exporter,
            &self.frame_renderer,
        )
    }

    pub fn agent_bridge_flows(&self) -> AgentBridgeFlows<'_> {
        AgentBridgeFlows::new(&self.sync_bus)
    }

    pub fn create_project(
        &self,
        name: String,
        canvas: CanvasSpec,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self.project_flows().create_project(name, canvas.clone())?;
        self.timeline_flows().initialize_timeline(
            snapshot.document.id.clone(),
            canvas.width,
            canvas.height,
            canvas.fps,
        )?;
        self.record_sync(
            &snapshot.document.id,
            snapshot.document.revision,
            source,
            "Project created",
        )?;
        Ok(snapshot)
    }

    /// Opens a `.sht` (or legacy `.json`) project bundle, hydrating Photo
    /// (`ProjectDocument`), `media_pool`, and `TimelineSequence` together.
    pub fn open_project_from_path(
        &self,
        path: &str,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let raw = self.project_flows().load_raw_bundle(path)?;
        let bundle: ShtProjectBundle = serde_json::from_str(&raw).map_err(|err| {
            CoreError::Project(ProjectError::Storage(format!(
                "Deserialize '{path}' failed: {err}"
            )))
        })?;

        let snapshot = self
            .project_flows()
            .restore_document(bundle.document, Some(path.trim().to_string()))?;

        if let Some(mut timeline) = bundle.timeline {
            timeline.project_id = snapshot.document.id.clone();
            self.timeline_flows().restore_timeline(timeline)?;
        } else {
            self.timeline_flows().initialize_timeline(
                snapshot.document.id.clone(),
                snapshot.document.canvas.width,
                snapshot.document.canvas.height,
                snapshot.document.canvas.fps,
            )?;
        }

        self.record_sync(
            &snapshot.document.id,
            snapshot.document.revision,
            source,
            "Project opened",
        )?;
        Ok(snapshot)
    }

    /// Saves Photo (`ProjectDocument` + `media_pool`) and `TimelineSequence`
    /// atomically into a single `.sht` file (standardizing the `.sht` suffix).
    pub fn save_project_to_path(
        &self,
        project_id: &str,
        path: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self.project_flows().get_project(project_id)?;
        let timeline = self.timeline_flows().get_timeline(project_id)?;

        let bundle = ShtProjectBundle {
            format: SHT_FORMAT_MAGIC.to_string(),
            format_version: SHT_FORMAT_VERSION,
            document: snapshot.document,
            timeline: Some(timeline),
        };
        let serialized = serde_json::to_string_pretty(&bundle).map_err(|err| {
            CoreError::Project(ProjectError::Storage(format!("Serialize failed: {err}")))
        })?;
        Ok(self
            .project_flows()
            .save_raw_bundle(project_id, &serialized, path)?)
    }

    pub fn get_project(&self, project_id: &str) -> Result<ProjectSnapshot, CoreError> {
        Ok(self.project_flows().get_project(project_id)?)
    }

    pub fn set_workspace(
        &self,
        project_id: &str,
        workspace: WorkspaceMode,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self.project_flows().set_workspace(project_id, workspace)?;
        self.record_sync(
            project_id,
            snapshot.document.revision,
            source,
            "Workspace switched",
        )?;
        Ok(snapshot)
    }

    pub fn add_media_assets(
        &self,
        project_id: &str,
        paths: &[String],
        source: &str,
    ) -> Result<(ProjectSnapshot, Vec<MediaAsset>), CoreError> {
        let (snapshot, added) = self.project_flows().add_media_assets(project_id, paths)?;
        self.record_sync(
            project_id,
            snapshot.document.revision,
            source,
            &format!("{} media asset(s) added", added.len()),
        )?;
        Ok((snapshot, added))
    }

    pub fn remove_media_asset(
        &self,
        project_id: &str,
        asset_id: &str,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self
            .project_flows()
            .remove_media_asset(project_id, asset_id)?;
        self.record_sync(
            project_id,
            snapshot.document.revision,
            source,
            "Media asset removed",
        )?;
        Ok(snapshot)
    }

    pub fn render_media_thumbnail(
        &self,
        project_id: &str,
        asset_id: &str,
        max_width: u32,
        max_height: u32,
    ) -> Result<Vec<u8>, CoreError> {
        Ok(self
            .project_flows()
            .render_media_thumbnail(project_id, asset_id, max_width, max_height)?)
    }

    pub fn add_layer(
        &self,
        project_id: &str,
        name: String,
        kind: LayerKind,
        source_path: Option<String>,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self
            .project_flows()
            .add_layer(project_id, name, kind, source_path)?;
        self.record_sync(
            project_id,
            snapshot.document.revision,
            source,
            "Layer added",
        )?;
        Ok(snapshot)
    }

    pub fn add_text_layer(
        &self,
        project_id: &str,
        name: String,
        spec: TextLayerSpec,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self
            .project_flows()
            .add_text_layer(project_id, name, spec)?;
        self.record_sync(
            project_id,
            snapshot.document.revision,
            source,
            "Text layer added",
        )?;
        Ok(snapshot)
    }

    pub fn add_shape_layer(
        &self,
        project_id: &str,
        name: String,
        spec: ShapeLayerSpec,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self
            .project_flows()
            .add_shape_layer(project_id, name, spec)?;
        self.record_sync(
            project_id,
            snapshot.document.revision,
            source,
            "Shape layer added",
        )?;
        Ok(snapshot)
    }

    pub fn duplicate_layer(
        &self,
        project_id: &str,
        layer_id: &str,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self.project_flows().duplicate_layer(project_id, layer_id)?;
        self.record_sync(
            project_id,
            snapshot.document.revision,
            source,
            "Layer duplicated",
        )?;
        Ok(snapshot)
    }

    pub fn remove_layer(
        &self,
        project_id: &str,
        layer_id: &str,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self.project_flows().remove_layer(project_id, layer_id)?;
        self.record_sync(
            project_id,
            snapshot.document.revision,
            source,
            "Layer removed",
        )?;
        Ok(snapshot)
    }

    pub fn rename_layer(
        &self,
        project_id: &str,
        layer_id: &str,
        new_name: String,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self
            .project_flows()
            .rename_layer(project_id, layer_id, new_name)?;
        self.record_sync(
            project_id,
            snapshot.document.revision,
            source,
            "Layer renamed",
        )?;
        Ok(snapshot)
    }

    pub fn set_layer_locked(
        &self,
        project_id: &str,
        layer_id: &str,
        locked: bool,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self
            .project_flows()
            .set_layer_locked(project_id, layer_id, locked)?;
        self.record_sync(
            project_id,
            snapshot.document.revision,
            source,
            "Layer lock updated",
        )?;
        Ok(snapshot)
    }

    pub fn set_layer_transform(
        &self,
        project_id: &str,
        layer_id: &str,
        transform: LayerTransform,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self
            .project_flows()
            .set_layer_transform(project_id, layer_id, transform)?;
        self.record_sync(
            project_id,
            snapshot.document.revision,
            source,
            "Layer transform updated",
        )?;
        Ok(snapshot)
    }

    pub fn add_layer_effect(
        &self,
        project_id: &str,
        layer_id: &str,
        effect: LayerEffectEntry,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self
            .project_flows()
            .add_layer_effect(project_id, layer_id, effect)?;
        self.record_sync(
            project_id,
            snapshot.document.revision,
            source,
            "Layer effect added",
        )?;
        Ok(snapshot)
    }

    pub fn remove_layer_effect(
        &self,
        project_id: &str,
        layer_id: &str,
        effect_id: &str,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self
            .project_flows()
            .remove_layer_effect(project_id, layer_id, effect_id)?;
        self.record_sync(
            project_id,
            snapshot.document.revision,
            source,
            "Layer effect removed",
        )?;
        Ok(snapshot)
    }

    pub fn import_psd(
        &self,
        project_id: &str,
        psd_path: &str,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self.project_flows().import_psd(project_id, psd_path)?;
        self.record_sync(
            project_id,
            snapshot.document.revision,
            source,
            "PSD imported",
        )?;
        Ok(snapshot)
    }

    pub fn update_layer(
        &self,
        project_id: &str,
        layer_id: &str,
        patch: LayerPatch,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self
            .project_flows()
            .update_layer(project_id, layer_id, patch)?;
        self.record_sync(
            project_id,
            snapshot.document.revision,
            source,
            "Layer updated",
        )?;
        Ok(snapshot)
    }

    pub fn reorder_layers(
        &self,
        project_id: &str,
        ordered_layer_ids: &[String],
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self
            .project_flows()
            .reorder_layers(project_id, ordered_layer_ids)?;
        self.record_sync(
            project_id,
            snapshot.document.revision,
            source,
            "Layers reordered",
        )?;
        Ok(snapshot)
    }

    pub fn apply_master_adjustment(
        &self,
        project_id: &str,
        adjustment: ColorAdjustment,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self
            .project_flows()
            .apply_master_adjustment(project_id, adjustment)?;
        self.record_sync(
            project_id,
            snapshot.document.revision,
            source,
            "Master adjustment updated",
        )?;
        Ok(snapshot)
    }

    pub fn apply_crop(
        &self,
        project_id: &str,
        crop: Option<CropRect>,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self.project_flows().apply_crop(project_id, crop)?;
        self.record_sync(
            project_id,
            snapshot.document.revision,
            source,
            "Crop updated",
        )?;
        Ok(snapshot)
    }

    pub fn undo(&self, project_id: &str, source: &str) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self.project_flows().undo(project_id)?;
        self.record_sync(
            project_id,
            snapshot.document.revision,
            source,
            "Undo applied",
        )?;
        Ok(snapshot)
    }

    pub fn redo(&self, project_id: &str, source: &str) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self.project_flows().redo(project_id)?;
        self.record_sync(
            project_id,
            snapshot.document.revision,
            source,
            "Redo applied",
        )?;
        Ok(snapshot)
    }

    pub fn render_project_preview(&self, project_id: &str) -> Result<RenderedPreview, CoreError> {
        let snapshot = self.project_flows().get_project(project_id)?;
        let request = to_pro_render_request(&snapshot.document);
        let rendered = self.render_flows().render_pro_preview(&request)?;
        Ok(rendered.preview)
    }

    pub fn export_project_image(
        &self,
        project_id: &str,
        output_path: &str,
        format: ImageExportFormat,
    ) -> Result<ImageExportResult, CoreError> {
        let snapshot = self.project_flows().get_project(project_id)?;
        let request = to_pro_render_request(&snapshot.document);
        let exported = self
            .render_flows()
            .export_pro_image(&request, output_path, format)?;
        Ok(exported.export)
    }

    pub fn get_photo_histogram(&self, project_id: &str) -> Result<RgbHistogram, CoreError> {
        let snapshot = self.project_flows().get_project(project_id)?;
        let request = to_pro_render_request(&snapshot.document);
        Ok(self.render_flows().analyze_pro_histogram(&request)?)
    }

    pub fn get_timeline(&self, project_id: &str) -> Result<TimelineSequence, CoreError> {
        Ok(self.timeline_flows().get_timeline(project_id)?)
    }

    pub fn add_timeline_track(
        &self,
        project_id: &str,
        id: String,
        name: String,
        kind: TrackKind,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        let seq = self
            .timeline_flows()
            .add_track(project_id, id, name, kind)?;
        self.record_sync(project_id, seq.revision, source, "Timeline track added")?;
        Ok(seq)
    }

    pub fn set_track_state(
        &self,
        project_id: &str,
        track_id: &str,
        patch: TrackStatePatch,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        let seq = self
            .timeline_flows()
            .set_track_state(project_id, track_id, patch)?;
        self.record_sync(project_id, seq.revision, source, "Track state updated")?;
        Ok(seq)
    }

    pub fn add_timeline_clip(
        &self,
        project_id: &str,
        track_id: &str,
        clip: TimelineClip,
        placement_mode: ClipPlacementMode,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        let seq = self
            .timeline_flows()
            .add_clip(project_id, track_id, clip, placement_mode)?;
        self.record_sync(project_id, seq.revision, source, "Timeline clip added")?;
        Ok(seq)
    }

    /// Resolves MediaPool assets or file paths and batch-places them on the
    /// timeline using `placement_mode` (`Append` serially or `Overlay` on auto
    /// non-overlapping upper tracks).
    pub fn append_media_clips(
        &self,
        project_id: &str,
        items: &[AppendMediaClipRequest],
        options: AppendMediaClipsOptions,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        let snapshot = self.project_flows().get_project(project_id)?;
        let image_dur = options
            .default_image_duration_ms
            .unwrap_or(DEFAULT_STILL_CLIP_DURATION_MS);

        let mut inferred_audio = false;
        let mut drafts = Vec::with_capacity(items.len());
        for item in items {
            let asset = item.asset_id.as_deref().and_then(|aid| {
                snapshot
                    .document
                    .media_pool
                    .iter()
                    .find(|asset| asset.id == aid)
            });
            let (source_path, name, probed_dur, is_audio) = if let Some(asset) = asset {
                (
                    asset.path.clone(),
                    item.name.clone().unwrap_or_else(|| asset.name.clone()),
                    asset.duration_ms,
                    asset.kind == MediaAssetKind::Audio,
                )
            } else if let Some(ref path) = item.source_path {
                let fallback_name = std::path::Path::new(path)
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("Clip")
                    .to_string();
                let ext = path
                    .rsplit('.')
                    .next()
                    .map(str::to_ascii_lowercase)
                    .unwrap_or_default();
                let is_aud = matches!(
                    ext.as_str(),
                    "mp3" | "wav" | "flac" | "m4a" | "aac" | "ogg" | "opus"
                );
                (
                    path.clone(),
                    item.name.clone().unwrap_or(fallback_name),
                    None,
                    is_aud,
                )
            } else {
                return Err(CoreError::Project(ProjectError::MediaAssetNotFound(
                    item.asset_id.clone().unwrap_or_default(),
                )));
            };

            if is_audio {
                inferred_audio = true;
            }
            let duration_ms = item.duration_ms.or(probed_dur).unwrap_or(image_dur).max(1);
            drafts.push(BatchClipDraft {
                id: self.id_gen.next_id("clip"),
                name,
                source_path,
                duration_ms,
                source_in_ms: 0,
            });
        }

        let target_track_id = options
            .track_id
            .as_deref()
            .filter(|id| !id.trim().is_empty())
            .unwrap_or(if inferred_audio { "a_bgm" } else { "v1" });

        let seq = self.timeline_flows().append_clips_batch(
            project_id,
            target_track_id,
            drafts,
            options.placement_mode,
            options.start_ms,
        )?;
        self.record_sync(
            project_id,
            seq.revision,
            source,
            &format!("{} clip(s) appended to timeline", items.len()),
        )?;
        Ok(seq)
    }

    pub fn move_timeline_clip(
        &self,
        project_id: &str,
        from_track_id: &str,
        clip_id: &str,
        to_track_id: &str,
        target_start_ms: u32,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        let seq = self.timeline_flows().move_clip(
            project_id,
            from_track_id,
            clip_id,
            to_track_id,
            target_start_ms,
        )?;
        self.record_sync(project_id, seq.revision, source, "Timeline clip moved")?;
        Ok(seq)
    }

    pub fn trim_timeline_clip(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
        patch: ClipTrimPatch,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        let seq = self.timeline_flows().trim_clip(
            project_id,
            track_id,
            clip_id,
            patch.start_ms,
            patch.duration_ms,
            patch.source_in_ms,
        )?;
        self.record_sync(project_id, seq.revision, source, "Timeline clip trimmed")?;
        Ok(seq)
    }

    pub fn split_timeline_clip(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
        split_at_ms: u32,
        right_clip_id: Option<String>,
        source: &str,
    ) -> Result<(TimelineSequence, String), CoreError> {
        let (seq, new_id) = self.timeline_flows().split_clip(
            project_id,
            track_id,
            clip_id,
            split_at_ms,
            right_clip_id,
        )?;
        self.record_sync(project_id, seq.revision, source, "Timeline clip split")?;
        Ok((seq, new_id))
    }

    pub fn remove_timeline_clip(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        let seq = self
            .timeline_flows()
            .remove_clip(project_id, track_id, clip_id)?;
        self.record_sync(project_id, seq.revision, source, "Timeline clip removed")?;
        Ok(seq)
    }

    pub fn update_clip_transform(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
        transform: ClipTransform,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        let seq = self
            .timeline_flows()
            .update_clip_transform(project_id, track_id, clip_id, transform)?;
        self.record_sync(project_id, seq.revision, source, "Clip transform updated")?;
        Ok(seq)
    }

    pub fn update_clip_adjustment(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
        adjustment: ClipColorAdjustment,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        let seq = self
            .timeline_flows()
            .update_clip_adjustment(project_id, track_id, clip_id, adjustment)?;
        self.record_sync(project_id, seq.revision, source, "Clip adjustment updated")?;
        Ok(seq)
    }

    pub fn set_clip_transition(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
        transition: Option<TransitionSpec>,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        let seq = self
            .timeline_flows()
            .set_transition(project_id, track_id, clip_id, transition)?;
        self.record_sync(project_id, seq.revision, source, "Clip transition updated")?;
        Ok(seq)
    }

    pub fn upsert_clip_keyframe(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
        keyframe: KeyframeSpec,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        let seq = self
            .timeline_flows()
            .upsert_clip_keyframe(project_id, track_id, clip_id, keyframe)?;
        self.record_sync(project_id, seq.revision, source, "Clip keyframe updated")?;
        Ok(seq)
    }

    pub fn remove_clip_keyframe(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
        keyframe_id: &str,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        let seq = self.timeline_flows().remove_clip_keyframe(
            project_id,
            track_id,
            clip_id,
            keyframe_id,
        )?;
        self.record_sync(project_id, seq.revision, source, "Clip keyframe removed")?;
        Ok(seq)
    }

    pub fn add_clip_effect(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
        effect: EffectSpec,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        let seq = self
            .timeline_flows()
            .add_clip_effect(project_id, track_id, clip_id, effect)?;
        self.record_sync(project_id, seq.revision, source, "Clip effect added")?;
        Ok(seq)
    }

    pub fn remove_clip_effect(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
        effect_id: &str,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        let seq = self
            .timeline_flows()
            .remove_clip_effect(project_id, track_id, clip_id, effect_id)?;
        self.record_sync(project_id, seq.revision, source, "Clip effect removed")?;
        Ok(seq)
    }

    pub fn upsert_ducking_rule(
        &self,
        project_id: &str,
        rule: DuckingRule,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        let seq = self
            .timeline_flows()
            .upsert_ducking_rule(project_id, rule)?;
        self.record_sync(project_id, seq.revision, source, "Ducking rule updated")?;
        Ok(seq)
    }

    pub fn set_audio_mix_preset(
        &self,
        project_id: &str,
        preset: AudioMixPreset,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        let seq = self
            .timeline_flows()
            .set_audio_mix_preset(project_id, preset)?;
        self.record_sync(project_id, seq.revision, source, "Audio mix preset changed")?;
        Ok(seq)
    }

    pub fn upsert_subtitle_cue(
        &self,
        project_id: &str,
        track_id: &str,
        cue: SubtitleCue,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        let seq = self
            .timeline_flows()
            .upsert_subtitle_cue(project_id, track_id, cue)?;
        self.record_sync(project_id, seq.revision, source, "Subtitle cue updated")?;
        Ok(seq)
    }

    pub fn remove_subtitle_cue(
        &self,
        project_id: &str,
        track_id: &str,
        cue_id: &str,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        let seq = self
            .timeline_flows()
            .remove_subtitle_cue(project_id, track_id, cue_id)?;
        self.record_sync(project_id, seq.revision, source, "Subtitle cue removed")?;
        Ok(seq)
    }

    pub fn import_subtitles_srt(
        &self,
        project_id: &str,
        track_id: &str,
        raw_srt: &str,
        replace_existing: bool,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        let seq = self.timeline_flows().import_subtitles_srt(
            project_id,
            track_id,
            raw_srt,
            replace_existing,
        )?;
        self.record_sync(project_id, seq.revision, source, "Subtitles SRT imported")?;
        Ok(seq)
    }

    pub fn export_subtitles_srt(
        &self,
        project_id: &str,
        track_id: Option<&str>,
    ) -> Result<String, CoreError> {
        Ok(self
            .timeline_flows()
            .export_subtitles_srt(project_id, track_id)?)
    }

    pub fn render_timeline_frame(
        &self,
        project_id: &str,
        time_ms: u32,
        max_width: Option<u32>,
    ) -> Result<RenderedTimelineFrame, CoreError> {
        let bg_hex = self
            .project_flows()
            .get_project(project_id)
            .map(|snap| snap.document.canvas.background_hex)
            .unwrap_or_else(|_| "#141518".to_string());
        Ok(self
            .timeline_flows()
            .render_timeline_frame(project_id, time_ms, max_width, bg_hex)?)
    }

    pub fn export_video(
        &self,
        project_id: &str,
        spec: &VideoExportSpec,
    ) -> Result<VideoExportOutcome, CoreError> {
        Ok(self.timeline_flows().export_video(project_id, spec)?)
    }

    pub fn agent_bridge_status(&self) -> Result<AgentBridgeStatus, CoreError> {
        Ok(self.agent_bridge_flows().status()?)
    }

    pub fn recent_sync_events(&self) -> Result<Vec<AgentSyncEvent>, CoreError> {
        Ok(self.agent_bridge_flows().recent_events()?)
    }

    pub fn list_mcp_tools(&self) -> Vec<McpToolDescriptor> {
        self.agent_bridge_flows().list_mcp_tools()
    }

    fn record_sync(
        &self,
        project_id: &str,
        revision: u32,
        source: &str,
        summary: &str,
    ) -> Result<(), CoreError> {
        self.agent_bridge_flows()
            .publish_sync_event(AgentSyncEvent {
                project_id: project_id.to_string(),
                revision,
                source: source.to_string(),
                summary: summary.to_string(),
                occurred_at: self.clock.now_iso8601(),
            })?;
        Ok(())
    }
}

fn to_pro_render_request(doc: &ProjectDocument) -> ProRenderRequest {
    ProRenderRequest {
        project_id: doc.id.clone(),
        revision: doc.revision,
        width: doc.canvas.width,
        height: doc.canvas.height,
        background_hex: doc.canvas.background_hex.clone(),
        layers: doc
            .layers
            .iter()
            .map(|layer| ProLayerSpec {
                id: layer.id.clone(),
                visible: layer.visible,
                opacity: layer.opacity,
                blend_mode_key: blend_mode_key(layer.blend_mode).to_string(),
                source_path: layer.source_path.clone(),
                adjustment: to_render_adjustment(&layer.adjustment),
                color_preset: None,
                transform: to_render_transform(&layer.transform),
                effects: layer
                    .effects
                    .iter()
                    .filter(|entry| entry.enabled)
                    .map(|entry| to_render_effect(&entry.effect))
                    .collect(),
            })
            .collect(),
        master_adjustment: to_render_adjustment(&doc.master_adjustment),
        master_preset: None,
        crop: doc.crop.as_ref().map(|crop| RenderCropBounds {
            x: crop.x,
            y: crop.y,
            width: crop.width,
            height: crop.height,
        }),
    }
}

fn to_render_transform(transform: &LayerTransform) -> LayerTransformSpec {
    LayerTransformSpec {
        offset_x: transform.offset_x,
        offset_y: transform.offset_y,
        scale_x: transform.scale_x,
        scale_y: transform.scale_y,
        rotation_deg: transform.rotation_deg,
        flip_x: transform.flip_x,
        flip_y: transform.flip_y,
    }
}

fn to_render_effect(effect: &LayerEffectKind) -> LayerEffectSpec {
    match effect {
        LayerEffectKind::Blur { radius } => LayerEffectSpec::GaussianBlur { radius: *radius },
        LayerEffectKind::DropShadow {
            offset_x,
            offset_y,
            blur_radius,
            color_hex,
            opacity,
        } => LayerEffectSpec::DropShadow {
            offset_x: *offset_x,
            offset_y: *offset_y,
            blur_radius: *blur_radius,
            color_hex: color_hex.clone(),
            opacity: *opacity,
        },
        LayerEffectKind::Stroke {
            width,
            color_hex,
            opacity,
        } => LayerEffectSpec::StrokeBorder {
            width_px: *width,
            color_hex: color_hex.clone(),
            opacity: *opacity,
        },
        LayerEffectKind::RoundedMask { corner_radius } => LayerEffectSpec::RoundedMask {
            radius_px: *corner_radius,
        },
    }
}

fn to_render_adjustment(adj: &ColorAdjustment) -> RenderAdjustment {
    RenderAdjustment {
        exposure: adj.exposure,
        contrast: adj.contrast,
        highlights: adj.highlights,
        shadows: adj.shadows,
        saturation: adj.saturation,
        temperature: adj.temperature,
        tint: adj.tint,
        sharpness: adj.sharpness,
        vignette: adj.vignette,
    }
}

fn blend_mode_key(mode: BlendMode) -> &'static str {
    match mode {
        BlendMode::Normal => "normal",
        BlendMode::Multiply => "multiply",
        BlendMode::Screen => "screen",
        BlendMode::Overlay => "overlay",
        BlendMode::Darken => "darken",
        BlendMode::Lighten => "lighten",
    }
}
