//! Composition Root for Shitateya.
//!
//! This is the single module allowed to wire concrete feature adapters and
//! translate bounded-context types across `project`, `render`, `timeline`,
//! `presets`, and `agent_bridge`.

mod alpha_matting_bridge;
mod asset_library_bridge;
mod audio_stems_bridge;
mod color_transfer_lut_bridge;
mod content_aware_fill_bridge;
mod edit_history;
mod photo_restoration_bridge;
mod pitch_time_stretch_bridge;
mod preflight;
mod preset_application;
mod preview_cache_bridge;
mod project_assets;
mod scene3d_bridge;
mod scene_presets_bridge;
mod spectral_denoise_bridge;

pub use alpha_matting_bridge::{
    execute_alpha_matting_image_file, AlphaMattingImageReport, AlphaMattingImageRequest,
    AlphaMattingInputFormat, MAX_ENCODED_ALPHA_MATTING_IMAGE_BYTES,
};
pub use audio_stems_bridge::{
    parse_checksheet_format_strict, parse_individual_stem_role_strict,
    parse_stem_ducking_mode_strict, parse_stem_preset_strict, parse_stem_role_strict,
    parse_stem_solo_policy_strict, ProjectStemExportOptions,
};
pub use color_transfer_lut_bridge::{
    execute_color_transfer_lut_file, ColorTransferImageFormat, ColorTransferLutFileReport,
    ColorTransferLutFileRequest, MAX_ENCODED_COLOR_TRANSFER_IMAGE_BYTES,
};
pub use content_aware_fill_bridge::{
    execute_content_aware_fill_image, ContentAwareFillImageReport, ContentAwareFillImageRequest,
    ContentAwareFillRect,
};
pub use photo_restoration_bridge::{
    execute_photo_restoration_file, PhotoRestorationFileReport, PhotoRestorationFileRequest,
    PhotoRestoreImageFormat, PhotoRestorePreset, MAX_ENCODED_PHOTO_BYTES,
};
pub use pitch_time_stretch_bridge::{
    execute_pitch_time_stretch_file, PitchTimeMode, PitchTimeStretchFileReport,
    PitchTimeStretchFileRequest, PitchTimeWavBitDepth, MAX_PITCH_TIME_WAV_FILE_BYTES,
};

pub use preset_application::{AppliedPresetItem, ClipPresetApplicationOutcome, SkippedPresetItem};
pub use scene_presets_bridge::{ScenePresetApplicationOutcome, SubtitleDefaultPresetOutcome};
pub use spectral_denoise_bridge::{
    execute_restore_voice_audio_file, RestoreVoiceAudioFileReport, RestoreVoiceAudioFileRequest,
    RestoreWavBitDepth, MAX_RESTORE_WAV_FILE_BYTES,
};

use std::path::PathBuf;
use std::sync::Arc;

use asset_library_bridge::{AppProjectAssetImporter, Scene3dLibraryInspector};
use edit_history::{ProjectEditHistoryStore, UndoEntry};
use preset_application::build_clip_preset_patch;
use scene3d_bridge::{Scene3dAwareMediaProbe, Scene3dRenderBridge};

use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::features::agent_bridge::adapters::InMemorySyncEventBus;
use crate::features::agent_bridge::application::flows::AgentBridgeFlows;
use crate::features::agent_bridge::domain::{
    AgentBridgeError, AgentBridgeStatus, AgentSyncEvent, McpToolDescriptor,
};
use crate::features::asset_library::adapters::{FsAssetLibraryStore, SystemLibraryClock};
use crate::features::asset_library::application::flows::AssetLibraryFlows;
use crate::features::asset_library::domain::{
    AssetLibraryEntry, AssetLibraryError, AssetLibraryPort, AssetLibraryQuery,
    ImportedLibraryAsset, SaveAssetToLibraryRequest, UpdateAssetLibraryEntryRequest,
};
use crate::features::audio_dsp::domain::AudioDspError;
use crate::features::presets::adapters::{
    InMemoryPresetStore, InMemoryScenePresetStore, JsonFilePresetStore, JsonFileScenePresetStore,
};
use crate::features::presets::application::flows::{
    PresetLibraryFlows, PresetSearchQuery, ScenePresetFlows,
};
use crate::features::presets::application::ports::{PresetStorePort, ScenePresetStorePort};
use crate::features::presets::domain::{
    CreativePreset, CustomMacroInput, PresetError, PresetTuningOverrides,
};
use crate::features::project::adapters::{
    FsProjectHubStore, InMemoryProjectRepository, LocalAssetFileStore, SequentialIdGenerator,
    SystemClock, WalkingSkeletonPsdImporter,
};
use crate::features::project::application::flows::hub::ProjectHubFlows;
use crate::features::project::application::flows::{LayerPatch, ProjectFlows, ProjectSnapshot};
use crate::features::project::application::ports::{
    ClockPort, IdGeneratorPort, ProjectRepositoryPort,
};
use crate::features::project::domain::hub::{DialogDirs, DialogKind, ProjectHubSnapshot};
use crate::features::project::domain::{
    format_corrupt_project_file_error, BlendMode, BrushStrokeMode, CanvasSelection, CanvasSpec,
    ColorAdjustment, ColorWheelsSpec, CropRect, HslAdjustment, HslBandAdjustment, LayerBrushStroke,
    LayerEffectEntry, LayerEffectKind, LayerKind, LayerTransform, LevelsAdjustment, LevelsChannel,
    MediaAsset, MediaAssetKind, Model3dLayerEnvironmentPreset, Model3dLayerPatch, Model3dLayerSpec,
    ProductionDeliverableKind, ProjectDocument, ProjectError, ProjectToneCurve,
    SelectionShape as ProjectSelectionShape, SeriesEpisodeRecord, SeriesRecord, ShapeKind,
    ShapeLayerPatch, ShapeLayerSpec, TextAlign, TextLayerPatch, TextLayerSpec, WorkspaceMode,
};
use crate::features::render::adapters::{
    resolve_photo_text_font as resolve_photo_text_font_adapter, InMemoryCompositeFrameCache,
    SystemFontTextRasterizer, WalkingSkeletonRenderer,
};
use crate::features::render::application::flows::RenderFlows;
use crate::features::render::domain::{
    build_channel_lut, BrushPoint, BrushStrokeSpec, BrushTarget, CurvePoint, DecodedLayerImage,
    ExportComparisonRequest, ExportComparisonResult, ImageExportFormat, ImageExportOptions,
    ImageExportResult, LayerEffectSpec, LayerTransformSpec, Model3dLayerRenderSpec,
    Model3dRenderEnvPreset, ProLayerSpec, PsdExportResult, RenderAdjustment, RenderCropBounds,
    RenderError, RenderHslAdjustment, RenderHslBandAdjustment, RenderLevelsAdjustment,
    RenderLevelsChannel, RenderedPreview, RetouchLayerSpec, RetouchRenderRequest, RgbHistogram,
    SelectionShape as RenderSelectionShape, SelectionSpec, ShapeKindSpec, ShapeRenderSpec,
    TextAlignSpec, TextRenderSpec, ToneCurveSpec, VectorContentSpec, VectorLayerSpec,
};
use crate::features::timeline::adapters::{
    decode_audio_file_pcm as decode_audio_file_pcm_adapter,
    export_timeline_png_sequence as export_timeline_png_sequence_adapter,
    resolve_subtitle_font as resolve_subtitle_font_adapter,
    resolve_subtitle_font_with_weight as resolve_subtitle_font_with_weight_adapter,
    scan_png_sequence_directory as scan_png_sequence_directory_adapter,
    validate_image_sequence_files_exist, BeatDetectionAdapter, FfmpegAudioClipDecoder,
    FfmpegMotionAnalyzer, FfprobeFrameRateProbe, InMemoryTimelineRepository,
    Model3dAwareTimelineFrameRenderer, PreviewCacheManager, WalkingSkeletonVideoExporter,
};
use crate::features::timeline::application::flows::{
    BatchClipDraft, TimelineFlows, TrackStatePatch,
};
use crate::features::timeline::domain::{
    AdjustmentClip, AudioMixPreset, AudioSplitEdit, BeatDetectionOptions, ClipAudioDspSpec,
    ClipColorAdjustment, ClipFitMode, ClipPlacementMode, ClipSceneSettingRefs, ClipTransform,
    CompoundClipDefinition, CompoundClipImpactSummary, CompoundClipSelectionRef,
    CompoundInstanceMeta, CreateCompoundClipSpec, DecodedClipAudio, DetectedBeats, DuckingRule,
    DuplicateCompoundIndependentSpec, EffectSpec, ExportedVideoVariantResult, GapPolicy,
    ImageSequenceClipSpec, KeyframeSpec, Model3dClipMotionPatch, Model3dClipSpec, NestedClipPatch,
    PlaceCompoundReferenceSpec, PngSequenceExportOutcome, PngSequenceExportSpec, RationalFps,
    RenderedAudioChunk, RenderedTimelineFrame, SpeedRampSpec, StyledTransitionSpec, SubtitleCue,
    TimelineClip, TimelineError, TimelineFrameImageFormat, TimelineMarker, TimelineSequence,
    TrackKind, TransitionSpec, VideoEncodingSettings, VideoExportOutcome, VideoExportProgress,
    VideoExportSpec, VideoVariantTargetSpec,
};
use crate::shared::font_catalog::FontResolution;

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
    pub start_frame: Option<u64>,
    pub duration_frames: Option<u64>,
    pub source_in_frame: Option<u64>,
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
    Preset(#[from] PresetError),
    #[error(transparent)]
    AgentBridge(#[from] AgentBridgeError),
    #[error(transparent)]
    AssetLibrary(#[from] AssetLibraryError),
    #[error(transparent)]
    AudioDsp(#[from] AudioDspError),
}

fn default_preset_store_dir() -> PathBuf {
    if let Ok(explicit) = std::env::var("SHITATEYA_PRESETS_DIR") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    if let Ok(xdg_data) = std::env::var("XDG_DATA_HOME") {
        let trimmed = xdg_data.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed).join("shitateya").join("presets");
        }
    }
    if let Ok(home) = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")) {
        let trimmed = home.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed)
                .join(".local")
                .join("share")
                .join("shitateya")
                .join("presets");
        }
    }
    std::env::temp_dir().join("shitateya").join("presets")
}

pub struct ShitateyaApp {
    project_repo: InMemoryProjectRepository,
    project_hub_store: FsProjectHubStore,
    psd_importer: WalkingSkeletonPsdImporter,
    media_probe: Scene3dAwareMediaProbe,
    asset_files: LocalAssetFileStore,
    clock: SystemClock,
    id_gen: SequentialIdGenerator,
    renderer: WalkingSkeletonRenderer,
    text_rasterizer: SystemFontTextRasterizer,
    composite_cache: InMemoryCompositeFrameCache,
    scene3d_bridge: Arc<Scene3dRenderBridge>,
    timeline_repo: InMemoryTimelineRepository,
    video_exporter: WalkingSkeletonVideoExporter,
    frame_renderer: Model3dAwareTimelineFrameRenderer,
    preview_cache: PreviewCacheManager,
    frame_rate_probe: FfprobeFrameRateProbe,
    audio_decoder: Arc<FfmpegAudioClipDecoder>,
    beat_detector: BeatDetectionAdapter,
    motion_analyzer: FfmpegMotionAnalyzer,
    preset_store: Box<dyn PresetStorePort>,
    scene_preset_store: Box<dyn ScenePresetStorePort>,
    asset_library_store: Box<dyn AssetLibraryPort>,
    asset_library_clock: SystemLibraryClock,
    asset_library_inspector: Scene3dLibraryInspector,
    sync_bus: InMemorySyncEventBus,
    edit_history: ProjectEditHistoryStore,
}

impl Default for ShitateyaApp {
    fn default() -> Self {
        Self::new()
    }
}

impl ShitateyaApp {
    pub fn new() -> Self {
        Self::with_preset_dir(default_preset_store_dir())
    }

    pub fn with_in_memory_presets() -> Self {
        Self::with_preset_stores(
            Box::new(InMemoryPresetStore::default()),
            Box::new(InMemoryScenePresetStore::default()),
        )
    }

    pub fn with_preset_dir(root_dir: impl Into<PathBuf>) -> Self {
        let dir = root_dir.into();
        let scenes_dir = dir.join("scenes");
        Self::with_preset_stores(
            Box::new(JsonFilePresetStore::new(dir)),
            Box::new(JsonFileScenePresetStore::new(scenes_dir)),
        )
    }

    pub fn with_asset_library_dir(mut self, root_dir: impl Into<PathBuf>) -> Self {
        self.asset_library_store = Box::new(FsAssetLibraryStore::with_root_dir(root_dir));
        self
    }

    pub fn with_project_hub_paths(
        mut self,
        config_path: Option<PathBuf>,
        default_projects_dir: Option<PathBuf>,
    ) -> Self {
        self.project_hub_store =
            FsProjectHubStore::with_overrides(config_path, default_projects_dir);
        self
    }

    pub fn with_preview_cache_dir(mut self, root_dir: impl Into<PathBuf>) -> Self {
        self.preview_cache = PreviewCacheManager::new(root_dir)
            .with_model3d_renderer(Arc::clone(&self.scene3d_bridge) as _);
        self
    }

    pub fn with_preview_cache_max_bytes(mut self, max_bytes: u64) -> Self {
        self.preview_cache = PreviewCacheManager::new(self.preview_cache.root_dir().to_path_buf())
            .with_model3d_renderer(Arc::clone(&self.scene3d_bridge) as _)
            .with_max_bytes_per_project(max_bytes);
        self
    }

    pub fn with_preset_store(preset_store: Box<dyn PresetStorePort>) -> Self {
        Self::with_preset_stores(preset_store, Box::new(InMemoryScenePresetStore::default()))
    }

