import { listen } from "@tauri-apps/api/event";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  buildDemoSeriesHubSnapshot,
  reconcileClientProductionContext,
} from "../features/project/seriesProductionModel";
import {
  computeCompensatedAnchorState,
  computeReparentOrUnparentBakedState,
  detectParentCycleInTimeline,
  MAX_ANCHOR_COORD,
  MIN_ANCHOR_COORD,
} from "../features/timeline/parentAnchorMath";
import {
  resolveVisibleVisualClipsAt,
  resolveVisibleVisualClipsAtFrame,
} from "../features/timeline/playbackEngine";
import {
  buildLocalPreviewCachePlan,
  previewCacheStoreActions,
} from "../features/timeline/previewCacheStore";
import {
  exportTimelineInterchangeLocal,
  importTimelineInterchangeLocal,
} from "../features/timeline/timelineInterchangeEngine";
import {
  buildDemoProjectHubSnapshot,
  DEFAULT_BROWSER_PROJECTS_DIR,
  extractParentDirectory,
  getDialogDirFromMap,
  hasDirectoryComponent,
  inferFolderLabelFromPath,
  joinPathWithFilename,
  sanitizeProjectFileStem,
  setDialogDirInMap,
} from "../features/topbar/projectHubModel";
import { buildVariantPreviewFilename } from "../features/topbar/videoMultiAspectPlan";
import {
  buildSampleCameraShakePath,
  buildSampleTrackingSequence,
  computeStabilizationPath,
  normalizeStabilizationConfig,
  trackRegionAcrossFrames,
} from "../features/tracking/motionTrackingMath";
import {
  type AddClipEffectInput_Deserialize,
  type AddClipInput_Deserialize,
  type AddLayerInput_Deserialize,
  type AddMediaAssetsInput,
  type AddMediaAssetsResultDto_Serialize,
  type AddRegisteredProjectFolderInput_Deserialize,
  type AddSeriesEpisodeInput_Deserialize,
  type AddSeriesEpisodeResultDto_Serialize,
  type AddShapeLayerInput_Deserialize,
  type AddTextLayerInput_Deserialize,
  type AddTrackInput,
  type AgentBridgeStatusDto_Serialize,
  type AgentSyncEventDto,
  type AnalyzeClipMotionTrackInput_Deserialize,
  type AnalyzeClipStabilizationInput_Deserialize,
  type AppendMediaClipsInput_Deserialize,
  type AppInfoDto,
  type ApplyAdjustmentInput,
  type ApplyCropInput_Deserialize,
  type AssignProjectFileProductionInput_Deserialize,
  type AssignProjectProductionInput_Deserialize,
  type AudioMixPresetDto,
  type BundleProjectsInput_Deserialize,
  type CancelPreviewCacheInput,
  type ClipAdvancedColorSpecDto_Serialize,
  type ClipKeyerSpecDto,
  type ClipMotionTrackingSpecDto_Serialize,
  type ClipPlacementModeDto,
  type ClipSceneSettingRefsDto_Deserialize,
  type ClipSceneSettingRefsDto_Serialize,
  type CompareImageExportCandidatesInput_Deserialize,
  type CompoundClipDefinitionDto_Serialize,
  type CompoundInstanceMetaDto_Deserialize,
  type CompoundInstanceMetaDto_Serialize,
  type CreateCompoundClipInput_Deserialize,
  type CreateCompoundClipResultDto_Serialize,
  type CreateProjectInput,
  type CreateProjectSeriesInput,
  type CreateProjectSeriesResultDto_Serialize,
  commands,
  type DecomposeCompoundClipInput,
  type DecomposeCompoundClipResultDto_Serialize,
  type DeleteCustomLutInput,
  type DialogDirsDto_Serialize,
  type DialogKindDto,
  type DiscoveredProjectFileDto_Serialize,
  type DuplicateCompoundClipIndependentInput_Deserialize,
  type DuplicateCompoundClipIndependentResultDto_Serialize,
  type ExportComparisonResultDto_Serialize,
  type ExportedVideoVariantResultDto,
  type ExportImageInput_Deserialize,
  type ExportImageResultDto,
  type ExportProgressEventDto_Serialize,
  type ExportPsdInput,
  type ExportPsdResultDto,
  type ExportSubtitlesSrtInput_Deserialize,
  type ExportTimelineInterchangeInput_Deserialize,
  type ExportTimelineInterchangeResultDto,
  type ExportTimelineVideoVariantsInput_Deserialize,
  type ExportVideoInput_Deserialize,
  type ExportVideoResultDto,
  type ExtractBundleProjectInput,
  type ExtractedBundleProjectReportDto_Serialize,
  type GetDialogDirInput,
  type ImportPsdInput,
  type ImportSubtitlesSrtInput,
  type ImportTimelineInterchangeInput_Deserialize,
  type ImportTimelineInterchangeResultDto_Serialize,
  type InspectPreviewCacheInput_Deserialize,
  type KaraokeSubtitleSpecDto_Serialize,
  type LayerDto_Serialize,
  type MediaAssetDto_Serialize,
  type MediaAssetKindDto,
  type MoveTimelineClipInput,
  type MultiProjectBundleReportDto_Serialize,
  type OpenProjectInput,
  type PlaceCompoundClipReferenceInput_Deserialize,
  type PlaceCompoundClipReferenceResultDto_Serialize,
  type PreparePreviewCacheInput_Deserialize,
  type PreviewCachePlanDto_Serialize,
  type ProjectHubSnapshotDto_Serialize,
  type ProjectProductionContextDto_Serialize,
  type ProjectSnapshotDto_Serialize,
  type RecordRecentProjectInput,
  type RemoveClipEffectInput,
  type RemoveClipKeyframeInput,
  type RemoveMediaAssetInput,
  type RemoveRegisteredProjectFolderInput,
  type RemoveSubtitleCueInput,
  type RemoveTimelineClipInput,
  type RenameProjectSeriesInput,
  type RenameSeriesEpisodeInput,
  type RenderTimelineFrameInput_Deserialize,
  type ReorderLayersInput,
  type ReorderSeriesEpisodesInput,
  type ResolveNewProjectSavePathInput_Deserialize,
  type SaveProjectInput,
  type SetAudioMixPresetInput,
  type SetClipAdvancedColorInput_Deserialize,
  type SetClipAnchorInput_Deserialize,
  type SetClipAudioMixInput,
  type SetClipBlendModeInput,
  type SetClipKeyerInput_Deserialize,
  type SetClipMotionTrackingInput_Deserialize,
  type SetClipParentInput_Deserialize,
  type SetClipSceneSettingsInput_Deserialize,
  type SetCompoundInstanceMetadataInput_Deserialize,
  type SetDefaultKaraokeSubtitleInput_Deserialize,
  type SetDefaultProjectsDirInput,
  type SetDialogDirInput,
  type SetSubtitleKaraokeInput_Deserialize,
  type SetTrackAudioMixInput,
  type SetTrackStateInput_Deserialize,
  type SetTrackVoiceCleanupInput_Deserialize,
  type SetTransitionInput_Deserialize,
  type SetWorkspaceInput,
  type SplitTimelineClipInput_Deserialize,
  type SplitTimelineClipResultDto_Serialize,
  type SubtitleCueDto,
  type TimelineClipDto_Serialize,
  type TimelineFrameMetaDto,
  type TimelineSnapshotDto_Serialize,
  type TimelineTrackDto_Serialize,
  type TrackKindDto,
  type TrimTimelineClipInput_Deserialize,
  type UnlinkCompoundClipInstanceInput_Deserialize,
  type UnlinkCompoundClipInstanceResultDto_Serialize,
  type UpdateClipAdjustmentInput,
  type UpdateClipKeyframeInput_Deserialize,
  type UpdateClipTransformInput,
  type UpdateCompoundNestedClipInput_Deserialize,
  type UpdateLayerInput_Deserialize,
  type UpdateProjectSettingsInput_Deserialize,
  type UpdateProjectSettingsResultDto_Serialize,
  type UpdateShapeLayerInput_Deserialize,
  type UpdateTextLayerInput_Deserialize,
  type UpsertClipKeyframeInput,
  type UpsertCompoundNestedSubtitleCueInput_Deserialize,
  type UpsertCustomLutInput,
  type UpsertDuckingRuleInput,
  type UpsertSubtitleCueInput,
  type VoiceCleanupSpecDto_Serialize,
} from "../generated/bindings";
import {
  DEFAULT_CLIP_TRANSFORM,
  DEFAULT_SUBTITLE_STYLE,
  ensureShtExtension,
  type StudioClient,
  ZERO_CLIP_ADJUSTMENT,
  ZERO_COLOR_ADJUSTMENT,
} from "./studioTypes";
import {
  durationMsForFrameSpan,
  durationMsForFrameSpanRational,
  frameCountForDurationMs,
  frameCountForDurationMsRational,
  frameIndexForTimeMs,
  frameIndexForTimeMsRational,
  isFractionalFps,
  isTrackExcludedByMixPreset,
  nominalIntFps,
  resolveRationalFps,
  supportsDropFrame,
  timeMsForFrameIndex,
  timeMsForFrameIndexRational,
} from "./timecode";

export interface SetClipMutedInput {
  projectId: string;
  trackId: string;
  clipId: string;
  muted: boolean;
}

export interface ExtendedStudioClient extends StudioClient {
  updateProjectSettings?: (
    input: UpdateProjectSettingsInput_Deserialize,
  ) => Promise<UpdateProjectSettingsResultDto_Serialize>;
  addTextLayer?: (input: AddTextLayerInput_Deserialize) => Promise<ProjectSnapshotDto_Serialize>;
  addShapeLayer?: (input: AddShapeLayerInput_Deserialize) => Promise<ProjectSnapshotDto_Serialize>;
  updateTextLayer?: (
    input: UpdateTextLayerInput_Deserialize,
  ) => Promise<ProjectSnapshotDto_Serialize>;
  updateShapeLayer?: (
    input: UpdateShapeLayerInput_Deserialize,
  ) => Promise<ProjectSnapshotDto_Serialize>;
  subscribeExportProgress?: (
    handler: (event: ExportProgressEventDto_Serialize) => void,
  ) => Promise<() => void>;
  setTrackAudioMix?: (input: SetTrackAudioMixInput) => Promise<TimelineSnapshotDto_Serialize>;
  setClipAudioMix?: (input: SetClipAudioMixInput) => Promise<TimelineSnapshotDto_Serialize>;
  setClipMuted?: (input: SetClipMutedInput) => Promise<TimelineSnapshotDto_Serialize>;
  setClipBlendMode?: (input: SetClipBlendModeInput) => Promise<TimelineSnapshotDto_Serialize>;
  setClipAnchor?: (input: SetClipAnchorInput_Deserialize) => Promise<TimelineSnapshotDto_Serialize>;
  setClipParent?: (input: SetClipParentInput_Deserialize) => Promise<TimelineSnapshotDto_Serialize>;
  setClipAdvancedColor?: (
    input: SetClipAdvancedColorInput_Deserialize,
  ) => Promise<TimelineSnapshotDto_Serialize>;
  setClipKeyer?: (input: SetClipKeyerInput_Deserialize) => Promise<TimelineSnapshotDto_Serialize>;
  setClipMotionTracking?: (
    input: SetClipMotionTrackingInput_Deserialize,
  ) => Promise<TimelineSnapshotDto_Serialize>;
  analyzeClipStabilization?: (
    input: AnalyzeClipStabilizationInput_Deserialize,
  ) => Promise<TimelineSnapshotDto_Serialize>;
  analyzeClipMotionTrack?: (
    input: AnalyzeClipMotionTrackInput_Deserialize,
  ) => Promise<TimelineSnapshotDto_Serialize>;
  upsertCustomLut?: (input: UpsertCustomLutInput) => Promise<TimelineSnapshotDto_Serialize>;
  deleteCustomLut?: (input: DeleteCustomLutInput) => Promise<TimelineSnapshotDto_Serialize>;
  setSubtitleKaraoke?: (
    input: SetSubtitleKaraokeInput_Deserialize,
  ) => Promise<TimelineSnapshotDto_Serialize>;
  setDefaultKaraokeSubtitle?: (
    input: SetDefaultKaraokeSubtitleInput_Deserialize,
  ) => Promise<TimelineSnapshotDto_Serialize>;
  setTrackVoiceCleanup?: (
    input: SetTrackVoiceCleanupInput_Deserialize,
  ) => Promise<TimelineSnapshotDto_Serialize>;
  updateClipKeyframe?: (
    input: UpdateClipKeyframeInput_Deserialize,
  ) => Promise<TimelineSnapshotDto_Serialize>;
  createCompoundClip?: (
    input: CreateCompoundClipInput_Deserialize,
  ) => Promise<CreateCompoundClipResultDto_Serialize>;
  updateCompoundNestedClip?: (
    input: UpdateCompoundNestedClipInput_Deserialize,
  ) => Promise<TimelineSnapshotDto_Serialize>;
  decomposeCompoundClip?: (
    input: DecomposeCompoundClipInput,
  ) => Promise<DecomposeCompoundClipResultDto_Serialize>;
  placeCompoundClipReference?: (
    input: PlaceCompoundClipReferenceInput_Deserialize,
  ) => Promise<PlaceCompoundClipReferenceResultDto_Serialize>;
  duplicateCompoundClipIndependent?: (
    input: DuplicateCompoundClipIndependentInput_Deserialize,
  ) => Promise<DuplicateCompoundClipIndependentResultDto_Serialize>;
  unlinkCompoundClipInstance?: (
    input: UnlinkCompoundClipInstanceInput_Deserialize,
  ) => Promise<UnlinkCompoundClipInstanceResultDto_Serialize>;
  upsertCompoundNestedSubtitleCue?: (
    input: UpsertCompoundNestedSubtitleCueInput_Deserialize,
  ) => Promise<TimelineSnapshotDto_Serialize>;
  setCompoundInstanceMetadata?: (
    input: SetCompoundInstanceMetadataInput_Deserialize,
  ) => Promise<TimelineSnapshotDto_Serialize>;
  setClipSceneSettings?: (
    input: SetClipSceneSettingsInput_Deserialize,
  ) => Promise<TimelineSnapshotDto_Serialize>;
  getProjectHub?: () => Promise<ProjectHubSnapshotDto_Serialize>;
  setDefaultProjectsDir?: (
    input: SetDefaultProjectsDirInput,
  ) => Promise<ProjectHubSnapshotDto_Serialize>;
  addRegisteredProjectFolder?: (
    input: AddRegisteredProjectFolderInput_Deserialize,
  ) => Promise<ProjectHubSnapshotDto_Serialize>;
  removeRegisteredProjectFolder?: (
    input: RemoveRegisteredProjectFolderInput,
  ) => Promise<ProjectHubSnapshotDto_Serialize>;
  recordRecentProject?: (
    input: RecordRecentProjectInput,
  ) => Promise<ProjectHubSnapshotDto_Serialize>;
  getDialogDir?: (input: GetDialogDirInput) => Promise<string | null>;
  setDialogDir?: (input: SetDialogDirInput) => Promise<DialogDirsDto_Serialize>;
  resolveNewProjectSavePath?: (
    input: ResolveNewProjectSavePathInput_Deserialize,
  ) => Promise<string>;
  createProjectSeries?: (
    input: CreateProjectSeriesInput,
  ) => Promise<CreateProjectSeriesResultDto_Serialize>;
  renameProjectSeries?: (
    input: RenameProjectSeriesInput,
  ) => Promise<ProjectHubSnapshotDto_Serialize>;
  addSeriesEpisode?: (
    input: AddSeriesEpisodeInput_Deserialize,
  ) => Promise<AddSeriesEpisodeResultDto_Serialize>;
  renameSeriesEpisode?: (
    input: RenameSeriesEpisodeInput,
  ) => Promise<ProjectHubSnapshotDto_Serialize>;
  reorderSeriesEpisodes?: (
    input: ReorderSeriesEpisodesInput,
  ) => Promise<ProjectHubSnapshotDto_Serialize>;
  assignProjectProduction?: (
    input: AssignProjectProductionInput_Deserialize,
  ) => Promise<ProjectSnapshotDto_Serialize>;
  assignProjectFileProduction?: (
    input: AssignProjectFileProductionInput_Deserialize,
  ) => Promise<ProjectHubSnapshotDto_Serialize>;
  pickDirectoryPath?: (options: { title: string; defaultPath?: string }) => Promise<string | null>;
  inspectPreviewCache?: (
    input: InspectPreviewCacheInput_Deserialize,
  ) => Promise<PreviewCachePlanDto_Serialize>;
  preparePreviewCache?: (
    input: PreparePreviewCacheInput_Deserialize,
  ) => Promise<PreviewCachePlanDto_Serialize>;
  cancelPreviewCache?: (input: CancelPreviewCacheInput) => Promise<boolean>;
  exportTimelineInterchange?: (
    input: ExportTimelineInterchangeInput_Deserialize,
  ) => Promise<ExportTimelineInterchangeResultDto>;
  importTimelineInterchange?: (
    input: ImportTimelineInterchangeInput_Deserialize,
  ) => Promise<ImportTimelineInterchangeResultDto_Serialize>;
  exportTimelineVideoVariants?: (
    input: ExportTimelineVideoVariantsInput_Deserialize,
  ) => Promise<ExportedVideoVariantResultDto[]>;
  compareImageExportCandidates?: (
    input: CompareImageExportCandidatesInput_Deserialize,
  ) => Promise<ExportComparisonResultDto_Serialize>;
  bundleProjects?: (
    input: BundleProjectsInput_Deserialize,
  ) => Promise<MultiProjectBundleReportDto_Serialize>;
  extractBundleProject?: (
    input: ExtractBundleProjectInput,
  ) => Promise<ExtractedBundleProjectReportDto_Serialize>;
}

export function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" && ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
  );
}

function nowIso(): string {
  return new Date().toISOString();
}

function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function computeTotalDurationMs(tracks: TimelineTrackDto_Serialize[]): number {
  let maxEnd = 0;
  for (const track of tracks) {
    for (const clip of track.clips) {
      maxEnd = Math.max(maxEnd, clip.startMs + clip.durationMs);
    }
    for (const cue of track.subtitleCues) {
      maxEnd = Math.max(maxEnd, cue.endMs);
    }
  }
  return maxEnd;
}

function computeAudibleTrackIds(
  tracks: TimelineTrackDto_Serialize[],
  preset: AudioMixPresetDto,
): string[] {
  const audioTracks = tracks.filter(
    (track) =>
      track.kind === "audio_bgm" || track.kind === "audio_ambient" || track.kind === "audio_sfx",
  );
  const anySolo = audioTracks.some((track) => track.solo);
  return audioTracks
    .filter((track) => {
      if (isTrackExcludedByMixPreset(track, preset)) return false;
      if (track.muted) return false;
      if (anySolo && !track.solo) return false;
      return true;
    })
    .map((track) => track.id);
}

function buildCleanTimeline(
  projectId: string,
  width: number,
  height: number,
  fps: number,
): TimelineSnapshotDto_Serialize {
  const tracks: TimelineTrackDto_Serialize[] = [
    {
      id: "v1",
      name: "Video 1 (Main)",
      kind: "video",
      muted: false,
      solo: false,
      visible: true,
      volumeDb: 0,
      clips: [],
      subtitleCues: [],
    },
    {
      id: "v2",
      name: "Video 2 (Overlay / PiP)",
      kind: "video",
      muted: false,
      solo: false,
      visible: true,
      volumeDb: 0,
      clips: [],
      subtitleCues: [],
    },
    {
      id: "sub_1",
      name: "S1 字幕",
      kind: "subtitle",
      muted: false,
      solo: false,
      visible: true,
      volumeDb: 0,
      clips: [],
      subtitleCues: [],
    },
    {
      id: "a_bgm",
      name: "A1 BGM",
      kind: "audio_bgm",
      muted: false,
      solo: false,
      visible: true,
      volumeDb: 0,
      clips: [],
      subtitleCues: [],
    },
    {
      id: "a_ambient",
      name: "A2 現場音・声",
      kind: "audio_ambient",
      muted: false,
      solo: false,
      visible: true,
      volumeDb: 0,
      clips: [],
      subtitleCues: [],
    },
    {
      id: "a_sfx",
      name: "A3 効果音",
      kind: "audio_sfx",
      muted: false,
      solo: false,
      visible: true,
      volumeDb: 0,
      clips: [],
      subtitleCues: [],
    },
  ];

  const activeMixPreset: AudioMixPresetDto = "full_mix";
  return {
    projectId,
    width,
    height,
    fps,
    totalDurationMs: 0,
    activeMixPreset,
    audibleTrackIds: computeAudibleTrackIds(tracks, activeMixPreset),
    tracks,
    duckingRules: [],
    revision: 1,
  };
}

function trackTailMs(track: TimelineTrackDto_Serialize): number {
  let maxEnd = 0;
  for (const clip of track.clips) {
    maxEnd = Math.max(maxEnd, clip.startMs + clip.durationMs);
  }
  return maxEnd;
}

function trackHasOverlap(
  track: TimelineTrackDto_Serialize,
  startMs: number,
  durationMs: number,
  ignoreClipId?: string,
): boolean {
  const endMs = startMs + durationMs;
  return track.clips.some((existing) => {
    if (ignoreClipId && existing.id === ignoreClipId) return false;
    const existingEnd = existing.startMs + existing.durationMs;
    return existing.startMs < endMs && startMs < existingEnd;
  });
}

function resolveNonOverlappingStart(
  track: TimelineTrackDto_Serialize,
  desiredStartMs: number,
  durationMs: number,
  ignoreClipId?: string,
): number {
  const safeStart = Math.max(0, Math.round(desiredStartMs));
  if (!trackHasOverlap(track, safeStart, durationMs, ignoreClipId)) {
    return safeStart;
  }
  const others = track.clips
    .filter((clip) => !ignoreClipId || clip.id !== ignoreClipId)
    .slice()
    .sort((a, b) => a.startMs - b.startMs);

  let candidate = safeStart;
  for (const existing of others) {
    const existingEnd = existing.startMs + existing.durationMs;
    if (existing.startMs < candidate + durationMs && candidate < existingEnd) {
      candidate = existingEnd;
    }
  }
  return candidate;
}

function sortTrackClips(track: TimelineTrackDto_Serialize): void {
  track.clips.sort((a, b) =>
    a.startMs !== b.startMs ? a.startMs - b.startMs : a.id.localeCompare(b.id),
  );
}

function allocateNextTrack(
  tl: TimelineSnapshotDto_Serialize,
  kind: TrackKindDto,
): TimelineTrackDto_Serialize {
  const sameKindCount = tl.tracks.filter((t) => t.kind === kind).length;
  const nextIndex = sameKindCount + 1;
  const id =
    kind === "video"
      ? `v${nextIndex}`
      : kind === "subtitle"
        ? `sub_${nextIndex}`
        : `${kind}_${nextIndex}`;
  const name =
    kind === "video"
      ? `V${nextIndex} オーバーレイ`
      : kind === "subtitle"
        ? `S${nextIndex} 字幕`
        : kind === "audio_bgm"
          ? `A${nextIndex} BGM`
          : kind === "audio_ambient"
            ? `A${nextIndex} 現場音・声`
            : `A${nextIndex} 効果音`;

  const created: TimelineTrackDto_Serialize = {
    id,
    name,
    kind,
    muted: false,
    solo: false,
    visible: true,
    volumeDb: 0,
    clips: [],
    subtitleCues: [],
  };
  tl.tracks.push(created);
  return created;
}

