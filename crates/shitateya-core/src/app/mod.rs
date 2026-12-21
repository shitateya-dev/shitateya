//! Composition Root for Shitateya.
//!
//! This is the single module allowed to wire concrete feature adapters and
//! translate bounded-context types across `project`, `render`, `timeline`,
//! and `agent_bridge`.

use thiserror::Error;

use crate::features::agent_bridge::adapters::InMemorySyncEventBus;
use crate::features::agent_bridge::application::flows::AgentBridgeFlows;
use crate::features::agent_bridge::domain::{
    AgentBridgeError, AgentBridgeStatus, AgentSyncEvent, McpToolDescriptor,
};
use crate::features::project::adapters::{
    InMemoryProjectRepository, SequentialIdGenerator, SystemClock, WalkingSkeletonPsdImporter,
};
use crate::features::project::application::flows::{LayerPatch, ProjectFlows, ProjectSnapshot};
use crate::features::project::application::ports::ClockPort;
use crate::features::project::domain::{
    BlendMode, CanvasSpec, ColorAdjustment, CropRect, LayerKind, ProjectDocument, ProjectError,
    WorkspaceMode,
};
use crate::features::render::adapters::WalkingSkeletonRenderer;
use crate::features::render::application::flows::RenderFlows;
use crate::features::render::domain::{
    ImageExportFormat, ImageExportResult, RenderAdjustment, RenderCropBounds, RenderError,
    RenderLayerSpec, RenderRequest, RenderedPreview,
};
use crate::features::timeline::adapters::{
    InMemoryTimelineRepository, WalkingSkeletonVideoExporter,
};
use crate::features::timeline::application::flows::TimelineFlows;
use crate::features::timeline::domain::{
    AudioMixPreset, ClipColorAdjustment, ClipTransform, DuckingRule, LyricsCue, TimelineClip,
    TimelineError, TimelineSequence, TrackKind, TransitionSpec, VideoExportOutcome,
    VideoExportSpec,
};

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
    clock: SystemClock,
    id_gen: SequentialIdGenerator,
    renderer: WalkingSkeletonRenderer,
    timeline_repo: InMemoryTimelineRepository,
    video_exporter: WalkingSkeletonVideoExporter,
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
            clock: SystemClock,
            id_gen: SequentialIdGenerator::default(),
            renderer: WalkingSkeletonRenderer,
            timeline_repo: InMemoryTimelineRepository::default(),
            video_exporter: WalkingSkeletonVideoExporter,
            sync_bus: InMemorySyncEventBus::default(),
        }
    }

    pub fn project_flows(&self) -> ProjectFlows<'_> {
        ProjectFlows::new(
            &self.project_repo,
            &self.psd_importer,
            &self.clock,
            &self.id_gen,
        )
    }

    pub fn render_flows(&self) -> RenderFlows<'_> {
        RenderFlows::new(&self.renderer)
    }

    pub fn timeline_flows(&self) -> TimelineFlows<'_> {
        TimelineFlows::new(&self.timeline_repo, &self.video_exporter)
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

    pub fn open_project_from_path(
        &self,
        path: &str,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self.project_flows().open_project_from_path(path)?;
        if self
            .timeline_flows()
            .get_timeline(&snapshot.document.id)
            .is_err()
        {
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

    pub fn save_project_to_path(
        &self,
        project_id: &str,
        path: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        Ok(self
            .project_flows()
            .save_project_to_path(project_id, path)?)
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
        let request = to_render_request(&snapshot.document);
        Ok(self.render_flows().render_preview(&request)?)
    }

    pub fn export_project_image(
        &self,
        project_id: &str,
        output_path: &str,
        format: ImageExportFormat,
    ) -> Result<ImageExportResult, CoreError> {
        let snapshot = self.project_flows().get_project(project_id)?;
        let request = to_render_request(&snapshot.document);
        Ok(self
            .render_flows()
            .export_image(&request, output_path, format)?)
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

    pub fn add_timeline_clip(
        &self,
        project_id: &str,
        track_id: &str,
        clip: TimelineClip,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        let seq = self.timeline_flows().add_clip(project_id, track_id, clip)?;
        self.record_sync(project_id, seq.revision, source, "Timeline clip added")?;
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

    pub fn upsert_lyrics_cue(
        &self,
        project_id: &str,
        track_id: &str,
        cue: LyricsCue,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        let seq = self
            .timeline_flows()
            .upsert_lyrics_cue(project_id, track_id, cue)?;
        self.record_sync(project_id, seq.revision, source, "Lyrics cue updated")?;
        Ok(seq)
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

fn to_render_request(doc: &ProjectDocument) -> RenderRequest {
    RenderRequest {
        project_id: doc.id.clone(),
        revision: doc.revision,
        width: doc.canvas.width,
        height: doc.canvas.height,
        background_hex: doc.canvas.background_hex.clone(),
        layers: doc
            .layers
            .iter()
            .map(|layer| RenderLayerSpec {
                id: layer.id.clone(),
                visible: layer.visible,
                opacity: layer.opacity,
                blend_mode_key: blend_mode_key(layer.blend_mode).to_string(),
                source_path: layer.source_path.clone(),
                adjustment: to_render_adjustment(&layer.adjustment),
            })
            .collect(),
        master_adjustment: to_render_adjustment(&doc.master_adjustment),
        crop: doc.crop.as_ref().map(|crop| RenderCropBounds {
            x: crop.x,
            y: crop.y,
            width: crop.width,
            height: crop.height,
        }),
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