    pub fn with_preset_stores(
        preset_store: Box<dyn PresetStorePort>,
        scene_preset_store: Box<dyn ScenePresetStorePort>,
    ) -> Self {
        let audio_decoder = Arc::new(FfmpegAudioClipDecoder::new());
        let scene3d_bridge = Arc::new(Scene3dRenderBridge::default());
        let asset_library_inspector = Scene3dLibraryInspector::new(Arc::clone(&scene3d_bridge));
        Self {
            project_repo: InMemoryProjectRepository::default(),
            project_hub_store: FsProjectHubStore::new(),
            psd_importer: WalkingSkeletonPsdImporter::default(),
            media_probe: Scene3dAwareMediaProbe::new(Arc::clone(&scene3d_bridge)),
            asset_files: LocalAssetFileStore::default(),
            clock: SystemClock,
            id_gen: SequentialIdGenerator::default(),
            renderer: WalkingSkeletonRenderer,
            text_rasterizer: SystemFontTextRasterizer,
            composite_cache: InMemoryCompositeFrameCache::default(),
            timeline_repo: InMemoryTimelineRepository::default(),
            video_exporter: WalkingSkeletonVideoExporter::with_audio_decoder(Arc::clone(
                &audio_decoder,
            ))
            .with_model3d_renderer(Arc::clone(&scene3d_bridge) as _),
            frame_renderer: Model3dAwareTimelineFrameRenderer::with_model3d_renderer(Arc::clone(
                &scene3d_bridge,
            )
                as _),
            preview_cache: PreviewCacheManager::default()
                .with_model3d_renderer(Arc::clone(&scene3d_bridge) as _),
            scene3d_bridge,
            frame_rate_probe: FfprobeFrameRateProbe,
            audio_decoder,
            beat_detector: BeatDetectionAdapter,
            motion_analyzer: FfmpegMotionAnalyzer,
            preset_store,
            scene_preset_store,
            asset_library_store: Box::new(FsAssetLibraryStore::from_env_or_default()),
            asset_library_clock: SystemLibraryClock::default(),
            asset_library_inspector,
            sync_bus: InMemorySyncEventBus::default(),
            edit_history: ProjectEditHistoryStore::default(),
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

    pub fn project_hub_flows(&self) -> ProjectHubFlows<'_> {
        ProjectHubFlows::new(&self.project_hub_store, &self.clock, &self.id_gen)
    }

    pub fn get_project_hub(&self) -> Result<ProjectHubSnapshot, CoreError> {
        Ok(self.project_hub_flows().get_snapshot()?)
    }

    pub fn default_projects_dir(&self) -> Result<String, CoreError> {
        let (dir, _) = self.project_hub_flows().default_projects_dir()?;
        Ok(dir)
    }

    pub fn set_default_projects_dir(&self, dir: &str) -> Result<ProjectHubSnapshot, CoreError> {
        Ok(self.project_hub_flows().set_default_projects_dir(dir)?)
    }

    pub fn add_registered_project_folder(
        &self,
        path: &str,
        label: Option<&str>,
    ) -> Result<ProjectHubSnapshot, CoreError> {
        Ok(self
            .project_hub_flows()
            .add_registered_folder(path, label)?)
    }

    pub fn remove_registered_project_folder(
        &self,
        folder_id_or_path: &str,
    ) -> Result<ProjectHubSnapshot, CoreError> {
        Ok(self
            .project_hub_flows()
            .remove_registered_folder(folder_id_or_path)?)
    }

    pub fn record_recent_project(
        &self,
        path: &str,
        title: &str,
    ) -> Result<ProjectHubSnapshot, CoreError> {
        Ok(self
            .project_hub_flows()
            .record_recent_project(path, title)?)
    }

    pub fn get_dialog_dir(&self, kind: DialogKind) -> Result<Option<String>, CoreError> {
        Ok(self.project_hub_flows().get_dialog_dir(kind)?)
    }

    pub fn set_dialog_dir(&self, kind: DialogKind, dir: &str) -> Result<DialogDirs, CoreError> {
        Ok(self.project_hub_flows().set_dialog_dir(kind, dir)?)
    }

    pub fn resolve_new_project_save_path(
        &self,
        requested_path: Option<&str>,
        project_name: &str,
    ) -> Result<String, CoreError> {
        Ok(self
            .project_hub_flows()
            .resolve_new_project_save_path(requested_path, project_name)?)
    }

    pub fn create_series(
        &self,
        title: &str,
    ) -> Result<(SeriesRecord, ProjectHubSnapshot), CoreError> {
        Ok(self.project_hub_flows().create_series(title)?)
    }

    pub fn rename_series(
        &self,
        series_id: &str,
        new_title: &str,
    ) -> Result<ProjectHubSnapshot, CoreError> {
        Ok(self
            .project_hub_flows()
            .rename_series(series_id, new_title)?)
    }

    pub fn add_series_episode(
        &self,
        series_id: &str,
        title: &str,
        episode_number: Option<u32>,
    ) -> Result<(SeriesEpisodeRecord, ProjectHubSnapshot), CoreError> {
        Ok(self
            .project_hub_flows()
            .add_series_episode(series_id, title, episode_number)?)
    }

    pub fn rename_series_episode(
        &self,
        series_id: &str,
        episode_id: &str,
        new_title: &str,
    ) -> Result<ProjectHubSnapshot, CoreError> {
        Ok(self
            .project_hub_flows()
            .rename_series_episode(series_id, episode_id, new_title)?)
    }

    pub fn reorder_series_episodes(
        &self,
        series_id: &str,
        ordered_episode_ids: &[String],
    ) -> Result<ProjectHubSnapshot, CoreError> {
        Ok(self
            .project_hub_flows()
            .reorder_series_episodes(series_id, ordered_episode_ids)?)
    }

    pub fn rename_project(
        &self,
        project_id: &str,
        new_name: &str,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self.project_flows().rename_project(project_id, new_name)?;
        self.finish_project_edit(project_id, snapshot, source, "Project renamed")
    }

    pub fn assign_project_production(
        &self,
        project_id: &str,
        series_id: Option<&str>,
        episode_id: Option<&str>,
        deliverable_kind: ProductionDeliverableKind,
        share_series_settings: bool,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let current = self.project_flows().get_project(project_id)?;
        let existing_uid = current
            .document
            .production_context
            .as_ref()
            .map(|ctx| ctx.production_uid.as_str());
        let next_context = self.project_hub_flows().build_project_production_context(
            existing_uid,
            series_id,
            episode_id,
            deliverable_kind,
            share_series_settings,
        )?;
        let snapshot = self
            .project_flows()
            .set_production_context(project_id, next_context)?;
        self.finish_project_edit(
            project_id,
            snapshot,
            source,
            "Production membership updated",
        )
    }

    /// Updates a saved `.sht` project file's series/episode/deliverable membership
    /// in place while preserving its immutable `production_uid` and all layer/timeline data.
    pub fn assign_project_file_production(
        &self,
        path: &str,
        series_id: Option<&str>,
        episode_id: Option<&str>,
        deliverable_kind: ProductionDeliverableKind,
        share_series_settings: bool,
    ) -> Result<ProjectHubSnapshot, CoreError> {
        let trimmed_path = path.trim();
        let raw = self.project_flows().load_raw_bundle(trimmed_path)?;
        let mut bundle: ShtProjectBundle = serde_json::from_str(&raw).map_err(|err| {
            CoreError::Project(ProjectError::Storage(format_corrupt_project_file_error(
                trimmed_path,
                &err.to_string(),
            )))
        })?;
        let existing_uid = bundle
            .document
            .production_context
            .as_ref()
            .map(|ctx| ctx.production_uid.clone());
        let next_context = self.project_hub_flows().build_project_production_context(
            existing_uid.as_deref(),
            series_id,
            episode_id,
            deliverable_kind,
            share_series_settings,
        )?;
        bundle
            .document
            .set_production_context(next_context.clone())?;
        bundle.document.touch(self.clock.now_iso8601());
        bundle.document.validate()?;

        let serialized = serde_json::to_string_pretty(&bundle).map_err(|err| {
            CoreError::Project(ProjectError::Storage(format!("Serialize failed: {err}")))
        })?;
        self.project_repo
            .save_raw_bundle_to_path(&serialized, trimmed_path)?;

        // Sync currently loaded in-memory copy if this exact document is already open.
        if self
            .project_flows()
            .get_project(&bundle.document.id)
            .is_ok()
        {
            let _ = self
                .project_flows()
                .set_production_context(&bundle.document.id, next_context);
        }

        self.get_project_hub()
    }

    pub fn render_flows(&self) -> RenderFlows<'_> {
        RenderFlows::new(&self.renderer, &self.text_rasterizer)
            .with_composite_cache(&self.composite_cache)
            .with_model3d_rasterizer(self.scene3d_bridge.as_ref())
    }