function placeClipInTimeline(
  tl: TimelineSnapshotDto_Serialize,
  trackId: string,
  clip: TimelineClipDto_Serialize,
  placementMode: ClipPlacementModeDto,
): void {
  const targetIdx = tl.tracks.findIndex((item) => item.id === trackId);
  if (targetIdx < 0) {
    throw new Error(`Track not found: ${trackId}`);
  }
  const targetKind = tl.tracks[targetIdx].kind;
  if (targetKind === "subtitle") {
    throw new Error(`Cannot place media clip on subtitle track: ${trackId}`);
  }

  if (placementMode === "append") {
    const tail = trackTailMs(tl.tracks[targetIdx]);
    if (clip.startMs < tail) {
      clip.startMs = tail;
    }
    tl.tracks[targetIdx].clips.push(clip);
    sortTrackClips(tl.tracks[targetIdx]);
    return;
  }

  if (placementMode === "overlay") {
    for (let idx = targetIdx; idx < tl.tracks.length; idx += 1) {
      const candidateTrack = tl.tracks[idx];
      if (
        candidateTrack.kind === targetKind &&
        !trackHasOverlap(candidateTrack, clip.startMs, clip.durationMs)
      ) {
        candidateTrack.clips.push(clip);
        sortTrackClips(candidateTrack);
        return;
      }
    }
    const newTrack = allocateNextTrack(tl, targetKind);
    newTrack.clips.push(clip);
    sortTrackClips(newTrack);
    return;
  }

  clip.startMs = resolveNonOverlappingStart(tl.tracks[targetIdx], clip.startMs, clip.durationMs);
  tl.tracks[targetIdx].clips.push(clip);
  sortTrackClips(tl.tracks[targetIdx]);
}

function classifyMediaPath(path: string): MediaAssetKindDto {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "psd") return "psd";
  if (["glb", "gltf", "obj", "stl"].includes(ext)) return "model3d";
  if (["mp4", "mov", "mkv", "webm", "avi", "m4v"].includes(ext)) return "video";
  if (["mp3", "wav", "flac", "m4a", "aac", "ogg", "opus"].includes(ext)) return "audio";
  return "image";
}

function buildWaveformPeaks64(seed: string): number[] {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const peaks: number[] = [];
  for (let i = 0; i < 64; i += 1) {
    hash ^= hash << 13;
    hash ^= hash >>> 17;
    hash ^= hash << 5;
    const norm = (Math.abs(hash) % 1000) / 1000;
    const envelope = Math.sin(((i + 0.5) / 64) * Math.PI);
    const val = Math.max(0.1, Math.min(0.96, 0.18 + norm * 0.72 * (0.45 + 0.55 * envelope)));
    peaks.push(Number(val.toFixed(3)));
  }
  return peaks;
}

function formatSrtTimestamp(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const millis = clamped % 1000;
  const totalSec = Math.floor(clamped / 1000);
  const secs = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const mins = totalMin % 60;
  const hours = Math.floor(totalMin / 60);
  return `${String(hours).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")},${String(millis).padStart(3, "0")}`;
}

function parseSrtTimestamp(raw: string): number | null {
  const match = /^(\d{2}):(\d{2}):(\d{2})[,.](\d{3})$/.exec(raw.trim());
  if (!match) return null;
  const [, h, m, s, ms] = match;
  return Number(h) * 3_600_000 + Number(m) * 60_000 + Number(s) * 1000 + Number(ms);
}

function parseSrtText(raw: string): SubtitleCueDto[] {
  const blocks = raw
    .replace(/\r\n/g, "\n")
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean);

  const cues: SubtitleCueDto[] = [];
  blocks.forEach((block, idx) => {
    const lines = block.split("\n");
    const timeLineIdx = lines.findIndex((line) => line.includes("-->"));
    if (timeLineIdx < 0) return;
    const [startRaw, endRaw] = lines[timeLineIdx].split("-->").map((part) => part.trim());
    const startMs = parseSrtTimestamp(startRaw);
    const endMs = parseSrtTimestamp(endRaw);
    if (startMs === null || endMs === null || endMs <= startMs) return;
    const text = lines
      .slice(timeLineIdx + 1)
      .join("\n")
      .trim();
    if (!text) return;
    cues.push({
      id: `cue_srt_${idx + 1}_${Date.now().toString(36)}`,
      startMs,
      endMs,
      text,
      style: { ...DEFAULT_SUBTITLE_STYLE },
    });
  });
  return cues;
}

interface BrowserHistoryEntry {
  snapshot: ProjectSnapshotDto_Serialize;
  timeline: TimelineSnapshotDto_Serialize;
}

interface BrowserProjectRecord {
  snapshot: ProjectSnapshotDto_Serialize;
  timeline: TimelineSnapshotDto_Serialize;
  undoStack: BrowserHistoryEntry[];
  redoStack: BrowserHistoryEntry[];
}

interface SerializedBrowserBundle {
  format: "shitateya.project";
  formatVersion: 1;
  document: ProjectSnapshotDto_Serialize;
  timeline: TimelineSnapshotDto_Serialize;
}

export interface ActiveStudioSessionBridge {
  readonly mode: "browser" | "tauri";
  getProjectId: () => string | null;
  getProject: () => Promise<ProjectSnapshotDto_Serialize | null>;
  getTimeline: () => Promise<TimelineSnapshotDto_Serialize | null>;
  addMediaAssets: (paths: string[]) => Promise<MediaAssetDto_Serialize[]>;
  replaceBrowserTimeline?: (
    projectId: string,
    nextTimeline: TimelineSnapshotDto_Serialize,
    summary: string,
  ) => TimelineSnapshotDto_Serialize | null;
  exportTimelineInterchange?: (
    input: ExportTimelineInterchangeInput_Deserialize,
  ) => Promise<ExportTimelineInterchangeResultDto>;
  importTimelineInterchange?: (
    input: ImportTimelineInterchangeInput_Deserialize,
  ) => Promise<ImportTimelineInterchangeResultDto_Serialize>;
  undoProjectById?: (projectId: string) => Promise<boolean>;
  subscribeSessionChange: (listener: () => void) => () => void;
}

const clientSessionBridgeMap = new WeakMap<ExtendedStudioClient, ActiveStudioSessionBridge>();
let activeStudioSessionBridge: ActiveStudioSessionBridge | null = null;
const activeStudioSessionSwitchListeners = new Set<() => void>();

export function getActiveStudioSessionBridge(): ActiveStudioSessionBridge | null {
  return activeStudioSessionBridge;
}

export function getStudioSessionBridgeForClient(
  client: ExtendedStudioClient,
): ActiveStudioSessionBridge | null {
  return clientSessionBridgeMap.get(client) ?? null;
}

export function setActiveStudioSessionBridge(bridge: ActiveStudioSessionBridge | null): void {
  activeStudioSessionBridge = bridge;
  for (const listener of activeStudioSessionSwitchListeners) {
    listener();
  }
}

export function subscribeActiveStudioSessionChange(listener: () => void): () => void {
  let innerUnsub: (() => void) | null = null;
  const attachInner = () => {
    innerUnsub?.();
    innerUnsub = activeStudioSessionBridge
      ? activeStudioSessionBridge.subscribeSessionChange(listener)
      : null;
  };
  attachInner();
  const onSwitch = () => {
    attachInner();
    listener();
  };
  activeStudioSessionSwitchListeners.add(onSwitch);
  return () => {
    activeStudioSessionSwitchListeners.delete(onSwitch);
    innerUnsub?.();
  };
}