    pub fn timeline_flows(&self) -> TimelineFlows<'_> {
        TimelineFlows::new(
            &self.timeline_repo,
            &self.video_exporter,
            &self.frame_renderer,
        )
        .with_frame_rate_probe(&self.frame_rate_probe)
        .with_audio_decoder(self.audio_decoder.as_ref())
    }

    pub fn preset_flows(&self) -> PresetLibraryFlows<'_> {
        PresetLibraryFlows::new(self.preset_store.as_ref())
    }

    pub fn scene_preset_flows(&self) -> ScenePresetFlows<'_> {
        ScenePresetFlows::new(self.scene_preset_store.as_ref())
    }

    pub fn agent_bridge_flows(&self) -> AgentBridgeFlows<'_> {
        AgentBridgeFlows::new(&self.sync_bus)
    }

    pub fn asset_library_flows(&self) -> AssetLibraryFlows<'_> {
        AssetLibraryFlows::new(self.asset_library_store.as_ref(), &self.asset_library_clock)
            .with_inspector(&self.asset_library_inspector)
    }

    pub fn save_asset_to_library(
        &self,
        request: SaveAssetToLibraryRequest,
    ) -> Result<AssetLibraryEntry, CoreError> {
        Ok(self.asset_library_flows().save_asset(request)?)
    }

    pub fn search_asset_library(
        &self,
        query: &AssetLibraryQuery,
    ) -> Result<Vec<AssetLibraryEntry>, CoreError> {
        Ok(self.asset_library_flows().search_assets(query)?)
    }

    pub fn get_asset_library_entry(&self, entry_id: &str) -> Result<AssetLibraryEntry, CoreError> {
        Ok(self.asset_library_flows().get_entry(entry_id)?)
    }

    pub fn update_asset_library_entry(
        &self,
        request: UpdateAssetLibraryEntryRequest,
    ) -> Result<AssetLibraryEntry, CoreError> {
        Ok(self.asset_library_flows().update_entry(request)?)
    }

    pub fn delete_asset_library_entry(&self, entry_id: &str) -> Result<(), CoreError> {
        Ok(self.asset_library_flows().delete_entry(entry_id)?)
    }

    pub fn resolve_asset_library_asset_path(
        &self,
        entry: &AssetLibraryEntry,
    ) -> Result<String, CoreError> {
        Ok(self.asset_library_flows().resolve_asset_path(entry)?)
    }

    /// Looks up a registered Shared Asset Library entry by ID and returns its
    /// validated local file path (canonical containment enforced by the store).
    pub fn resolve_asset_library_file_by_id(
        &self,
        entry_id: &str,
    ) -> Result<(AssetLibraryEntry, PathBuf), CoreError> {
        let entry = self.get_asset_library_entry(entry_id)?;
        let path_str = self.resolve_asset_library_asset_path(&entry)?;
        let path = PathBuf::from(path_str);
        if !path.is_file() {
            return Err(CoreError::AssetLibrary(AssetLibraryError::NotFound(
                entry_id.to_string(),
            )));
        }
        Ok((entry, path))
    }

    pub fn resolve_asset_library_thumbnail_path(
        &self,
        entry: &AssetLibraryEntry,
    ) -> Result<Option<String>, CoreError> {
        Ok(self.asset_library_flows().resolve_thumbnail_path(entry)?)
    }

    pub fn read_asset_library_thumbnail(
        &self,
        entry_id: &str,
    ) -> Result<Option<Vec<u8>>, CoreError> {
        Ok(self.asset_library_flows().read_thumbnail_bytes(entry_id)?)
    }

    pub fn import_library_asset_to_project(
        &self,
        project_id: &str,
        entry_id: &str,
        source: &str,
    ) -> Result<(ImportedLibraryAsset, ProjectSnapshot), CoreError> {
        let importer = AppProjectAssetImporter::new(self);
        let imported = self
            .asset_library_flows()
            .import_into_project(project_id, entry_id, source, &importer)?;
        let snapshot = self.get_project(&imported.project_id)?;
        Ok((imported, snapshot))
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
        self.edit_history.reset(&snapshot.document.id);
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
        let mut bundle: ShtProjectBundle = serde_json::from_str(&raw).map_err(|err| {
            CoreError::Project(ProjectError::Storage(format_corrupt_project_file_error(
                path,
                &err.to_string(),
            )))
        })?;
        self.resolve_bundle_assets(&mut bundle, path)?;
        if let Some(ref mut ctx) = bundle.document.production_context {
            let _ = self.project_hub_flows().reconcile_context(ctx);
        }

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

        self.edit_history.reset(&snapshot.document.id);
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

        let mut bundle = ShtProjectBundle {
            format: SHT_FORMAT_MAGIC.to_string(),
            format_version: SHT_FORMAT_VERSION,
            document: snapshot.document,
            timeline: Some(timeline),
        };
        self.make_bundle_assets_portable(&mut bundle, path)?;
        let serialized = serde_json::to_string_pretty(&bundle).map_err(|err| {
            CoreError::Project(ProjectError::Storage(format!("Serialize failed: {err}")))
        })?;
        let saved = self
            .project_flows()
            .save_raw_bundle(project_id, &serialized, path)?;
        Ok(self.with_history_flags(project_id, saved))
    }

    pub fn get_project(&self, project_id: &str) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self.project_flows().get_project(project_id)?;
        Ok(self.with_history_flags(project_id, snapshot))
    }

    pub fn set_workspace(
        &self,
        project_id: &str,
        workspace: WorkspaceMode,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self.project_flows().set_workspace(project_id, workspace)?;
        self.finish_project_edit(project_id, snapshot, source, "Workspace switched")
    }

    /// Updates project canvas & timeline resolution, FPS, and optional background color mid-edit.
    /// Both `ProjectDocument` and `TimelineSequence` are updated atomically and undo/redo restores both.
    pub fn update_project_settings(
        &self,
        project_id: &str,
        width: u32,
        height: u32,
        fps: u32,
        background_hex: Option<String>,
        source: &str,
    ) -> Result<(ProjectSnapshot, TimelineSequence), CoreError> {
        let before_timeline = self.timeline_flows().get_timeline(project_id)?;
        let rate = if fps == 0 {
            return Err(CoreError::Timeline(
                crate::features::timeline::domain::TimelineError::InvalidSpec(
                    "Frame rate must be at least 1 fps (got 0)".to_string(),
                ),
            ));
        } else if before_timeline.rational_fps().nominal_int_fps() == fps
            && before_timeline.fps_num.is_some()
        {
            before_timeline.rational_fps()
        } else {
            RationalFps::from_integer(fps)
        };
        self.update_project_settings_rational(
            project_id,
            width,
            height,
            rate,
            before_timeline.drop_frame_timecode,
            background_hex,
            source,
        )
    }

    /// Updates project canvas & timeline resolution, exact rational delivery FPS
    /// (e.g. `24000/1001`, `30000/1001`, `24/1`), Drop-Frame mode, and optional background color mid-edit.
    #[allow(clippy::too_many_arguments)]
    pub fn update_project_settings_rational(
        &self,
        project_id: &str,
        width: u32,
        height: u32,
        rate: RationalFps,
        drop_frame: bool,
        background_hex: Option<String>,
        source: &str,
    ) -> Result<(ProjectSnapshot, TimelineSequence), CoreError> {
        let normalized = RationalFps::new(rate.num, rate.den).map_err(CoreError::Timeline)?;
        let nominal_fps = normalized.nominal_int_fps();
        let before_timeline = self.timeline_flows().get_timeline(project_id)?;
        let snapshot = self.project_flows().update_project_settings(
            project_id,
            width,
            height,
            nominal_fps,
            background_hex,
        )?;
        let after_timeline = match self
            .timeline_flows()
            .update_timeline_settings_rational(project_id, width, height, normalized, drop_frame)
        {
            Ok(seq) => seq,
            Err(err) => {
                let _ = self.project_flows().undo(project_id);
                return Err(CoreError::Timeline(err));
            }
        };
        self.edit_history.record_project_and_timeline_edit(
            project_id,
            before_timeline,
            after_timeline.clone(),
        );
        let snapshot = self.with_history_flags(project_id, snapshot);
        self.record_sync(
            project_id,
            snapshot.document.revision,
            source,
            &format!(
                "Project settings updated ({width}x{height} @ {})",
                normalized.display_label()
            ),
        )?;
        Ok((snapshot, after_timeline))
    }

    /// Records or clears the original capture frame rate for a clip on the timeline.
    pub fn set_clip_source_fps(
        &self,
        project_id: &str,
        clip_id: &str,
        rate: Option<RationalFps>,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        let before = self.timeline_flows().get_timeline(project_id)?;
        let after = self
            .timeline_flows()
            .set_clip_source_fps(project_id, clip_id, rate)?;
        self.edit_history
            .record_timeline_edit(project_id, before, after.clone());
        let label = match rate {
            Some(r) => format!("Clip source FPS updated ({clip_id}: {})", r.display_label()),
            None => format!("Clip source FPS cleared ({clip_id})"),
        };
        self.record_sync(project_id, after.revision, source, &label)?;
        Ok(after)
    }

    pub fn add_media_assets(
        &self,
        project_id: &str,
        paths: &[String],
        source: &str,
    ) -> Result<(ProjectSnapshot, Vec<MediaAsset>), CoreError> {
        let (snapshot, added) = self.project_flows().add_media_assets(project_id, paths)?;
        let snapshot = self.finish_project_edit(
            project_id,
            snapshot,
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
        self.finish_project_edit(project_id, snapshot, source, "Media asset removed")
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
        self.finish_project_edit(project_id, snapshot, source, "Layer added")
    }

    pub fn add_solid_fill_layer(
        &self,
        project_id: &str,
        name: String,
        fill_hex: String,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self
            .project_flows()
            .add_solid_fill_layer(project_id, name, fill_hex)?;
        self.finish_project_edit(project_id, snapshot, source, "Solid fill layer added")
    }

    pub fn add_model3d_layer(
        &self,
        project_id: &str,
        name: String,
        source_path: String,
        spec: Model3dLayerSpec,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot =
            self.project_flows()
                .add_model3d_layer(project_id, name, source_path, spec)?;
        self.finish_project_edit(project_id, snapshot, source, "3D model layer added")
    }

    pub fn update_model3d_layer(
        &self,
        project_id: &str,
        layer_id: &str,
        patch: Model3dLayerPatch,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self
            .project_flows()
            .update_model3d_layer(project_id, layer_id, patch)?;
        self.finish_project_edit(project_id, snapshot, source, "3D model layer updated")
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
        self.finish_project_edit(project_id, snapshot, source, "Text layer added")
    }

    pub fn add_shape_layer(
        &self,
        project_id: &str,
        name: String,
        spec: ShapeLayerSpec,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        self.add_shape_layer_at(project_id, name, spec, None, None, source)
    }

    pub fn add_shape_layer_at(
        &self,
        project_id: &str,
        name: String,
        spec: ShapeLayerSpec,
        x: Option<f64>,
        y: Option<f64>,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self
            .project_flows()
            .add_shape_layer_at(project_id, name, spec, x, y)?;
        self.finish_project_edit(project_id, snapshot, source, "Shape layer added")
    }

    pub fn update_text_layer(
        &self,
        project_id: &str,
        layer_id: &str,
        patch: TextLayerPatch,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self
            .project_flows()
            .update_text_layer(project_id, layer_id, patch)?;
        self.finish_project_edit(project_id, snapshot, source, "Text layer updated")
    }

    pub fn update_shape_layer(
        &self,
        project_id: &str,
        layer_id: &str,
        patch: ShapeLayerPatch,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self
            .project_flows()
            .update_shape_layer(project_id, layer_id, patch)?;
        self.finish_project_edit(project_id, snapshot, source, "Shape layer updated")
    }

    pub fn duplicate_layer(
        &self,
        project_id: &str,
        layer_id: &str,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self.project_flows().duplicate_layer(project_id, layer_id)?;
        self.finish_project_edit(project_id, snapshot, source, "Layer duplicated")
    }

    pub fn remove_layer(
        &self,
        project_id: &str,
        layer_id: &str,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self.project_flows().remove_layer(project_id, layer_id)?;
        self.finish_project_edit(project_id, snapshot, source, "Layer removed")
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
        self.finish_project_edit(project_id, snapshot, source, "Layer renamed")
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
        self.finish_project_edit(project_id, snapshot, source, "Layer lock updated")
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
        self.finish_project_edit(project_id, snapshot, source, "Layer transform updated")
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
        self.finish_project_edit(project_id, snapshot, source, "Layer effect added")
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
        self.finish_project_edit(project_id, snapshot, source, "Layer effect removed")
    }

    pub fn import_psd(
        &self,
        project_id: &str,
        psd_path: &str,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self.project_flows().import_psd(project_id, psd_path)?;
        self.finish_project_edit(project_id, snapshot, source, "PSD imported")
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
        self.finish_project_edit(project_id, snapshot, source, "Layer updated")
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
        self.finish_project_edit(project_id, snapshot, source, "Layers reordered")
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
        self.finish_project_edit(project_id, snapshot, source, "Master adjustment updated")
    }

    pub fn apply_crop(
        &self,
        project_id: &str,
        crop: Option<CropRect>,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self.project_flows().apply_crop(project_id, crop)?;
        self.finish_project_edit(project_id, snapshot, source, "Crop updated")
    }

    pub fn set_tone_curve(
        &self,
        project_id: &str,
        tone_curve: ProjectToneCurve,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self
            .project_flows()
            .set_tone_curve(project_id, tone_curve)?;
        self.finish_project_edit(project_id, snapshot, source, "Tone curve updated")
    }

    pub fn set_color_wheels(
        &self,
        project_id: &str,
        color_wheels: ColorWheelsSpec,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self
            .project_flows()
            .set_color_wheels(project_id, color_wheels)?;
        self.finish_project_edit(project_id, snapshot, source, "Color wheels updated")
    }

    pub fn set_selection(
        &self,
        project_id: &str,
        selection: CanvasSelection,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self.project_flows().set_selection(project_id, selection)?;
        self.finish_project_edit(project_id, snapshot, source, "Canvas selection updated")
    }

    pub fn clear_selection(
        &self,
        project_id: &str,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self.project_flows().clear_selection(project_id)?;
        self.finish_project_edit(project_id, snapshot, source, "Canvas selection cleared")
    }

    pub fn append_layer_brush_stroke(
        &self,
        project_id: &str,
        layer_id: &str,
        stroke: LayerBrushStroke,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self
            .project_flows()
            .append_layer_brush_stroke(project_id, layer_id, stroke)?;
        self.finish_project_edit(project_id, snapshot, source, "Layer brush stroke appended")
    }

    pub fn clear_layer_brush_strokes(
        &self,
        project_id: &str,
        layer_id: &str,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self
            .project_flows()
            .clear_layer_brush_strokes(project_id, layer_id)?;
        self.finish_project_edit(project_id, snapshot, source, "Layer brush strokes cleared")
    }

    pub fn set_layer_mask_options(
        &self,
        project_id: &str,
        layer_id: &str,
        disabled: bool,
        inverted: bool,
        source: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        let snapshot = self
            .project_flows()
            .set_layer_mask_options(project_id, layer_id, disabled, inverted)?;
        self.finish_project_edit(project_id, snapshot, source, "Layer mask options updated")
    }

    pub fn undo(&self, project_id: &str, source: &str) -> Result<ProjectSnapshot, CoreError> {
        match self.edit_history.peek_undo(project_id) {
            Some(UndoEntry::Timeline { before, .. }) => {
                let restored = self.timeline_flows().restore_timeline(*before)?;
                self.edit_history.commit_undo(project_id);
                let snapshot = self
                    .with_history_flags(project_id, self.project_flows().get_project(project_id)?);
                self.record_sync(project_id, restored.revision, source, "Undo applied")?;
                Ok(snapshot)
            }
            Some(UndoEntry::ProjectAndTimeline { before, .. }) => {
                let snapshot = self.project_flows().undo(project_id)?;
                let restored = self.timeline_flows().restore_timeline(*before)?;
                self.edit_history.commit_undo(project_id);
                let snapshot = self.with_history_flags(project_id, snapshot);
                self.record_sync(
                    project_id,
                    snapshot.document.revision.max(restored.revision),
                    source,
                    "Undo applied",
                )?;
                Ok(snapshot)
            }
            Some(UndoEntry::Project) => {
                let snapshot = self.project_flows().undo(project_id)?;
                self.edit_history.commit_undo(project_id);
                let snapshot = self.with_history_flags(project_id, snapshot);
                self.record_sync(
                    project_id,
                    snapshot.document.revision,
                    source,
                    "Undo applied",
                )?;
                Ok(snapshot)
            }
            None => {
                let snapshot = self.project_flows().undo(project_id)?;
                let snapshot = self.with_history_flags(project_id, snapshot);
                self.record_sync(
                    project_id,
                    snapshot.document.revision,
                    source,
                    "Undo applied",
                )?;
                Ok(snapshot)
            }
        }
    }

    pub fn redo(&self, project_id: &str, source: &str) -> Result<ProjectSnapshot, CoreError> {
        match self.edit_history.peek_redo(project_id) {
            Some(UndoEntry::Timeline { after, .. }) => {
                let restored = self.timeline_flows().restore_timeline(*after)?;
                self.edit_history.commit_redo(project_id);
                let snapshot = self
                    .with_history_flags(project_id, self.project_flows().get_project(project_id)?);
                self.record_sync(project_id, restored.revision, source, "Redo applied")?;
                Ok(snapshot)
            }
            Some(UndoEntry::ProjectAndTimeline { after, .. }) => {
                let snapshot = self.project_flows().redo(project_id)?;
                let restored = self.timeline_flows().restore_timeline(*after)?;
                self.edit_history.commit_redo(project_id);
                let snapshot = self.with_history_flags(project_id, snapshot);
                self.record_sync(
                    project_id,
                    snapshot.document.revision.max(restored.revision),
                    source,
                    "Redo applied",
                )?;
                Ok(snapshot)
            }
            Some(UndoEntry::Project) => {
                let snapshot = self.project_flows().redo(project_id)?;
                self.edit_history.commit_redo(project_id);
                let snapshot = self.with_history_flags(project_id, snapshot);
                self.record_sync(
                    project_id,
                    snapshot.document.revision,
                    source,
                    "Redo applied",
                )?;
                Ok(snapshot)
            }
            None => {
                let snapshot = self.project_flows().redo(project_id)?;
                let snapshot = self.with_history_flags(project_id, snapshot);
                self.record_sync(
                    project_id,
                    snapshot.document.revision,
                    source,
                    "Redo applied",
                )?;
                Ok(snapshot)
            }
        }
    }

    pub fn render_project_rgba(&self, project_id: &str) -> Result<DecodedLayerImage, CoreError> {
        let snapshot = self.project_flows().get_project(project_id)?;
        let request = to_retouch_render_request(&snapshot.document);
        Ok(self.render_flows().render_retouch_rgba(&request)?)
    }

    pub fn render_project_preview(&self, project_id: &str) -> Result<RenderedPreview, CoreError> {
        let snapshot = self.project_flows().get_project(project_id)?;
        let request = to_retouch_render_request(&snapshot.document);
        let rendered = self.render_flows().render_retouch_preview(&request)?;
        Ok(rendered.preview)
    }

    pub fn render_project_preview_bounded(
        &self,
        project_id: &str,
        max_edge: u32,
    ) -> Result<RenderedPreview, CoreError> {
        let obs_start =
            crate::shared::observability::is_otel_enabled().then(std::time::Instant::now);
        let snapshot = self.project_flows().get_project(project_id)?;
        let request = to_retouch_render_request(&snapshot.document);
        let result = self
            .render_flows()
            .render_retouch_preview_bounded(&request, Some(max_edge.max(64)));
        if let Some(started) = obs_start {
            crate::shared::observability::record_frame_render(
                started.elapsed().as_secs_f64() * 1000.0,
                result.is_ok(),
                "photo_preview",
            );
        }
        Ok(result?.preview)
    }

    pub fn export_project_image(
        &self,
        project_id: &str,
        output_path: &str,
        format: ImageExportFormat,
    ) -> Result<ImageExportResult, CoreError> {
        self.export_project_image_with_options(
            project_id,
            output_path,
            format,
            &ImageExportOptions::default(),
        )
    }

    /// Exports the composited Photo scene with explicit compression quality (`1..=100`)
    /// and optional output scale or target pixel dimensions (Lanczos3).
    pub fn export_project_image_with_options(
        &self,
        project_id: &str,
        output_path: &str,
        format: ImageExportFormat,
        options: &ImageExportOptions,
    ) -> Result<ImageExportResult, CoreError> {
        let snapshot = self.project_flows().get_project(project_id)?;
        let request = to_retouch_render_request(&snapshot.document);
        let exported = self.render_flows().export_retouch_image_with_options(
            &request,
            output_path,
            format,
            options,
        )?;
        Ok(exported.export)
    }

    /// Evaluates the Photo scene once and compares multiple export candidates (size, PSNR,
    /// 8x8 local SSIM, max pixel error, alpha retention/loss, crop preview PNG, and recommendation).
    pub fn compare_project_export_candidates(
        &self,
        project_id: &str,
        compare_request: &ExportComparisonRequest,
    ) -> Result<ExportComparisonResult, CoreError> {
        let snapshot = self.project_flows().get_project(project_id)?;
        let request = to_retouch_render_request(&snapshot.document);
        Ok(self
            .render_flows()
            .compare_retouch_export_candidates(&request, compare_request)?)
    }

    pub fn export_project_psd(
        &self,
        project_id: &str,
        output_path: &str,
    ) -> Result<PsdExportResult, CoreError> {
        let snapshot = self.project_flows().get_project(project_id)?;
        let request = to_retouch_render_request(&snapshot.document);
        let layer_names: Vec<String> = snapshot
            .document
            .layers
            .iter()
            .map(|layer| layer.name.clone())
            .collect();
        Ok(self
            .render_flows()
            .export_retouch_psd(&request, Some(&layer_names), output_path)?)
    }

    pub fn get_photo_histogram(&self, project_id: &str) -> Result<RgbHistogram, CoreError> {
        let snapshot = self.project_flows().get_project(project_id)?;
        let request = to_retouch_render_request(&snapshot.document);
        Ok(self
            .render_flows()
            .analyze_retouch_histogram_bounded(&request, Some(640))?)
    }

    pub fn sample_photo_pixel(
        &self,
        project_id: &str,
        x: u32,
        y: u32,
    ) -> Result<[u8; 4], CoreError> {
        let snapshot = self.project_flows().get_project(project_id)?;
        let request = to_retouch_render_request(&snapshot.document);
        Ok(self.render_flows().sample_retouch_pixel(&request, x, y)?)
    }

    /// Resolves a Photo text layer font through the unified shared font catalog.
    pub fn resolve_photo_text_font(
        &self,
        font_family: &str,
        sample_text: Option<&str>,
    ) -> Result<FontResolution, CoreError> {
        Ok(resolve_photo_text_font_adapter(font_family, sample_text)?)
    }

    /// Resolves a Timeline subtitle font through the unified shared font catalog.
    pub fn resolve_subtitle_font(
        &self,
        font_family: &str,
        sample_text: Option<&str>,
    ) -> Result<FontResolution, CoreError> {
        Ok(resolve_subtitle_font_adapter(font_family, sample_text)?)
    }

    /// Resolves a Timeline subtitle font and target numeric weight through the unified font catalog.
    pub fn resolve_subtitle_font_with_weight(
        &self,
        font_family: &str,
        font_weight: Option<u16>,
        sample_text: Option<&str>,
    ) -> Result<FontResolution, CoreError> {
        Ok(resolve_subtitle_font_with_weight_adapter(
            font_family,
            font_weight,
            sample_text,
        )?)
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
        self.record_timeline_edit(project_id, source, "Timeline track added", || {
            Ok(self
                .timeline_flows()
                .add_track(project_id, id, name, kind)?)
        })
    }

    pub fn set_track_state(
        &self,
        project_id: &str,
        track_id: &str,
        patch: TrackStatePatch,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Track state updated", || {
            Ok(self
                .timeline_flows()
                .set_track_state(project_id, track_id, patch)?)
        })
    }

    pub fn set_track_audio_mix(
        &self,
        project_id: &str,
        track_id: &str,
        gain_db: f64,
        pan: f64,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Track audio mix updated", || {
            Ok(self
                .timeline_flows()
                .set_track_audio_mix(project_id, track_id, gain_db, pan)?)
        })
    }

    pub fn set_clip_audio_mix(
        &self,
        project_id: &str,
        clip_id: &str,
        audio_gain_db: f64,
        fade_in_ms: u32,
        fade_out_ms: u32,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Clip audio mix updated", || {
            Ok(self.timeline_flows().set_clip_audio_mix(
                project_id,
                clip_id,
                audio_gain_db,
                fade_in_ms,
                fade_out_ms,
            )?)
        })
    }

    pub fn set_clip_audio_dsp(
        &self,
        project_id: &str,
        clip_id: &str,
        dsp: ClipAudioDspSpec,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Clip audio DSP updated", || {
            Ok(self
                .timeline_flows()
                .set_clip_audio_dsp(project_id, clip_id, dsp)?)
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub fn set_clip_audio_mix_with_dsp(
        &self,
        project_id: &str,
        clip_id: &str,
        audio_gain_db: f64,
        fade_in_ms: u32,
        fade_out_ms: u32,
        dsp: Option<ClipAudioDspSpec>,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Clip audio mix updated", || {
            Ok(self.timeline_flows().set_clip_audio_mix_with_dsp(
                project_id,
                clip_id,
                audio_gain_db,
                fade_in_ms,
                fade_out_ms,
                dsp,
            )?)
        })
    }

    pub fn set_clip_fit_mode(
        &self,
        project_id: &str,
        clip_id: &str,
        fit_mode: Option<ClipFitMode>,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Clip fit mode updated", || {
            Ok(self
                .timeline_flows()
                .set_clip_fit_mode(project_id, clip_id, fit_mode)?)
        })
    }

    pub fn set_track_default_fit_mode(
        &self,
        project_id: &str,
        track_id: &str,
        fit_mode: Option<ClipFitMode>,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Track fit mode updated", || {
            Ok(self
                .timeline_flows()
                .set_track_default_fit_mode(project_id, track_id, fit_mode)?)
        })
    }

    pub fn set_clip_muted(
        &self,
        project_id: &str,
        clip_id: &str,
        muted: bool,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        let summary = if muted {
            "Clip sound muted"
        } else {
            "Clip sound unmuted"
        };
        self.record_timeline_edit(project_id, source, summary, || {
            Ok(self
                .timeline_flows()
                .set_clip_muted(project_id, clip_id, muted)?)
        })
    }

    pub fn add_timeline_clip(
        &self,
        project_id: &str,
        track_id: &str,
        clip: TimelineClip,
        placement_mode: ClipPlacementMode,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Timeline clip added", || {
            Ok(self
                .timeline_flows()
                .add_clip(project_id, track_id, clip, placement_mode)?)
        })
    }

    pub fn add_model3d_timeline_clip(
        &self,
        project_id: &str,
        track_id: &str,
        clip: TimelineClip,
        placement_mode: ClipPlacementMode,
        spec: Model3dClipSpec,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "3D model timeline clip added", || {
            Ok(self.timeline_flows().add_model3d_clip(
                project_id,
                track_id,
                clip,
                placement_mode,
                spec,
            )?)
        })
    }

    pub fn set_clip_model3d(
        &self,
        project_id: &str,
        clip_id: &str,
        spec: Model3dClipSpec,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "3D model clip updated", || {
            Ok(self
                .timeline_flows()
                .set_clip_model3d(project_id, clip_id, spec)?)
        })
    }

    pub fn update_clip_model3d_motion(
        &self,
        project_id: &str,
        clip_id: &str,
        patch: Model3dClipMotionPatch,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "3D model clip motion updated", || {
            Ok(self
                .timeline_flows()
                .update_clip_model3d_motion(project_id, clip_id, patch)?)
        })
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
                let is_aud = is_audio_source_path(path);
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

        self.record_timeline_edit(
            project_id,
            source,
            &format!("{} clip(s) appended to timeline", items.len()),
            || {
                Ok(self.timeline_flows().append_clips_batch(
                    project_id,
                    target_track_id,
                    drafts,
                    options.placement_mode,
                    options.start_ms,
                )?)
            },
        )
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
        self.move_timeline_clip_with_frame(
            project_id,
            from_track_id,
            clip_id,
            to_track_id,
            target_start_ms,
            None,
            source,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn move_timeline_clip_with_frame(
        &self,
        project_id: &str,
        from_track_id: &str,
        clip_id: &str,
        to_track_id: &str,
        target_start_ms: u32,
        target_start_frame: Option<u64>,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Timeline clip moved", || {
            Ok(self.timeline_flows().move_clip_with_frame(
                project_id,
                from_track_id,
                clip_id,
                to_track_id,
                target_start_ms,
                target_start_frame,
            )?)
        })
    }

    pub fn trim_timeline_clip(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
        patch: ClipTrimPatch,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Timeline clip trimmed", || {
            Ok(self.timeline_flows().trim_clip_with_frames(
                project_id,
                track_id,
                clip_id,
                patch.start_ms,
                patch.duration_ms,
                patch.source_in_ms,
                patch.start_frame,
                patch.duration_frames,
                patch.source_in_frame,
            )?)
        })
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
        let before = self.timeline_flows().get_timeline(project_id)?;
        let (seq, new_id) = self.timeline_flows().split_clip(
            project_id,
            track_id,
            clip_id,
            split_at_ms,
            right_clip_id,
        )?;
        self.edit_history
            .record_timeline_edit(project_id, before, seq.clone());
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
        self.record_timeline_edit(project_id, source, "Timeline clip removed", || {
            Ok(self
                .timeline_flows()
                .remove_clip(project_id, track_id, clip_id)?)
        })
    }

    pub fn create_compound_clip(
        &self,
        project_id: &str,
        spec: CreateCompoundClipSpec,
        source: &str,
    ) -> Result<(TimelineSequence, CompoundClipDefinition), CoreError> {
        let before = self.timeline_flows().get_timeline(project_id)?;
        let (after, definition) = self
            .timeline_flows()
            .create_compound_clip(project_id, spec)?;
        self.edit_history
            .record_timeline_edit(project_id, before, after.clone());
        self.record_sync(
            project_id,
            after.revision,
            source,
            &format!("Compound clip '{}' created", definition.name),
        )?;
        Ok((after, definition))
    }

    #[allow(clippy::too_many_arguments)]
    pub fn update_compound_nested_clip(
        &self,
        project_id: &str,
        compound_id: &str,
        track_id: &str,
        clip_id: &str,
        patch: NestedClipPatch,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(
            project_id,
            source,
            &format!("Compound clip '{compound_id}' nested clip '{clip_id}' updated"),
            || {
                Ok(self.timeline_flows().update_compound_nested_clip(
                    project_id,
                    compound_id,
                    track_id,
                    clip_id,
                    patch,
                )?)
            },
        )
    }

    pub fn decompose_compound_clip(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
        source: &str,
    ) -> Result<(TimelineSequence, Vec<CompoundClipSelectionRef>), CoreError> {
        let before = self.timeline_flows().get_timeline(project_id)?;
        let (after, restored) = self
            .timeline_flows()
            .decompose_compound_clip(project_id, track_id, clip_id)?;
        self.edit_history
            .record_timeline_edit(project_id, before, after.clone());
        self.record_sync(
            project_id,
            after.revision,
            source,
            &format!("Compound clip '{clip_id}' decomposed"),
        )?;
        Ok((after, restored))
    }

    pub fn place_compound_clip_reference(
        &self,
        project_id: &str,
        spec: PlaceCompoundReferenceSpec,
        source: &str,
    ) -> Result<(TimelineSequence, TimelineClip), CoreError> {
        let before = self.timeline_flows().get_timeline(project_id)?;
        let (after, proxy) = self
            .timeline_flows()
            .place_compound_clip_reference(project_id, spec)?;
        self.edit_history
            .record_timeline_edit(project_id, before, after.clone());
        self.record_sync(
            project_id,
            after.revision,
            source,
            &format!("Linked compound clip '{}' placed", proxy.name),
        )?;
        Ok((after, proxy))
    }

    pub fn duplicate_compound_clip_independent(
        &self,
        project_id: &str,
        spec: DuplicateCompoundIndependentSpec,
        source: &str,
    ) -> Result<(TimelineSequence, CompoundClipDefinition, TimelineClip), CoreError> {
        let before = self.timeline_flows().get_timeline(project_id)?;
        let (after, definition, proxy) = self
            .timeline_flows()
            .duplicate_compound_clip_independent(project_id, spec)?;
        self.edit_history
            .record_timeline_edit(project_id, before, after.clone());
        self.record_sync(
            project_id,
            after.revision,
            source,
            &format!("Independent compound clip '{}' duplicated", definition.name),
        )?;
        Ok((after, definition, proxy))
    }

    pub fn unlink_compound_clip_instance(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
        new_name: Option<String>,
        source: &str,
    ) -> Result<(TimelineSequence, CompoundClipDefinition), CoreError> {
        let before = self.timeline_flows().get_timeline(project_id)?;
        let (after, definition) = self
            .timeline_flows()
            .unlink_compound_clip_instance(project_id, track_id, clip_id, new_name)?;
        self.edit_history
            .record_timeline_edit(project_id, before, after.clone());
        self.record_sync(
            project_id,
            after.revision,
            source,
            &format!(
                "Compound clip '{clip_id}' unlinked into '{}'",
                definition.id
            ),
        )?;
        Ok((after, definition))
    }

    pub fn insert_clip_into_compound(
        &self,
        project_id: &str,
        compound_id: &str,
        track_id: &str,
        clip: TimelineClip,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        let clip_id = clip.id.clone();
        self.record_timeline_edit(
            project_id,
            source,
            &format!("Clip '{clip_id}' inserted into compound '{compound_id}'"),
            || {
                Ok(self.timeline_flows().insert_clip_into_compound(
                    project_id,
                    compound_id,
                    track_id,
                    clip,
                )?)
            },
        )
    }

    pub fn upsert_compound_nested_subtitle_cue(
        &self,
        project_id: &str,
        compound_id: &str,
        track_id: &str,
        cue: SubtitleCue,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        let cue_id = cue.id.clone();
        self.record_timeline_edit(
            project_id,
            source,
            &format!("Subtitle cue '{cue_id}' updated inside compound '{compound_id}'"),
            || {
                Ok(self.timeline_flows().upsert_compound_nested_subtitle_cue(
                    project_id,
                    compound_id,
                    track_id,
                    cue,
                )?)
            },
        )
    }

    pub fn set_compound_instance_metadata(
        &self,
        project_id: &str,
        clip_id: &str,
        meta: Option<CompoundInstanceMeta>,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(
            project_id,
            source,
            &format!("Compound instance '{clip_id}' metadata updated"),
            || {
                Ok(self
                    .timeline_flows()
                    .set_compound_instance_metadata(project_id, clip_id, meta)?)
            },
        )
    }

    pub fn inspect_compound_usages(
        &self,
        project_id: &str,
        compound_id: &str,
    ) -> Result<CompoundClipImpactSummary, CoreError> {
        Ok(self
            .timeline_flows()
            .inspect_compound_usages(project_id, compound_id)?)
    }

    pub fn set_clip_scene_settings(
        &self,
        project_id: &str,
        clip_id: &str,
        settings: Option<ClipSceneSettingRefs>,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(
            project_id,
            source,
            &format!("Clip '{clip_id}' scene settings updated"),
            || {
                Ok(self
                    .timeline_flows()
                    .set_clip_scene_settings(project_id, clip_id, settings)?)
            },
        )
    }

    pub fn update_clip_transform(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
        transform: ClipTransform,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Clip transform updated", || {
            Ok(self
                .timeline_flows()
                .update_clip_transform(project_id, track_id, clip_id, transform)?)
        })
    }

    pub fn update_clip_adjustment(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
        adjustment: ClipColorAdjustment,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Clip adjustment updated", || {
            Ok(self
                .timeline_flows()
                .update_clip_adjustment(project_id, track_id, clip_id, adjustment)?)
        })
    }

    pub fn set_clip_transition(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
        transition: Option<TransitionSpec>,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Clip transition updated", || {
            Ok(self
                .timeline_flows()
                .set_transition(project_id, track_id, clip_id, transition)?)
        })
    }

    pub fn set_clip_blend_mode(
        &self,
        project_id: &str,
        clip_id: &str,
        blend_mode: crate::features::timeline::domain::TimelineBlendMode,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Clip blend mode updated", || {
            Ok(self
                .timeline_flows()
                .set_clip_blend_mode(project_id, clip_id, blend_mode)?)
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub fn set_clip_anchor(
        &self,
        project_id: &str,
        clip_id: &str,
        anchor_x: f64,
        anchor_y: f64,
        preserve_visual_position: bool,
        at_time_ms: Option<u32>,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Clip anchor point updated", || {
            Ok(self.timeline_flows().set_clip_anchor(
                project_id,
                clip_id,
                anchor_x,
                anchor_y,
                preserve_visual_position,
                at_time_ms,
            )?)
        })
    }

    pub fn set_clip_parent(
        &self,
        project_id: &str,
        clip_id: &str,
        parent_clip_id: Option<String>,
        preserve_visual_pose: bool,
        at_time_ms: u32,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        let summary = if parent_clip_id.is_some() {
            "Clip parent updated"
        } else {
            "Clip unparented"
        };
        self.record_timeline_edit(project_id, source, summary, || {
            Ok(self.timeline_flows().set_clip_parent(
                project_id,
                clip_id,
                parent_clip_id,
                preserve_visual_pose,
                at_time_ms,
            )?)
        })
    }

    pub fn unparent_clip_preserving_pose(
        &self,
        project_id: &str,
        clip_id: &str,
        at_time_ms: u32,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Clip unparented", || {
            Ok(self
                .timeline_flows()
                .unparent_clip_preserving_pose(project_id, clip_id, at_time_ms)?)
        })
    }

    pub fn set_clip_advanced_color(
        &self,
        project_id: &str,
        clip_id: &str,
        spec: Option<crate::features::timeline::domain::ClipAdvancedColorSpec>,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Clip advanced color updated", || {
            Ok(self
                .timeline_flows()
                .set_clip_advanced_color(project_id, clip_id, spec)?)
        })
    }

    pub fn set_clip_keyer(
        &self,
        project_id: &str,
        clip_id: &str,
        spec: Option<crate::features::timeline::domain::ClipKeyerSpec>,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Clip keyer updated", || {
            Ok(self
                .timeline_flows()
                .set_clip_keyer(project_id, clip_id, spec)?)
        })
    }

    pub fn set_clip_track_matte(
        &self,
        project_id: &str,
        clip_id: &str,
        spec: Option<crate::features::timeline::domain::ClipTrackMatteSpec>,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Clip track matte updated", || {
            Ok(self
                .timeline_flows()
                .set_clip_track_matte(project_id, clip_id, spec)?)
        })
    }

    pub fn set_clip_motion_tracking(
        &self,
        project_id: &str,
        clip_id: &str,
        spec: Option<crate::features::timeline::domain::ClipMotionTrackingSpec>,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Clip motion tracking updated", || {
            Ok(self
                .timeline_flows()
                .set_clip_motion_tracking(project_id, clip_id, spec)?)
        })
    }

    pub fn analyze_clip_stabilization(
        &self,
        project_id: &str,
        clip_id: &str,
        options: &crate::features::timeline::domain::StabilizationAnalysisOptions,
        source: &str,
    ) -> Result<
        (
            TimelineSequence,
            crate::features::timeline::domain::ClipStabilizationSpec,
        ),
        CoreError,
    > {
        let mut analyzed_spec = None;
        let sequence =
            self.record_timeline_edit(project_id, source, "Clip stabilization analyzed", || {
                let (seq, spec) = self.timeline_flows().analyze_clip_stabilization(
                    project_id,
                    clip_id,
                    options,
                    &self.motion_analyzer,
                )?;
                analyzed_spec = Some(spec);
                Ok(seq)
            })?;
        Ok((
            sequence,
            analyzed_spec.expect("analyzed stabilization spec set on success"),
        ))
    }

    pub fn analyze_clip_motion_track(
        &self,
        project_id: &str,
        clip_id: &str,
        options: &crate::features::timeline::domain::MotionTrackAnalysisOptions,
        source: &str,
    ) -> Result<
        (
            TimelineSequence,
            crate::features::timeline::domain::ClipMotionTrackSpec,
        ),
        CoreError,
    > {
        let mut analyzed_spec = None;
        let sequence =
            self.record_timeline_edit(project_id, source, "Clip motion track analyzed", || {
                let (seq, spec) = self.timeline_flows().analyze_clip_motion_track(
                    project_id,
                    clip_id,
                    options,
                    &self.motion_analyzer,
                )?;
                analyzed_spec = Some(spec);
                Ok(seq)
            })?;
        Ok((
            sequence,
            analyzed_spec.expect("analyzed motion track spec set on success"),
        ))
    }

    pub fn upsert_custom_lut(
        &self,
        project_id: &str,
        entry: crate::features::timeline::domain::CustomLutEntry,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Custom LUT saved", || {
            Ok(self.timeline_flows().upsert_custom_lut(project_id, entry)?)
        })
    }

    pub fn delete_custom_lut(
        &self,
        project_id: &str,
        lut_id: &str,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Custom LUT deleted", || {
            Ok(self
                .timeline_flows()
                .delete_custom_lut(project_id, lut_id)?)
        })
    }

    pub fn set_subtitle_karaoke(
        &self,
        project_id: &str,
        track_id: &str,
        cue_id: &str,
        karaoke: Option<crate::features::timeline::domain::KaraokeSubtitleSpec>,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Subtitle karaoke updated", || {
            Ok(self
                .timeline_flows()
                .set_subtitle_karaoke(project_id, track_id, cue_id, karaoke)?)
        })
    }

    pub fn set_default_karaoke_subtitle(
        &self,
        project_id: &str,
        karaoke: Option<crate::features::timeline::domain::KaraokeSubtitleSpec>,
        apply_to_existing_cues: bool,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(
            project_id,
            source,
            "Default karaoke subtitle updated",
            || {
                Ok(self.timeline_flows().set_default_karaoke_subtitle(
                    project_id,
                    karaoke,
                    apply_to_existing_cues,
                )?)
            },
        )
    }

    pub fn set_cel_timesheet(
        &self,
        project_id: &str,
        sheet: Option<crate::features::timeline::domain::cel_timesheet::CelTimesheetSpec>,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Cel timesheet updated", || {
            Ok(self.timeline_flows().set_cel_timesheet(project_id, sheet)?)
        })
    }

    pub fn apply_aspect_reframe(
        &self,
        project_id: &str,
        target: &VideoVariantTargetSpec,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Aspect reframe applied", || {
            Ok(self
                .timeline_flows()
                .apply_aspect_reframe(project_id, target)?)
        })
    }

    pub fn set_track_voice_cleanup(
        &self,
        project_id: &str,
        track_id: &str,
        spec: Option<crate::features::timeline::domain::VoiceCleanupSpec>,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Track voice cleanup updated", || {
            Ok(self
                .timeline_flows()
                .set_track_voice_cleanup(project_id, track_id, spec)?)
        })
    }

    pub fn upsert_clip_keyframe(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
        keyframe: KeyframeSpec,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Clip keyframe updated", || {
            Ok(self
                .timeline_flows()
                .upsert_clip_keyframe(project_id, track_id, clip_id, keyframe)?)
        })
    }

    pub fn update_clip_keyframe(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
        keyframe_id: &str,
        patch: crate::features::timeline::domain::KeyframePatch,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Clip keyframe updated in place", || {
            Ok(self.timeline_flows().update_clip_keyframe(
                project_id,
                track_id,
                clip_id,
                keyframe_id,
                patch,
            )?)
        })
    }

    pub fn remove_clip_keyframe(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
        keyframe_id: &str,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Clip keyframe removed", || {
            Ok(self.timeline_flows().remove_clip_keyframe(
                project_id,
                track_id,
                clip_id,
                keyframe_id,
            )?)
        })
    }

    pub fn add_clip_effect(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
        effect: EffectSpec,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Clip effect added", || {
            Ok(self
                .timeline_flows()
                .add_clip_effect(project_id, track_id, clip_id, effect)?)
        })
    }

    pub fn remove_clip_effect(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
        effect_id: &str,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Clip effect removed", || {
            Ok(self
                .timeline_flows()
                .remove_clip_effect(project_id, track_id, clip_id, effect_id)?)
        })
    }

    /// Resolves a built-in or saved custom preset by ID or display name,
    /// decomposes it into clip-applicable parts, and applies them atomically
    /// to a single video clip as one Undo/Redo step.
    pub fn apply_preset_to_clip(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: &str,
        preset_id_or_name: &str,
        source: &str,
    ) -> Result<(TimelineSequence, ClipPresetApplicationOutcome), CoreError> {
        let preset = self.preset_flows().resolve_preset(preset_id_or_name)?;
        let plan = preset.decompose_for_clip()?;

        let before = self.timeline_flows().get_timeline(project_id)?;
        let track = before
            .tracks
            .iter()
            .find(|t| t.id == track_id)
            .ok_or_else(|| TimelineError::TrackNotFound(track_id.to_string()))?;
        if track.kind != TrackKind::Video {
            return Err(CoreError::Timeline(TimelineError::InvalidSpec(format!(
                "Presets can only be applied to video track clips (track '{track_id}' is not a video track)"
            ))));
        }
        let clip = track
            .clips
            .iter()
            .find(|c| c.id == clip_id)
            .ok_or_else(|| TimelineError::ClipNotFound(clip_id.to_string()))?;

        let (patch, applied, skipped) = build_clip_preset_patch(&plan, clip_id, clip.duration_ms);
        let after = self
            .timeline_flows()
            .apply_clip_preset_patch(project_id, track_id, clip_id, patch)?;
        self.edit_history
            .record_timeline_edit(project_id, before, after.clone());
        self.record_sync(
            project_id,
            after.revision,
            source,
            &format!("Preset '{}' applied to clip '{clip_id}'", plan.preset_id),
        )?;

        let outcome = ClipPresetApplicationOutcome {
            preset_id: plan.preset_id,
            preset_name: plan.preset_name,
            category: plan.category,
            track_id: track_id.to_string(),
            clip_id: clip_id.to_string(),
            applied,
            skipped,
        };
        Ok((after, outcome))
    }

    pub fn upsert_ducking_rule(
        &self,
        project_id: &str,
        rule: DuckingRule,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Ducking rule updated", || {
            Ok(self
                .timeline_flows()
                .upsert_ducking_rule(project_id, rule)?)
        })
    }

    pub fn set_audio_mix_preset(
        &self,
        project_id: &str,
        preset: AudioMixPreset,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Audio mix preset changed", || {
            Ok(self
                .timeline_flows()
                .set_audio_mix_preset(project_id, preset)?)
        })
    }

    pub fn upsert_subtitle_cue(
        &self,
        project_id: &str,
        track_id: &str,
        cue: SubtitleCue,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Subtitle cue updated", || {
            Ok(self
                .timeline_flows()
                .upsert_subtitle_cue(project_id, track_id, cue)?)
        })
    }

    pub fn remove_subtitle_cue(
        &self,
        project_id: &str,
        track_id: &str,
        cue_id: &str,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Subtitle cue removed", || {
            Ok(self
                .timeline_flows()
                .remove_subtitle_cue(project_id, track_id, cue_id)?)
        })
    }

    pub fn import_subtitles_srt(
        &self,
        project_id: &str,
        track_id: &str,
        raw_srt: &str,
        replace_existing: bool,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Subtitles SRT imported", || {
            Ok(self.timeline_flows().import_subtitles_srt(
                project_id,
                track_id,
                raw_srt,
                replace_existing,
            )?)
        })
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

    pub fn export_timeline_interchange(
        &self,
        project_id: &str,
        format: crate::features::timeline::domain::TimelineInterchangeFormat,
        options: &crate::features::timeline::domain::InterchangeExportOptions,
    ) -> Result<crate::features::timeline::domain::InterchangeExportResult, CoreError> {
        Ok(self
            .timeline_flows()
            .export_timeline_interchange(project_id, format, options)?)
    }

    pub fn import_timeline_interchange(
        &self,
        project_id: &str,
        format: crate::features::timeline::domain::TimelineInterchangeFormat,
        content: &str,
        options: &crate::features::timeline::domain::InterchangeImportOptions,
        source: &str,
    ) -> Result<crate::features::timeline::domain::InterchangeImportResult, CoreError> {
        let before = self.timeline_flows().get_timeline(project_id)?;
        let result = self
            .timeline_flows()
            .import_timeline_interchange(project_id, format, content, options)?;
        // No-op empty append leaves revision, undo history, and sync events untouched.
        if result.sequence == before {
            return Ok(result);
        }
        self.edit_history
            .record_timeline_edit(project_id, before, result.sequence.clone());
        self.record_sync(
            project_id,
            result.sequence.revision,
            source,
            &format!("Timeline {} imported", format.as_str().to_uppercase()),
        )?;
        Ok(result)
    }

    fn project_background_hex(&self, project_id: &str) -> String {
        self.project_flows()
            .get_project(project_id)
            .map(|snap| snap.document.canvas.background_hex)
            .unwrap_or_else(|_| "#141518".to_string())
    }

    pub fn render_timeline_frame(
        &self,
        project_id: &str,
        time_ms: u32,
        max_width: Option<u32>,
    ) -> Result<RenderedTimelineFrame, CoreError> {
        let obs_start =
            crate::shared::observability::is_otel_enabled().then(std::time::Instant::now);
        let bg_hex = self.project_background_hex(project_id);
        let result = self
            .timeline_flows()
            .render_timeline_frame(project_id, time_ms, max_width, bg_hex);
        if let Some(started) = obs_start {
            crate::shared::observability::record_frame_render(
                started.elapsed().as_secs_f64() * 1000.0,
                result.is_ok(),
                "timeline_frame",
            );
        }
        Ok(result?)
    }

    pub fn render_timeline_frame_with_format(
        &self,
        project_id: &str,
        time_ms: u32,
        max_width: Option<u32>,
        format: TimelineFrameImageFormat,
    ) -> Result<RenderedTimelineFrame, CoreError> {
        let bg_hex = self.project_background_hex(project_id);
        let spec = self
            .timeline_flows()
            .build_timeline_frame_spec(project_id, time_ms, max_width, bg_hex)?;
        Ok(self
            .frame_renderer
            .render_frame_with_format(&spec, format)?)
    }

    pub fn render_timeline_frame_at_index(
        &self,
        project_id: &str,
        frame_index: u64,
        max_width: Option<u32>,
    ) -> Result<RenderedTimelineFrame, CoreError> {
        let obs_start =
            crate::shared::observability::is_otel_enabled().then(std::time::Instant::now);
        let bg_hex = self.project_background_hex(project_id);
        let result = self.timeline_flows().render_timeline_frame_at_index(
            project_id,
            frame_index,
            max_width,
            bg_hex,
        );
        if let Some(started) = obs_start {
            crate::shared::observability::record_frame_render(
                started.elapsed().as_secs_f64() * 1000.0,
                result.is_ok(),
                "timeline_frame_index",
            );
        }
        Ok(result?)
    }

    pub fn render_timeline_frame_at_index_with_format(
        &self,
        project_id: &str,
        frame_index: u64,
        max_width: Option<u32>,
        format: TimelineFrameImageFormat,
    ) -> Result<RenderedTimelineFrame, CoreError> {
        let bg_hex = self.project_background_hex(project_id);
        let spec = self.timeline_flows().build_timeline_frame_spec_at_index(
            project_id,
            frame_index,
            max_width,
            bg_hex,
        )?;
        Ok(self
            .frame_renderer
            .render_frame_with_format(&spec, format)?)
    }

    /// Decodes a standalone media/audio file into 48 kHz stereo `f32` PCM for
    /// native desktop audition playback (Shared Asset Library preview).
    pub fn decode_audio_file_pcm(&self, source_path: &str) -> Result<DecodedClipAudio, CoreError> {
        Ok(decode_audio_file_pcm_adapter(source_path)?)
    }

    pub fn render_timeline_frame_variant(
        &self,
        project_id: &str,
        time_ms: u32,
        max_width: Option<u32>,
        target: &VideoVariantTargetSpec,
    ) -> Result<RenderedTimelineFrame, CoreError> {
        let bg_hex = self.project_background_hex(project_id);
        Ok(self
            .timeline_flows()
            .render_timeline_frame_variant(project_id, time_ms, max_width, bg_hex, target)?)
    }

    /// Renders a 48 kHz stereo `f32` PCM preview chunk through the unified audio
    /// engine (same math and cached clip decoding as video export; missing or
    /// audio-less files play as silence so remaining tracks stay audible).
    pub fn render_timeline_audio_chunk(
        &self,
        project_id: &str,
        start_frame: u64,
        frame_count: usize,
        mix_preset: Option<AudioMixPreset>,
    ) -> Result<RenderedAudioChunk, CoreError> {
        let obs_start =
            crate::shared::observability::is_otel_enabled().then(std::time::Instant::now);
        let result = self.timeline_flows().render_audio_chunk(
            project_id,
            start_frame,
            frame_count,
            mix_preset,
            false,
        );
        if let Some(started) = obs_start {
            crate::shared::observability::record_audio_chunk(
                started.elapsed().as_secs_f64() * 1000.0,
                result.is_ok(),
                "timeline_audio",
            );
        }
        Ok(result?)
    }

    /// Renders the full pre-encode export PCM through the unified audio engine.
    pub fn render_export_audio_pcm(
        &self,
        project_id: &str,
        mix_preset: AudioMixPreset,
    ) -> Result<RenderedAudioChunk, CoreError> {
        Ok(self
            .timeline_flows()
            .render_export_audio_pcm(project_id, mix_preset)?)
    }

    /// Exports the mixed timeline audio (including per-clip DSP and per-track/master
    /// Fairlight Voice Cleanup) to a 48 kHz 16-bit stereo PCM `.wav` file.
    pub fn export_audio_wav(
        &self,
        project_id: &str,
        output_path: impl AsRef<std::path::Path>,
        mix_preset: AudioMixPreset,
    ) -> Result<RenderedAudioChunk, CoreError> {
        let rendered = self.render_export_audio_pcm(project_id, mix_preset)?;
        let out_path = output_path.as_ref();
        if let Some(parent) = out_path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent).map_err(|err| {
                    TimelineError::Export(format!("Failed to create WAV output directory: {err}"))
                })?;
            }
        }
        let wav_bytes = crate::features::timeline::domain::encode_stereo_f32_pcm_to_wav_i16_bytes(
            &rendered.samples,
            rendered.sample_rate,
        );
        std::fs::write(out_path, wav_bytes).map_err(|err| {
            TimelineError::Export(format!(
                "Failed to write WAV export '{}': {err}",
                out_path.display()
            ))
        })?;
        Ok(rendered)
    }

    pub fn export_video(
        &self,
        project_id: &str,
        spec: &VideoExportSpec,
    ) -> Result<VideoExportOutcome, CoreError> {
        let bg_hex = self.project_background_hex(project_id);
        Ok(self.timeline_flows().export_video_with_encoding(
            project_id,
            spec,
            &VideoEncodingSettings::default(),
            Some(&bg_hex),
        )?)
    }

    /// 画質・コマ数の扱い・音の大きさなど、書き出しの仕上げの指定を付けて書き出す（MCP / CLI の入口）。
    pub fn export_video_with_encoding(
        &self,
        project_id: &str,
        spec: &VideoExportSpec,
        settings: &VideoEncodingSettings,
    ) -> Result<VideoExportOutcome, CoreError> {
        let bg_hex = self.project_background_hex(project_id);
        Ok(self.timeline_flows().export_video_with_encoding(
            project_id,
            spec,
            settings,
            Some(&bg_hex),
        )?)
    }

    /// 画質・I/O 範囲・音の大きさなどの仕上げ指定とリアルタイム進捗通知付きで動画を書き出す。
    pub fn export_video_with_encoding_and_progress(
        &self,
        project_id: &str,
        spec: &VideoExportSpec,
        settings: &VideoEncodingSettings,
        on_progress: &mut (dyn FnMut(VideoExportProgress) + Send),
    ) -> Result<VideoExportOutcome, CoreError> {
        let obs_start =
            crate::shared::observability::is_otel_enabled().then(std::time::Instant::now);
        let bg_hex = self.project_background_hex(project_id);
        let result = self
            .timeline_flows()
            .export_video_with_encoding_and_progress(
                project_id,
                spec,
                settings,
                Some(&bg_hex),
                on_progress,
            );
        if let Some(started) = obs_start {
            let err_msg = result.as_ref().err().map(ToString::to_string);
            crate::shared::observability::record_operation_span(
                "export_video",
                "timeline_export",
                started.elapsed().as_secs_f64() * 1000.0,
                result.is_ok(),
                err_msg.as_deref(),
            );
        }
        Ok(result?)
    }

    /// 非破壊リフレーム設定を適用して単一 MP4 動画を書き出す。
    pub fn export_video_reframed_with_encoding_and_progress(
        &self,
        project_id: &str,
        spec: &VideoExportSpec,
        target: &VideoVariantTargetSpec,
        settings: &VideoEncodingSettings,
        on_progress: &mut (dyn FnMut(VideoExportProgress) + Send),
    ) -> Result<VideoExportOutcome, CoreError> {
        let bg_hex = self.project_background_hex(project_id);
        Ok(self
            .timeline_flows()
            .export_video_reframed_with_encoding_and_progress(
                project_id,
                spec,
                target,
                settings,
                Some(&bg_hex),
                on_progress,
            )?)
    }

    /// 元のタイムラインを一切変更せず、複数縦横比ターゲット（16:9 / 9:16 / 1:1 / 4:5 等）へ
    /// 非破壊リフレームしながら MP4 動画を一括書き出しする。
    #[allow(clippy::too_many_arguments)]
    pub fn export_timeline_video_variants(
        &self,
        project_id: &str,
        output_dir: &str,
        base_name: &str,
        fps: u32,
        mix_preset: AudioMixPreset,
        include_subtitles: bool,
        variants: &[VideoVariantTargetSpec],
        settings: &VideoEncodingSettings,
    ) -> Result<Vec<ExportedVideoVariantResult>, CoreError> {
        let mut noop = |_progress: VideoExportProgress| {};
        self.export_timeline_video_variants_with_progress(
            project_id,
            output_dir,
            base_name,
            fps,
            mix_preset,
            include_subtitles,
            variants,
            settings,
            &mut noop,
        )
    }

    /// 進捗コールバック付きで複数縦横比ターゲットの MP4 動画を一括書き出しする。
    #[allow(clippy::too_many_arguments)]
    pub fn export_timeline_video_variants_with_progress(
        &self,
        project_id: &str,
        output_dir: &str,
        base_name: &str,
        fps: u32,
        mix_preset: AudioMixPreset,
        include_subtitles: bool,
        variants: &[VideoVariantTargetSpec],
        settings: &VideoEncodingSettings,
        on_progress: &mut (dyn FnMut(VideoExportProgress) + Send),
    ) -> Result<Vec<ExportedVideoVariantResult>, CoreError> {
        let bg_hex = self.project_background_hex(project_id);
        Ok(self.timeline_flows().export_video_variants_with_progress(
            project_id,
            output_dir,
            base_name,
            fps,
            mix_preset,
            include_subtitles,
            variants,
            settings,
            Some(&bg_hex),
            on_progress,
        )?)
    }

    pub fn upsert_adjustment_clip(
        &self,
        project_id: &str,
        adjustment: AdjustmentClip,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Adjustment clip updated", || {
            Ok(self
                .timeline_flows()
                .upsert_adjustment_clip(project_id, adjustment)?)
        })
    }

    pub fn remove_adjustment_clip(
        &self,
        project_id: &str,
        adjustment_id: &str,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Adjustment clip removed", || {
            Ok(self
                .timeline_flows()
                .remove_adjustment_clip(project_id, adjustment_id)?)
        })
    }

    pub fn upsert_trim_path(
        &self,
        project_id: &str,
        overlay: crate::features::timeline::domain::TrimPathOverlay,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Trim path updated", || {
            Ok(self
                .timeline_flows()
                .upsert_trim_path(project_id, overlay)?)
        })
    }

    pub fn remove_trim_path(
        &self,
        project_id: &str,
        trim_path_id: &str,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Trim path removed", || {
            Ok(self
                .timeline_flows()
                .remove_trim_path(project_id, trim_path_id)?)
        })
    }

    pub fn upsert_particle_layer(
        &self,
        project_id: &str,
        layer: crate::features::timeline::domain::ParticleLayer,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Particle layer updated", || {
            Ok(self
                .timeline_flows()
                .upsert_particle_layer(project_id, layer)?)
        })
    }

    pub fn remove_particle_layer(
        &self,
        project_id: &str,
        particle_layer_id: &str,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Particle layer removed", || {
            Ok(self
                .timeline_flows()
                .remove_particle_layer(project_id, particle_layer_id)?)
        })
    }

    pub fn set_depth_camera(
        &self,
        project_id: &str,
        spec: Option<crate::features::timeline::domain::DepthCameraSpec>,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Depth camera updated", || {
            Ok(self.timeline_flows().set_depth_camera(project_id, spec)?)
        })
    }

    pub fn set_clip_depth_plane(
        &self,
        project_id: &str,
        clip_id: &str,
        spec: Option<crate::features::timeline::domain::ClipDepthPlaneSpec>,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Clip depth plane updated", || {
            Ok(self
                .timeline_flows()
                .set_clip_depth_plane(project_id, clip_id, spec)?)
        })
    }

    /// Parses and imports a list of numbered transparent PNG files as a single frame-accurate
    /// timeline image sequence clip.
    #[allow(clippy::too_many_arguments)]
    pub fn import_image_sequence_clip_from_paths(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: String,
        name: String,
        paths: &[String],
        gap_policy: GapPolicy,
        substitute_path: Option<String>,
        start_frame: u64,
        placement_mode: ClipPlacementMode,
        transform: Option<ClipTransform>,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        let spec = ImageSequenceClipSpec::from_paths(paths, gap_policy, substitute_path)?;
        validate_image_sequence_files_exist(&spec)?;
        self.record_timeline_edit(project_id, source, "Image sequence imported", || {
            Ok(self.timeline_flows().add_image_sequence_clip(
                project_id,
                track_id,
                clip_id,
                name,
                spec,
                start_frame,
                placement_mode,
                transform,
            )?)
        })
    }

    /// Scans a directory of numbered transparent PNG files and imports them as a single
    /// frame-accurate timeline image sequence clip.
    #[allow(clippy::too_many_arguments)]
    pub fn import_image_sequence_clip_from_dir(
        &self,
        project_id: &str,
        track_id: &str,
        clip_id: String,
        name: String,
        dir_path: &str,
        gap_policy: GapPolicy,
        substitute_path: Option<String>,
        start_frame: u64,
        placement_mode: ClipPlacementMode,
        transform: Option<ClipTransform>,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        let spec = scan_png_sequence_directory_adapter(
            std::path::Path::new(dir_path),
            gap_policy,
            substitute_path,
        )?;
        validate_image_sequence_files_exist(&spec)?;
        self.record_timeline_edit(project_id, source, "Image sequence imported", || {
            Ok(self.timeline_flows().add_image_sequence_clip(
                project_id,
                track_id,
                clip_id,
                name,
                spec,
                start_frame,
                placement_mode,
                transform,
            )?)
        })
    }

    /// Updates the gap handling policy for an existing image sequence clip.
    pub fn set_clip_image_sequence_gap_policy(
        &self,
        project_id: &str,
        clip_id: &str,
        gap_policy: GapPolicy,
        substitute_path: Option<String>,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        if gap_policy == GapPolicy::SubstitutePath {
            if let Some(ref path) = substitute_path {
                if !path.trim().is_empty() && !std::path::Path::new(path).is_file() {
                    return Err(CoreError::Timeline(TimelineError::InvalidSpec(format!(
                        "差し替え用PNG画像が見つかりません: {path}"
                    ))));
                }
            }
        }
        self.record_timeline_edit(
            project_id,
            source,
            "Image sequence gap policy updated",
            || {
                Ok(self.timeline_flows().set_clip_image_sequence_gap_policy(
                    project_id,
                    clip_id,
                    gap_policy,
                    substitute_path,
                )?)
            },
        )
    }

    /// Replaces (or fills) a single numbered frame slot within an image sequence clip.
    pub fn replace_clip_image_sequence_frame(
        &self,
        project_id: &str,
        clip_id: &str,
        frame_number: u64,
        new_path: String,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        if !std::path::Path::new(new_path.trim()).is_file() {
            return Err(CoreError::Timeline(TimelineError::InvalidSpec(format!(
                "差し替え用フレームPNGが見つかりません: {new_path}"
            ))));
        }
        self.record_timeline_edit(project_id, source, "Image sequence frame replaced", || {
            Ok(self.timeline_flows().replace_clip_image_sequence_frame(
                project_id,
                clip_id,
                frame_number,
                new_path,
            )?)
        })
    }

    /// Exports the timeline (or specified frame range) as a numbered transparent PNG sequence
    /// using the exact same frame renderer as Preview PNG.
    pub fn export_timeline_png_sequence(
        &self,
        project_id: &str,
        spec: &PngSequenceExportSpec,
    ) -> Result<PngSequenceExportOutcome, CoreError> {
        let sequence = self.timeline_flows().get_timeline(project_id)?;
        let outcome = export_timeline_png_sequence_adapter(&sequence, spec, &self.frame_renderer)?;
        Ok(outcome)
    }
    pub fn set_audio_split_edit(
        &self,
        project_id: &str,
        edit: AudioSplitEdit,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Audio split edit updated", || {
            Ok(self
                .timeline_flows()
                .set_audio_split_edit(project_id, edit)?)
        })
    }

    pub fn remove_audio_split_edit(
        &self,
        project_id: &str,
        clip_id: &str,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Audio split edit removed", || {
            Ok(self
                .timeline_flows()
                .remove_audio_split_edit(project_id, clip_id)?)
        })
    }

    pub fn set_clip_speed_ramp(
        &self,
        project_id: &str,
        ramp: SpeedRampSpec,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Clip speed ramp updated", || {
            Ok(self
                .timeline_flows()
                .set_clip_speed_ramp(project_id, ramp)?)
        })
    }

    pub fn remove_clip_speed_ramp(
        &self,
        project_id: &str,
        clip_id: &str,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Clip speed ramp removed", || {
            Ok(self
                .timeline_flows()
                .remove_clip_speed_ramp(project_id, clip_id)?)
        })
    }

    pub fn set_styled_transition(
        &self,
        project_id: &str,
        spec: StyledTransitionSpec,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Styled transition updated", || {
            Ok(self
                .timeline_flows()
                .set_styled_transition(project_id, spec)?)
        })
    }

    pub fn remove_styled_transition(
        &self,
        project_id: &str,
        clip_id: &str,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Styled transition removed", || {
            Ok(self
                .timeline_flows()
                .remove_styled_transition(project_id, clip_id)?)
        })
    }

    pub fn add_timeline_marker(
        &self,
        project_id: &str,
        marker: TimelineMarker,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Timeline marker added", || {
            Ok(self.timeline_flows().add_marker(project_id, marker)?)
        })
    }

    pub fn remove_timeline_marker(
        &self,
        project_id: &str,
        marker_id: &str,
        source: &str,
    ) -> Result<TimelineSequence, CoreError> {
        self.record_timeline_edit(project_id, source, "Timeline marker removed", || {
            Ok(self.timeline_flows().remove_marker(project_id, marker_id)?)
        })
    }

    pub fn snap_to_nearest_marker(
        &self,
        project_id: &str,
        time_ms: u32,
        tolerance_ms: u32,
    ) -> Result<Option<u32>, CoreError> {
        Ok(self
            .timeline_flows()
            .snap_to_nearest_marker(project_id, time_ms, tolerance_ms)?)
    }

    pub fn detect_audio_beats_to_markers(
        &self,
        project_id: &str,
        audio_path: &str,
        options: &BeatDetectionOptions,
        source: &str,
    ) -> Result<(TimelineSequence, DetectedBeats), CoreError> {
        let before = self.timeline_flows().get_timeline(project_id)?;
        let (seq, detected) = self.timeline_flows().detect_audio_beats_to_markers(
            project_id,
            audio_path,
            options,
            &self.beat_detector,
        )?;
        self.edit_history
            .record_timeline_edit(project_id, before, seq.clone());
        self.record_sync(
            project_id,
            seq.revision,
            source,
            &format!(
                "{} beat marker(s) detected ({:.1} BPM)",
                detected.beat_times_ms.len(),
                detected.estimated_bpm
            ),
        )?;
        Ok((seq, detected))
    }

    pub fn list_presets(&self) -> Result<Vec<CreativePreset>, CoreError> {
        Ok(self.preset_flows().list_all()?)
    }

    pub fn search_presets(
        &self,
        query: &PresetSearchQuery,
    ) -> Result<Vec<CreativePreset>, CoreError> {
        Ok(self.preset_flows().search(query)?)
    }

    pub fn get_preset(&self, id: &str) -> Result<CreativePreset, CoreError> {
        Ok(self.preset_flows().get_preset(id)?)
    }

    pub fn tune_preset(
        &self,
        base_preset_id: &str,
        overrides: &PresetTuningOverrides,
    ) -> Result<CreativePreset, CoreError> {
        Ok(self.preset_flows().tune_preset(base_preset_id, overrides)?)
    }

    pub fn save_custom_macro(
        &self,
        input: CustomMacroInput,
        base_preset_ids: &[String],
    ) -> Result<CreativePreset, CoreError> {
        Ok(self
            .preset_flows()
            .create_and_save_macro(input, base_preset_ids)?)
    }

    pub fn save_custom_preset(&self, preset: CreativePreset) -> Result<CreativePreset, CoreError> {
        Ok(self.preset_flows().save_custom_preset(preset)?)
    }

    pub fn duplicate_preset(
        &self,
        source_id: &str,
        new_id: String,
        new_name: Option<String>,
    ) -> Result<CreativePreset, CoreError> {
        Ok(self
            .preset_flows()
            .duplicate_preset(source_id, new_id, new_name)?)
    }

    pub fn delete_preset(&self, id: &str) -> Result<(), CoreError> {
        Ok(self.preset_flows().delete_preset(id)?)
    }

    pub fn export_preset_json(&self, id: &str) -> Result<String, CoreError> {
        Ok(self.preset_flows().export_preset_json(id)?)
    }

    pub fn import_preset_json(
        &self,
        raw_json: &str,
        override_id: Option<String>,
        overwrite: bool,
    ) -> Result<CreativePreset, CoreError> {
        Ok(self
            .preset_flows()
            .import_preset_json(raw_json, override_id, overwrite)?)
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

    fn finish_project_edit(
        &self,
        project_id: &str,
        snapshot: ProjectSnapshot,
        source: &str,
        summary: &str,
    ) -> Result<ProjectSnapshot, CoreError> {
        self.edit_history.record_project_edit(project_id);
        let snapshot = self.with_history_flags(project_id, snapshot);
        self.record_sync(project_id, snapshot.document.revision, source, summary)?;
        Ok(snapshot)
    }

    fn record_timeline_edit<F>(
        &self,
        project_id: &str,
        source: &str,
        summary: &str,
        mutate: F,
    ) -> Result<TimelineSequence, CoreError>
    where
        F: FnOnce() -> Result<TimelineSequence, CoreError>,
    {
        let before = self.timeline_flows().get_timeline(project_id)?;
        let after = mutate()?;
        self.edit_history
            .record_timeline_edit(project_id, before, after.clone());
        self.record_sync(project_id, after.revision, source, summary)?;
        Ok(after)
    }

    fn with_history_flags(
        &self,
        project_id: &str,
        mut snapshot: ProjectSnapshot,
    ) -> ProjectSnapshot {
        snapshot.can_undo = snapshot.can_undo || self.edit_history.can_undo(project_id);
        snapshot.can_redo = snapshot.can_redo || self.edit_history.can_redo(project_id);
        snapshot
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

fn to_retouch_render_request(doc: &ProjectDocument) -> RetouchRenderRequest {
    let tone_curve = compose_document_tone_curve(&doc.tone_curve, &doc.color_wheels);
    let selection = doc.selection.as_ref().map(to_selection_spec);

    RetouchRenderRequest {
        project_id: doc.id.clone(),
        revision: doc.revision,
        width: doc.canvas.width,
        height: doc.canvas.height,
        background_hex: doc.canvas.background_hex.clone(),
        layers: doc
            .layers
            .iter()
            .map(|layer| RetouchLayerSpec {
                base: ProLayerSpec {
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
                },
                name: Some(layer.name.clone()),
                is_adjustment: layer.kind == LayerKind::Adjustment,
                tone_curve: None,
                brush_strokes: layer
                    .brush_strokes
                    .iter()
                    .map(to_brush_stroke_spec)
                    .collect(),
                mask_disabled: layer.mask_disabled,
                mask_inverted: layer.mask_inverted,
                selection: None,
                vector: to_vector_layer_spec(layer.text_spec.as_ref(), layer.shape_spec.as_ref())
                    .map(|content| VectorLayerSpec {
                        layout_width: doc.canvas.width,
                        layout_height: doc.canvas.height,
                        content,
                    }),
                solid_fill_hex: if layer.kind == LayerKind::SolidFill && layer.shape_spec.is_none()
                {
                    layer.fill_hex.clone()
                } else {
                    None
                },
                model3d: if layer.kind == LayerKind::Model3d || layer.model3d_spec.is_some() {
                    Some(to_render_model3d(
                        layer
                            .model3d_spec
                            .as_ref()
                            .unwrap_or(&Model3dLayerSpec::default()),
                    ))
                } else {
                    None
                },
            })
            .collect(),
        master_adjustment: to_render_adjustment(&doc.master_adjustment),
        master_preset: None,
        tone_curve,
        selection,
        crop: doc.crop.as_ref().map(|crop| RenderCropBounds {
            x: crop.x,
            y: crop.y,
            width: crop.width,
            height: crop.height,
        }),
    }
}

fn to_render_model3d(spec: &Model3dLayerSpec) -> Model3dLayerRenderSpec {
    Model3dLayerRenderSpec {
        position: spec.position,
        rotation_deg: spec.rotation_deg,
        scale: spec.scale,
        camera_position: spec.camera_position,
        camera_target: spec.camera_target,
        camera_fov_y_deg: spec.camera_fov_y_deg,
        camera_roll_deg: spec.camera_roll_deg,
        ambient_intensity: spec.ambient_intensity,
        key_light_direction: spec.key_light_direction,
        key_light_intensity: spec.key_light_intensity,
        key_light_color_hex: spec.key_light_color_hex.clone(),
        base_color_hex: spec.base_color_hex.clone(),
        metallic: spec.metallic,
        roughness: spec.roughness,
        supersample: spec.supersample,
        environment_preset: match spec.environment_preset {
            Model3dLayerEnvironmentPreset::None => Model3dRenderEnvPreset::None,
            Model3dLayerEnvironmentPreset::StudioSoftbox => Model3dRenderEnvPreset::StudioSoftbox,
            Model3dLayerEnvironmentPreset::WarmSunset => Model3dRenderEnvPreset::WarmSunset,
            Model3dLayerEnvironmentPreset::CyberNeon => Model3dRenderEnvPreset::CyberNeon,
            Model3dLayerEnvironmentPreset::NaturalDaylight => {
                Model3dRenderEnvPreset::NaturalDaylight
            }
        },
        environment_intensity: spec.environment_intensity,
        rim_light_intensity: spec.rim_light_intensity,
        ground_shadow_enabled: spec.ground_shadow_enabled,
        ground_shadow_opacity: spec.ground_shadow_opacity,
        ground_shadow_softness: spec.ground_shadow_softness,
    }
}

fn to_vector_layer_spec(
    text: Option<&TextLayerSpec>,
    shape: Option<&ShapeLayerSpec>,
) -> Option<VectorContentSpec> {
    if let Some(text) = text {
        return Some(VectorContentSpec::Text(TextRenderSpec {
            text: text.text.clone(),
            font_family: text.font_family.clone(),
            font_size: text.font_size,
            color_hex: text.color_hex.clone(),
            align: match text.align {
                TextAlign::Left => TextAlignSpec::Left,
                TextAlign::Center => TextAlignSpec::Center,
                TextAlign::Right => TextAlignSpec::Right,
            },
            line_height: text.line_height,
            outline_color_hex: text.outline_color_hex.clone(),
            outline_width: text.outline_width,
        }));
    }
    shape.map(|shape| {
        VectorContentSpec::Shape(ShapeRenderSpec {
            kind: match shape.kind {
                ShapeKind::Rectangle => ShapeKindSpec::Rectangle,
                ShapeKind::Ellipse => ShapeKindSpec::Ellipse,
                ShapeKind::RoundedRect => ShapeKindSpec::RoundedRect,
                ShapeKind::Line => ShapeKindSpec::Line,
            },
            fill_hex: shape.fill_hex.clone(),
            stroke_hex: shape.stroke_hex.clone(),
            stroke_width: shape.stroke_width,
            corner_radius: shape.corner_radius,
            width_px: shape.width_px,
            height_px: shape.height_px,
        })
    })
}

fn compose_document_tone_curve(
    curve: &ProjectToneCurve,
    wheels: &ColorWheelsSpec,
) -> Option<ToneCurveSpec> {
    if curve.is_identity() && wheels.is_neutral() {
        return None;
    }

    let base_spec = to_tone_curve_spec(curve);
    if wheels.is_neutral() {
        return Some(base_spec);
    }

    let red = compose_channel_with_wheel(
        &base_spec.red,
        wheels.lift.r + wheels.lift.luma,
        wheels.gamma.r + wheels.gamma.luma,
        wheels.gain.r + wheels.gain.luma,
    );
    let green = compose_channel_with_wheel(
        &base_spec.green,
        wheels.lift.g + wheels.lift.luma,
        wheels.gamma.g + wheels.gamma.luma,
        wheels.gain.g + wheels.gain.luma,
    );
    let blue = compose_channel_with_wheel(
        &base_spec.blue,
        wheels.lift.b + wheels.lift.luma,
        wheels.gamma.b + wheels.gamma.luma,
        wheels.gain.b + wheels.gain.luma,
    );

    Some(ToneCurveSpec {
        rgb: base_spec.rgb,
        red,
        green,
        blue,
    })
}

fn compose_channel_with_wheel(
    base_points: &[CurvePoint],
    lift: f64,
    gamma: f64,
    gain: f64,
) -> Vec<CurvePoint> {
    let lut = build_channel_lut(base_points).ok();
    let sample_xs: [f32; 9] = [0.0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1.0];
    let power = 2.0_f64.powf((-gamma * 0.75).clamp(-3.0, 3.0));
    let gain_scale = (1.0 + gain * 0.5).max(0.05);

    sample_xs
        .iter()
        .map(|&x| {
            let base_y = lut.as_ref().map_or(f64::from(x), |table| {
                let idx = ((x * 255.0).round() as usize).min(255);
                f64::from(table[idx])
            });
            let lifted = base_y + lift * 0.25 * (1.0 - base_y);
            let gained = (lifted * gain_scale).clamp(0.0, 1.0);
            let out = gained.powf(power).clamp(0.0, 1.0);
            CurvePoint::new(x, out as f32)
        })
        .collect()
}

fn to_tone_curve_spec(curve: &ProjectToneCurve) -> ToneCurveSpec {
    ToneCurveSpec {
        rgb: curve
            .rgb
            .iter()
            .map(|pt| CurvePoint::new(pt.x as f32, pt.y as f32))
            .collect(),
        red: curve
            .red
            .iter()
            .map(|pt| CurvePoint::new(pt.x as f32, pt.y as f32))
            .collect(),
        green: curve
            .green
            .iter()
            .map(|pt| CurvePoint::new(pt.x as f32, pt.y as f32))
            .collect(),
        blue: curve
            .blue
            .iter()
            .map(|pt| CurvePoint::new(pt.x as f32, pt.y as f32))
            .collect(),
    }
}

fn to_selection_spec(selection: &CanvasSelection) -> SelectionSpec {
    SelectionSpec {
        shape: match selection.shape {
            ProjectSelectionShape::Rectangle => RenderSelectionShape::Rectangle,
            ProjectSelectionShape::Ellipse => RenderSelectionShape::Ellipse,
        },
        x: selection.x as f32,
        y: selection.y as f32,
        width: selection.width as f32,
        height: selection.height as f32,
        feather_px: selection.feather_px as f32,
        inverted: selection.inverted,
    }
}

fn to_brush_stroke_spec(stroke: &LayerBrushStroke) -> BrushStrokeSpec {
    BrushStrokeSpec {
        target: match stroke.mode {
            BrushStrokeMode::Paint => BrushTarget::Paint,
            BrushStrokeMode::MaskHide => BrushTarget::MaskHide,
            BrushStrokeMode::MaskReveal => BrushTarget::MaskReveal,
        },
        points: stroke
            .points
            .iter()
            .map(|&(x, y)| BrushPoint::new(x as f32, y as f32))
            .collect(),
        radius_px: stroke.radius_px as f32,
        hardness: stroke.hardness as f32,
        opacity: stroke.opacity as f32,
        color_hex: stroke.color_hex.clone(),
        spacing: 0.25,
        selection: stroke.selection.as_ref().map(to_selection_spec),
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

fn to_render_levels_channel(ch: &LevelsChannel) -> RenderLevelsChannel {
    RenderLevelsChannel {
        in_black: ch.in_black,
        gamma: ch.gamma,
        in_white: ch.in_white,
        out_black: ch.out_black,
        out_white: ch.out_white,
    }
}

fn to_render_levels(levels: &LevelsAdjustment) -> RenderLevelsAdjustment {
    RenderLevelsAdjustment {
        rgb: to_render_levels_channel(&levels.rgb),
        r: to_render_levels_channel(&levels.r),
        g: to_render_levels_channel(&levels.g),
        b: to_render_levels_channel(&levels.b),
    }
}

fn to_render_hsl_band(band: &HslBandAdjustment) -> RenderHslBandAdjustment {
    RenderHslBandAdjustment {
        hue: band.hue,
        saturation: band.saturation,
        lightness: band.lightness,
    }
}

fn to_render_hsl(hsl: &HslAdjustment) -> RenderHslAdjustment {
    RenderHslAdjustment {
        master: to_render_hsl_band(&hsl.master),
        red: to_render_hsl_band(&hsl.red),
        orange: to_render_hsl_band(&hsl.orange),
        yellow: to_render_hsl_band(&hsl.yellow),
        green: to_render_hsl_band(&hsl.green),
        aqua: to_render_hsl_band(&hsl.aqua),
        blue: to_render_hsl_band(&hsl.blue),
        purple: to_render_hsl_band(&hsl.purple),
        magenta: to_render_hsl_band(&hsl.magenta),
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
        levels: adj.levels.as_ref().map(to_render_levels),
        hsl: adj.hsl.as_ref().map(to_render_hsl),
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
        BlendMode::SoftLight => "soft_light",
        BlendMode::HardLight => "hard_light",
        BlendMode::ColorDodge => "color_dodge",
        BlendMode::ColorBurn => "color_burn",
        BlendMode::LinearDodge => "linear_dodge",
        BlendMode::LinearBurn => "linear_burn",
        BlendMode::Difference => "difference",
        BlendMode::Exclusion => "exclusion",
        BlendMode::Hue => "hue",
        BlendMode::Saturation => "saturation",
        BlendMode::Color => "color",
        BlendMode::Luminosity => "luminosity",
    }
}

impl ShitateyaApp {
    pub fn execute_idempotent_transaction(
        &self,
        project_id: &str,
        request: crate::features::timeline::domain::idempotent_tx::ExecuteIdempotentTransactionRequest,
    ) -> Result<
        crate::features::timeline::domain::idempotent_tx::ExecuteIdempotentTransactionOutcome,
        CoreError,
    > {
        let mut outcome_slot = None;
        let label = if request.label.trim().is_empty() {
            "自動編集".to_string()
        } else {
            request.label.trim().to_string()
        };
        let source = if request.source_label.trim().is_empty() {
            "agent:mcp".to_string()
        } else {
            request.source_label.clone()
        };
        let _ = self.record_timeline_edit(project_id, &source, &label, || {
            let (seq, outcome) = self
                .timeline_flows()
                .execute_idempotent_transaction(project_id, request)?;
            outcome_slot = Some(outcome);
            Ok(seq)
        })?;
        Ok(outcome_slot.expect("transaction outcome populated"))
    }

    pub fn list_edit_transactions(
        &self,
        project_id: &str,
    ) -> Result<
        Vec<crate::features::timeline::domain::idempotent_tx::EditTransactionRecord>,
        CoreError,
    > {
        Ok(self.get_timeline(project_id)?.edit_transactions)
    }

    pub fn undo_edit_transaction(
        &self,
        project_id: &str,
        tx_id: &str,
        force: bool,
    ) -> Result<crate::features::timeline::domain::idempotent_tx::EditTransactionRecord, CoreError>
    {
        let mut record_slot = None;
        let _ = self.record_timeline_edit(
            project_id,
            "gui",
            "自動編集の一括取り消し",
            || {
                let (seq, record) = self
                    .timeline_flows()
                    .undo_edit_transaction(project_id, tx_id, force)?;
                record_slot = Some(record);
                Ok(seq)
            },
        )?;
        Ok(record_slot.expect("undo record populated"))
    }

    pub fn set_bible_document(
        &self,
        project_id: &str,
        bible: Option<crate::features::project::domain::bible_sync::ProjectBibleDocument>,
    ) -> Result<ProjectSnapshot, CoreError> {
        Ok(self.project_flows().set_bible_document(project_id, bible)?)
    }

    pub fn get_bible_context(
        &self,
        project_id: &str,
        query: &crate::features::project::domain::bible_sync::BibleContextQuery,
    ) -> Result<crate::features::project::domain::bible_sync::ResolvedBibleContext, CoreError> {
        let snap = self.project_flows().get_project(project_id)?;
        let bible = snap.document.bible.unwrap_or_else(|| {
            crate::features::project::domain::bible_sync::ProjectBibleDocument::new(
                snap.document.id.clone(),
                snap.document.name.clone(),
            )
        });
        Ok(
            crate::features::project::domain::bible_sync::resolve_effective_bible_context(
                &bible, query,
            ),
        )
    }

    pub fn list_bible_proposals(
        &self,
        project_id: &str,
        status_filter: Option<crate::features::project::domain::bible_sync::BibleProposalStatus>,
    ) -> Result<Vec<crate::features::project::domain::bible_sync::BibleChangeProposal>, CoreError>
    {
        let snap = self.project_flows().get_project(project_id)?;
        let proposals = snap.document.bible.map(|b| b.proposals).unwrap_or_default();
        Ok(match status_filter {
            Some(status) => proposals
                .into_iter()
                .filter(|p| p.status == status)
                .collect(),
            None => proposals,
        })
    }

    pub fn propose_bible_change(
        &self,
        project_id: &str,
        request: crate::features::project::domain::bible_sync::ProposeBibleChangeRequest,
    ) -> Result<
        (
            ProjectSnapshot,
            crate::features::project::domain::bible_sync::ProposeBibleChangeOutcome,
        ),
        CoreError,
    > {
        let snap = self.project_flows().get_project(project_id)?;
        let mut bible = snap.document.bible.clone().unwrap_or_else(|| {
            crate::features::project::domain::bible_sync::ProjectBibleDocument::new(
                snap.document.id.clone(),
                snap.document.name.clone(),
            )
        });
        let outcome = crate::features::project::domain::bible_sync::propose_bible_change(
            &mut bible, request,
        )?;
        let updated = if outcome.deduplicated {
            snap
        } else {
            self.project_flows()
                .set_bible_document(project_id, Some(bible))?
        };
        Ok((updated, outcome))
    }

    pub fn decide_bible_proposal(
        &self,
        project_id: &str,
        request: crate::features::project::domain::bible_sync::DecideBibleProposalRequest,
    ) -> Result<
        (
            ProjectSnapshot,
            crate::features::project::domain::bible_sync::BibleChangeProposal,
        ),
        CoreError,
    > {
        let snap = self.project_flows().get_project(project_id)?;
        let mut bible = snap.document.bible.ok_or_else(|| {
            CoreError::Project(ProjectError::InvalidSpec(
                "このプロジェクトには設定資料データがありません".to_string(),
            ))
        })?;
        let decided = crate::features::project::domain::bible_sync::decide_bible_proposal(
            &mut bible, request,
        )?;
        let updated = self
            .project_flows()
            .set_bible_document(project_id, Some(bible))?;
        Ok((updated, decided))
    }

    pub fn preview_bible_external_send(
        &self,
        project_id: &str,
        request: &crate::features::project::domain::bible_sync::ExternalSendPreviewRequest,
    ) -> Result<crate::features::project::domain::bible_sync::ExternalSendPreviewResult, CoreError>
    {
        let snap = self.project_flows().get_project(project_id)?;
        let bible = snap.document.bible.unwrap_or_else(|| {
            crate::features::project::domain::bible_sync::ProjectBibleDocument::new(
                snap.document.id.clone(),
                snap.document.name.clone(),
            )
        });
        Ok(
            crate::features::project::domain::bible_sync::preview_bible_external_send(
                &bible, request,
            )?,
        )
    }
}

const AUDIO_CLIP_EXTENSIONS: &[&str] = &["mp3", "wav", "flac", "m4a", "aac", "ogg", "opus"];

fn is_audio_source_path(path: &str) -> bool {
    let trimmed = path.trim();
    let file_name = trimmed.rsplit(['/', '\\']).next().unwrap_or(trimmed);
    let Some((stem, ext)) = file_name.rsplit_once('.') else {
        return false;
    };
    !stem.is_empty() && AUDIO_CLIP_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str())
}