export function createBrowserStudioClient(options?: {
  launchProjectPath?: string | null;
  autoRegisterSession?: boolean;
  initialProjectHub?: ProjectHubSnapshotDto_Serialize;
}): ExtendedStudioClient {
  const projects = new Map<string, BrowserProjectRecord>();
  const savedBundles = new Map<string, string>();
  const previewReadyHashes = new Map<string, Set<string>>();
  const previewRenderingHashes = new Map<string, Set<string>>();
  const previewCacheTimers = new Map<string, ReturnType<typeof setTimeout>[]>();
  const syncEvents: AgentSyncEventDto[] = [];
  const listeners = new Set<(event: AgentSyncEventDto) => void>();
  const sessionListeners = new Set<() => void>();
  const exportProgressListeners = new Set<(event: ExportProgressEventDto_Serialize) => void>();
  let activeProjectId: string | null = null;
  let projectCounter = 1;
  let layerCounter = 1;
  let assetCounter = 1;
  let clipCounter = 1;
  let folderCounter = 1;
  let seriesCounter = 1;
  let episodeCounter = 1;
  let productionUidCounter = 100;
  let bridgeRef: ActiveStudioSessionBridge | null = null;

  const demoParam =
    typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("demo") : null;
  const isDemoProjectHubMode = demoParam === "project-hub";
  const isDemoSeriesMode =
    demoParam === "series-episodes" || demoParam === "save-series" || demoParam === "series-topbar";

  const hubState: ProjectHubSnapshotDto_Serialize = options?.initialProjectHub
    ? deepClone(options.initialProjectHub)
    : isDemoSeriesMode
      ? buildDemoSeriesHubSnapshot()
      : isDemoProjectHubMode
        ? buildDemoProjectHubSnapshot()
        : {
            defaultProjectsDir: DEFAULT_BROWSER_PROJECTS_DIR,
            defaultProjectsDirIsCustom: false,
            registeredFolders: [],
            recentProjects: [],
            lastOpenedProjectPath: null,
            dialogDirs: {
              projectOpen: null,
              projectSave: null,
              mediaImport: null,
              exportOutput: null,
            },
            projects: [],
            series: [],
          };

  const reconcileAllBrowserHubContexts = () => {
    hubState.projects = hubState.projects.map((item) => ({
      ...item,
      productionContext: reconcileClientProductionContext(item.productionContext, hubState.series),
    }));
    for (const record of projects.values()) {
      if (record.snapshot.productionContext) {
        record.snapshot.productionContext = reconcileClientProductionContext(
          record.snapshot.productionContext,
          hubState.series,
        );
      }
    }
  };

  const buildBrowserProductionContext = (
    existingUid: string | null | undefined,
    seriesId: string | null | undefined,
    episodeId: string | null | undefined,
    deliverableKind: AssignProjectProductionInput_Deserialize["deliverableKind"],
    shareSeriesSettings: boolean,
  ): ProjectProductionContextDto_Serialize | undefined => {
    const cleanSeriesId = seriesId?.trim() || null;
    if (!cleanSeriesId) {
      return undefined;
    }
    const targetSeries = hubState.series.find((item) => item.id === cleanSeriesId);
    if (!targetSeries) {
      throw new Error(`シリーズが見つかりません: ${cleanSeriesId}`);
    }
    const cleanEpisodeId = episodeId?.trim() || null;
    const targetEpisode = cleanEpisodeId
      ? targetSeries.episodes.find((ep) => ep.id === cleanEpisodeId)
      : undefined;
    if (cleanEpisodeId && !targetEpisode) {
      throw new Error(`指定した話がシリーズ内に見つかりません: ${cleanEpisodeId}`);
    }
    const uid = existingUid?.trim() || `prod_${String(productionUidCounter++).padStart(6, "0")}`;
    return {
      productionUid: uid,
      seriesId: targetSeries.id,
      seriesTitle: targetSeries.title,
      episodeId: targetEpisode?.id ?? null,
      episodeNumber: targetEpisode?.episodeNumber ?? null,
      episodeOrder: targetEpisode?.episodeOrder ?? null,
      episodeTitle: targetEpisode?.title ?? null,
      deliverableKind: deliverableKind === "standalone" ? "main" : deliverableKind,
      sharedScopeId: shareSeriesSettings ? targetSeries.sharedScopeId : null,
    };
  };

  const upsertBrowserHubProject = (
    filePath: string,
    title: string,
    meta?: {
      width?: number;
      height?: number;
      fps?: number;
      layerCount?: number;
      clipCount?: number;
      productionContext?: ProjectProductionContextDto_Serialize;
    },
    markRecent = true,
  ) => {
    const cleanPath = filePath.trim();
    if (!cleanPath) return;
    const fileName = cleanPath.split(/[\\/]/).pop() || cleanPath;
    const now = nowIso();
    const nowSecs = Math.floor(Date.now() / 1000);

    const matchedFolder = hubState.registeredFolders.find(
      (folder) => cleanPath === folder.path || cleanPath.startsWith(`${folder.path}/`),
    );
    const inDefaultDir =
      cleanPath === hubState.defaultProjectsDir ||
      cleanPath.startsWith(`${hubState.defaultProjectsDir}/`);

    const sourceKind = matchedFolder
      ? "registered_folder"
      : inDefaultDir
        ? "default_folder"
        : "recent";
    const sourceFolderId = matchedFolder ? matchedFolder.id : null;
    const sourceFolderLabel = matchedFolder
      ? matchedFolder.label
      : inDefaultDir
        ? "既定の保存先"
        : "最近開いた作品";
    const sourceFolderPath = matchedFolder
      ? matchedFolder.path
      : inDefaultDir
        ? hubState.defaultProjectsDir
        : "";
    const relativePath =
      sourceFolderPath && cleanPath.startsWith(`${sourceFolderPath}/`)
        ? cleanPath.slice(sourceFolderPath.length + 1)
        : fileName;
    const relParent = relativePath.includes("/")
      ? relativePath.slice(0, relativePath.lastIndexOf("/"))
      : "";
    const parentDisplayPath = relParent
      ? `${sourceFolderLabel} / ${relParent}`
      : sourceFolderPath
        ? sourceFolderLabel
        : (extractParentDirectory(cleanPath) ?? "最近開いた作品");

    if (markRecent) {
      hubState.recentProjects = [
        { path: cleanPath, title, lastOpenedAt: now },
        ...hubState.recentProjects.filter((entry) => entry.path !== cleanPath),
      ].slice(0, 30);
      hubState.lastOpenedProjectPath = cleanPath;
    }

    const existing = hubState.projects.find((item) => item.canonicalPath === cleanPath);
    const updatedItem: DiscoveredProjectFileDto_Serialize = {
      path: cleanPath,
      canonicalPath: cleanPath,
      fileName,
      title: title || existing?.title || fileName.replace(/\.sht$/i, ""),
      width: meta?.width ?? existing?.width ?? 1920,
      height: meta?.height ?? existing?.height ?? 1080,
      fps: meta?.fps ?? existing?.fps ?? 30,
      layerCount: meta?.layerCount ?? existing?.layerCount ?? 0,
      clipCount: meta?.clipCount ?? existing?.clipCount ?? 0,
      modifiedAt: now,
      modifiedUnixSecs: nowSecs,
      sourceKind,
      sourceFolderId,
      sourceFolderLabel,
      sourceFolderPath,
      relativePath,
      parentDisplayPath,
      isRecent: markRecent || Boolean(existing?.isRecent),
      isLastOpened: markRecent,
      lastOpenedAt: markRecent ? now : (existing?.lastOpenedAt ?? null),
      productionContext:
        meta && "productionContext" in meta ? meta.productionContext : existing?.productionContext,
    };

    hubState.projects = [
      updatedItem,
      ...hubState.projects
        .filter((item) => item.canonicalPath !== cleanPath)
        .map((item) => (markRecent ? { ...item, isLastOpened: false } : item)),
    ];
  };

  const notifySessionChanged = () => {
    for (const listener of sessionListeners) {
      listener();
    }
  };

  const trackActiveProject = (projectId: string) => {
    activeProjectId = projectId;
    if (options?.autoRegisterSession && bridgeRef && activeStudioSessionBridge !== bridgeRef) {
      setActiveStudioSessionBridge(bridgeRef);
    }
  };

  const commitProjectMutation = (
    record: BrowserProjectRecord,
    mutate: (next: ProjectSnapshotDto_Serialize) => void,
    recordHistory = true,
  ): ProjectSnapshotDto_Serialize => {
    const next = deepClone(record.snapshot);
    mutate(next);
    if (recordHistory) {
      record.undoStack.push({
        snapshot: deepClone(record.snapshot),
        timeline: deepClone(record.timeline),
      });
      if (record.undoStack.length > 50) {
        record.undoStack.shift();
      }
      record.redoStack = [];
    }
    next.revision += 1;
    next.updatedAt = nowIso();
    next.canUndo = record.undoStack.length > 0;
    next.canRedo = record.redoStack.length > 0;
    next.previewUri = `shitateya-media://localhost/preview/${next.id}/${next.revision}`;
    record.snapshot = next;
    return deepClone(next);
  };

  const requireRecord = (projectId: string): BrowserProjectRecord => {
    const found = projects.get(projectId);
    if (!found) {
      throw new Error(`Project not found: ${projectId}`);
    }
    return found;
  };

  const createCleanRecord = (
    input: CreateProjectInput,
    filePath: string | null = null,
  ): ProjectSnapshotDto_Serialize => {
    const id = `proj_${String(projectCounter).padStart(3, "0")}`;
    projectCounter += 1;
    const createdAt = nowIso();
    const snapshot: ProjectSnapshotDto_Serialize = {
      id,
      name: input.name,
      revision: 1,
      createdAt,
      updatedAt: createdAt,
      filePath,
      canvas: { ...input.canvas },
      crop: null,
      masterAdjustment: { ...ZERO_COLOR_ADJUSTMENT },
      layers: [],
      mediaPool: [],
      activeWorkspace: "photo",
      canUndo: false,
      canRedo: false,
      previewUri: `shitateya-media://localhost/preview/${id}/1`,
    };

    const timeline = buildCleanTimeline(
      id,
      input.canvas.width,
      input.canvas.height,
      input.canvas.fps,
    );
    projects.set(id, {
      snapshot,
      timeline,
      undoStack: [],
      redoStack: [],
    });
    trackActiveProject(id);
    notifySessionChanged();
    return deepClone(snapshot);
  };

  const client: ExtendedStudioClient = {
    mode: "browser",

    async getAppInfo(): Promise<AppInfoDto> {
      return {
        name: "Shitateya",
        version: "0.0.1",
        mediaProtocolScheme: "shitateya-media",
        mediaBaseUrl: null,
        workspaces: ["photo", "timeline"],
      };
    },

    async getLaunchProjectPath(): Promise<string | null> {
      return options?.launchProjectPath ?? null;
    },

    async getAgentBridgeStatus(): Promise<AgentBridgeStatusDto_Serialize> {
      const latest = syncEvents[0];
      return {
        mcpReady: true,
        cliReady: true,
        liveSyncEnabled: true,
        connectedProjectId: latest?.projectId ?? null,
        lastRevision: latest?.revision ?? 1,
        recentEventCount: syncEvents.length,
      };
    },

    async listRecentSyncEvents(): Promise<AgentSyncEventDto[]> {
      return deepClone(syncEvents);
    },

    async createProject(input: CreateProjectInput): Promise<ProjectSnapshotDto_Serialize> {
      if (input.canvas.width <= 0 || input.canvas.height <= 0) {
        throw new Error("キャンバス幅・高さは 1px 以上を指定してください");
      }
      return createCleanRecord(input, null);
    },

    async getProject(projectId: string): Promise<ProjectSnapshotDto_Serialize> {
      return deepClone(requireRecord(projectId).snapshot);
    },

    async openProject(input: OpenProjectInput): Promise<ProjectSnapshotDto_Serialize> {
      const raw = savedBundles.get(input.path) ?? savedBundles.get(ensureShtExtension(input.path));
      if (raw) {
        const parsed = JSON.parse(raw) as SerializedBrowserBundle;
        const restoredSnapshot: ProjectSnapshotDto_Serialize = {
          ...parsed.document,
          filePath: input.path,
          canUndo: false,
          canRedo: false,
          productionContext: reconcileClientProductionContext(
            parsed.document.productionContext,
            hubState.series,
          ),
        };
        const restoredTimeline: TimelineSnapshotDto_Serialize = {
          ...parsed.timeline,
          projectId: restoredSnapshot.id,
        };
        projects.set(restoredSnapshot.id, {
          snapshot: restoredSnapshot,
          timeline: restoredTimeline,
          undoStack: [],
          redoStack: [],
        });
        const clipCount = restoredTimeline.tracks.reduce((sum, t) => sum + t.clips.length, 0);
        upsertBrowserHubProject(
          input.path,
          restoredSnapshot.name,
          {
            width: restoredSnapshot.canvas.width,
            height: restoredSnapshot.canvas.height,
            fps: restoredSnapshot.canvas.fps,
            layerCount: restoredSnapshot.layers.length,
            clipCount,
            productionContext: restoredSnapshot.productionContext,
          },
          true,
        );
        return deepClone(restoredSnapshot);
      }

      const existingHubEntry = hubState.projects.find((item) => item.path === input.path);
      const fileName = input.path.split(/[\\/]/).pop() || "Opened Project";
      const created = createCleanRecord(
        {
          name:
            existingHubEntry?.title || fileName.replace(/\.(sht|shitateya(\.json)?|json)$/i, ""),
          canvas: {
            width: existingHubEntry?.width ?? 1920,
            height: existingHubEntry?.height ?? 1080,
            fps: existingHubEntry?.fps ?? 30,
            backgroundHex: "#141518",
          },
        },
        input.path,
      );
      if (existingHubEntry?.productionContext) {
        const rec = projects.get(created.id);
        const reconciled = reconcileClientProductionContext(
          existingHubEntry.productionContext,
          hubState.series,
        );
        created.productionContext = reconciled;
        if (rec) {
          rec.snapshot.productionContext = reconciled;
        }
      }
      upsertBrowserHubProject(
        input.path,
        created.name,
        {
          width: created.canvas.width,
          height: created.canvas.height,
          fps: created.canvas.fps,
          layerCount: existingHubEntry?.layerCount ?? created.layers.length,
          clipCount: existingHubEntry?.clipCount ?? 0,
          productionContext: created.productionContext,
        },
        true,
      );
      return created;
    },

    async saveProject(input: SaveProjectInput): Promise<ProjectSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const targetPath = ensureShtExtension(input.path);
      const updated = commitProjectMutation(
        record,
        (next) => {
          next.filePath = targetPath;
        },
        false,
      );
      const bundle: SerializedBrowserBundle = {
        format: "shitateya.project",
        formatVersion: 1,
        document: deepClone(record.snapshot),
        timeline: deepClone(record.timeline),
      };
      savedBundles.set(targetPath, JSON.stringify(bundle));
      savedBundles.set(input.path, JSON.stringify(bundle));
      const clipCount = record.timeline.tracks.reduce((sum, t) => sum + t.clips.length, 0);
      upsertBrowserHubProject(
        targetPath,
        record.snapshot.name,
        {
          width: record.snapshot.canvas.width,
          height: record.snapshot.canvas.height,
          fps: record.snapshot.canvas.fps,
          layerCount: record.snapshot.layers.length,
          clipCount,
          productionContext: record.snapshot.productionContext,
        },
        true,
      );
      return updated;
    },

    async getProjectHub(): Promise<ProjectHubSnapshotDto_Serialize> {
      reconcileAllBrowserHubContexts();
      return deepClone(hubState);
    },

    async setDefaultProjectsDir(
      input: SetDefaultProjectsDirInput,
    ): Promise<ProjectHubSnapshotDto_Serialize> {
      const trimmed = input.dir.trim();
      if (!trimmed) {
        throw new Error("既定の保存先フォルダを指定してください");
      }
      hubState.defaultProjectsDir = trimmed;
      hubState.defaultProjectsDirIsCustom = true;
      return deepClone(hubState);
    },

    async addRegisteredProjectFolder(
      input: AddRegisteredProjectFolderInput_Deserialize,
    ): Promise<ProjectHubSnapshotDto_Serialize> {
      const trimmed = input.path.trim();
      if (!trimmed) {
        throw new Error("案件フォルダのパスを指定してください");
      }
      const label = inferFolderLabelFromPath(trimmed, input.label);
      const existing = hubState.registeredFolders.find((item) => item.path === trimmed);
      if (existing) {
        existing.label = label;
      } else {
        hubState.registeredFolders.push({
          id: `folder_${String(folderCounter++).padStart(4, "0")}`,
          label,
          path: trimmed,
          addedAt: nowIso(),
        });
      }
      return deepClone(hubState);
    },

    async removeRegisteredProjectFolder(
      input: RemoveRegisteredProjectFolderInput,
    ): Promise<ProjectHubSnapshotDto_Serialize> {
      const target = input.folderIdOrPath.trim();
      const removed = hubState.registeredFolders.find(
        (item) => item.id === target || item.path === target,
      );
      hubState.registeredFolders = hubState.registeredFolders.filter(
        (item) => item.id !== target && item.path !== target,
      );
      if (removed) {
        hubState.projects = hubState.projects.filter(
          (item) => item.sourceFolderId !== removed.id || item.isRecent,
        );
      }
      return deepClone(hubState);
    },

    async recordRecentProject(
      input: RecordRecentProjectInput,
    ): Promise<ProjectHubSnapshotDto_Serialize> {
      upsertBrowserHubProject(input.path, input.title, undefined, true);
      return deepClone(hubState);
    },

    async getDialogDir(input: GetDialogDirInput): Promise<string | null> {
      return getDialogDirFromMap(hubState.dialogDirs, input.kind);
    },

    async setDialogDir(input: SetDialogDirInput): Promise<DialogDirsDto_Serialize> {
      hubState.dialogDirs = setDialogDirInMap(hubState.dialogDirs, input.kind, input.dir);
      return deepClone(hubState.dialogDirs);
    },

    async resolveNewProjectSavePath(
      input: ResolveNewProjectSavePathInput_Deserialize,
    ): Promise<string> {
      const requested = input.requestedPath?.trim();
      if (requested && hasDirectoryComponent(requested)) {
        return ensureShtExtension(requested);
      }
      const fileName = requested
        ? ensureShtExtension(requested)
        : `${sanitizeProjectFileStem(input.projectName)}.sht`;
      return joinPathWithFilename(hubState.defaultProjectsDir, fileName);
    },

    async createProjectSeries(
      input: CreateProjectSeriesInput,
    ): Promise<CreateProjectSeriesResultDto_Serialize> {
      const title = input.title.trim();
      if (!title) {
        throw new Error("シリーズ名を入力してください");
      }
      let seriesId = "";
      do {
        seriesId = `series_${String(seriesCounter++).padStart(4, "0")}`;
      } while (hubState.series.some((item) => item.id === seriesId));
      const now = nowIso();
      const created = {
        id: seriesId,
        title,
        sharedScopeId: `scope_${seriesId}`,
        episodes: [],
        createdAt: now,
        updatedAt: now,
      };
      hubState.series = [...hubState.series, created];
      return {
        series: deepClone(created),
        hub: deepClone(hubState),
      };
    },

    async renameProjectSeries(
      input: RenameProjectSeriesInput,
    ): Promise<ProjectHubSnapshotDto_Serialize> {
      const title = input.newTitle.trim();
      if (!title) {
        throw new Error("シリーズ名を入力してください");
      }
      const target = hubState.series.find((item) => item.id === input.seriesId);
      if (!target) {
        throw new Error(`シリーズが見つかりません: ${input.seriesId}`);
      }
      target.title = title;
      target.updatedAt = nowIso();
      reconcileAllBrowserHubContexts();
      return deepClone(hubState);
    },

    async addSeriesEpisode(
      input: AddSeriesEpisodeInput_Deserialize,
    ): Promise<AddSeriesEpisodeResultDto_Serialize> {
      const title = input.title.trim();
      if (!title) {
        throw new Error("話のタイトルを入力してください");
      }
      const target = hubState.series.find((item) => item.id === input.seriesId);
      if (!target) {
        throw new Error(`シリーズが見つかりません: ${input.seriesId}`);
      }
      let episodeId = "";
      do {
        episodeId = `ep_${String(episodeCounter++).padStart(4, "0")}`;
      } while (hubState.series.some((s) => s.episodes.some((ep) => ep.id === episodeId)));
      const now = nowIso();
      const nextOrder = target.episodes.length + 1;
      const episodeNumber = input.episodeNumber ?? nextOrder;
      const episode = {
        id: episodeId,
        episodeNumber,
        episodeOrder: nextOrder,
        title,
        createdAt: now,
        updatedAt: now,
      };
      target.episodes = [...target.episodes, episode];
      target.updatedAt = now;
      return {
        episode: deepClone(episode),
        hub: deepClone(hubState),
      };
    },

    async renameSeriesEpisode(
      input: RenameSeriesEpisodeInput,
    ): Promise<ProjectHubSnapshotDto_Serialize> {
      const title = input.newTitle.trim();
      if (!title) {
        throw new Error("話のタイトルを入力してください");
      }
      const target = hubState.series.find((item) => item.id === input.seriesId);
      if (!target) {
        throw new Error(`シリーズが見つかりません: ${input.seriesId}`);
      }
      const episode = target.episodes.find((ep) => ep.id === input.episodeId);
      if (!episode) {
        throw new Error(`話が見つかりません: ${input.episodeId}`);
      }
      const now = nowIso();
      episode.title = title;
      episode.updatedAt = now;
      target.updatedAt = now;
      reconcileAllBrowserHubContexts();
      return deepClone(hubState);
    },

    async reorderSeriesEpisodes(
      input: ReorderSeriesEpisodesInput,
    ): Promise<ProjectHubSnapshotDto_Serialize> {
      const target = hubState.series.find((item) => item.id === input.seriesId);
      if (!target) {
        throw new Error(`シリーズが見つかりません: ${input.seriesId}`);
      }
      if (input.orderedEpisodeIds.length !== target.episodes.length) {
        throw new Error("話の並び替えリストが一致しません");
      }
      const now = nowIso();
      const reordered = input.orderedEpisodeIds.map((epId, idx) => {
        const found = target.episodes.find((ep) => ep.id === epId);
        if (!found) {
          throw new Error(`話が見つかりません: ${epId}`);
        }
        return {
          ...found,
          episodeOrder: idx + 1,
          episodeNumber: idx + 1,
          updatedAt: now,
        };
      });
      target.episodes = reordered;
      target.updatedAt = now;
      reconcileAllBrowserHubContexts();
      return deepClone(hubState);
    },

    async assignProjectProduction(
      input: AssignProjectProductionInput_Deserialize,
    ): Promise<ProjectSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const nextContext = buildBrowserProductionContext(
        record.snapshot.productionContext?.productionUid,
        input.seriesId,
        input.episodeId,
        input.deliverableKind,
        Boolean(input.shareSeriesSettings),
      );
      const updated = commitProjectMutation(
        record,
        (next) => {
          next.productionContext = nextContext;
        },
        true,
      );
      if (record.snapshot.filePath) {
        const entry = hubState.projects.find((p) => p.path === record.snapshot.filePath);
        if (entry) {
          entry.productionContext = nextContext ? deepClone(nextContext) : undefined;
        }
      }
      return updated;
    },

    async assignProjectFileProduction(
      input: AssignProjectFileProductionInput_Deserialize,
    ): Promise<ProjectHubSnapshotDto_Serialize> {
      const cleanPath = input.path.trim();
      const existing = hubState.projects.find(
        (item) => item.path === cleanPath || item.canonicalPath === cleanPath,
      );
      const nextContext = buildBrowserProductionContext(
        existing?.productionContext?.productionUid,
        input.seriesId,
        input.episodeId,
        input.deliverableKind,
        Boolean(input.shareSeriesSettings),
      );
      if (existing) {
        existing.productionContext = nextContext;
      }
      const raw = savedBundles.get(cleanPath);
      if (raw) {
        const parsed = JSON.parse(raw) as SerializedBrowserBundle;
        parsed.document.productionContext = nextContext;
        savedBundles.set(cleanPath, JSON.stringify(parsed));
      }
      for (const record of projects.values()) {
        if (record.snapshot.filePath === cleanPath) {
          record.snapshot.productionContext = nextContext ? deepClone(nextContext) : undefined;
        }
      }
      reconcileAllBrowserHubContexts();
      return deepClone(hubState);
    },

    async setWorkspace(input: SetWorkspaceInput): Promise<ProjectSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      return commitProjectMutation(
        record,
        (next) => {
          next.activeWorkspace = input.workspace;
        },
        false,
      );
    },

    async updateProjectSettings(
      input: UpdateProjectSettingsInput_Deserialize,
    ): Promise<UpdateProjectSettingsResultDto_Serialize> {
      if (input.width < 16 || input.width > 7680 || input.height < 16 || input.height > 7680) {
        throw new Error("キャンバス幅・高さは 16〜7680px の範囲で指定してください");
      }
      if (input.fps < 1 || input.fps > 240) {
        throw new Error("フレームレートは 1〜240fps の範囲で指定してください");
      }
      const nextRate =
        input.fpsNum && input.fpsDen
          ? resolveRationalFps(input.fps, input.fpsNum, input.fpsDen)
          : resolveRationalFps(input.fps, null, null);
      const nextFps = nominalIntFps(nextRate);
      const record = requireRecord(input.projectId);
      const updatedProject = commitProjectMutation(record, (next) => {
        next.canvas = {
          ...next.canvas,
          width: Math.round(input.width),
          height: Math.round(input.height),
          fps: nextFps,
          backgroundHex: input.backgroundHex?.trim() || next.canvas.backgroundHex,
        };
        if (next.crop) {
          if (next.crop.x >= next.canvas.width || next.crop.y >= next.canvas.height) {
            next.crop = null;
          } else {
            next.crop = {
              ...next.crop,
              width: Math.min(next.crop.width, next.canvas.width - next.crop.x),
              height: Math.min(next.crop.height, next.canvas.height - next.crop.y),
            };
          }
        }
      });
      record.timeline.width = Math.round(input.width);
      record.timeline.height = Math.round(input.height);
      record.timeline.fps = nextFps;
      if (isFractionalFps(nextRate)) {
        record.timeline.fpsNum = nextRate.num;
        record.timeline.fpsDen = nextRate.den;
      } else {
        delete record.timeline.fpsNum;
        delete record.timeline.fpsDen;
      }
      if (input.dropFrameTimecode && supportsDropFrame(nextRate)) {
        record.timeline.dropFrameTimecode = true;
      } else {
        delete record.timeline.dropFrameTimecode;
      }
      for (const track of record.timeline.tracks) {
        if (track.kind !== "video") continue;
        for (const clip of track.clips) {
          if (clip.startFrame != null || clip.durationFrames != null) {
            const sf =
              clip.startFrame != null
                ? Math.max(0, Math.floor(clip.startFrame))
                : frameIndexForTimeMsRational(clip.startMs, nextRate);
            const df =
              clip.durationFrames != null
                ? Math.max(1, Math.floor(clip.durationFrames))
                : frameCountForDurationMsRational(clip.durationMs, nextRate);
            clip.startFrame = sf;
            clip.durationFrames = df;
            clip.startMs = timeMsForFrameIndexRational(sf, nextRate);
            clip.durationMs = durationMsForFrameSpanRational(sf, df, nextRate);
            if (clip.sourceInFrame != null) {
              clip.sourceInMs = timeMsForFrameIndexRational(clip.sourceInFrame, nextRate);
            }
          }
        }
      }
      record.timeline.totalDurationMs = computeTotalDurationMs(record.timeline.tracks);
      record.timeline.revision += 1;
      return {
        project: updatedProject,
        timeline: deepClone(record.timeline),
      };
    },

    async addMediaAssets(input: AddMediaAssetsInput): Promise<AddMediaAssetsResultDto_Serialize> {
      const record = requireRecord(input.projectId);
      trackActiveProject(input.projectId);
      const added: MediaAssetDto_Serialize[] = [];
      const updated = commitProjectMutation(
        record,
        (next) => {
          for (const rawPath of input.paths) {
            const trimmed = rawPath.trim();
            if (!trimmed) continue;
            const existing = next.mediaPool.find((item) => item.path === trimmed);
            if (existing) {
              added.push(deepClone(existing));
              continue;
            }
            const name = trimmed.split(/[\\/]/).pop() || trimmed;
            const kind = classifyMediaPath(trimmed);
            const id = `asset_${String(assetCounter++).padStart(3, "0")}`;
            const isVisual =
              kind === "image" || kind === "video" || kind === "psd" || kind === "model3d";
            const asset: MediaAssetDto_Serialize = {
              id,
              name,
              path: trimmed,
              kind,
              width: isVisual ? 1920 : null,
              height: isVisual ? 1080 : null,
              durationMs: kind === "video" ? 8000 : kind === "audio" ? 12000 : 5000,
              fps: kind === "video" ? 30 : null,
              waveformPeaks: kind === "audio" ? buildWaveformPeaks64(trimmed) : [],
              fileSizeBytes: 1024 * 512,
              thumbnailUri: `shitateya-media://localhost/media-thumb/${next.id}/${id}`,
            };
            next.mediaPool.push(asset);
            added.push(deepClone(asset));
          }
        },
        false,
      );
      notifySessionChanged();
      return { project: updated, addedAssets: added };
    },

    async removeMediaAsset(input: RemoveMediaAssetInput): Promise<ProjectSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      return commitProjectMutation(
        record,
        (next) => {
          next.mediaPool = next.mediaPool.filter((asset) => asset.id !== input.assetId);
        },
        false,
      );
    },

    async addLayer(input: AddLayerInput_Deserialize): Promise<ProjectSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      return commitProjectMutation(record, (next) => {
        const layer: LayerDto_Serialize = {
          id: `layer_${layerCounter++}`,
          name: input.name,
          kind: input.kind,
          visible: true,
          opacity: 1,
          blendMode: "normal",
          sourcePath: input.sourcePath ?? null,
          adjustment: { ...ZERO_COLOR_ADJUSTMENT },
          locked: false,
          ...(input.fillHex ? { fillHex: input.fillHex } : {}),
          ...(input.textSpec
            ? {
                textSpec: {
                  ...input.textSpec,
                  outlineColorHex: input.textSpec.outlineColorHex ?? null,
                },
              }
            : {}),
        };
        next.layers.push(layer);
      });
    },

    async importPsd(input: ImportPsdInput): Promise<ProjectSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const base = (input.psdPath.split(/[\\/]/).pop() || "design.psd").replace(/\.psd$/i, "");
      return commitProjectMutation(record, (next) => {
        next.layers.push(
          {
            id: `layer_psd_bg_${layerCounter++}`,
            name: `${base} / 背景`,
            kind: "image",
            visible: true,
            opacity: 1,
            blendMode: "normal",
            sourcePath: input.psdPath,
            adjustment: { ...ZERO_COLOR_ADJUSTMENT },
            locked: false,
          },
          {
            id: `layer_psd_fg_${layerCounter++}`,
            name: `${base} / レイヤー 1`,
            kind: "image",
            visible: true,
            opacity: 1,
            blendMode: "normal",
            sourcePath: input.psdPath,
            adjustment: { ...ZERO_COLOR_ADJUSTMENT },
            locked: false,
          },
        );
      });
    },

    async updateLayer(input: UpdateLayerInput_Deserialize): Promise<ProjectSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      return commitProjectMutation(record, (next) => {
        const layer = next.layers.find((item) => item.id === input.layerId);
        if (!layer) {
          throw new Error(`Layer not found: ${input.layerId}`);
        }
        if (input.name !== undefined && input.name !== null) layer.name = input.name;
        if (input.visible !== undefined && input.visible !== null) layer.visible = input.visible;
        if (input.opacity !== undefined && input.opacity !== null) {
          layer.opacity = Math.max(0, Math.min(1, input.opacity));
        }
        if (input.blendMode !== undefined && input.blendMode !== null) {
          layer.blendMode = input.blendMode;
        }
        if (input.adjustment !== undefined && input.adjustment !== null) {
          layer.adjustment = { ...input.adjustment };
        }
        if (input.locked !== undefined && input.locked !== null) layer.locked = input.locked;
      });
    },

    async updateTextLayer(
      input: UpdateTextLayerInput_Deserialize,
    ): Promise<ProjectSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      return commitProjectMutation(record, (next) => {
        const layer = next.layers.find((item) => item.id === input.layerId);
        if (!layer) {
          throw new Error(`Layer not found: ${input.layerId}`);
        }
        if (layer.locked) {
          throw new Error(`Layer '${input.layerId}' is locked and cannot be updated`);
        }
        if (layer.kind !== "text" && !layer.textSpec) {
          throw new Error(`Layer '${input.layerId}' is not a text layer`);
        }
        const current = layer.textSpec ?? {
          text: layer.name || "新規タイトル",
          fontFamily: "Sans",
          fontSize: 48,
          colorHex: "#ffffff",
          align: "left" as const,
          lineHeight: 1.2,
          outlineColorHex: null,
          outlineWidth: 0,
        };
        const nextText =
          input.text !== undefined && input.text !== null ? input.text : current.text;
        if (nextText.trim().length === 0) {
          throw new Error("Text layer content must not be empty");
        }
        const nextFontFamily =
          input.fontFamily !== undefined && input.fontFamily !== null
            ? input.fontFamily
            : current.fontFamily;
        if (nextFontFamily.trim().length === 0) {
          throw new Error("Text layer font_family must not be empty");
        }
        const nextOutlineColorHex = input.clearOutlineColor
          ? null
          : input.outlineColorHex !== undefined
            ? input.outlineColorHex
            : current.outlineColorHex;
        layer.textSpec = {
          text: nextText,
          fontFamily: nextFontFamily,
          fontSize:
            input.fontSize !== undefined && input.fontSize !== null
              ? input.fontSize
              : current.fontSize,
          colorHex:
            input.colorHex !== undefined && input.colorHex !== null
              ? input.colorHex
              : current.colorHex,
          align: input.align !== undefined && input.align !== null ? input.align : current.align,
          lineHeight:
            input.lineHeight !== undefined && input.lineHeight !== null
              ? input.lineHeight
              : current.lineHeight,
          outlineColorHex: nextOutlineColorHex,
          outlineWidth:
            input.outlineWidth !== undefined && input.outlineWidth !== null
              ? input.outlineWidth
              : current.outlineWidth,
        };
      });
    },

    async addTextLayer(
      input: AddTextLayerInput_Deserialize,
    ): Promise<ProjectSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const spec = input.spec;
      if (spec.text.trim().length === 0) {
        throw new Error("Text layer content must not be empty");
      }
      if (spec.fontFamily.trim().length === 0) {
        throw new Error("Text layer font_family must not be empty");
      }
      return commitProjectMutation(record, (next) => {
        next.layers.push({
          id: `text_layer_${layerCounter++}`,
          name: input.name.trim() || spec.text.trim() || "テキストレイヤー",
          kind: "text",
          visible: true,
          opacity: 1,
          blendMode: "normal",
          sourcePath: null,
          adjustment: { ...ZERO_COLOR_ADJUSTMENT },
          locked: false,
          transform: {
            offsetX: 0,
            offsetY: 0,
            scaleX: 1,
            scaleY: 1,
            rotationDeg: 0,
            flipX: false,
            flipY: false,
          },
          effects: [],
          textSpec: {
            text: spec.text,
            fontFamily: spec.fontFamily,
            fontSize: spec.fontSize,
            colorHex: spec.colorHex,
            align: spec.align,
            lineHeight: spec.lineHeight,
            outlineColorHex: spec.outlineColorHex ?? null,
            outlineWidth: spec.outlineWidth ?? 0,
          },
        });
      });
    },

    async addShapeLayer(
      input: AddShapeLayerInput_Deserialize,
    ): Promise<ProjectSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const spec = input.spec;
      if (
        spec.widthPx !== undefined &&
        spec.widthPx !== null &&
        (!Number.isInteger(spec.widthPx) || spec.widthPx < 1 || spec.widthPx > 16384)
      ) {
        throw new Error(`Shape layer width_px must be within [1, 16384] (got ${spec.widthPx})`);
      }
      if (
        spec.heightPx !== undefined &&
        spec.heightPx !== null &&
        (!Number.isInteger(spec.heightPx) || spec.heightPx < 1 || spec.heightPx > 16384)
      ) {
        throw new Error(`Shape layer height_px must be within [1, 16384] (got ${spec.heightPx})`);
      }
      return commitProjectMutation(record, (next) => {
        const strokeWidth = spec.strokeWidth ?? 0;
        const resolvedWidthPx =
          spec.widthPx !== undefined && spec.widthPx !== null
            ? spec.widthPx
            : Math.max(1, Math.round(next.canvas.width * 0.36));
        const resolvedHeightPx =
          spec.heightPx !== undefined && spec.heightPx !== null
            ? spec.heightPx
            : Math.max(
                1,
                Math.round(
                  spec.kind === "line"
                    ? strokeWidth > 0
                      ? strokeWidth
                      : 2
                    : next.canvas.height * 0.36,
                ),
              );
        const offsetX =
          input.x !== undefined && input.x !== null
            ? Math.round((input.x + resolvedWidthPx / 2 - next.canvas.width / 2) * 100) / 100
            : 0;
        const offsetY =
          input.y !== undefined && input.y !== null
            ? Math.round((input.y + resolvedHeightPx / 2 - next.canvas.height / 2) * 100) / 100
            : 0;
        next.layers.push({
          id: `shape_layer_${layerCounter++}`,
          name: input.name.trim() || "シェイプレイヤー",
          kind: "solid_fill",
          visible: true,
          opacity: 1,
          blendMode: "normal",
          sourcePath: null,
          adjustment: { ...ZERO_COLOR_ADJUSTMENT },
          locked: false,
          transform: {
            offsetX,
            offsetY,
            scaleX: 1,
            scaleY: 1,
            rotationDeg: 0,
            flipX: false,
            flipY: false,
          },
          effects: [],
          shapeSpec: {
            kind: spec.kind,
            fillHex: spec.fillHex ?? null,
            strokeHex: spec.strokeHex ?? null,
            strokeWidth,
            cornerRadius: spec.cornerRadius ?? 0,
            widthPx: resolvedWidthPx,
            heightPx: resolvedHeightPx,
          },
        });
      });
    },

    async updateShapeLayer(
      input: UpdateShapeLayerInput_Deserialize,
    ): Promise<ProjectSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      return commitProjectMutation(record, (next) => {
        const layer = next.layers.find((item) => item.id === input.layerId);
        if (!layer) {
          throw new Error(`Layer not found: ${input.layerId}`);
        }
        if (layer.locked) {
          throw new Error(`Layer '${input.layerId}' is locked and cannot be updated`);
        }
        if (!layer.shapeSpec) {
          throw new Error(`Layer '${input.layerId}' is not a shape layer`);
        }
        const current = layer.shapeSpec;
        const nextFillHex = input.clearFill
          ? null
          : input.fillHex !== undefined
            ? input.fillHex
            : current.fillHex;
        const nextStrokeHex = input.clearStroke
          ? null
          : input.strokeHex !== undefined
            ? input.strokeHex
            : current.strokeHex;
        if (nextFillHex === null && nextStrokeHex === null) {
          throw new Error("Shape layer must specify at least fill_hex or stroke_hex");
        }
        const nextWidthPx =
          input.widthPx !== undefined && input.widthPx !== null ? input.widthPx : current.widthPx;
        const nextHeightPx =
          input.heightPx !== undefined && input.heightPx !== null
            ? input.heightPx
            : current.heightPx;
        if (
          nextWidthPx !== undefined &&
          nextWidthPx !== null &&
          (!Number.isInteger(nextWidthPx) || nextWidthPx < 1 || nextWidthPx > 16384)
        ) {
          throw new Error(`Shape layer width_px must be within [1, 16384] (got ${nextWidthPx})`);
        }
        if (
          nextHeightPx !== undefined &&
          nextHeightPx !== null &&
          (!Number.isInteger(nextHeightPx) || nextHeightPx < 1 || nextHeightPx > 16384)
        ) {
          throw new Error(`Shape layer height_px must be within [1, 16384] (got ${nextHeightPx})`);
        }
        const nextKind =
          input.kind !== undefined && input.kind !== null ? input.kind : current.kind;
        const nextStrokeWidth =
          input.strokeWidth !== undefined && input.strokeWidth !== null
            ? input.strokeWidth
            : (current.strokeWidth ?? 0);
        layer.shapeSpec = {
          kind: nextKind,
          fillHex: nextFillHex,
          strokeHex: nextStrokeHex,
          strokeWidth: nextStrokeWidth,
          cornerRadius:
            input.cornerRadius !== undefined && input.cornerRadius !== null
              ? input.cornerRadius
              : current.cornerRadius,
          ...(nextWidthPx !== undefined && nextWidthPx !== null ? { widthPx: nextWidthPx } : {}),
          ...(nextHeightPx !== undefined && nextHeightPx !== null
            ? { heightPx: nextHeightPx }
            : {}),
        };
        if (
          (input.x !== undefined && input.x !== null) ||
          (input.y !== undefined && input.y !== null)
        ) {
          const baseTransform = layer.transform ?? {
            offsetX: 0,
            offsetY: 0,
            scaleX: 1,
            scaleY: 1,
            rotationDeg: 0,
            flipX: false,
            flipY: false,
          };
          const effW = (nextWidthPx ?? next.canvas.width * 0.36) * (baseTransform.scaleX ?? 1);
          const effH =
            (nextHeightPx ??
              (nextKind === "line"
                ? nextStrokeWidth > 0
                  ? nextStrokeWidth
                  : 2
                : next.canvas.height * 0.36)) * (baseTransform.scaleY ?? 1);
          layer.transform = {
            ...baseTransform,
            ...(input.x !== undefined && input.x !== null
              ? { offsetX: Math.round((input.x + effW / 2 - next.canvas.width / 2) * 100) / 100 }
              : {}),
            ...(input.y !== undefined && input.y !== null
              ? { offsetY: Math.round((input.y + effH / 2 - next.canvas.height / 2) * 100) / 100 }
              : {}),
          };
        }
      });
    },

    async reorderLayers(input: ReorderLayersInput): Promise<ProjectSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      return commitProjectMutation(record, (next) => {
        const byId = new Map(next.layers.map((layer) => [layer.id, layer]));
        const reordered: LayerDto_Serialize[] = [];
        for (const id of input.orderedLayerIds) {
          const item = byId.get(id);
          if (item) {
            reordered.push(item);
            byId.delete(id);
          }
        }
        for (const leftover of byId.values()) {
          reordered.push(leftover);
        }
        next.layers = reordered;
      });
    },

    async applyMasterAdjustment(
      input: ApplyAdjustmentInput,
    ): Promise<ProjectSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      return commitProjectMutation(record, (next) => {
        next.masterAdjustment = { ...input.adjustment };
      });
    },

    async applyCrop(input: ApplyCropInput_Deserialize): Promise<ProjectSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      return commitProjectMutation(record, (next) => {
        next.crop = input.crop ? { ...input.crop } : null;
      });
    },

    async undoProject(projectId: string): Promise<ProjectSnapshotDto_Serialize> {
      const record = requireRecord(projectId);
      const previous = record.undoStack.pop();
      if (!previous) {
        return deepClone(record.snapshot);
      }
      record.redoStack.push({
        snapshot: deepClone(record.snapshot),
        timeline: deepClone(record.timeline),
      });
      previous.snapshot.canUndo = record.undoStack.length > 0;
      previous.snapshot.canRedo = record.redoStack.length > 0;
      record.snapshot = previous.snapshot;
      record.timeline = previous.timeline;
      return deepClone(previous.snapshot);
    },

    async redoProject(projectId: string): Promise<ProjectSnapshotDto_Serialize> {
      const record = requireRecord(projectId);
      const restored = record.redoStack.pop();
      if (!restored) {
        return deepClone(record.snapshot);
      }
      record.undoStack.push({
        snapshot: deepClone(record.snapshot),
        timeline: deepClone(record.timeline),
      });
      restored.snapshot.canUndo = record.undoStack.length > 0;
      restored.snapshot.canRedo = record.redoStack.length > 0;
      record.snapshot = restored.snapshot;
      record.timeline = restored.timeline;
      return deepClone(restored.snapshot);
    },

    async exportImage(input: ExportImageInput_Deserialize): Promise<ExportImageResultDto> {
      const record = requireRecord(input.projectId);
      const baseWidth = record.snapshot.crop?.width ?? record.snapshot.canvas.width;
      const baseHeight = record.snapshot.crop?.height ?? record.snapshot.canvas.height;
      const scale =
        typeof input.scale === "number" && Number.isFinite(input.scale) && input.scale > 0
          ? input.scale
          : 1;
      const width =
        typeof input.outputWidth === "number" && input.outputWidth > 0
          ? Math.round(input.outputWidth)
          : Math.max(1, Math.round(baseWidth * scale));
      const height =
        typeof input.outputHeight === "number" && input.outputHeight > 0
          ? Math.round(input.outputHeight)
          : Math.max(1, Math.round(baseHeight * scale));
      const quality =
        typeof input.quality === "number" && Number.isFinite(input.quality)
          ? Math.max(1, Math.min(100, Math.round(input.quality)))
          : 90;
      const qualityFactor = input.format === "png" ? 1.4 : 0.25 + 1.15 * (quality / 100) ** 1.8;
      return {
        outputPath: input.outputPath,
        format: input.format,
        width,
        height,
        byteSize: Math.max(512, Math.round(width * height * qualityFactor)),
      };
    },

    async exportPsd(input: ExportPsdInput): Promise<ExportPsdResultDto> {
      const record = requireRecord(input.projectId);
      const width = record.snapshot.crop?.width ?? record.snapshot.canvas.width;
      const height = record.snapshot.crop?.height ?? record.snapshot.canvas.height;
      const layerCount = record.snapshot.layers.length;
      return {
        outputPath: input.outputPath,
        width,
        height,
        layerCount,
        byteSize: Math.round(width * height * 4 * (layerCount + 1)),
      };
    },

    async getTimeline(projectId: string): Promise<TimelineSnapshotDto_Serialize> {
      return deepClone(requireRecord(projectId).timeline);
    },

    async addTimelineTrack(input: AddTrackInput): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const nextTrack: TimelineTrackDto_Serialize = {
        id: input.id,
        name: input.name,
        kind: input.kind,
        muted: false,
        solo: false,
        visible: true,
        volumeDb: 0,
        clips: [],
        subtitleCues: [],
      };
      tl.tracks.push(nextTrack);
      tl.audibleTrackIds = computeAudibleTrackIds(tl.tracks, tl.activeMixPreset);
      tl.revision += 1;
      return deepClone(tl);
    },

    async setTrackState(
      input: SetTrackStateInput_Deserialize,
    ): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const track = tl.tracks.find((item) => item.id === input.trackId);
      if (!track) {
        throw new Error(`Track not found: ${input.trackId}`);
      }
      if (input.muted !== undefined && input.muted !== null) track.muted = input.muted;
      if (input.solo !== undefined && input.solo !== null) track.solo = input.solo;
      if (input.visible !== undefined && input.visible !== null) track.visible = input.visible;
      if (input.volumeDb !== undefined && input.volumeDb !== null) {
        track.volumeDb = input.volumeDb;
        track.gainDb = input.volumeDb;
      }
      tl.audibleTrackIds = computeAudibleTrackIds(tl.tracks, tl.activeMixPreset);
      tl.revision += 1;
      return deepClone(tl);
    },

    async setTrackAudioMix(input: SetTrackAudioMixInput): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const track = tl.tracks.find((item) => item.id === input.trackId);
      if (!track) {
        throw new Error(`Track not found: ${input.trackId}`);
      }
      if (typeof input.gainDb === "number" && Number.isFinite(input.gainDb)) {
        const clamped = Math.max(-60, Math.min(24, input.gainDb));
        track.gainDb = clamped;
      }
      if (typeof input.pan === "number" && Number.isFinite(input.pan)) {
        track.pan = Math.max(-1, Math.min(1, input.pan));
      }
      tl.audibleTrackIds = computeAudibleTrackIds(tl.tracks, tl.activeMixPreset);
      tl.revision += 1;
      return deepClone(tl);
    },

    async setClipAudioMix(input: SetClipAudioMixInput): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      let targetClip: TimelineClipDto_Serialize | null = null;
      for (const track of tl.tracks) {
        const found = track.clips.find((clip) => clip.id === input.clipId);
        if (found) {
          targetClip = found;
          break;
        }
      }
      if (!targetClip) {
        throw new Error(`Clip not found: ${input.clipId}`);
      }
      if (typeof input.audioGainDb === "number" && Number.isFinite(input.audioGainDb)) {
        const clamped = Math.max(-60, Math.min(24, input.audioGainDb));
        targetClip.audioGainDb = clamped;
      }
      targetClip.fadeInMs = Math.max(0, Math.round(input.fadeInMs));
      targetClip.fadeOutMs = Math.max(0, Math.round(input.fadeOutMs));
      const hasDspPatch =
        input.volumeKeyframes !== undefined ||
        input.eq !== undefined ||
        input.compressor !== undefined ||
        input.noiseReduction !== undefined ||
        input.reverb !== undefined ||
        input.echo !== undefined ||
        input.panKeyframes !== undefined ||
        input.pitchSemitones !== undefined ||
        input.crossfadeInMs !== undefined ||
        input.crossfadeOutMs !== undefined;
      if (hasDspPatch) {
        const prev = targetClip.audioDsp ?? {
          volumeKeyframes: [],
          eq: { enabled: false, lowGainDb: 0, midGainDb: 0, highGainDb: 0 },
          compressor: {
            enabled: false,
            thresholdDb: -18,
            ratio: 4,
            attackMs: 10,
            releaseMs: 120,
            makeupGainDb: 0,
          },
          noiseReduction: { enabled: false, strength: 0.5, floorDb: -40 },
          crossfadeInMs: 0,
          crossfadeOutMs: 0,
        };
        const nextReverb =
          input.reverb != null
            ? {
                ...(prev.reverb ?? {
                  enabled: false,
                  preset: "room",
                  wetMix: 0.25,
                  decaySec: 1.2,
                  damping: 0.45,
                  preDelayMs: 12,
                }),
                ...input.reverb,
              }
            : prev.reverb;
        const nextEcho =
          input.echo != null
            ? {
                ...(prev.echo ?? {
                  enabled: false,
                  delayMs: 250,
                  feedback: 0.35,
                  wetMix: 0.3,
                  pingPong: false,
                }),
                ...input.echo,
              }
            : prev.echo;
        const nextPanKeyframes =
          input.panKeyframes != null
            ? input.panKeyframes.map((kf) => ({
                offsetMs: Math.max(0, Math.round(kf.offsetMs)),
                pan: Math.max(-1, Math.min(1, kf.pan ?? 0)),
                easing: kf.easing ?? "linear",
              }))
            : prev.panKeyframes;
        const nextPitchSemitones =
          input.pitchSemitones != null
            ? Math.max(-12, Math.min(12, input.pitchSemitones))
            : prev.pitchSemitones;
        targetClip.audioDsp = {
          volumeKeyframes:
            input.volumeKeyframes != null
              ? input.volumeKeyframes.map((kf) => ({
                  timeMs: Math.max(0, Math.round(kf.timeMs)),
                  gainDb: kf.gainDb ?? 0,
                  interpolation: kf.interpolation ?? "linear",
                }))
              : prev.volumeKeyframes,
          eq: input.eq != null ? { ...prev.eq, ...input.eq } : prev.eq,
          compressor:
            input.compressor != null
              ? { ...prev.compressor, ...input.compressor }
              : prev.compressor,
          noiseReduction:
            input.noiseReduction != null
              ? { ...prev.noiseReduction, ...input.noiseReduction }
              : prev.noiseReduction,
          ...(nextReverb !== undefined ? { reverb: nextReverb } : {}),
          ...(nextEcho !== undefined ? { echo: nextEcho } : {}),
          ...(nextPanKeyframes !== undefined ? { panKeyframes: nextPanKeyframes } : {}),
          ...(nextPitchSemitones !== undefined ? { pitchSemitones: nextPitchSemitones } : {}),
          crossfadeInMs:
            input.crossfadeInMs != null
              ? Math.max(0, Math.round(input.crossfadeInMs))
              : prev.crossfadeInMs,
          crossfadeOutMs:
            input.crossfadeOutMs != null
              ? Math.max(0, Math.round(input.crossfadeOutMs))
              : prev.crossfadeOutMs,
        };
      }
      tl.revision += 1;
      return deepClone(tl);
    },

    async setClipMuted(input: SetClipMutedInput): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const track = tl.tracks.find((item) => item.id === input.trackId);
      const targetClip =
        track?.clips.find((clip) => clip.id === input.clipId) ??
        tl.tracks.flatMap((item) => item.clips).find((clip) => clip.id === input.clipId);
      if (!targetClip) {
        throw new Error(`Clip not found: ${input.clipId}`);
      }
      targetClip.muted = input.muted;
      tl.revision += 1;
      return deepClone(tl);
    },

    async addTimelineClip(input: AddClipInput_Deserialize): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const clip: TimelineClipDto_Serialize = {
        ...input.clip,
        startFrame: input.clip.startFrame ?? undefined,
        durationFrames: input.clip.durationFrames ?? undefined,
        sourceInFrame: input.clip.sourceInFrame ?? undefined,
        sourceFpsNum: input.clip.sourceFpsNum ?? undefined,
        sourceFpsDen: input.clip.sourceFpsDen ?? undefined,
        blendMode: input.clip.blendMode ?? undefined,
        model3d: input.clip.model3d ?? undefined,
        advancedColor: input.clip.advancedColor
          ? (deepClone(input.clip.advancedColor) as unknown as ClipAdvancedColorSpecDto_Serialize)
          : undefined,
        keyer: input.clip.keyer ? (deepClone(input.clip.keyer) as ClipKeyerSpecDto) : undefined,
        motionTracking: input.clip.motionTracking
          ? (deepClone(input.clip.motionTracking) as unknown as ClipMotionTrackingSpecDto_Serialize)
          : undefined,
        compoundClipId: input.clip.compoundClipId ?? undefined,
        anchorX: input.clip.anchorX ?? undefined,
        anchorY: input.clip.anchorY ?? undefined,
        parentClipId: input.clip.parentClipId ?? undefined,
        sceneSettingRefs: input.clip.sceneSettingRefs
          ? {
              characterIds: [...(input.clip.sceneSettingRefs.characterIds ?? [])],
              ...(input.clip.sceneSettingRefs.locationId
                ? { locationId: input.clip.sceneSettingRefs.locationId }
                : {}),
              ...(input.clip.sceneSettingRefs.costumeId
                ? { costumeId: input.clip.sceneSettingRefs.costumeId }
                : {}),
              ...(input.clip.sceneSettingRefs.settingVersion
                ? { settingVersion: input.clip.sceneSettingRefs.settingVersion }
                : {}),
              ...(input.clip.sceneSettingRefs.costumeOverride
                ? { costumeOverride: input.clip.sceneSettingRefs.costumeOverride }
                : {}),
            }
          : undefined,
        imageSequence: input.clip.imageSequence
          ? {
              prefix: input.clip.imageSequence.prefix,
              padWidth: input.clip.imageSequence.padWidth,
              startNumber: input.clip.imageSequence.startNumber,
              endNumber: input.clip.imageSequence.endNumber,
              totalSlots: input.clip.imageSequence.totalSlots,
              frames: input.clip.imageSequence.frames.map((f) => ({
                number: f.number,
                path: f.path,
              })),
              missingIndices: [...(input.clip.imageSequence.missingIndices ?? [])],
              gapPolicy: input.clip.imageSequence.gapPolicy,
              ...(input.clip.imageSequence.substitutePath
                ? { substitutePath: input.clip.imageSequence.substitutePath }
                : {}),
            }
          : undefined,
        audioDsp: input.clip.audioDsp
          ? {
              ...input.clip.audioDsp,
              volumeKeyframes: input.clip.audioDsp.volumeKeyframes ?? [],
              reverb: input.clip.audioDsp.reverb ?? undefined,
              echo: input.clip.audioDsp.echo ?? undefined,
              panKeyframes: input.clip.audioDsp.panKeyframes ?? undefined,
              pitchSemitones: input.clip.audioDsp.pitchSemitones ?? undefined,
            }
          : undefined,
        transform: {
          ...DEFAULT_CLIP_TRANSFORM,
          ...input.clip.transform,
        },
        transitionIn: input.clip.transitionIn ?? null,
        keyframes: input.clip.keyframes ?? [],
        effects: (input.clip.effects ?? []).map((effect) => ({
          ...effect,
          colorHex: effect.colorHex ?? null,
          secondary: effect.secondary ?? null,
        })),
      };
      const targetTrackForAdd = tl.tracks.find((t) => t.id === input.trackId);
      const hasFrameAdd =
        clip.startFrame != null || clip.durationFrames != null || clip.sourceInFrame != null;
      if (hasFrameAdd && targetTrackForAdd && targetTrackForAdd.kind !== "video") {
        throw new Error("Frame-based timing applies to video tracks only");
      }
      if (hasFrameAdd && targetTrackForAdd?.kind === "video") {
        if (clip.durationFrames === 0) {
          throw new Error("Clip durationFrames must be positive");
        }
        const sf =
          clip.startFrame != null
            ? Math.max(0, Math.floor(clip.startFrame))
            : frameIndexForTimeMs(clip.startMs, tl.fps);
        const df =
          clip.durationFrames != null
            ? Math.max(1, Math.floor(clip.durationFrames))
            : frameCountForDurationMs(clip.durationMs, tl.fps);
        clip.startFrame = sf;
        clip.durationFrames = df;
        clip.startMs = timeMsForFrameIndex(sf, tl.fps);
        clip.durationMs = durationMsForFrameSpan(sf, df, tl.fps);
        if (clip.sourceInFrame != null) {
          clip.sourceInMs = timeMsForFrameIndex(clip.sourceInFrame, tl.fps);
        }
      }
      placeClipInTimeline(tl, input.trackId, clip, input.placementMode ?? "append");
      tl.totalDurationMs = computeTotalDurationMs(tl.tracks);
      tl.revision += 1;
      return deepClone(tl);
    },

    async appendMediaClips(
      input: AppendMediaClipsInput_Deserialize,
    ): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const mode: ClipPlacementModeDto = input.placementMode ?? "append";
      const imageDur = input.defaultImageDurationMs ?? 5000;

      let inferredAudio = false;
      const drafts: { name: string; sourcePath: string; durationMs: number }[] = [];

      for (const item of input.items) {
        const asset = item.assetId
          ? record.snapshot.mediaPool.find((a) => a.id === item.assetId)
          : undefined;
        if (asset) {
          if (asset.kind === "audio") inferredAudio = true;
          drafts.push({
            name: item.name ?? asset.name,
            sourcePath: asset.path,
            durationMs: Math.max(1, item.durationMs ?? asset.durationMs ?? imageDur),
          });
        } else if (item.sourcePath) {
          const kind = classifyMediaPath(item.sourcePath);
          if (kind === "audio") inferredAudio = true;
          const fallbackName = item.sourcePath.split(/[\\/]/).pop() || "Clip";
          drafts.push({
            name: item.name ?? fallbackName,
            sourcePath: item.sourcePath,
            durationMs: Math.max(1, item.durationMs ?? imageDur),
          });
        } else {
          throw new Error(`Media asset not found: ${item.assetId ?? ""}`);
        }
      }

      const targetTrackId =
        input.trackId && input.trackId.trim() !== ""
          ? input.trackId
          : inferredAudio
            ? "a_bgm"
            : "v1";

      const targetTrack = tl.tracks.find((t) => t.id === targetTrackId);
      if (!targetTrack) {
        throw new Error(`Track not found: ${targetTrackId}`);
      }

      let cursorMs =
        mode === "append"
          ? Math.max(input.startMs ?? 0, trackTailMs(targetTrack))
          : (input.startMs ?? 0);

      for (const draft of drafts) {
        const clip: TimelineClipDto_Serialize = {
          id: `clip_${String(clipCounter++).padStart(3, "0")}`,
          name: draft.name,
          sourcePath: draft.sourcePath,
          startMs: cursorMs,
          durationMs: draft.durationMs,
          sourceInMs: 0,
          transform: { ...DEFAULT_CLIP_TRANSFORM },
          adjustment: { ...ZERO_CLIP_ADJUSTMENT },
          transitionIn: null,
          keyframes: [],
          effects: [],
          volumeDb: 0,
          muted: false,
        };
        placeClipInTimeline(tl, targetTrackId, clip, mode);
        if (mode === "append") {
          cursorMs = clip.startMs + clip.durationMs;
        }
      }

      tl.totalDurationMs = computeTotalDurationMs(tl.tracks);
      tl.revision += 1;
      return deepClone(tl);
    },

    async moveTimelineClip(input: MoveTimelineClipInput): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const fromTrack = tl.tracks.find((t) => t.id === input.fromTrackId);
      const toTrack = tl.tracks.find((t) => t.id === input.toTrackId);
      if (!fromTrack || !toTrack) {
        throw new Error("Track not found for moveTimelineClip");
      }
      if (
        toTrack.kind === "subtitle" ||
        (fromTrack.kind === "video") !== (toTrack.kind === "video")
      ) {
        throw new Error("Incompatible track kind for clip move");
      }
      if (input.targetStartFrame != null && toTrack.kind !== "video") {
        throw new Error("Frame-based move applies to video tracks only");
      }
      const clipIdx = fromTrack.clips.findIndex((c) => c.id === input.clipId);
      if (clipIdx < 0) {
        throw new Error(`Clip not found: ${input.clipId}`);
      }
      const [clip] = fromTrack.clips.splice(clipIdx, 1);
      const hasExistingFrames = clip.startFrame != null || clip.durationFrames != null;
      if (input.targetStartFrame != null || (hasExistingFrames && toTrack.kind === "video")) {
        const desiredSf =
          input.targetStartFrame != null
            ? Math.max(0, Math.floor(input.targetStartFrame))
            : frameIndexForTimeMs(input.targetStartMs, tl.fps);
        const df =
          clip.durationFrames != null
            ? Math.max(1, Math.floor(clip.durationFrames))
            : frameCountForDurationMs(clip.durationMs, tl.fps);
        const desiredStartMs = timeMsForFrameIndex(desiredSf, tl.fps);
        const desiredDurMs = durationMsForFrameSpan(desiredSf, df, tl.fps);
        const resolvedMs = resolveNonOverlappingStart(toTrack, desiredStartMs, desiredDurMs);
        const resolvedSf =
          resolvedMs === desiredStartMs ? desiredSf : frameIndexForTimeMs(resolvedMs, tl.fps);
        clip.startFrame = resolvedSf;
        clip.durationFrames = df;
        clip.startMs = timeMsForFrameIndex(resolvedSf, tl.fps);
        clip.durationMs = durationMsForFrameSpan(resolvedSf, df, tl.fps);
      } else {
        clip.startMs = resolveNonOverlappingStart(toTrack, input.targetStartMs, clip.durationMs);
      }
      toTrack.clips.push(clip);
      sortTrackClips(toTrack);
      tl.totalDurationMs = computeTotalDurationMs(tl.tracks);
      tl.revision += 1;
      return deepClone(tl);
    },

    async trimTimelineClip(
      input: TrimTimelineClipInput_Deserialize,
    ): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const track = tl.tracks.find((t) => t.id === input.trackId);
      const clip = track?.clips.find((c) => c.id === input.clipId);
      if (!track || !clip) {
        throw new Error(`Clip not found: ${input.clipId}`);
      }
      const hasFramePatch =
        input.startFrame != null || input.durationFrames != null || input.sourceInFrame != null;
      if (hasFramePatch && track.kind !== "video") {
        throw new Error("Frame-based trim applies to video tracks only");
      }
      if (
        input.durationFrames !== undefined &&
        input.durationFrames !== null &&
        input.durationFrames <= 0
      ) {
        throw new Error("Trimmed clip durationFrames must be positive");
      }
      const hasExistingFrames = clip.startFrame != null || clip.durationFrames != null;
      if (hasFramePatch || (hasExistingFrames && track.kind === "video")) {
        const nextSf =
          input.startFrame != null
            ? Math.max(0, Math.floor(input.startFrame))
            : input.startMs != null
              ? frameIndexForTimeMs(input.startMs, tl.fps)
              : clip.startFrame != null
                ? Math.max(0, Math.floor(clip.startFrame))
                : frameIndexForTimeMs(clip.startMs, tl.fps);
        const nextDf =
          input.durationFrames != null
            ? Math.max(1, Math.floor(input.durationFrames))
            : input.durationMs != null
              ? frameCountForDurationMs(input.durationMs, tl.fps)
              : clip.durationFrames != null
                ? Math.max(1, Math.floor(clip.durationFrames))
                : frameCountForDurationMs(clip.durationMs, tl.fps);
        const desiredStartMs = timeMsForFrameIndex(nextSf, tl.fps);
        const desiredDurMs = durationMsForFrameSpan(nextSf, nextDf, tl.fps);
        const resolvedMs = resolveNonOverlappingStart(track, desiredStartMs, desiredDurMs, clip.id);
        const resolvedSf =
          resolvedMs === desiredStartMs ? nextSf : frameIndexForTimeMs(resolvedMs, tl.fps);
        clip.startFrame = resolvedSf;
        clip.durationFrames = nextDf;
        clip.startMs = timeMsForFrameIndex(resolvedSf, tl.fps);
        clip.durationMs = durationMsForFrameSpan(resolvedSf, nextDf, tl.fps);
        if (input.sourceInFrame != null) {
          clip.sourceInFrame = Math.max(0, Math.floor(input.sourceInFrame));
          clip.sourceInMs = timeMsForFrameIndex(clip.sourceInFrame, tl.fps);
        } else if (input.sourceInMs != null) {
          clip.sourceInMs = Math.max(0, Math.round(input.sourceInMs));
        }
      } else {
        const nextStart = input.startMs ?? clip.startMs;
        const nextDuration = input.durationMs ?? clip.durationMs;
        const nextSourceIn = input.sourceInMs ?? clip.sourceInMs;
        if (nextDuration <= 0) {
          throw new Error("Trimmed clip duration must be positive");
        }
        clip.startMs = resolveNonOverlappingStart(track, nextStart, nextDuration, clip.id);
        clip.durationMs = Math.round(nextDuration);
        clip.sourceInMs = Math.max(0, Math.round(nextSourceIn));
      }
      sortTrackClips(track);
      tl.totalDurationMs = computeTotalDurationMs(tl.tracks);
      tl.revision += 1;
      return deepClone(tl);
    },

    async splitTimelineClip(
      input: SplitTimelineClipInput_Deserialize,
    ): Promise<SplitTimelineClipResultDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const track = tl.tracks.find((t) => t.id === input.trackId);
      const clipIdx = track?.clips.findIndex((c) => c.id === input.clipId) ?? -1;
      if (!track || clipIdx < 0) {
        throw new Error(`Clip not found: ${input.clipId}`);
      }
      const orig = track.clips[clipIdx];
      const origEnd = orig.startMs + orig.durationMs;
      if (input.splitAtMs <= orig.startMs || input.splitAtMs >= origEnd) {
        throw new Error("Split timestamp must fall strictly inside clip");
      }

      const leftDuration = input.splitAtMs - orig.startMs;
      const rightDuration = orig.durationMs - leftDuration;
      const speedEffect = orig.effects.find((e) => e.enabled && e.kind === "speed");
      const speed = speedEffect?.intensity ?? 1;
      const sourceAdvance = Math.round(leftDuration * speed);
      const rightClipId = input.rightClipId?.trim() || `${orig.id}_r_${clipCounter++}`;

      const leftKeyframes = orig.keyframes.filter((kf) => kf.timeMs <= leftDuration);
      const rightKeyframes = orig.keyframes
        .filter((kf) => kf.timeMs > leftDuration)
        .map((kf) => ({
          ...kf,
          id: `${kf.id}_r`,
          timeMs: Math.max(0, kf.timeMs - leftDuration),
        }));

      const leftClip: TimelineClipDto_Serialize = {
        ...deepClone(orig),
        durationMs: leftDuration,
        keyframes: leftKeyframes,
      };
      const rightClip: TimelineClipDto_Serialize = {
        ...deepClone(orig),
        id: rightClipId,
        startMs: input.splitAtMs,
        durationMs: rightDuration,
        sourceInMs: orig.sourceInMs + sourceAdvance,
        transitionIn: null,
        keyframes: rightKeyframes,
      };

      track.clips.splice(clipIdx, 1, leftClip, rightClip);
      sortTrackClips(track);
      tl.totalDurationMs = computeTotalDurationMs(tl.tracks);
      tl.revision += 1;
      return {
        timeline: deepClone(tl),
        rightClipId,
      };
    },

    async removeTimelineClip(
      input: RemoveTimelineClipInput,
    ): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const track = tl.tracks.find((t) => t.id === input.trackId);
      if (!track) {
        throw new Error(`Track not found: ${input.trackId}`);
      }
      track.clips = track.clips.filter((c) => c.id !== input.clipId);
      tl.totalDurationMs = computeTotalDurationMs(tl.tracks);
      tl.revision += 1;
      return deepClone(tl);
    },

    async updateClipTransform(
      input: UpdateClipTransformInput,
    ): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const track = tl.tracks.find((item) => item.id === input.trackId);
      const clip = track?.clips.find((item) => item.id === input.clipId);
      if (!clip) {
        throw new Error(`Clip not found: ${input.clipId}`);
      }
      clip.transform = { ...input.transform };
      tl.revision += 1;
      return deepClone(tl);
    },

    async updateClipAdjustment(
      input: UpdateClipAdjustmentInput,
    ): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const track = tl.tracks.find((item) => item.id === input.trackId);
      const clip = track?.clips.find((item) => item.id === input.clipId);
      if (!clip) {
        throw new Error(`Clip not found: ${input.clipId}`);
      }
      clip.adjustment = { ...input.adjustment };
      tl.revision += 1;
      return deepClone(tl);
    },

    async setClipTransition(
      input: SetTransitionInput_Deserialize,
    ): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const track = tl.tracks.find((item) => item.id === input.trackId);
      const clip = track?.clips.find((item) => item.id === input.clipId);
      if (!clip) {
        throw new Error(`Clip not found: ${input.clipId}`);
      }
      clip.transitionIn = input.transition ?? null;
      tl.revision += 1;
      return deepClone(tl);
    },

    async setClipBlendMode(input: SetClipBlendModeInput): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      let ownerTrack: TimelineTrackDto_Serialize | undefined;
      let targetClip: TimelineClipDto_Serialize | undefined;
      for (const track of tl.tracks) {
        const found = track.clips.find((clip) => clip.id === input.clipId);
        if (found) {
          ownerTrack = track;
          targetClip = found;
          break;
        }
      }
      if (!ownerTrack || !targetClip) {
        throw new Error(`Clip not found: ${input.clipId}`);
      }
      if (ownerTrack.kind !== "video") {
        throw new Error(`Blend mode applies to video track clips only: ${input.clipId}`);
      }
      targetClip.blendMode = input.blendMode;
      tl.revision += 1;
      return deepClone(tl);
    },

    async setClipAnchor(
      input: SetClipAnchorInput_Deserialize,
    ): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const anchorX = input.anchorX ?? Number.NaN;
      const anchorY = input.anchorY ?? Number.NaN;
      if (
        !Number.isFinite(anchorX) ||
        anchorX < MIN_ANCHOR_COORD ||
        anchorX > MAX_ANCHOR_COORD ||
        !Number.isFinite(anchorY) ||
        anchorY < MIN_ANCHOR_COORD ||
        anchorY > MAX_ANCHOR_COORD
      ) {
        throw new Error(
          `支点座標は ${MIN_ANCHOR_COORD} 〜 ${MAX_ANCHOR_COORD} の範囲で指定してください`,
        );
      }
      let ownerTrack: TimelineTrackDto_Serialize | undefined;
      let targetClip: TimelineClipDto_Serialize | undefined;
      for (const track of tl.tracks) {
        const found = track.clips.find((clip) => clip.id === input.clipId);
        if (found) {
          ownerTrack = track;
          targetClip = found;
          break;
        }
      }
      if (!ownerTrack || !targetClip) {
        throw new Error(`Clip not found: ${input.clipId}`);
      }
      if (ownerTrack.kind !== "video") {
        throw new Error(
          `支点（アンカーポイント）は映像トラックのクリップにのみ設定できます（${input.clipId}）`,
        );
      }

      record.undoStack.push({
        snapshot: deepClone(record.snapshot),
        timeline: deepClone(record.timeline),
      });
      if (record.undoStack.length > 50) record.undoStack.shift();
      record.redoStack = [];
      record.snapshot.canUndo = record.undoStack.length > 0;
      record.snapshot.canRedo = false;

      if (input.preserveVisualPosition) {
        const baked = computeCompensatedAnchorState(
          tl,
          targetClip,
          anchorX,
          anchorY,
          input.atTimeMs ?? targetClip.startMs,
        );
        targetClip.transform = baked.transform;
        targetClip.keyframes = baked.keyframes;
      }
      if (Math.abs(anchorX) <= 1e-6 && Math.abs(anchorY) <= 1e-6) {
        delete targetClip.anchorX;
        delete targetClip.anchorY;
      } else {
        targetClip.anchorX = anchorX;
        targetClip.anchorY = anchorY;
      }
      tl.revision += 1;
      return deepClone(tl);
    },

    async setClipParent(
      input: SetClipParentInput_Deserialize,
    ): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      let ownerTrack: TimelineTrackDto_Serialize | undefined;
      let targetClip: TimelineClipDto_Serialize | undefined;
      for (const track of tl.tracks) {
        const found = track.clips.find((clip) => clip.id === input.clipId);
        if (found) {
          ownerTrack = track;
          targetClip = found;
          break;
        }
      }
      if (!ownerTrack || !targetClip) {
        throw new Error(`Clip not found: ${input.clipId}`);
      }
      if (ownerTrack.kind !== "video") {
        throw new Error(`親子連動は映像トラックのクリップにのみ設定できます（${input.clipId}）`);
      }

      const normalizedParent = input.parentClipId?.trim() || null;
      if (normalizedParent) {
        let parentTrack: TimelineTrackDto_Serialize | undefined;
        for (const track of tl.tracks) {
          if (track.clips.some((clip) => clip.id === normalizedParent)) {
            parentTrack = track;
            break;
          }
        }
        if (!parentTrack) {
          throw new Error(`親クリップ '${normalizedParent}' が見つかりません`);
        }
        if (parentTrack.kind !== "video") {
          throw new Error(
            `親クリップには映像トラックのクリップを指定してください（'${normalizedParent}'）`,
          );
        }
        const cycleErr = detectParentCycleInTimeline(tl, input.clipId, normalizedParent);
        if (cycleErr) {
          throw new Error(cycleErr);
        }
      }

      if ((targetClip.parentClipId ?? null) === normalizedParent) {
        return deepClone(tl);
      }

      record.undoStack.push({
        snapshot: deepClone(record.snapshot),
        timeline: deepClone(record.timeline),
      });
      if (record.undoStack.length > 50) record.undoStack.shift();
      record.redoStack = [];
      record.snapshot.canUndo = record.undoStack.length > 0;
      record.snapshot.canRedo = false;

      if (input.preserveVisualPose ?? true) {
        const baked = computeReparentOrUnparentBakedState(
          tl,
          targetClip,
          normalizedParent,
          input.atTimeMs ?? 0,
        );
        targetClip.transform = baked.transform;
        targetClip.keyframes = baked.keyframes;
      }

      if (normalizedParent) {
        targetClip.parentClipId = normalizedParent;
      } else {
        delete targetClip.parentClipId;
      }
      tl.revision += 1;
      return deepClone(tl);
    },

    async setClipAdvancedColor(
      input: SetClipAdvancedColorInput_Deserialize,
    ): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      let targetClip: TimelineClipDto_Serialize | undefined;
      for (const track of tl.tracks) {
        const found = track.clips.find((clip) => clip.id === input.clipId);
        if (found) {
          targetClip = found;
          break;
        }
      }
      if (!targetClip) {
        throw new Error(`Clip not found: ${input.clipId}`);
      }
      if (input.advancedColor) {
        targetClip.advancedColor = deepClone(
          input.advancedColor,
        ) as unknown as ClipAdvancedColorSpecDto_Serialize;
      } else {
        delete targetClip.advancedColor;
      }
      tl.revision += 1;
      return deepClone(tl);
    },

    async setClipKeyer(
      input: SetClipKeyerInput_Deserialize,
    ): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      let targetClip: TimelineClipDto_Serialize | undefined;
      for (const track of tl.tracks) {
        const found = track.clips.find((clip) => clip.id === input.clipId);
        if (found) {
          targetClip = found;
          break;
        }
      }
      if (!targetClip) {
        throw new Error(`Clip not found: ${input.clipId}`);
      }
      if (input.keyer) {
        targetClip.keyer = deepClone(input.keyer);
      } else {
        delete targetClip.keyer;
      }
      tl.revision += 1;
      return deepClone(tl);
    },

    async setClipMotionTracking(
      input: SetClipMotionTrackingInput_Deserialize,
    ): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      let targetClip: TimelineClipDto_Serialize | undefined;
      for (const track of tl.tracks) {
        const found = track.clips.find((clip) => clip.id === input.clipId);
        if (found) {
          targetClip = found;
          break;
        }
      }
      if (!targetClip) {
        throw new Error(`Clip not found: ${input.clipId}`);
      }
      if (input.motionTracking) {
        targetClip.motionTracking = deepClone(
          input.motionTracking,
        ) as unknown as ClipMotionTrackingSpecDto_Serialize;
      } else {
        delete targetClip.motionTracking;
      }
      tl.revision += 1;
      return deepClone(tl);
    },

    async analyzeClipStabilization(
      input: AnalyzeClipStabilizationInput_Deserialize,
    ): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      let targetClip: TimelineClipDto_Serialize | undefined;
      for (const track of tl.tracks) {
        const found = track.clips.find((clip) => clip.id === input.clipId);
        if (found) {
          targetClip = found;
          break;
        }
      }
      if (!targetClip) {
        throw new Error(`Clip not found: ${input.clipId}`);
      }
      const samples = buildSampleCameraShakePath(
        Math.max(12, Math.round((targetClip.durationMs / 1000) * Math.min(30, tl.fps || 30))),
        Math.min(30, tl.fps || 30),
      );
      const cfg = normalizeStabilizationConfig({
        enabled: true,
        mode: input.mode ?? "perspective",
        smoothingKernel: input.smoothingKernel ?? "gaussian",
        strength: input.strength ?? 65,
        cameraLock: input.cameraLock ?? false,
        autoCrop: input.autoCrop ?? true,
        maxZoom: input.maxZoom ?? 1.25,
        frameWidth: tl.width || 1920,
        frameHeight: tl.height || 1080,
      });
      const result = computeStabilizationPath(samples, cfg);
      const prev = targetClip.motionTracking ?? {};
      targetClip.motionTracking = {
        ...prev,
        stabilization: {
          enabled: true,
          mode: cfg.mode,
          smoothingKernel: cfg.smoothingKernel,
          strength: cfg.strength,
          cameraLock: cfg.cameraLock,
          autoCrop: cfg.autoCrop,
          maxZoom: cfg.maxZoom,
          refWidth: cfg.frameWidth,
          refHeight: cfg.frameHeight,
          samples: samples.map((s) => ({
            frameIndex: s.frameIndex,
            timeMs: s.timeMs,
            x: s.x,
            y: s.y,
            rotationDeg: s.rotationDeg ?? 0,
          })),
          appliedZoom: result.appliedZoom,
          requiredZoom: result.requiredZoom,
          bypassed: false,
        },
      };
      tl.revision += 1;
      return deepClone(tl);
    },

    async analyzeClipMotionTrack(
      input: AnalyzeClipMotionTrackInput_Deserialize,
    ): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      let targetClip: TimelineClipDto_Serialize | undefined;
      for (const track of tl.tracks) {
        const found = track.clips.find((clip) => clip.id === input.clipId);
        if (found) {
          targetClip = found;
          break;
        }
      }
      if (!targetClip) {
        throw new Error(`Clip not found: ${input.clipId}`);
      }
      const sampleSeq = buildSampleTrackingSequence();
      const tracked = trackRegionAcrossFrames(sampleSeq.frames, sampleSeq.initialRegion, {
        searchRadius: input.searchRadius ?? 18,
      });
      const sx = (input.refWidth || tl.width || 1920) / Math.max(1, tracked.frameWidth);
      const sy = (input.refHeight || tl.height || 1080) / Math.max(1, tracked.frameHeight);
      const prev = targetClip.motionTracking ?? {};
      const att = input.attachment;
      targetClip.motionTracking = {
        ...prev,
        motionTrack: {
          enabled: true,
          region: deepClone(input.region),
          refWidth: input.refWidth || tl.width || 1920,
          refHeight: input.refHeight || tl.height || 1080,
          points: tracked.points.map((pt) => ({
            frameIndex: pt.frameIndex,
            timeMs: pt.timeMs,
            x: Number((pt.x * sx).toFixed(3)),
            y: Number((pt.y * sy).toFixed(3)),
            centerX: Number((pt.centerX * sx).toFixed(3)),
            centerY: Number((pt.centerY * sy).toFixed(3)),
            dx: Number((pt.dx * sx).toFixed(3)),
            dy: Number((pt.dy * sy).toFixed(3)),
            confidence: pt.confidence,
            lost: pt.lost,
          })),
          attachment: {
            targetKind: att?.targetKind ?? "mosaic_blur",
            targetClipId: att?.targetClipId ?? undefined,
            offsetX: att?.offsetX ?? 0,
            offsetY: att?.offsetY ?? 0,
            scaleMultiplier: att?.scaleMultiplier ?? 1.15,
            blurRadiusPx: att?.blurRadiusPx ?? 14,
            mosaicBlockPx: att?.mosaicBlockPx ?? 12,
            lockX: att?.lockX ?? false,
            lockY: att?.lockY ?? false,
          },
          bypassed: false,
          manualOverrides: [],
        },
      };
      tl.revision += 1;
      return deepClone(tl);
    },

    async upsertCustomLut(input: UpsertCustomLutInput): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const existing = (tl.customLuts ?? []).filter((item) => item.id !== input.entry.id);
      tl.customLuts = [...existing, deepClone(input.entry)];
      tl.revision += 1;
      return deepClone(tl);
    },

    async deleteCustomLut(input: DeleteCustomLutInput): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      tl.customLuts = (tl.customLuts ?? []).filter((item) => item.id !== input.lutId);
      tl.revision += 1;
      return deepClone(tl);
    },

    async setSubtitleKaraoke(
      input: SetSubtitleKaraokeInput_Deserialize,
    ): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const track = tl.tracks.find((item) => item.id === input.trackId);
      const cue = track?.subtitleCues.find((item) => item.id === input.cueId);
      if (!cue) {
        throw new Error(`Subtitle cue not found: ${input.cueId}`);
      }
      if (input.karaoke) {
        cue.karaoke = deepClone(input.karaoke) as unknown as KaraokeSubtitleSpecDto_Serialize;
      } else {
        delete cue.karaoke;
      }
      tl.revision += 1;
      return deepClone(tl);
    },

    async setDefaultKaraokeSubtitle(
      input: SetDefaultKaraokeSubtitleInput_Deserialize,
    ): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      if (input.karaoke) {
        tl.defaultKaraokeSubtitle = deepClone(
          input.karaoke,
        ) as unknown as KaraokeSubtitleSpecDto_Serialize;
      } else {
        delete tl.defaultKaraokeSubtitle;
      }
      if (input.applyToExistingCues) {
        for (const track of tl.tracks) {
          if (track.kind !== "subtitle") continue;
          for (const cue of track.subtitleCues) {
            if (input.karaoke) {
              cue.karaoke = deepClone(input.karaoke) as unknown as KaraokeSubtitleSpecDto_Serialize;
            } else {
              delete cue.karaoke;
            }
          }
        }
      }
      tl.revision += 1;
      return deepClone(tl);
    },

    async setTrackVoiceCleanup(
      input: SetTrackVoiceCleanupInput_Deserialize,
    ): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const trackId = input.trackId.trim();
      if (trackId !== "master") {
        const track = tl.tracks.find((item) => item.id === trackId);
        if (!track) {
          throw new Error(`Track not found: ${trackId}`);
        }
        if (track.kind === "subtitle") {
          throw new Error(`Voice cleanup cannot be applied to subtitle track: ${trackId}`);
        }
      }
      const nextMap: Record<string, VoiceCleanupSpecDto_Serialize> = {
        ...(tl.trackVoiceCleanup ?? {}),
      };
      if (input.voiceCleanup) {
        nextMap[trackId] = {
          enabled: Boolean(input.voiceCleanup.enabled),
          presetId: input.voiceCleanup.presetId,
          voiceIsolationPct: input.voiceCleanup.voiceIsolationPct ?? 0,
          rumbleCutHz: input.voiceCleanup.rumbleCutHz,
          deEsserReductionDb: input.voiceCleanup.deEsserReductionDb ?? 0,
          deEsserFreqHz: input.voiceCleanup.deEsserFreqHz,
          humRemovalMode: input.voiceCleanup.humRemovalMode,
          clarityBoostDb: input.voiceCleanup.clarityBoostDb ?? 0,
          bypassed: Boolean(input.voiceCleanup.bypassed),
        };
      } else {
        delete nextMap[trackId];
      }
      if (Object.keys(nextMap).length > 0) {
        tl.trackVoiceCleanup = nextMap;
      } else {
        delete tl.trackVoiceCleanup;
      }
      tl.revision += 1;
      return deepClone(tl);
    },

    async createCompoundClip(
      input: CreateCompoundClipInput_Deserialize,
    ): Promise<CreateCompoundClipResultDto_Serialize> {
      const record = requireRecord(input.projectId);
      if (!input.selections.length) {
        throw new Error("At least one clip must be selected to create a compound clip");
      }
      const keySet = new Set(input.selections.map((s) => `${s.trackId}::${s.clipId}`));
      const matched: { track: TimelineTrackDto_Serialize; clip: TimelineClipDto_Serialize }[] = [];
      for (const track of record.timeline.tracks) {
        for (const clip of track.clips) {
          if (keySet.has(`${track.id}::${clip.id}`)) {
            if (clip.sourcePath.startsWith("compound://") || clip.compoundClipId) {
              throw new Error(
                "Cannot nest a compound clip inside another compound clip (only 1-level nesting is supported)",
              );
            }
            matched.push({ track, clip: deepClone(clip) });
          }
        }
      }
      if (matched.length !== keySet.size) {
        throw new Error("One or more selected clips could not be found");
      }

      record.undoStack.push({
        snapshot: deepClone(record.snapshot),
        timeline: deepClone(record.timeline),
      });
      if (record.undoStack.length > 50) record.undoStack.shift();
      record.redoStack = [];

      const tl = record.timeline;
      const minStartMs = Math.min(...matched.map((m) => m.clip.startMs));
      const maxEndMs = Math.max(...matched.map((m) => m.clip.startMs + m.clip.durationMs));
      const durationMs = Math.max(1, maxEndMs - minStartMs);
      const existingDefs: Record<string, CompoundClipDefinitionDto_Serialize> = {
        ...(tl.compoundDefinitions ?? {}),
      };
      let compoundId = input.compoundId?.trim() || "";
      if (!compoundId) {
        let idx = Object.keys(existingDefs).length + 1;
        while (existingDefs[`compound_${idx}`]) idx += 1;
        compoundId = `compound_${idx}`;
      }
      const compoundName =
        input.name?.trim() || `複合クリップ ${Object.keys(existingDefs).length + 1}`;
      const preferredHost = matched.find((m) => m.track.kind === "video") ?? matched[0];
      const hostTrackId = preferredHost.track.id;

      const nestedTrackMap = new Map<string, TimelineTrackDto_Serialize>();
      for (const item of matched) {
        let nestedTrack = nestedTrackMap.get(item.track.id);
        if (!nestedTrack) {
          nestedTrack = { ...deepClone(item.track), clips: [], subtitleCues: [] };
          nestedTrackMap.set(item.track.id, nestedTrack);
        }
        const relClip = deepClone(item.clip);
        relClip.startMs = Math.max(0, relClip.startMs - minStartMs);
        nestedTrack.clips.push(relClip);
      }
      const nestedTracks = Array.from(nestedTrackMap.values()).map((t) => ({
        ...t,
        clips: [...t.clips].sort((a, b) => a.startMs - b.startMs),
      }));

      const proxyClip: TimelineClipDto_Serialize = {
        id: compoundId,
        name: compoundName,
        sourcePath: `compound://${compoundId}`,
        compoundClipId: compoundId,
        startMs: minStartMs,
        durationMs,
        sourceInMs: 0,
        transform: { ...DEFAULT_CLIP_TRANSFORM },
        adjustment: { ...ZERO_CLIP_ADJUSTMENT },
        transitionIn: null,
        keyframes: [],
        effects: [],
        volumeDb: 0,
        audioGainDb: 0,
        fadeInMs: 0,
        fadeOutMs: 0,
        muted: false,
      };

      tl.tracks = tl.tracks.map((track) => {
        const remaining = track.clips.filter((c) => !keySet.has(`${track.id}::${c.id}`));
        if (track.id === hostTrackId) {
          remaining.push(proxyClip);
          remaining.sort((a, b) => a.startMs - b.startMs);
        }
        return { ...track, clips: remaining };
      });
      existingDefs[compoundId] = {
        id: compoundId,
        name: compoundName,
        durationMs,
        tracks: nestedTracks,
        revision: 1,
      };
      tl.compoundDefinitions = existingDefs;
      tl.totalDurationMs = computeTotalDurationMs(tl.tracks);
      tl.revision += 1;
      record.snapshot.canUndo = record.undoStack.length > 0;
      record.snapshot.canRedo = false;
      return { timeline: deepClone(tl), compoundId };
    },

    async updateCompoundNestedClip(
      input: UpdateCompoundNestedClipInput_Deserialize,
    ): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const defs = tl.compoundDefinitions;
      const def = defs?.[input.compoundId];
      if (!def) {
        throw new Error(`Compound clip not found: ${input.compoundId}`);
      }
      if (input.sourcePath?.trim().startsWith("compound://")) {
        const nestedCid = input.sourcePath.trim().slice("compound://".length).trim();
        if (nestedCid === input.compoundId) {
          throw new Error(
            `場面「${def.name}」を自分自身の中へ入れると循環するため反映できません (1-level nesting only)`,
          );
        }
        const targetDef = nestedCid ? defs?.[nestedCid] : undefined;
        const targetLabel = targetDef?.name ?? nestedCid;
        throw new Error(
          `場面「${def.name}」の中へ別の場面「${targetLabel}」は入れられません (1-level nesting only)`,
        );
      }

      record.undoStack.push({
        snapshot: deepClone(record.snapshot),
        timeline: deepClone(record.timeline),
      });
      if (record.undoStack.length > 50) record.undoStack.shift();
      record.redoStack = [];

      const oldDuration = def.durationMs;
      let updated = false;
      def.tracks = def.tracks.map((track) => {
        if (track.id !== input.trackId) return track;
        const nextClips = track.clips.map((clip) => {
          if (clip.id !== input.clipId) return clip;
          updated = true;
          const next: TimelineClipDto_Serialize = {
            ...clip,
            name: input.name !== undefined && input.name !== null ? input.name : clip.name,
            sourcePath:
              input.sourcePath !== undefined && input.sourcePath !== null
                ? input.sourcePath
                : clip.sourcePath,
            startMs:
              input.startMs !== undefined && input.startMs !== null
                ? Math.max(0, Math.round(input.startMs))
                : clip.startMs,
            durationMs:
              input.durationMs !== undefined && input.durationMs !== null
                ? Math.max(1, Math.round(input.durationMs))
                : clip.durationMs,
            sourceInMs:
              input.sourceInMs !== undefined && input.sourceInMs !== null
                ? Math.max(0, Math.round(input.sourceInMs))
                : clip.sourceInMs,
            transform: input.transform ? { ...input.transform } : clip.transform,
            adjustment: input.adjustment ? { ...input.adjustment } : clip.adjustment,
            muted: input.muted !== undefined && input.muted !== null ? input.muted : clip.muted,
            volumeDb:
              input.volumeDb !== undefined && input.volumeDb !== null
                ? input.volumeDb
                : clip.volumeDb,
            audioGainDb:
              input.audioGainDb !== undefined && input.audioGainDb !== null
                ? input.audioGainDb
                : clip.audioGainDb,
          };
          if (input.sceneSettingRefs !== undefined) {
            if (input.sceneSettingRefs) {
              next.sceneSettingRefs = {
                characterIds: [...(input.sceneSettingRefs.characterIds ?? [])],
                ...(input.sceneSettingRefs.locationId
                  ? { locationId: input.sceneSettingRefs.locationId }
                  : {}),
                ...(input.sceneSettingRefs.costumeId
                  ? { costumeId: input.sceneSettingRefs.costumeId }
                  : {}),
                ...(input.sceneSettingRefs.settingVersion
                  ? { settingVersion: input.sceneSettingRefs.settingVersion }
                  : {}),
                ...(input.sceneSettingRefs.costumeOverride
                  ? { costumeOverride: input.sceneSettingRefs.costumeOverride }
                  : {}),
              };
            } else {
              delete next.sceneSettingRefs;
            }
          }
          return next;
        });
        nextClips.sort((a, b) => a.startMs - b.startMs);
        return { ...track, clips: nextClips };
      });
      if (!updated) {
        record.undoStack.pop();
        throw new Error(`Nested clip not found: ${input.trackId}/${input.clipId}`);
      }

      const nextDuration = Math.max(
        1,
        ...def.tracks.flatMap((t) => t.clips.map((c) => c.startMs + c.durationMs)),
      );
      def.durationMs = nextDuration;
      def.revision += 1;
      if (nextDuration !== oldDuration) {
        for (const track of tl.tracks) {
          for (const clip of track.clips) {
            if (
              (clip.compoundClipId === input.compoundId ||
                clip.sourcePath === `compound://${input.compoundId}`) &&
              clip.durationMs === oldDuration
            ) {
              const nextEnd = clip.startMs + nextDuration;
              const overlapsNeighbor = track.clips.some(
                (other) =>
                  other.id !== clip.id &&
                  other.startMs < nextEnd &&
                  clip.startMs < other.startMs + other.durationMs,
              );
              if (nextDuration < oldDuration || !overlapsNeighbor) {
                clip.durationMs = nextDuration;
              }
            }
          }
        }
      }
      tl.totalDurationMs = computeTotalDurationMs(tl.tracks);
      tl.revision += 1;
      record.snapshot.canUndo = record.undoStack.length > 0;
      record.snapshot.canRedo = false;
      return deepClone(tl);
    },

    async decomposeCompoundClip(
      input: DecomposeCompoundClipInput,
    ): Promise<DecomposeCompoundClipResultDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const hostTrack = input.trackId
        ? tl.tracks.find((t) => t.id === input.trackId)
        : tl.tracks.find((t) =>
            t.clips.some((c) => c.id === input.clipId || c.compoundClipId === input.clipId),
          );
      const proxy =
        hostTrack?.clips.find((c) => c.id === input.clipId) ??
        hostTrack?.clips.find((c) => c.compoundClipId === input.clipId);
      const compoundId =
        proxy?.compoundClipId ??
        (proxy?.sourcePath.startsWith("compound://")
          ? proxy.sourcePath.slice("compound://".length)
          : null);
      const def = compoundId ? tl.compoundDefinitions?.[compoundId] : undefined;
      if (!hostTrack || !proxy || !compoundId || !def) {
        throw new Error(`Compound clip not found: ${input.clipId}`);
      }

      record.undoStack.push({
        snapshot: deepClone(record.snapshot),
        timeline: deepClone(record.timeline),
      });
      if (record.undoStack.length > 50) record.undoStack.shift();
      record.redoStack = [];

      hostTrack.clips = hostTrack.clips.filter((c) => c.id !== proxy.id);
      if (tl.compoundInstanceMetadata) {
        delete tl.compoundInstanceMetadata[proxy.id];
        if (Object.keys(tl.compoundInstanceMetadata).length === 0) {
          delete tl.compoundInstanceMetadata;
        }
      }
      const restoredClips: { trackId: string; clipId: string }[] = [];
      for (const nestedTrack of def.tracks) {
        let targetTrack = tl.tracks.find((t) => t.id === nestedTrack.id);
        if (!targetTrack) {
          targetTrack = { ...deepClone(nestedTrack), clips: [], subtitleCues: [] };
          tl.tracks.push(targetTrack);
        }
        for (const child of nestedTrack.clips) {
          const restored = deepClone(child);
          restored.startMs = proxy.startMs + child.startMs;
          targetTrack.clips.push(restored);
          restoredClips.push({ trackId: targetTrack.id, clipId: restored.id });
        }
        targetTrack.clips.sort((a, b) => a.startMs - b.startMs);
      }

      const stillUsed = tl.tracks.some((t) =>
        t.clips.some(
          (c) => c.compoundClipId === compoundId || c.sourcePath === `compound://${compoundId}`,
        ),
      );
      if (!stillUsed && tl.compoundDefinitions) {
        delete tl.compoundDefinitions[compoundId];
        if (Object.keys(tl.compoundDefinitions).length === 0) {
          delete tl.compoundDefinitions;
        }
      }
      tl.totalDurationMs = computeTotalDurationMs(tl.tracks);
      tl.revision += 1;
      record.snapshot.canUndo = record.undoStack.length > 0;
      record.snapshot.canRedo = false;
      return { timeline: deepClone(tl), restoredClips };
    },

    async placeCompoundClipReference(
      input: PlaceCompoundClipReferenceInput_Deserialize,
    ): Promise<PlaceCompoundClipReferenceResultDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const def = tl.compoundDefinitions?.[input.compoundId];
      if (!def) {
        throw new Error(`Compound clip not found: ${input.compoundId}`);
      }
      const track = tl.tracks.find((t) => t.id === input.targetTrackId);
      if (track?.kind !== "video") {
        throw new Error(`Target track must be a video track: ${input.targetTrackId}`);
      }
      const startMs = Math.max(0, Math.round(input.startMs));
      const endMs = startMs + def.durationMs;
      const overlaps = track.clips.some(
        (c) => c.startMs < endMs && startMs < c.startMs + c.durationMs,
      );
      if (overlaps) {
        throw new Error(
          `トラック '${input.targetTrackId}' の指定位置 (${startMs}ms) には既存クリップが重なっているため配置できません`,
        );
      }

      record.undoStack.push({
        snapshot: deepClone(record.snapshot),
        timeline: deepClone(record.timeline),
      });
      if (record.undoStack.length > 50) record.undoStack.shift();
      record.redoStack = [];

      const existingIds = new Set(tl.tracks.flatMap((t) => t.clips.map((c) => c.id)));
      let clipId = input.clipId?.trim() || "";
      if (!clipId) {
        let idx = 1;
        while (existingIds.has(`${input.compoundId}_ref_${idx}`)) idx += 1;
        clipId = `${input.compoundId}_ref_${idx}`;
      }
      const normalizedScene = (() => {
        const refs = input.sceneSettingRefs;
        if (!refs) return undefined;
        const characterIds = (refs.characterIds ?? []).map((s) => s.trim()).filter(Boolean);
        const locationId = refs.locationId?.trim() || undefined;
        const costumeId = refs.costumeId?.trim() || undefined;
        const settingVersion = refs.settingVersion?.trim() || undefined;
        const costumeOverride = refs.costumeOverride?.trim() || undefined;
        if (
          characterIds.length === 0 &&
          !locationId &&
          !costumeId &&
          !settingVersion &&
          !costumeOverride
        ) {
          return undefined;
        }
        return {
          characterIds,
          ...(locationId ? { locationId } : {}),
          ...(costumeId ? { costumeId } : {}),
          ...(settingVersion ? { settingVersion } : {}),
          ...(costumeOverride ? { costumeOverride } : {}),
        };
      })();
      const proxy: TimelineClipDto_Serialize = {
        id: clipId,
        name: input.name?.trim() || def.name,
        sourcePath: `compound://${input.compoundId}`,
        compoundClipId: input.compoundId,
        startMs,
        durationMs: def.durationMs,
        sourceInMs: 0,
        transform: { ...DEFAULT_CLIP_TRANSFORM },
        adjustment: { ...ZERO_CLIP_ADJUSTMENT },
        transitionIn: null,
        keyframes: [],
        effects: [],
        volumeDb: 0,
        audioGainDb: 0,
        fadeInMs: 0,
        fadeOutMs: 0,
        muted: false,
        ...(normalizedScene ? { sceneSettingRefs: normalizedScene } : {}),
      };
      track.clips.push(proxy);
      track.clips.sort((a, b) => a.startMs - b.startMs);

      const usageLabel = input.usageLabel?.trim() || undefined;
      const episodeLabel = input.episodeLabel?.trim() || undefined;
      if (usageLabel || episodeLabel) {
        const metaMap: Record<string, CompoundInstanceMetaDto_Serialize> = {
          ...(tl.compoundInstanceMetadata ?? {}),
        };
        metaMap[clipId] = {
          ...(usageLabel ? { usageLabel } : {}),
          ...(episodeLabel ? { episodeLabel } : {}),
        };
        tl.compoundInstanceMetadata = metaMap;
      }
      tl.totalDurationMs = computeTotalDurationMs(tl.tracks);
      tl.revision += 1;
      record.snapshot.canUndo = record.undoStack.length > 0;
      record.snapshot.canRedo = false;
      return { timeline: deepClone(tl), clipId, compoundId: input.compoundId };
    },

    async duplicateCompoundClipIndependent(
      input: DuplicateCompoundClipIndependentInput_Deserialize,
    ): Promise<DuplicateCompoundClipIndependentResultDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const sourceDef = tl.compoundDefinitions?.[input.sourceCompoundId];
      if (!sourceDef) {
        throw new Error(`Compound clip not found: ${input.sourceCompoundId}`);
      }
      const track = tl.tracks.find((t) => t.id === input.targetTrackId);
      if (track?.kind !== "video") {
        throw new Error(`Target track must be a video track: ${input.targetTrackId}`);
      }
      const startMs = Math.max(0, Math.round(input.startMs));
      const endMs = startMs + sourceDef.durationMs;
      const overlaps = track.clips.some(
        (c) => c.startMs < endMs && startMs < c.startMs + c.durationMs,
      );
      if (overlaps) {
        throw new Error(
          `トラック '${input.targetTrackId}' の指定位置 (${startMs}ms) には既存クリップが重なっているため配置できません`,
        );
      }

      record.undoStack.push({
        snapshot: deepClone(record.snapshot),
        timeline: deepClone(record.timeline),
      });
      if (record.undoStack.length > 50) record.undoStack.shift();
      record.redoStack = [];

      const defs: Record<string, CompoundClipDefinitionDto_Serialize> = {
        ...(tl.compoundDefinitions ?? {}),
      };
      let newCompoundId = input.newCompoundId?.trim() || "";
      if (!newCompoundId) {
        let idx = Object.keys(defs).length + 1;
        while (defs[`compound_${idx}`]) idx += 1;
        newCompoundId = `compound_${idx}`;
      }
      const newName = input.name?.trim() || `${sourceDef.name} (独立コピー)`;
      const mergeScene = (
        base: ClipSceneSettingRefsDto_Serialize | undefined,
        ovr: ClipSceneSettingRefsDto_Deserialize | null | undefined,
      ): ClipSceneSettingRefsDto_Serialize | undefined => {
        if (!base && !ovr) return undefined;
        const characterIds =
          ovr?.characterIds && ovr.characterIds.length > 0
            ? ovr.characterIds.map((s) => s.trim()).filter(Boolean)
            : [...(base?.characterIds ?? [])];
        const locationId = ovr?.locationId?.trim() || base?.locationId || undefined;
        const costumeId = ovr?.costumeId?.trim() || base?.costumeId || undefined;
        const settingVersion = ovr?.settingVersion?.trim() || base?.settingVersion || undefined;
        const costumeOverride = ovr?.costumeOverride?.trim() || base?.costumeOverride || undefined;
        if (
          characterIds.length === 0 &&
          !locationId &&
          !costumeId &&
          !settingVersion &&
          !costumeOverride
        ) {
          return undefined;
        }
        return {
          characterIds,
          ...(locationId ? { locationId } : {}),
          ...(costumeId ? { costumeId } : {}),
          ...(settingVersion ? { settingVersion } : {}),
          ...(costumeOverride ? { costumeOverride } : {}),
        };
      };

      const clonedTracks = deepClone(sourceDef.tracks).map((t) => ({
        ...t,
        clips: t.clips.map((c) => {
          const merged = mergeScene(c.sceneSettingRefs, input.sceneSettingRefsOverride);
          return {
            ...c,
            id: `${c.id}_${newCompoundId}`,
            ...(merged ? { sceneSettingRefs: merged } : {}),
          };
        }),
        subtitleCues: t.subtitleCues.map((cue) => ({
          ...cue,
          id: `${cue.id}_${newCompoundId}`,
        })),
      }));

      defs[newCompoundId] = {
        id: newCompoundId,
        name: newName,
        durationMs: sourceDef.durationMs,
        tracks: clonedTracks,
        revision: 1,
      };
      tl.compoundDefinitions = defs;

      const existingIds = new Set(tl.tracks.flatMap((t) => t.clips.map((c) => c.id)));
      let newClipId = input.newClipId?.trim() || "";
      if (!newClipId) {
        let idx = 1;
        while (existingIds.has(`${newCompoundId}_ref_${idx}`)) idx += 1;
        newClipId = `${newCompoundId}_ref_${idx}`;
      }
      const sourceProxy = input.sourceClipId
        ? tl.tracks.flatMap((t) => t.clips).find((c) => c.id === input.sourceClipId)
        : undefined;
      const proxyScene = mergeScene(sourceProxy?.sceneSettingRefs, input.sceneSettingRefsOverride);
      const proxy: TimelineClipDto_Serialize = {
        id: newClipId,
        name: newName,
        sourcePath: `compound://${newCompoundId}`,
        compoundClipId: newCompoundId,
        startMs,
        durationMs: sourceDef.durationMs,
        sourceInMs: 0,
        transform: { ...DEFAULT_CLIP_TRANSFORM },
        adjustment: { ...ZERO_CLIP_ADJUSTMENT },
        transitionIn: null,
        keyframes: [],
        effects: [],
        volumeDb: 0,
        audioGainDb: 0,
        fadeInMs: 0,
        fadeOutMs: 0,
        muted: false,
        ...(proxyScene ? { sceneSettingRefs: proxyScene } : {}),
      };
      track.clips.push(proxy);
      track.clips.sort((a, b) => a.startMs - b.startMs);

      const usageLabel = input.usageLabel?.trim() || undefined;
      const episodeLabel = input.episodeLabel?.trim() || undefined;
      if (usageLabel || episodeLabel) {
        const metaMap: Record<string, CompoundInstanceMetaDto_Serialize> = {
          ...(tl.compoundInstanceMetadata ?? {}),
        };
        metaMap[newClipId] = {
          ...(usageLabel ? { usageLabel } : {}),
          ...(episodeLabel ? { episodeLabel } : {}),
        };
        tl.compoundInstanceMetadata = metaMap;
      }
      tl.totalDurationMs = computeTotalDurationMs(tl.tracks);
      tl.revision += 1;
      record.snapshot.canUndo = record.undoStack.length > 0;
      record.snapshot.canRedo = false;
      return { timeline: deepClone(tl), compoundId: newCompoundId, clipId: newClipId };
    },

    async unlinkCompoundClipInstance(
      input: UnlinkCompoundClipInstanceInput_Deserialize,
    ): Promise<UnlinkCompoundClipInstanceResultDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const hostTrack = tl.tracks.find((t) => t.id === input.trackId);
      const proxy = hostTrack?.clips.find((c) => c.id === input.clipId);
      const sourceCompoundId =
        proxy?.compoundClipId ??
        (proxy?.sourcePath.startsWith("compound://")
          ? proxy.sourcePath.slice("compound://".length)
          : null);
      const sourceDef = sourceCompoundId ? tl.compoundDefinitions?.[sourceCompoundId] : undefined;
      if (!hostTrack || !proxy || !sourceCompoundId || !sourceDef) {
        throw new Error(`Compound clip instance not found: ${input.clipId}`);
      }

      record.undoStack.push({
        snapshot: deepClone(record.snapshot),
        timeline: deepClone(record.timeline),
      });
      if (record.undoStack.length > 50) record.undoStack.shift();
      record.redoStack = [];

      const usageCount = tl.tracks
        .flatMap((t) => t.clips)
        .filter(
          (c) =>
            c.compoundClipId === sourceCompoundId ||
            c.sourcePath === `compound://${sourceCompoundId}`,
        ).length;
      if (usageCount <= 1) {
        if (input.newName?.trim()) {
          sourceDef.name = input.newName.trim();
          proxy.name = input.newName.trim();
          sourceDef.revision += 1;
        }
        tl.revision += 1;
        return { timeline: deepClone(tl), compoundId: sourceCompoundId };
      }

      const defs: Record<string, CompoundClipDefinitionDto_Serialize> = {
        ...(tl.compoundDefinitions ?? {}),
      };
      let idx = Object.keys(defs).length + 1;
      while (defs[`compound_${idx}`]) idx += 1;
      const newCompoundId = `compound_${idx}`;
      const nextName = input.newName?.trim() || `${sourceDef.name} (独立化)`;
      const instanceScene = proxy.sceneSettingRefs;

      defs[newCompoundId] = {
        id: newCompoundId,
        name: nextName,
        durationMs: sourceDef.durationMs,
        tracks: deepClone(sourceDef.tracks).map((t) => ({
          ...t,
          clips: t.clips.map((c) => {
            const base = c.sceneSettingRefs;
            const merged =
              base || instanceScene
                ? {
                    characterIds: instanceScene?.characterIds?.length
                      ? [...instanceScene.characterIds]
                      : [...(base?.characterIds ?? [])],
                    ...(instanceScene?.locationId || base?.locationId
                      ? { locationId: instanceScene?.locationId || base?.locationId }
                      : {}),
                    ...(instanceScene?.costumeId || base?.costumeId
                      ? { costumeId: instanceScene?.costumeId || base?.costumeId }
                      : {}),
                    ...(instanceScene?.settingVersion || base?.settingVersion
                      ? { settingVersion: instanceScene?.settingVersion || base?.settingVersion }
                      : {}),
                    ...(instanceScene?.costumeOverride || base?.costumeOverride
                      ? {
                          costumeOverride: instanceScene?.costumeOverride || base?.costumeOverride,
                        }
                      : {}),
                  }
                : undefined;
            return {
              ...c,
              id: `${c.id}_${newCompoundId}`,
              ...(merged ? { sceneSettingRefs: merged } : {}),
            };
          }),
          subtitleCues: t.subtitleCues.map((cue) => ({
            ...cue,
            id: `${cue.id}_${newCompoundId}`,
          })),
        })),
        revision: 1,
      };
      tl.compoundDefinitions = defs;
      proxy.sourcePath = `compound://${newCompoundId}`;
      proxy.compoundClipId = newCompoundId;
      proxy.name = nextName;
      tl.revision += 1;
      record.snapshot.canUndo = record.undoStack.length > 0;
      record.snapshot.canRedo = false;
      return { timeline: deepClone(tl), compoundId: newCompoundId };
    },

    async upsertCompoundNestedSubtitleCue(
      input: UpsertCompoundNestedSubtitleCueInput_Deserialize,
    ): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const def = tl.compoundDefinitions?.[input.compoundId];
      if (!def) {
        throw new Error(`Compound clip not found: ${input.compoundId}`);
      }
      record.undoStack.push({
        snapshot: deepClone(record.snapshot),
        timeline: deepClone(record.timeline),
      });
      if (record.undoStack.length > 50) record.undoStack.shift();
      record.redoStack = [];

      const normalizedCue: SubtitleCueDto = {
        id: input.cue.id,
        startMs: Math.max(0, Math.round(input.cue.startMs)),
        endMs: Math.max(1, Math.round(input.cue.endMs)),
        text: input.cue.text,
        style: input.cue.style ?? { ...DEFAULT_SUBTITLE_STYLE },
      };
      let track = def.tracks.find((t) => t.id === input.trackId);
      if (!track) {
        track = {
          id: input.trackId,
          name: "Nested Subtitles",
          kind: "subtitle",
          muted: false,
          solo: false,
          visible: true,
          volumeDb: 0,
          gainDb: 0,
          pan: 0,
          clips: [],
          subtitleCues: [],
        };
        def.tracks.push(track);
      }
      const existingIdx = track.subtitleCues.findIndex((c) => c.id === normalizedCue.id);
      if (existingIdx >= 0) {
        track.subtitleCues[existingIdx] = normalizedCue;
      } else {
        track.subtitleCues.push(normalizedCue);
      }
      track.subtitleCues.sort((a, b) => a.startMs - b.startMs);
      def.revision += 1;
      tl.revision += 1;
      record.snapshot.canUndo = record.undoStack.length > 0;
      record.snapshot.canRedo = false;
      return deepClone(tl);
    },

    async setCompoundInstanceMetadata(
      input: SetCompoundInstanceMetadataInput_Deserialize,
    ): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const meta: CompoundInstanceMetaDto_Deserialize | null | undefined = input.meta;
      const usageLabel = meta?.usageLabel?.trim() || undefined;
      const episodeLabel = meta?.episodeLabel?.trim() || undefined;
      const map: Record<string, CompoundInstanceMetaDto_Serialize> = {
        ...(tl.compoundInstanceMetadata ?? {}),
      };
      if (usageLabel || episodeLabel) {
        map[input.clipId] = {
          ...(usageLabel ? { usageLabel } : {}),
          ...(episodeLabel ? { episodeLabel } : {}),
        };
        tl.compoundInstanceMetadata = map;
      } else {
        delete map[input.clipId];
        if (Object.keys(map).length === 0) {
          delete tl.compoundInstanceMetadata;
        } else {
          tl.compoundInstanceMetadata = map;
        }
      }
      tl.revision += 1;
      return deepClone(tl);
    },

    async setClipSceneSettings(
      input: SetClipSceneSettingsInput_Deserialize,
    ): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const normalizeRefs = (
        refs: ClipSceneSettingRefsDto_Deserialize | null | undefined,
      ): ClipSceneSettingRefsDto_Serialize | undefined => {
        if (!refs) return undefined;
        const characterIds = (refs.characterIds ?? []).map((s) => s.trim()).filter(Boolean);
        const locationId = refs.locationId?.trim() || undefined;
        const costumeId = refs.costumeId?.trim() || undefined;
        const settingVersion = refs.settingVersion?.trim() || undefined;
        const costumeOverride = refs.costumeOverride?.trim() || undefined;
        if (
          characterIds.length === 0 &&
          !locationId &&
          !costumeId &&
          !settingVersion &&
          !costumeOverride
        ) {
          return undefined;
        }
        return {
          characterIds,
          ...(locationId ? { locationId } : {}),
          ...(costumeId ? { costumeId } : {}),
          ...(settingVersion ? { settingVersion } : {}),
          ...(costumeOverride ? { costumeOverride } : {}),
        };
      };
      const normalized = normalizeRefs(input.sceneSettingRefs);

      const applyToTracks = (tracks: TimelineTrackDto_Serialize[]): boolean => {
        for (const track of tracks) {
          const clip = track.clips.find((c) => c.id === input.clipId);
          if (clip) {
            if (normalized) {
              clip.sceneSettingRefs = normalized;
            } else {
              delete clip.sceneSettingRefs;
            }
            return true;
          }
        }
        return false;
      };

      record.undoStack.push({
        snapshot: deepClone(record.snapshot),
        timeline: deepClone(record.timeline),
      });
      if (record.undoStack.length > 50) record.undoStack.shift();
      record.redoStack = [];

      let found = applyToTracks(tl.tracks);
      if (!found && tl.compoundDefinitions) {
        for (const def of Object.values(tl.compoundDefinitions)) {
          if (applyToTracks(def.tracks)) {
            def.revision += 1;
            found = true;
            break;
          }
        }
      }
      if (!found) {
        record.undoStack.pop();
        throw new Error(`Clip not found: ${input.clipId}`);
      }
      tl.revision += 1;
      record.snapshot.canUndo = record.undoStack.length > 0;
      record.snapshot.canRedo = false;
      return deepClone(tl);
    },

    async upsertClipKeyframe(
      input: UpsertClipKeyframeInput,
    ): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const track = tl.tracks.find((item) => item.id === input.trackId);
      const clip = track?.clips.find((item) => item.id === input.clipId);
      if (!clip) {
        throw new Error(`Clip not found: ${input.clipId}`);
      }
      const idx = clip.keyframes.findIndex((kf) => kf.id === input.keyframe.id);
      if (idx >= 0) {
        clip.keyframes[idx] = { ...input.keyframe };
      } else {
        clip.keyframes.push({ ...input.keyframe });
      }
      clip.keyframes.sort((a, b) => a.timeMs - b.timeMs);
      tl.revision += 1;
      return deepClone(tl);
    },

    async updateClipKeyframe(
      input: UpdateClipKeyframeInput_Deserialize,
    ): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const track = tl.tracks.find((item) => item.id === input.trackId);
      const clip = track?.clips.find((item) => item.id === input.clipId);
      if (!clip) {
        throw new Error(`Clip not found: ${input.clipId}`);
      }
      const existing = clip.keyframes.find((kf) => kf.id === input.keyframeId);
      if (!existing) {
        throw new Error(`Keyframe not found: ${input.keyframeId}`);
      }
      if (typeof input.timeMs === "number" && Number.isFinite(input.timeMs)) {
        existing.timeMs = Math.max(0, Math.round(input.timeMs));
      }
      if (typeof input.value === "number" && Number.isFinite(input.value)) {
        existing.value = input.value;
      }
      if (input.easing !== undefined && input.easing !== null) {
        existing.easing = input.easing;
      }
      clip.keyframes.sort((a, b) => a.timeMs - b.timeMs);
      tl.revision += 1;
      return deepClone(tl);
    },

    async removeClipKeyframe(
      input: RemoveClipKeyframeInput,
    ): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const track = tl.tracks.find((item) => item.id === input.trackId);
      const clip = track?.clips.find((item) => item.id === input.clipId);
      if (!clip) {
        throw new Error(`Clip not found: ${input.clipId}`);
      }
      clip.keyframes = clip.keyframes.filter((kf) => kf.id !== input.keyframeId);
      tl.revision += 1;
      return deepClone(tl);
    },

    async addClipEffect(
      input: AddClipEffectInput_Deserialize,
    ): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const track = tl.tracks.find((item) => item.id === input.trackId);
      const clip = track?.clips.find((item) => item.id === input.clipId);
      if (!clip) {
        throw new Error(`Clip not found: ${input.clipId}`);
      }
      const normalized = {
        ...input.effect,
        colorHex: input.effect.colorHex ?? null,
        secondary: input.effect.secondary ?? null,
      };
      const idx = clip.effects.findIndex((eff) => eff.id === normalized.id);
      if (idx >= 0) {
        clip.effects[idx] = normalized;
      } else {
        clip.effects.push(normalized);
      }
      tl.revision += 1;
      return deepClone(tl);
    },

    async removeClipEffect(input: RemoveClipEffectInput): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const track = tl.tracks.find((item) => item.id === input.trackId);
      const clip = track?.clips.find((item) => item.id === input.clipId);
      if (!clip) {
        throw new Error(`Clip not found: ${input.clipId}`);
      }
      clip.effects = clip.effects.filter((eff) => eff.id !== input.effectId);
      tl.revision += 1;
      return deepClone(tl);
    },

    async upsertDuckingRule(input: UpsertDuckingRuleInput): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const idx = tl.duckingRules.findIndex((rule) => rule.id === input.rule.id);
      if (idx >= 0) {
        tl.duckingRules[idx] = { ...input.rule };
      } else {
        tl.duckingRules.push({ ...input.rule });
      }
      tl.revision += 1;
      return deepClone(tl);
    },

    async setAudioMixPreset(input: SetAudioMixPresetInput): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      tl.activeMixPreset = input.preset;
      tl.audibleTrackIds = computeAudibleTrackIds(tl.tracks, input.preset);
      tl.revision += 1;
      return deepClone(tl);
    },

    async upsertSubtitleCue(input: UpsertSubtitleCueInput): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const track = tl.tracks.find((item) => item.id === input.trackId);
      if (!track) {
        throw new Error(`Subtitle track not found: ${input.trackId}`);
      }
      const idx = track.subtitleCues.findIndex((cue) => cue.id === input.cue.id);
      if (idx >= 0) {
        track.subtitleCues[idx] = { ...input.cue };
      } else {
        track.subtitleCues.push({ ...input.cue });
      }
      track.subtitleCues.sort((a, b) => a.startMs - b.startMs);
      tl.totalDurationMs = computeTotalDurationMs(tl.tracks);
      tl.revision += 1;
      return deepClone(tl);
    },

    async removeSubtitleCue(input: RemoveSubtitleCueInput): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const track = tl.tracks.find((item) => item.id === input.trackId);
      if (!track) {
        throw new Error(`Subtitle track not found: ${input.trackId}`);
      }
      track.subtitleCues = track.subtitleCues.filter((cue) => cue.id !== input.cueId);
      tl.totalDurationMs = computeTotalDurationMs(tl.tracks);
      tl.revision += 1;
      return deepClone(tl);
    },

    async importSubtitlesSrt(
      input: ImportSubtitlesSrtInput,
    ): Promise<TimelineSnapshotDto_Serialize> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const track = tl.tracks.find((item) => item.id === input.trackId);
      if (!track) {
        throw new Error(`Subtitle track not found: ${input.trackId}`);
      }
      const imported = parseSrtText(input.rawSrt);
      track.subtitleCues = input.replaceExisting
        ? imported
        : [...track.subtitleCues, ...imported].sort((a, b) => a.startMs - b.startMs);
      tl.totalDurationMs = computeTotalDurationMs(tl.tracks);
      tl.revision += 1;
      return deepClone(tl);
    },

    async exportSubtitlesSrt(input: ExportSubtitlesSrtInput_Deserialize): Promise<string> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const targetTracks = input.trackId
        ? tl.tracks.filter((t) => t.id === input.trackId)
        : tl.tracks.filter((t) => t.kind === "subtitle");
      const allCues = targetTracks
        .flatMap((track) => track.subtitleCues)
        .slice()
        .sort((a, b) => a.startMs - b.startMs);
      return allCues
        .map(
          (cue, idx) =>
            `${idx + 1}\n${formatSrtTimestamp(cue.startMs)} --> ${formatSrtTimestamp(cue.endMs)}\n${cue.text}\n`,
        )
        .join("\n");
    },

    async exportTimelineInterchange(
      input: ExportTimelineInterchangeInput_Deserialize,
    ): Promise<ExportTimelineInterchangeResultDto> {
      const record = requireRecord(input.projectId);
      const out = exportTimelineInterchangeLocal(record.timeline, {
        format: input.format,
        title: input.title?.trim() || record.snapshot.name || record.timeline.projectId,
        includeAudio: input.includeAudio ?? true,
        includeMarkers: input.includeMarkers ?? true,
        startTimecodeFrame: input.startTimecodeFrame ?? 0,
        filename: `interchange.${input.format === "edl" ? "edl" : "fcpxml"}`,
      });
      return { content: out.content, summary: out.summary };
    },

    async importTimelineInterchange(
      input: ImportTimelineInterchangeInput_Deserialize,
    ): Promise<ImportTimelineInterchangeResultDto_Serialize> {
      const record = requireRecord(input.projectId);
      const result = importTimelineInterchangeLocal(record.timeline, {
        format: input.format,
        content: input.content,
        replaceExisting: input.replaceExisting ?? false,
        fallbackFpsNum: input.fpsNum ?? null,
        fallbackFpsDen: input.fpsDen ?? null,
        dropFrame: input.dropFrame ?? null,
      });
      if (!result.isNoOp) {
        const replaced = bridgeRef?.replaceBrowserTimeline?.(
          input.projectId,
          result.timeline,
          `${input.format.toUpperCase()} 取込（${result.summary.clipCount} クリップ・${result.summary.markerCount} マーカー）`,
        );
        return {
          timeline: replaced ?? deepClone(result.timeline),
          summary: result.summary,
        };
      }
      return {
        timeline: deepClone(record.timeline),
        summary: result.summary,
      };
    },

    async renderTimelineFrame(
      input: RenderTimelineFrameInput_Deserialize,
    ): Promise<TimelineFrameMetaDto> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const resolvedFrameIndex =
        input.frameIndex != null
          ? Math.max(0, Math.floor(input.frameIndex))
          : frameIndexForTimeMs(input.timeMs, tl.fps);
      const resolvedTimeMs =
        input.frameIndex != null ? timeMsForFrameIndex(resolvedFrameIndex, tl.fps) : input.timeMs;
      const activeClipIds =
        input.frameIndex != null
          ? resolveVisibleVisualClipsAtFrame(tl, resolvedFrameIndex, resolvedTimeMs).map(
              (entry) => entry.clip.id,
            )
          : resolveVisibleVisualClipsAt(tl, input.timeMs).map((entry) => entry.clip.id);
      return {
        projectId: tl.projectId,
        revision: tl.revision,
        timeMs: resolvedTimeMs,
        frameIndex: resolvedFrameIndex,
        width: Math.min(tl.width, input.maxWidth ?? tl.width),
        height: tl.height,
        mimeType: "image/png",
        mediaUri: `shitateya-media://localhost/timeline-frame/${tl.projectId}?frameIndex=${resolvedFrameIndex}&timeMs=${Math.round(resolvedTimeMs)}&rev=${tl.revision}`,
        byteSize: 0,
        activeClipIds,
      };
    },

    async inspectPreviewCache(
      input: InspectPreviewCacheInput_Deserialize,
    ): Promise<PreviewCachePlanDto_Serialize> {
      const record = requireRecord(input.projectId);
      const ready = previewReadyHashes.get(input.projectId) ?? new Set<string>();
      const rendering = previewRenderingHashes.get(input.projectId) ?? new Set<string>();
      const diag = previewCacheStoreActions.getDiagnostics(input.projectId);
      const plan = buildLocalPreviewCachePlan({
        timeline: record.timeline,
        scale: input.previewScale ?? "full",
        readyHashes: ready,
        renderingHashes: rendering,
        sourceFingerprints: diag.sourceFingerprints,
      });
      return {
        ...plan,
        segments: plan.segments.map((seg) => ({
          index: seg.index,
          startMs: seg.startMs,
          endMs: seg.endMs,
          hash: seg.hash,
          state: seg.state,
          mediaUrl: seg.mediaUrl ?? null,
        })),
      };
    },

    async preparePreviewCache(
      input: PreparePreviewCacheInput_Deserialize,
    ): Promise<PreviewCachePlanDto_Serialize> {
      const record = requireRecord(input.projectId);
      let ready = previewReadyHashes.get(input.projectId);
      if (!ready) {
        ready = new Set<string>();
        previewReadyHashes.set(input.projectId, ready);
      }
      let rendering = previewRenderingHashes.get(input.projectId);
      if (!rendering) {
        rendering = new Set<string>();
        previewRenderingHashes.set(input.projectId, rendering);
      }

      const prevTimers = previewCacheTimers.get(input.projectId) ?? [];
      for (const timer of prevTimers) {
        clearTimeout(timer);
      }
      rendering.clear();

      const diag = previewCacheStoreActions.getDiagnostics(input.projectId);
      const plan = buildLocalPreviewCachePlan({
        timeline: record.timeline,
        scale: input.previewScale ?? "full",
        readyHashes: ready,
        renderingHashes: rendering,
        sourceFingerprints: diag.sourceFingerprints,
      });
      const priorityMs = Math.max(0, input.priorityMs ?? 0);
      const startIdx = Math.max(
        0,
        plan.segments.findIndex((s) => priorityMs >= s.startMs && priorityMs < s.endMs),
      );
      const dirtyHashes: string[] = [];
      for (let offset = 0; offset < plan.segments.length; offset += 1) {
        const seg = plan.segments[(startIdx + offset) % plan.segments.length];
        if (seg && seg.state !== "ready") {
          dirtyHashes.push(seg.hash);
          rendering.add(seg.hash);
        }
      }

      const timers: ReturnType<typeof setTimeout>[] = [];
      dirtyHashes.forEach((hash, idx) => {
        const timer = setTimeout(
          () => {
            rendering?.delete(hash);
            ready?.add(hash);
          },
          Math.min(1_200, 90 + idx * 60),
        );
        timers.push(timer);
      });
      previewCacheTimers.set(input.projectId, timers);

      const immediate = buildLocalPreviewCachePlan({
        timeline: record.timeline,
        scale: input.previewScale ?? "full",
        readyHashes: ready,
        renderingHashes: rendering,
        sourceFingerprints: diag.sourceFingerprints,
      });
      return {
        ...immediate,
        segments: immediate.segments.map((seg) => ({
          index: seg.index,
          startMs: seg.startMs,
          endMs: seg.endMs,
          hash: seg.hash,
          state: seg.state,
          mediaUrl: seg.mediaUrl ?? null,
        })),
      };
    },

    async cancelPreviewCache(input: CancelPreviewCacheInput): Promise<boolean> {
      const timers = previewCacheTimers.get(input.projectId) ?? [];
      for (const timer of timers) {
        clearTimeout(timer);
      }
      previewCacheTimers.delete(input.projectId);
      previewRenderingHashes.get(input.projectId)?.clear();
      return timers.length > 0;
    },

    async exportVideo(input: ExportVideoInput_Deserialize): Promise<ExportVideoResultDto> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      const audible = computeAudibleTrackIds(tl.tracks, input.mixPreset);
      const duckSummary =
        input.mixPreset === "music_only"
          ? "ducking=bypass(music_only)"
          : `ducking=${tl.duckingRules.filter((r) => r.enabled).length} rule(s)`;
      const hasRange =
        typeof input.rangeStartMs === "number" &&
        typeof input.rangeEndMs === "number" &&
        input.rangeEndMs > input.rangeStartMs;
      const durationMs = hasRange
        ? Math.max(1, Math.round((input.rangeEndMs ?? 0) - (input.rangeStartMs ?? 0)))
        : tl.totalDurationMs;
      const emitProgress = (percent: number, stage: string, outTimeMs: number) => {
        for (const handler of exportProgressListeners) {
          handler({
            projectId: input.projectId,
            percent,
            stage,
            etaSeconds: percent >= 100 ? 0 : 1,
            outTimeMs,
            totalDurationMs: durationMs,
          });
        }
      };
      emitProgress(0, "書き出し準備中...", 0);
      emitProgress(50, "映像と音声をエンコード中...", Math.round(durationMs * 0.5));
      emitProgress(100, "書き出し完了", durationMs);
      const rangeSuffix = hasRange ? ` | range=${input.rangeStartMs}..${input.rangeEndMs}ms` : "";
      const qualitySuffix = input.qualityPreset ? ` | quality=${input.qualityPreset}` : "";
      return {
        outputPath: input.outputPath,
        mixPreset: input.mixPreset,
        durationMs,
        audibleTrackIds: audible,
        ffmpegFilterSummary: `${input.width}x${input.height}@${input.fps}fps | audio=[${audible.join(",")}] | ${duckSummary} | subtitles=${input.includeSubtitles ? "on" : "off"}${rangeSuffix}${qualitySuffix}`,
      };
    },

    async exportTimelineVideoVariants(
      input: ExportTimelineVideoVariantsInput_Deserialize,
    ): Promise<ExportedVideoVariantResultDto[]> {
      const record = requireRecord(input.projectId);
      const tl = record.timeline;
      if (!input.variants || input.variants.length === 0) {
        throw new Error("書き出す縦横比ターゲットを 1 つ以上選択してください");
      }
      const hasRange =
        typeof input.rangeStartMs === "number" &&
        typeof input.rangeEndMs === "number" &&
        input.rangeEndMs > input.rangeStartMs;
      const durationMs = hasRange
        ? Math.max(1, Math.round((input.rangeEndMs ?? 0) - (input.rangeStartMs ?? 0)))
        : Math.max(1000, tl.totalDurationMs);
      const cleanDir = input.outputDir.trim().replace(/[\\/]+$/, "") || "exports";
      const results: ExportedVideoVariantResultDto[] = [];
      const total = input.variants.length;

      for (let i = 0; i < total; i += 1) {
        const variant = input.variants[i];
        const fileName = buildVariantPreviewFilename(input.baseName, variant.outputSuffix);
        const outputPath = joinPathWithFilename(cleanDir, fileName);
        const pct = Math.min(100, Math.round(((i + 1) / total) * 100));
        for (const handler of exportProgressListeners) {
          handler({
            projectId: input.projectId,
            percent: pct,
            stage: `[${i + 1}/${total}] ${variant.label} — 書き出し完了`,
            etaSeconds: i + 1 >= total ? 0 : 1,
            outTimeMs: durationMs,
            totalDurationMs: durationMs,
          });
        }
        const approxBytes = Math.round(
          ((variant.width * variant.height) / (1920 * 1080)) * (durationMs / 1000) * 620_000,
        );
        results.push({
          variantId: variant.id,
          label: variant.label,
          width: variant.width,
          height: variant.height,
          outputPath,
          durationMs,
          fileSizeBytes: Math.max(32_768, approxBytes),
        });
      }
      return results;
    },

    async subscribeExportProgress(
      handler: (event: ExportProgressEventDto_Serialize) => void,
    ): Promise<() => void> {
      exportProgressListeners.add(handler);
      return () => {
        exportProgressListeners.delete(handler);
      };
    },

    async subscribeProjectUpdated(
      handler: (event: AgentSyncEventDto) => void,
    ): Promise<() => void> {
      listeners.add(handler);
      return () => {
        listeners.delete(handler);
      };
    },

    async pickFilePath(options): Promise<string | null> {
      const picked = options.defaultName ?? null;
      if (picked && options.dialogKind) {
        const parent = extractParentDirectory(picked);
        if (parent) {
          hubState.dialogDirs = setDialogDirInMap(hubState.dialogDirs, options.dialogKind, parent);
        }
      }
      return picked;
    },

    async pickMultipleFilePaths(): Promise<string[]> {
      return [];
    },

    async pickDirectoryPath(options): Promise<string | null> {
      return options.defaultPath ?? null;
    },
  };

  const bridge: ActiveStudioSessionBridge = {
    mode: "browser",
    getProjectId: () => activeProjectId,
    async getProject() {
      if (!activeProjectId) return null;
      const found = projects.get(activeProjectId);
      return found ? deepClone(found.snapshot) : null;
    },
    async getTimeline() {
      if (!activeProjectId) return null;
      const found = projects.get(activeProjectId);
      return found ? deepClone(found.timeline) : null;
    },
    async addMediaAssets(paths: string[]) {
      if (!activeProjectId) return [];
      const res = await client.addMediaAssets({ projectId: activeProjectId, paths });
      const record = projects.get(activeProjectId);
      if (record) {
        const event: AgentSyncEventDto = {
          projectId: activeProjectId,
          revision: record.snapshot.revision,
          source: "scene-presets",
          summary: `メディア素材 ${res.addedAssets.length} 件を追加`,
          occurredAt: nowIso(),
        };
        syncEvents.unshift(event);
        for (const listener of listeners) {
          listener(event);
        }
      }
      return res.addedAssets;
    },
    replaceBrowserTimeline(projectId, nextTimeline, summary) {
      const record = projects.get(projectId);
      if (!record) return null;
      record.undoStack.push({
        snapshot: deepClone(record.snapshot),
        timeline: deepClone(record.timeline),
      });
      if (record.undoStack.length > 50) {
        record.undoStack.shift();
      }
      record.redoStack = [];
      const cloned = deepClone(nextTimeline);
      cloned.totalDurationMs = computeTotalDurationMs(cloned.tracks);
      cloned.revision = Math.max(record.timeline.revision + 1, cloned.revision);
      record.timeline = cloned;
      record.snapshot.canUndo = record.undoStack.length > 0;
      record.snapshot.canRedo = false;
      record.snapshot.updatedAt = nowIso();
      trackActiveProject(projectId);
      const event: AgentSyncEventDto = {
        projectId,
        revision: cloned.revision,
        source: "scene-presets",
        summary,
        occurredAt: nowIso(),
      };
      syncEvents.unshift(event);
      for (const listener of listeners) {
        listener(event);
      }
      notifySessionChanged();
      return deepClone(cloned);
    },
    exportTimelineInterchange: (input) =>
      client.exportTimelineInterchange
        ? client.exportTimelineInterchange(input)
        : Promise.reject(new Error("exportTimelineInterchange is unavailable")),
    importTimelineInterchange: (input) =>
      client.importTimelineInterchange
        ? client.importTimelineInterchange(input)
        : Promise.reject(new Error("importTimelineInterchange is unavailable")),
    async undoProjectById(projectId: string) {
      const record = projects.get(projectId);
      if (!record || record.undoStack.length === 0) return false;
      const snap = await client.undoProject(projectId);
      const event: AgentSyncEventDto = {
        projectId,
        revision: snap.revision,
        source: "gui-interchange",
        summary: "直前のタイムライン変更を取り消しました",
        occurredAt: nowIso(),
      };
      syncEvents.unshift(event);
      for (const listener of listeners) {
        listener(event);
      }
      notifySessionChanged();
      return true;
    },
    subscribeSessionChange(listener) {
      sessionListeners.add(listener);
      return () => {
        sessionListeners.delete(listener);
      };
    },
  };

  bridgeRef = bridge;
  clientSessionBridgeMap.set(client, bridge);
  return client;
}

export function createTauriStudioClient(
  tauriCommands: typeof commands = commands,
  options?: { autoRegisterSession?: boolean },
): ExtendedStudioClient {
  let activeProjectId: string | null = null;
  const sessionListeners = new Set<() => void>();
  const projectUpdatedListeners = new Set<(event: AgentSyncEventDto) => void>();
  let bridgeRef: ActiveStudioSessionBridge | null = null;
  const notifySessionChanged = () => {
    for (const listener of sessionListeners) {
      listener();
    }
  };
  const notifyProjectUpdated = (event: AgentSyncEventDto) => {
    for (const listener of projectUpdatedListeners) {
      listener(event);
    }
    notifySessionChanged();
  };
  const trackProject = <T extends { id: string }>(snapshot: T): T => {
    activeProjectId = snapshot.id;
    if (options?.autoRegisterSession && bridgeRef && activeStudioSessionBridge !== bridgeRef) {
      setActiveStudioSessionBridge(bridgeRef);
    }
    notifySessionChanged();
    return snapshot;
  };

  const client: ExtendedStudioClient = {
    mode: "tauri",
    getAppInfo: () => tauriCommands.getAppInfo(),
    getLaunchProjectPath: () => tauriCommands.getLaunchProjectPath(),
    getAgentBridgeStatus: () => tauriCommands.getAgentBridgeStatus(),
    listRecentSyncEvents: () => tauriCommands.listRecentSyncEvents(),
    createProject: async (input) => trackProject(await tauriCommands.createProject(input)),
    getProject: async (projectId) => trackProject(await tauriCommands.getProject(projectId)),
    openProject: async (input) => trackProject(await tauriCommands.openProject(input)),
    saveProject: (input) => tauriCommands.saveProject(input),
    getProjectHub: () => tauriCommands.getProjectHub(),
    setDefaultProjectsDir: (input) => tauriCommands.setDefaultProjectsDir(input),
    addRegisteredProjectFolder: (input) => tauriCommands.addRegisteredProjectFolder(input),
    removeRegisteredProjectFolder: (input) => tauriCommands.removeRegisteredProjectFolder(input),
    recordRecentProject: (input) => tauriCommands.recordRecentProject(input),
    getDialogDir: (input) => tauriCommands.getDialogDir(input),
    setDialogDir: (input) => tauriCommands.setDialogDir(input),
    resolveNewProjectSavePath: (input) => tauriCommands.resolveNewProjectSavePath(input),
    createProjectSeries: (input) => tauriCommands.createProjectSeries(input),
    renameProjectSeries: (input) => tauriCommands.renameProjectSeries(input),
    addSeriesEpisode: (input) => tauriCommands.addSeriesEpisode(input),
    renameSeriesEpisode: (input) => tauriCommands.renameSeriesEpisode(input),
    reorderSeriesEpisodes: (input) => tauriCommands.reorderSeriesEpisodes(input),
    assignProjectProduction: (input) => tauriCommands.assignProjectProduction(input),
    assignProjectFileProduction: (input) => tauriCommands.assignProjectFileProduction(input),
    setWorkspace: (input) => tauriCommands.setWorkspace(input),
    updateProjectSettings: (input) => tauriCommands.updateProjectSettings(input),
    addMediaAssets: async (input) => {
      const result = await tauriCommands.addMediaAssets(input);
      activeProjectId = result.project.id;
      notifySessionChanged();
      return result;
    },
    removeMediaAsset: (input) => tauriCommands.removeMediaAsset(input),
    addLayer: (input) => tauriCommands.addLayer(input),
    addTextLayer: (input) => tauriCommands.addTextLayer(input),
    addShapeLayer: (input) => tauriCommands.addShapeLayer(input),
    importPsd: (input) => tauriCommands.importPsd(input),
    updateLayer: (input) => tauriCommands.updateLayer(input),
    updateTextLayer: (input) => tauriCommands.updateTextLayer(input),
    updateShapeLayer: (input) => tauriCommands.updateShapeLayer(input),
    reorderLayers: (input) => tauriCommands.reorderLayers(input),
    applyMasterAdjustment: (input) => tauriCommands.applyMasterAdjustment(input),
    applyCrop: (input) => tauriCommands.applyCrop(input),
    undoProject: (projectId) => tauriCommands.undoProject(projectId),
    redoProject: (projectId) => tauriCommands.redoProject(projectId),
    exportImage: (input) => tauriCommands.exportImage(input),
    compareImageExportCandidates: (input) => tauriCommands.compareImageExportCandidates(input),
    bundleProjects: (input) => tauriCommands.bundleProjects(input),
    extractBundleProject: (input) => tauriCommands.extractBundleProject(input),
    exportPsd: (input) => tauriCommands.exportPsd(input),
    getTimeline: (projectId) => tauriCommands.getTimeline(projectId),
    addTimelineTrack: (input) => tauriCommands.addTimelineTrack(input),
    setTrackState: (input) => tauriCommands.setTrackState(input),
    setTrackAudioMix: (input) => tauriCommands.setTrackAudioMix(input),
    setClipAudioMix: (input) => tauriCommands.setClipAudioMix(input),
    setClipMuted: async (input) => {
      const current = await tauriCommands.getTimeline(input.projectId);
      const ownerTrack =
        current.tracks.find(
          (track) =>
            track.id === input.trackId && track.clips.some((clip) => clip.id === input.clipId),
        ) ?? current.tracks.find((track) => track.clips.some((clip) => clip.id === input.clipId));
      const existingClip = ownerTrack?.clips.find((clip) => clip.id === input.clipId);
      if (!ownerTrack || !existingClip) {
        throw new Error(`Clip not found: ${input.clipId}`);
      }
      if (existingClip.muted === input.muted) {
        return current;
      }

      const preservedSplitEdit = current.audioSplitEdits?.find(
        (edit) => edit.clipId === existingClip.id,
      );
      const preservedSpeedRamp = current.speedRamps?.find(
        (ramp) => ramp.clipId === existingClip.id,
      );
      const preservedStyledTransition = current.styledTransitions?.find(
        (tr) => tr.clipId === existingClip.id,
      );

      await tauriCommands.removeTimelineClip({
        projectId: input.projectId,
        trackId: ownerTrack.id,
        clipId: existingClip.id,
      });

      let nextTimeline: TimelineSnapshotDto_Serialize;
      try {
        nextTimeline = await tauriCommands.addTimelineClip({
          projectId: input.projectId,
          trackId: ownerTrack.id,
          clip: {
            ...existingClip,
            muted: input.muted,
          },
          placementMode: "exact",
        });
      } catch (err) {
        await tauriCommands
          .addTimelineClip({
            projectId: input.projectId,
            trackId: ownerTrack.id,
            clip: existingClip,
            placementMode: "exact",
          })
          .catch(() => {});
        throw err;
      }

      if (preservedSplitEdit) {
        nextTimeline = await tauriCommands.setAudioSplitEdit({
          projectId: input.projectId,
          edit: preservedSplitEdit,
        });
      }
      if (preservedSpeedRamp) {
        nextTimeline = await tauriCommands.setClipSpeedRamp({
          projectId: input.projectId,
          ramp: preservedSpeedRamp,
        });
      }
      if (preservedStyledTransition) {
        nextTimeline = await tauriCommands.setStyledTransition({
          projectId: input.projectId,
          transition: preservedStyledTransition,
        });
      }
      if (existingClip.advancedColor) {
        nextTimeline = await tauriCommands.setClipAdvancedColor({
          projectId: input.projectId,
          clipId: existingClip.id,
          advancedColor: existingClip.advancedColor,
        });
      }
      if (existingClip.keyer) {
        nextTimeline = await tauriCommands.setClipKeyer({
          projectId: input.projectId,
          clipId: existingClip.id,
          keyer: existingClip.keyer,
        });
      }
      if (existingClip.motionTracking) {
        nextTimeline = await tauriCommands.setClipMotionTracking({
          projectId: input.projectId,
          clipId: existingClip.id,
          motionTracking: existingClip.motionTracking,
        });
      }
      return nextTimeline;
    },
    addTimelineClip: (input) => tauriCommands.addTimelineClip(input),
    appendMediaClips: (input) => tauriCommands.appendMediaClips(input),
    moveTimelineClip: (input) => tauriCommands.moveTimelineClip(input),
    trimTimelineClip: (input) => tauriCommands.trimTimelineClip(input),
    splitTimelineClip: (input) => tauriCommands.splitTimelineClip(input),
    removeTimelineClip: (input) => tauriCommands.removeTimelineClip(input),
    createCompoundClip: (input) => tauriCommands.createCompoundClip(input),
    updateCompoundNestedClip: (input) => tauriCommands.updateCompoundNestedClip(input),
    decomposeCompoundClip: (input) => tauriCommands.decomposeCompoundClip(input),
    placeCompoundClipReference: (input) => tauriCommands.placeCompoundClipReference(input),
    duplicateCompoundClipIndependent: (input) =>
      tauriCommands.duplicateCompoundClipIndependent(input),
    unlinkCompoundClipInstance: (input) => tauriCommands.unlinkCompoundClipInstance(input),
    upsertCompoundNestedSubtitleCue: (input) =>
      tauriCommands.upsertCompoundNestedSubtitleCue(input),
    setCompoundInstanceMetadata: (input) => tauriCommands.setCompoundInstanceMetadata(input),
    setClipSceneSettings: (input) => tauriCommands.setClipSceneSettings(input),
    updateClipTransform: (input) => tauriCommands.updateClipTransform(input),
    updateClipAdjustment: (input) => tauriCommands.updateClipAdjustment(input),
    setClipTransition: (input) => tauriCommands.setClipTransition(input),
    setClipBlendMode: (input) => tauriCommands.setClipBlendMode(input),
    setClipAnchor: (input) => tauriCommands.setClipAnchor(input),
    setClipParent: (input) => tauriCommands.setClipParent(input),
    setClipAdvancedColor: (input) => tauriCommands.setClipAdvancedColor(input),
    setClipKeyer: (input) => tauriCommands.setClipKeyer(input),
    setClipMotionTracking: (input) => tauriCommands.setClipMotionTracking(input),
    analyzeClipStabilization: (input) => tauriCommands.analyzeClipStabilization(input),
    analyzeClipMotionTrack: (input) => tauriCommands.analyzeClipMotionTrack(input),
    upsertCustomLut: (input) => tauriCommands.upsertCustomLut(input),
    deleteCustomLut: (input) => tauriCommands.deleteCustomLut(input),
    setSubtitleKaraoke: (input) => tauriCommands.setSubtitleKaraoke(input),
    setDefaultKaraokeSubtitle: (input) => tauriCommands.setDefaultKaraokeSubtitle(input),
    setTrackVoiceCleanup: (input) => tauriCommands.setTrackVoiceCleanup(input),
    upsertClipKeyframe: (input) => tauriCommands.upsertClipKeyframe(input),
    updateClipKeyframe: (input) => tauriCommands.updateClipKeyframe(input),
    removeClipKeyframe: (input) => tauriCommands.removeClipKeyframe(input),
    addClipEffect: (input) => tauriCommands.addClipEffect(input),
    removeClipEffect: (input) => tauriCommands.removeClipEffect(input),
    upsertDuckingRule: (input) => tauriCommands.upsertDuckingRule(input),
    setAudioMixPreset: (input) => tauriCommands.setAudioMixPreset(input),
    upsertSubtitleCue: (input) => tauriCommands.upsertSubtitleCue(input),
    removeSubtitleCue: (input) => tauriCommands.removeSubtitleCue(input),
    importSubtitlesSrt: (input) => tauriCommands.importSubtitlesSrt(input),
    exportSubtitlesSrt: (input) => tauriCommands.exportSubtitlesSrt(input),
    exportTimelineInterchange: (input) => tauriCommands.exportTimelineInterchange(input),
    importTimelineInterchange: async (input) => {
      const result = await tauriCommands.importTimelineInterchange(input);
      activeProjectId = input.projectId;
      notifyProjectUpdated({
        projectId: input.projectId,
        revision: result.timeline.revision,
        source: "gui-interchange",
        summary: `${input.format.toUpperCase()} 取込（${result.summary.clipCount} クリップ・${result.summary.markerCount} マーカー）`,
        occurredAt: new Date().toISOString(),
      });
      return result;
    },
    renderTimelineFrame: (input) => tauriCommands.renderTimelineFrame(input),
    inspectPreviewCache: (input) => tauriCommands.inspectPreviewCache(input),
    preparePreviewCache: (input) => tauriCommands.preparePreviewCache(input),
    cancelPreviewCache: (input) => tauriCommands.cancelPreviewCache(input),
    exportVideo: (input) => tauriCommands.exportVideo(input),
    exportTimelineVideoVariants: (input) => tauriCommands.exportTimelineVideoVariants(input),

    async subscribeExportProgress(handler) {
      const unlisten = await listen<ExportProgressEventDto_Serialize>(
        "shitateya://export-progress",
        (event) => {
          handler(event.payload);
        },
      );
      return () => {
        unlisten();
      };
    },

    async subscribeProjectUpdated(handler) {
      projectUpdatedListeners.add(handler);
      const unlisten = await listen<AgentSyncEventDto>("shitateya://project-updated", (event) => {
        handler(event.payload);
      });
      return () => {
        projectUpdatedListeners.delete(handler);
        unlisten();
      };
    },

    async pickFilePath(options) {
      const kind: DialogKindDto | undefined = options.dialogKind;
      let rememberedDir: string | null = null;
      if (kind) {
        rememberedDir = await tauriCommands.getDialogDir({ kind }).catch(() => null);
      }

      if (options.save) {
        let defaultPath = options.defaultName;
        if (defaultPath && !hasDirectoryComponent(defaultPath) && rememberedDir) {
          defaultPath = joinPathWithFilename(rememberedDir, defaultPath);
        } else if (!defaultPath && rememberedDir) {
          defaultPath = rememberedDir;
        }
        const picked = await saveDialog({
          title: options.title,
          defaultPath,
          filters: options.filters,
        });
        if (typeof picked === "string") {
          if (kind) {
            const parent = extractParentDirectory(picked);
            if (parent) {
              await tauriCommands.setDialogDir({ kind, dir: parent }).catch(() => {});
            }
          }
          return picked;
        }
        return null;
      }

      let defaultPath: string | undefined;
      if (options.defaultName && hasDirectoryComponent(options.defaultName)) {
        defaultPath = options.defaultName;
      } else if (rememberedDir) {
        defaultPath = rememberedDir;
      }
      const picked = await openDialog({
        title: options.title,
        multiple: false,
        defaultPath,
        filters: options.filters,
      });
      if (typeof picked === "string") {
        if (kind) {
          const parent = extractParentDirectory(picked);
          if (parent) {
            await tauriCommands.setDialogDir({ kind, dir: parent }).catch(() => {});
          }
        }
        return picked;
      }
      return null;
    },

    async pickMultipleFilePaths(options) {
      const kind: DialogKindDto | undefined = options.dialogKind;
      const rememberedDir = kind
        ? await tauriCommands.getDialogDir({ kind }).catch(() => null)
        : null;
      const picked = await openDialog({
        title: options.title,
        multiple: true,
        defaultPath: rememberedDir ?? undefined,
        filters: options.filters,
      });
      const files = Array.isArray(picked)
        ? picked.filter((entry): entry is string => typeof entry === "string")
        : typeof picked === "string"
          ? [picked]
          : [];
      if (kind && files.length > 0) {
        const parent = extractParentDirectory(files[0]);
        if (parent) {
          await tauriCommands.setDialogDir({ kind, dir: parent }).catch(() => {});
        }
      }
      return files;
    },

    async pickDirectoryPath(options) {
      const picked = await openDialog({
        title: options.title,
        directory: true,
        multiple: false,
        defaultPath: options.defaultPath,
      });
      return typeof picked === "string" ? picked : null;
    },
  };

  const bridge: ActiveStudioSessionBridge = {
    mode: "tauri",
    getProjectId: () => activeProjectId,
    async getProject() {
      if (!activeProjectId) return null;
      return tauriCommands.getProject(activeProjectId);
    },
    async getTimeline() {
      if (!activeProjectId) return null;
      return tauriCommands.getTimeline(activeProjectId);
    },
    async addMediaAssets(paths: string[]) {
      if (!activeProjectId) return [];
      const res = await client.addMediaAssets({ projectId: activeProjectId, paths });
      return res.addedAssets;
    },
    exportTimelineInterchange: (input) => tauriCommands.exportTimelineInterchange(input),
    importTimelineInterchange: (input) =>
      client.importTimelineInterchange
        ? client.importTimelineInterchange(input)
        : tauriCommands.importTimelineInterchange(input),
    async undoProjectById(projectId: string) {
      const snap = await tauriCommands.undoProject(projectId);
      notifyProjectUpdated({
        projectId,
        revision: snap.revision,
        source: "gui-interchange",
        summary: "直前のタイムライン変更を取り消しました",
        occurredAt: new Date().toISOString(),
      });
      return true;
    },
    subscribeSessionChange(listener) {
      sessionListeners.add(listener);
      return () => {
        sessionListeners.delete(listener);
      };
    },
  };
  bridgeRef = bridge;
  clientSessionBridgeMap.set(client, bridge);
  return client;
}

export function createDefaultStudioClient(): ExtendedStudioClient {
  const client = isTauriRuntime()
    ? createTauriStudioClient(commands, { autoRegisterSession: true })
    : createBrowserStudioClient({ autoRegisterSession: true });
  setActiveStudioSessionBridge(getStudioSessionBridgeForClient(client));
  return client;
}
