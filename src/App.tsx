import {
  Download,
  Film,
  FolderOpen,
  History,
  Image as ImageIcon,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { isTauriRuntime } from "./app/studioClient";
import {
  inferAspectPresetFromCanvas,
  type ProjectAspectPresetId,
  type StudioClient,
} from "./app/studioTypes";
import {
  audioMixPresetLabel,
  formatRationalFpsLabel,
  formatTimecode,
  resolveRationalFps,
} from "./app/timecode";
import { useStudioShortcuts } from "./app/useStudioShortcuts";
import { type StudioStateController, useStudioState } from "./app/useStudioState";
import {
  useDesktopWindowChrome,
  type WindowChromeController,
  WindowResizeHandles,
} from "./app/WindowChrome";
import {
  type AudioAutomationPoint,
  type AutoDuckingCurveOptions,
  extractSpeechRangesFromTimeline,
  resolveAutomationDurationMs,
} from "./features/audio/audioAutomationEngine";
import {
  createDefaultFairlightChain,
  FAIRLIGHT_PRESETS,
  type FairlightAudioChain,
} from "./features/audio/audioDspTypes";
import { FairlightRackPanel } from "./features/audio/FairlightRackPanel";
import {
  type BoundBackendAudioClip,
  clipDspToFairlightRackState,
  createDefaultFairlightCrossfade,
  type FairlightCrossfadeState,
  fairlightStateToClipAudioMixPatch,
  listAudioBearingTimelineClips,
  resolveBoundBackendAudioClip,
  serializeClipAudioDspSnapshot,
  serializeSetClipAudioMixPayload,
} from "./features/audio/fairlightBackendBridge";
import type { FairlightMixerState } from "./features/audio/fairlightMixerModel";
import {
  computeFairlightMixerTimelineDiff,
  fairlightStudioActions,
  syncFairlightMixerWithTimeline,
  useFairlightStudioSession,
} from "./features/audio/fairlightStudioStore";
import {
  FAIRLIGHT_MASTERING_PRESETS,
  type FairlightMasteringPresetId,
  type LoudnessAnalysisResult,
  type LoudnessStandardId,
} from "./features/audio/loudnessMasteringEngine";
import {
  getShotCastingState,
  isEntryVisibleInContext,
  shotCastingActions,
  useWorldBibleState,
  type WorldBibleContext,
  WorldBibleWorkspace,
  worldBibleActions,
} from "./features/bible";
import { type HistoryApplyReason, HistoryPanel } from "./features/history/HistoryPanel";
import {
  computeUndoStackSummary,
  createHistoryStore,
  type HistoryEntry,
  type HistoryStore,
  type HistoryWorkspaceKind,
} from "./features/history/historyStore";
import {
  type ProjectSnapshotPayload,
  type ProjectSnapshotRecord,
  safeDeepClone,
} from "./features/history/snapshotCompareEngine";
import type { CompareSlotId } from "./features/history/snapshotCompareStore";
import { PhotoInspector } from "./features/inspector/PhotoInspector";
import { RgbHistogram } from "./features/inspector/RgbHistogram";
import { LayersPanel } from "./features/layers/LayersPanel";
import { assetLibraryActions } from "./features/library/assetLibraryStore";
import { SharedAssetLibraryModal } from "./features/library/SharedAssetLibraryModal";
import { dispatchClosePhotoPopovers } from "./features/photo/AlignDistributePopover";
import type { LayerStylePresetId } from "./features/photo/layerStylesEngine";
import { PhotoOptionBar } from "./features/photo/PhotoOptionBar";
import { PhotoToolBar } from "./features/photo/PhotoToolBar";
import { PhotoViewport } from "./features/photo/PhotoViewport";
import {
  formatPhotoDiagnosticSummary,
  formatUserFacingOperationError,
} from "./features/photo/photoErrorDiagnostics";
import { createTauriPhotoRetouchBridge } from "./features/photo/photoLayerCommands";
import {
  getPhotoProState,
  type PhotoProState,
  photoProActions,
  usePhotoProSelector,
} from "./features/photo/photoProStore";
import { formatPhotoStatusBarToolLabel } from "./features/photo/photoToolLabels";
import type { SmartFilterKind } from "./features/photo/smartFilterMath";
import type { MacroActionStep } from "./features/presets/actionsMacroEngine";
import { PresetsStudioPanel } from "./features/presets/PresetsStudioPanel";
import { findBuiltinPreset } from "./features/presets/presetCatalog";
import { presetStoreActions } from "./features/presets/presetStore";
import { createTauriPresetIpcBridge } from "./features/presets/tauriPresetBridge";
import {
  AUTOSAVE_DEBOUNCE_MS,
  AUTOSAVE_INTERVAL_MS,
  formatDraftClockLabel,
  getRecoveryState,
  handleStudioBeforeUnload,
  recoveryStoreActions,
  useRecoveryState,
} from "./features/recovery/recoveryStore";
import { StudioOverlays } from "./features/recovery/StudioOverlays";
import type { Scene3DAssetLibraryHandoff } from "./features/scene3d/lookDevEngine";
import { Scene3DStudioPanel } from "./features/scene3d/Scene3DStudioPanel";
import type { Material3D, Transform3D } from "./features/scene3d/scene3dMath";
import {
  getScene3DState,
  type Scene3DState,
  scene3dActions,
  subscribeScene3D,
} from "./features/scene3d/scene3dStore";
import {
  computeStoryboardTimelineLayout,
  formatDurationSecondsAndFrames,
  type StoryboardCut,
  StoryboardWorkspace,
  storyboardActions,
  useStoryboardState,
} from "./features/storyboard";
import {
  adjustmentClipDtoToSpec,
  adjustmentClipSpecToDto,
} from "./features/timeline/adjustmentClipPreview";
import {
  clipDepthPlaneConfigToDto,
  clipDepthPlaneDtoMapToRecord,
  depthCameraConfigToDto,
  depthCameraDtoToConfig,
  depthCameraStoreActions,
} from "./features/timeline/depthCameraStore";
import { imageSequenceStoreActions } from "./features/timeline/imageSequenceStore";
import { MediaPool } from "./features/timeline/MediaPool";
import { MultiTrackTimeline } from "./features/timeline/MultiTrackTimeline";
import { ProgramMonitor } from "./features/timeline/ProgramMonitor";
import { particleLayerSpecToDto, particleStoreActions } from "./features/timeline/particleStore";
import {
  clearMixerTrackOverride,
  getAudioMixerState,
  setMixerMasterVolumeDb,
  setMixerTrackPan,
  setMixerTrackVolumeDb,
  toggleMixerMasterMute,
  useAudioMixerState,
} from "./features/timeline/playbackEngine";
import {
  getProEditsState,
  type ProEditsIpcBridge,
  proEditsStoreActions,
} from "./features/timeline/proEditsStore";
import { TimelineInspector } from "./features/timeline/TimelineInspector";
import { TrackMatteStudioModal } from "./features/timeline/TrackMatteStudioModal";
import { useTimelineEditingSession } from "./features/timeline/timelineEditingMath";
import {
  clipTrackMatteSpecToDto,
  trackMatteStoreActions,
} from "./features/timeline/trackMatteStore";
import { trimPathSpecToDto, trimPathStoreActions } from "./features/timeline/trimPathStore";
import { ExportModal } from "./features/topbar/ExportModal";
import { OpenProjectModal } from "./features/topbar/OpenProjectModal";
import {
  buildInitialProjectSettings,
  type ProjectSettingsDraft,
  ProjectSettingsModal,
} from "./features/topbar/ProjectSettingsModal";
import { SaveProjectModal } from "./features/topbar/SaveProjectModal";
import { type ProStudioMode, TopBar } from "./features/topbar/TopBar";
import {
  type AddTimelineMarkerInput_Deserialize,
  type ColorAdjustmentDto,
  type CropRectDto,
  commands,
  type DetectAudioBeatsInput_Deserialize,
  type DetectAudioBeatsResultDto_Serialize,
  type ProjectSnapshotDto_Serialize,
  type RemoveAdjustmentClipInput,
  type RemoveAudioSplitEditInput,
  type RemoveClipSpeedRampInput,
  type RemoveStyledTransitionInput,
  type RemoveTimelineMarkerInput,
  type SetAudioSplitEditInput_Deserialize,
  type SetClipSpeedRampInput,
  type SetStyledTransitionInput_Deserialize,
  type TimelineSnapshotDto_Serialize,
  type UpsertAdjustmentClipInput_Deserialize,
} from "./generated/bindings";

export interface Scene3DHistorySlice {
  camera: Scene3DState["camera"];
  lighting: Scene3DState["lighting"];
  backgroundMode: Scene3DState["backgroundMode"];
  selectedObjectId: string | null;
  objectTransforms: Record<string, Transform3D>;
  objectMaterials: Record<string, Material3D>;
  objectVisibilities: Record<string, boolean>;
}

export interface StudioHistorySnapshot {
  studioMode: ProStudioMode;
  projectRevision: number;
  masterAdjustment?: ColorAdjustmentDto;
  crop?: CropRectDto | null;
  timeline?: TimelineSnapshotDto_Serialize | null;
  audioChains?: Record<string, FairlightAudioChain>;
  activeAudioTargetId?: string;
  scene3d?: Scene3DHistorySlice;
  projectSettings?: ProjectSettingsDraft;
}

export interface AudioTargetOption {
  id: string;
  label: string;
  durationMs: number;
  trackId?: string;
  clipId?: string;
}

export type Captured3DCompositeDestination = "photo" | "timeline";

export interface Captured3DCompositeAsset {
  id: string;
  name: string;
  dataUrl: string;
  width: number;
  height: number;
  capturedAtIso: string;
  destination: Captured3DCompositeDestination;
}

export interface ProEditsCommandsBackend {
  upsertAdjustmentClip: (
    input: UpsertAdjustmentClipInput_Deserialize,
  ) => Promise<TimelineSnapshotDto_Serialize>;
  removeAdjustmentClip: (
    input: RemoveAdjustmentClipInput,
  ) => Promise<TimelineSnapshotDto_Serialize>;
  setAudioSplitEdit: (
    input: SetAudioSplitEditInput_Deserialize,
  ) => Promise<TimelineSnapshotDto_Serialize>;
  removeAudioSplitEdit: (
    input: RemoveAudioSplitEditInput,
  ) => Promise<TimelineSnapshotDto_Serialize>;
  setClipSpeedRamp: (input: SetClipSpeedRampInput) => Promise<TimelineSnapshotDto_Serialize>;
  removeClipSpeedRamp: (input: RemoveClipSpeedRampInput) => Promise<TimelineSnapshotDto_Serialize>;
  setStyledTransition: (
    input: SetStyledTransitionInput_Deserialize,
  ) => Promise<TimelineSnapshotDto_Serialize>;
  removeStyledTransition: (
    input: RemoveStyledTransitionInput,
  ) => Promise<TimelineSnapshotDto_Serialize>;
  addTimelineMarker: (
    input: AddTimelineMarkerInput_Deserialize,
  ) => Promise<TimelineSnapshotDto_Serialize>;
  removeTimelineMarker: (
    input: RemoveTimelineMarkerInput,
  ) => Promise<TimelineSnapshotDto_Serialize>;
  detectAudioBeatsToMarkers: (
    input: DetectAudioBeatsInput_Deserialize,
  ) => Promise<DetectAudioBeatsResultDto_Serialize>;
}

/**
 * Connects `proEditsStoreActions` (adjustment clips, J/L split edits, speed ramps,
 * 11 styled transitions, markers, beat detection) to the Rust Tauri IPC commands.
 */
export function createTauriProEditsIpcBridge(
  getProjectId: () => string | null,
  backend: ProEditsCommandsBackend = commands,
  onTimelineUpdated?: (timeline: TimelineSnapshotDto_Serialize) => void,
): ProEditsIpcBridge {
  const reportBridgeError = (actionLabel: string, err: unknown) => {
    recoveryStoreActions.pushToast({
      severity: "warning",
      title: `${actionLabel}の同期に失敗しました`,
      message: err instanceof Error ? err.message : "バックエンドへの保存に失敗しました",
      autoDismissMs: 5000,
    });
  };

  return {
    async upsertAdjustmentClip(clip) {
      const projectId = getProjectId();
      if (!projectId) return;
      try {
        const updated = await backend.upsertAdjustmentClip({
          projectId,
          adjustment: {
            id: clip.id,
            name: clip.name,
            startMs: clip.startMs,
            durationMs: clip.durationMs,
            enabled: clip.enabled,
            colorAdjustment: {
              exposure: clip.colorAdjustment.exposure,
              contrast: clip.colorAdjustment.contrast,
              highlights: 0,
              shadows: 0,
              saturation: clip.colorAdjustment.saturation,
              temperature: clip.colorAdjustment.temperature,
              tint: 0,
            },
            zoom: clip.zoom,
            gaussianBlurSigma: clip.gaussianBlurSigma,
            lightLeakIntensity: clip.lightLeakIntensity,
            lightLeakColorHex: clip.lightLeakColorHex,
            rgbGlitchPx: clip.rgbGlitchPx,
            vignetteIntensity: clip.vignetteIntensity,
            flashIntensity: clip.flashIntensity,
            flashColorHex: clip.flashColorHex,
            transitionStyle: clip.transitionStyle,
            targetTrackIds:
              clip.targetTrackIds && clip.targetTrackIds.length > 0 ? clip.targetTrackIds : null,
            applyBelowTrackId: clip.applyBelowTrackId ?? null,
          },
        });
        onTimelineUpdated?.(updated);
      } catch (err) {
        reportBridgeError("調整クリップ", err);
      }
    },

    async removeAdjustmentClip(adjustmentId) {
      const projectId = getProjectId();
      if (!projectId) return;
      try {
        const updated = await backend.removeAdjustmentClip({ projectId, adjustmentId });
        onTimelineUpdated?.(updated);
      } catch (err) {
        reportBridgeError("調整クリップ削除", err);
      }
    },

    async setAudioSplitEdit(edit) {
      const projectId = getProjectId();
      if (!projectId) return;
      try {
        await backend.setAudioSplitEdit({
          projectId,
          edit: {
            clipId: edit.clipId,
            audioLeadInMs: edit.audioLeadInMs,
            audioTrailOutMs: edit.audioTrailOutMs,
            detached: edit.detached,
            detachedStartMs: edit.detachedStartMs,
            detachedDurationMs: edit.detachedDurationMs,
            audioSourcePath: null,
            audioGainDb: edit.audioGainDb,
            fadeInMs: null,
            fadeOutMs: null,
            muted: edit.muted,
          },
        });
      } catch (err) {
        reportBridgeError("J/L カット設定", err);
      }
    },

    async removeAudioSplitEdit(clipId) {
      const projectId = getProjectId();
      if (!projectId) return;
      try {
        await backend.removeAudioSplitEdit({ projectId, clipId });
      } catch (err) {
        reportBridgeError("J/L カット解除", err);
      }
    },

    async setClipSpeedRamp(ramp) {
      const projectId = getProjectId();
      if (!projectId) return;
      try {
        await backend.setClipSpeedRamp({
          projectId,
          ramp: {
            clipId: ramp.clipId,
            segments: ramp.segments.map((seg) => ({
              startMs: seg.startMs,
              endMs: seg.endMs,
              speed: seg.speed,
            })),
          },
        });
      } catch (err) {
        reportBridgeError("スピードランプ設定", err);
      }
    },

    async removeClipSpeedRamp(clipId) {
      const projectId = getProjectId();
      if (!projectId) return;
      try {
        await backend.removeClipSpeedRamp({ projectId, clipId });
      } catch (err) {
        reportBridgeError("スピードランプ解除", err);
      }
    },

    async setStyledTransition(spec, clipId) {
      const projectId = getProjectId();
      if (!projectId) return;
      try {
        if (!spec) {
          await backend.removeStyledTransition({ projectId, clipId });
          return;
        }
        await backend.setStyledTransition({
          projectId,
          transition: {
            clipId: spec.clipId || clipId,
            style: spec.style,
            durationMs: spec.durationMs,
            intensity: spec.intensity,
            colorHex: spec.colorHex,
            angleDeg: spec.angleDeg,
          },
        });
      } catch (err) {
        reportBridgeError("トランジション設定", err);
      }
    },

    async upsertMarker(marker) {
      const projectId = getProjectId();
      if (!projectId) return;
      try {
        await backend.addTimelineMarker({
          projectId,
          marker: {
            id: marker.id,
            timeMs: marker.timeMs,
            label: marker.label,
            colorHex: marker.colorHex,
            kind: marker.kind,
          },
        });
      } catch (err) {
        reportBridgeError("タイムラインマーカー", err);
      }
    },

    async removeMarker(markerId) {
      const projectId = getProjectId();
      if (!projectId) return;
      try {
        await backend.removeTimelineMarker({ projectId, markerId });
      } catch (err) {
        reportBridgeError("タイムラインマーカー削除", err);
      }
    },

    async detectAudioBeatsToMarkers(req) {
      const projectId = req.projectId ?? getProjectId();
      if (!projectId || !req.sourcePath) {
        return {
          estimatedBpm: req.targetBpm ?? 120,
          beatTimesMs: [],
          sourceName: req.sourceName,
        };
      }
      const res = await backend.detectAudioBeatsToMarkers({
        projectId,
        sourcePath: req.sourcePath,
        timelineOffsetMs: Math.max(0, Math.round(req.timelineOffsetMs ?? 0)),
        sourceInMs: null,
        maxDurationMs: Math.max(1000, Math.round(req.durationMs)),
        minBeatIntervalMs: null,
        sensitivity: req.sensitivity ?? null,
        markerColorHex: null,
        replaceExistingBeats: req.replaceExistingBeats ?? true,
      });
      return {
        estimatedBpm:
          typeof res.estimatedBpm === "number" && Number.isFinite(res.estimatedBpm)
            ? res.estimatedBpm
            : (req.targetBpm ?? 120),
        beatTimesMs: res.beatTimesMs,
        downbeatTimesMs: res.downbeatTimesMs ?? undefined,
        beatPositionsInBar: res.beatPositionsInBar ?? undefined,
        barNumbers: res.barNumbers ?? undefined,
        sourceName: req.sourceName,
      };
    },
  };
}

export async function materializeCaptured3DCompositeFrame(params: {
  dataUrl: string;
  width: number;
  height: number;
  sequenceNumber: number;
  destination?: Captured3DCompositeDestination;
  durationMs?: number;
  studio: Pick<
    StudioStateController,
    "addImageFromDataUrl" | "addImageFromFile" | "addMediaImageToTimelineFromDataUrl"
  > &
    Partial<Pick<StudioStateController, "addMediaItemToTimeline">>;
}): Promise<Captured3DCompositeAsset | null> {
  const trimmed = params.dataUrl.trim();
  if (!trimmed.startsWith("data:image/")) {
    return null;
  }
  const destination: Captured3DCompositeDestination = params.destination ?? "photo";
  const safeWidth = Math.max(1, Math.round(params.width));
  const safeHeight = Math.max(1, Math.round(params.height));
  const name = `3D合成_${safeWidth}x${safeHeight}_${params.sequenceNumber}`;
  const asset: Captured3DCompositeAsset = {
    id: `scene3d_frame_${params.sequenceNumber}_${Date.now().toString(36)}`,
    name,
    dataUrl: trimmed,
    width: safeWidth,
    height: safeHeight,
    capturedAtIso: new Date().toISOString(),
    destination,
  };

  if (destination === "timeline") {
    const durationMs = Math.max(500, Math.round(params.durationMs ?? 5000));
    if (params.studio.addMediaImageToTimelineFromDataUrl) {
      await params.studio.addMediaImageToTimelineFromDataUrl(name, trimmed, { durationMs });
    } else if (params.studio.addMediaItemToTimeline) {
      await params.studio.addMediaItemToTimeline({
        id: asset.id,
        name,
        kind: "photo",
        assetKind: "image",
        sourcePath: `local://${name}.png`,
        durationMs,
        width: safeWidth,
        height: safeHeight,
        suggestedTrackKind: "video",
        accentHex: "#8a63c6",
        previewDataUrl: trimmed,
      });
    }
    return asset;
  }

  if (params.studio.addImageFromDataUrl) {
    await params.studio.addImageFromDataUrl(name, trimmed);
  } else if (typeof File !== "undefined") {
    const commaIdx = trimmed.indexOf(",");
    const base64 = commaIdx >= 0 ? trimmed.slice(commaIdx + 1) : "";
    const binary = typeof atob === "function" ? atob(base64) : "";
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    const file = new File([bytes], `${name}.png`, { type: "image/png" });
    await params.studio.addImageFromFile(file);
  }

  return asset;
}

export interface AppProps {
  client?: StudioClient;
  windowChrome?: WindowChromeController;
  initialStudioMode?: ProStudioMode;
  initialHistoryOpen?: boolean;
  initialProjectSettingsOpen?: boolean;
  initialAssetLibraryOpen?: boolean;
  historyStore?: HistoryStore<StudioHistorySnapshot>;
}

function readInitialStudioModeFromQuery(fallback: ProStudioMode): ProStudioMode {
  if (typeof window === "undefined") return fallback;
  const params = new URLSearchParams(window.location.search);
  const raw = (params.get("studio") ?? params.get("workspace") ?? "").toLowerCase();
  if (raw === "audio" || raw === "fairlight") return "audio";
  if (raw === "3d" || raw === "scene3d" || raw === "fusion") return "scene3d";
  if (raw === "storyboard" || raw === "animatic") return "storyboard";
  if (raw === "bible" || raw === "world_bible" || raw === "world-bible") return "bible";
  if (raw === "timeline" || raw === "video") return "timeline";
  if (raw === "photo") return "photo";
  return fallback;
}

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

function isMacShortcutPlatform(): boolean {
  if (typeof navigator === "undefined") return true;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
}

export function resolveAudioStudioTargets(
  timeline: TimelineSnapshotDto_Serialize | null,
  selectedTrackId: string | null,
  selectedClipId: string | null,
  mediaAssets: readonly import("./generated/bindings").MediaAssetDto_Serialize[] = [],
): AudioTargetOption[] {
  const targets: AudioTargetOption[] = [];
  const addedClipIds = new Set<string>();
  const totalDurationMs = resolveAutomationDurationMs(timeline?.totalDurationMs);

  if (timeline && selectedTrackId && selectedClipId) {
    const selTrack = timeline.tracks.find((track) => track.id === selectedTrackId);
    const selClip = selTrack?.clips.find((clip) => clip.id === selectedClipId);
    if (selTrack && selClip) {
      addedClipIds.add(selClip.id);
      targets.push({
        id: `clip:${selClip.id}`,
        label: `クリップ: ${selClip.name} (${selTrack.name})`,
        durationMs:
          selClip.durationMs > 0
            ? Math.max(1_000, Math.round(selClip.durationMs))
            : totalDurationMs,
        trackId: selTrack.id,
        clipId: selClip.id,
      });
    }
  }

  if (timeline) {
    for (const entry of listAudioBearingTimelineClips(timeline, mediaAssets)) {
      if (addedClipIds.has(entry.clip.id)) continue;
      addedClipIds.add(entry.clip.id);
      targets.push({
        id: `clip:${entry.clip.id}`,
        label: `クリップ: ${entry.displayName} (${entry.track.name})`,
        durationMs:
          entry.clip.durationMs > 0
            ? Math.max(1_000, Math.round(entry.clip.durationMs))
            : totalDurationMs,
        trackId: entry.track.id,
        clipId: entry.clip.id,
      });
    }

    for (const track of timeline.tracks) {
      if (
        track.kind === "audio_bgm" ||
        track.kind === "audio_ambient" ||
        track.kind === "audio_sfx"
      ) {
        const trackEndMs = track.clips.reduce(
          (max, clip) => Math.max(max, clip.startMs + clip.durationMs),
          0,
        );
        targets.push({
          id: `track:${track.id}`,
          label: `トラック: ${track.name}`,
          durationMs: resolveAutomationDurationMs(trackEndMs > 0 ? trackEndMs : totalDurationMs),
          trackId: track.id,
        });
      }
    }
  }

  targets.push({
    id: "master",
    label: "マスターバス (Master Bus)",
    durationMs: totalDurationMs,
  });

  return targets;
}

export function resolveScene3DBackgroundPreviewUrl(studio: StudioStateController): string | null {
  const layers = studio.project?.layers ?? [];
  const selectedLayer = layers.find((layer) => layer.id === studio.selectedLayerId);
  const candidateLayers = [
    ...(selectedLayer ? [selectedLayer] : []),
    ...[...layers].reverse().filter((layer) => layer.visible && layer.id !== selectedLayer?.id),
  ];

  for (const layer of candidateLayers) {
    const sourcePath = layer.sourcePath;
    if (!sourcePath) continue;
    const loadedSrc = studio.loadedImages.get(sourcePath)?.src;
    if (loadedSrc) return loadedSrc;
    const thumb = studio.mediaThumbUrls.get(sourcePath);
    if (thumb) return thumb;
  }

  for (const item of studio.mediaPool) {
    if (item.previewDataUrl) return item.previewDataUrl;
    const thumb = studio.mediaThumbUrls.get(item.sourcePath);
    if (thumb) return thumb;
  }

  return null;
}

export function buildExportStudioController(
  studio: StudioStateController,
  projectSettings: ProjectSettingsDraft,
  hasCustomSettings: boolean,
): StudioStateController {
  if (!hasCustomSettings) {
    return studio;
  }

  const nextMonitorAspectId = (
    projectSettings.width >= 3840 && projectSettings.height >= 2160
      ? "uhd_4k"
      : inferAspectPresetFromCanvas(projectSettings.width, projectSettings.height)
  ) as ProjectAspectPresetId;

  return {
    ...studio,
    monitorAspectId: nextMonitorAspectId,
    project: studio.project
      ? {
          ...studio.project,
          canvas: {
            ...studio.project.canvas,
            width: projectSettings.width,
            height: projectSettings.height,
            fps: projectSettings.fps,
          },
        }
      : null,
    timeline: studio.timeline
      ? {
          ...studio.timeline,
          width: projectSettings.width,
          height: projectSettings.height,
          fps: projectSettings.fps,
        }
      : null,
  };
}

export function computeTimelineHistoryFingerprint(
  timeline: TimelineSnapshotDto_Serialize | null,
): string {
  if (!timeline) return "none";
  const trackDigest = timeline.tracks.map((track) => ({
    id: track.id,
    muted: track.muted,
    solo: track.solo,
    visible: track.visible,
    clips: track.clips.map((clip) => ({
      id: clip.id,
      startMs: clip.startMs,
      durationMs: clip.durationMs,
      sourceInMs: clip.sourceInMs,
      effects: clip.effects.length,
      keyframes: clip.keyframes.length,
    })),
    cues: track.subtitleCues.map((cue) => ({
      id: cue.id,
      startMs: cue.startMs,
      endMs: cue.endMs,
      text: cue.text,
    })),
  }));
  return JSON.stringify({
    width: timeline.width,
    height: timeline.height,
    fps: timeline.fps,
    totalDurationMs: timeline.totalDurationMs,
    activeMixPreset: timeline.activeMixPreset,
    tracks: trackDigest,
  });
}

export function captureScene3DHistorySlice(scene: Scene3DState): Scene3DHistorySlice {
  const objectTransforms: Record<string, Transform3D> = {};
  const objectMaterials: Record<string, Material3D> = {};
  const objectVisibilities: Record<string, boolean> = {};
  for (const obj of scene.objects) {
    objectTransforms[obj.id] = {
      position: { ...obj.transform.position },
      rotationDeg: { ...obj.transform.rotationDeg },
      scale: { ...obj.transform.scale },
    };
    objectMaterials[obj.id] = { ...obj.material };
    objectVisibilities[obj.id] = obj.visible;
  }
  return {
    camera: {
      ...scene.camera,
      target: { ...scene.camera.target },
    },
    lighting: {
      ambient: { ...scene.lighting.ambient },
      directional: {
        ...scene.lighting.directional,
        direction: { ...scene.lighting.directional.direction },
      },
      point: {
        ...scene.lighting.point,
        position: { ...scene.lighting.point.position },
      },
    },
    backgroundMode: scene.backgroundMode,
    selectedObjectId: scene.selectedObjectId,
    objectTransforms,
    objectMaterials,
    objectVisibilities,
  };
}

function computeScene3DHistoryFingerprint(scene: Scene3DState): string {
  return JSON.stringify({
    objectIds: scene.objects.map((o) => o.id),
    slice: captureScene3DHistorySlice(scene),
    objectKeyframes: scene.objects.map((o) => o.keyframes.length),
    cameraKeyframes: scene.cameraKeyframes.length,
    showWireframe: scene.showWireframe,
  });
}

export function restoreScene3DHistorySlice(slice: Scene3DHistorySlice): void {
  scene3dActions.updateCamera({
    target: slice.camera.target,
    distance: slice.camera.distance,
    yawDeg: slice.camera.yawDeg,
    pitchDeg: slice.camera.pitchDeg,
    fovDeg: slice.camera.fovDeg,
  });
  scene3dActions.updateAmbientLight(slice.lighting.ambient);
  scene3dActions.updateDirectionalLight({
    ...slice.lighting.directional,
    direction: slice.lighting.directional.direction,
  });
  scene3dActions.updatePointLight({
    ...slice.lighting.point,
    position: slice.lighting.point.position,
  });
  scene3dActions.setBackgroundMode(slice.backgroundMode);
  scene3dActions.selectObject(slice.selectedObjectId);

  const currentObjects = getScene3DState().objects;
  for (const obj of currentObjects) {
    const savedTransform = slice.objectTransforms[obj.id];
    if (savedTransform) {
      scene3dActions.updateObjectTransform(obj.id, savedTransform);
    }
    const savedMaterial = slice.objectMaterials[obj.id];
    if (savedMaterial) {
      scene3dActions.updateObjectMaterial(obj.id, savedMaterial);
    }
    const savedVisible = slice.objectVisibilities[obj.id];
    if (typeof savedVisible === "boolean" && savedVisible !== obj.visible) {
      scene3dActions.toggleObjectVisibility(obj.id);
    }
  }
}

export async function applyTimelineHistorySnapshot(
  studio: StudioStateController,
  currentTimeline: TimelineSnapshotDto_Serialize | null,
  targetTimeline: TimelineSnapshotDto_Serialize,
): Promise<void> {
  if (!currentTimeline) return;

  if (currentTimeline.activeMixPreset !== targetTimeline.activeMixPreset) {
    await studio.setAudioMixPreset(targetTimeline.activeMixPreset);
  }

  for (const targetTrack of targetTimeline.tracks) {
    const currentTrack = currentTimeline.tracks.find((track) => track.id === targetTrack.id);
    if (!currentTrack) continue;
    if (currentTrack.muted !== targetTrack.muted) {
      studio.toggleTrackMute(targetTrack.id);
    }
    if (currentTrack.solo !== targetTrack.solo) {
      studio.toggleTrackSolo(targetTrack.id);
    }
    if (currentTrack.visible !== targetTrack.visible) {
      await studio.toggleTrackVisible(targetTrack.id);
    }
  }

  const currentClipMap = new Map<
    string,
    { trackId: string; startMs: number; durationMs: number; sourceInMs: number }
  >();
  for (const track of currentTimeline.tracks) {
    for (const clip of track.clips) {
      currentClipMap.set(clip.id, {
        trackId: track.id,
        startMs: clip.startMs,
        durationMs: clip.durationMs,
        sourceInMs: clip.sourceInMs,
      });
    }
  }

  const targetClipIds = new Set<string>();
  for (const track of targetTimeline.tracks) {
    for (const clip of track.clips) {
      targetClipIds.add(clip.id);
      const existing = currentClipMap.get(clip.id);
      if (existing) {
        if (existing.trackId !== track.id || existing.startMs !== clip.startMs) {
          await studio.moveTimelineClip(existing.trackId, clip.id, track.id, clip.startMs);
        }
        if (existing.durationMs !== clip.durationMs || existing.sourceInMs !== clip.sourceInMs) {
          await studio.trimTimelineClip(track.id, clip.id, {
            startMs: clip.startMs,
            durationMs: clip.durationMs,
            sourceInMs: clip.sourceInMs,
          });
        }
      }
    }
  }

  for (const [clipId, existing] of currentClipMap.entries()) {
    if (!targetClipIds.has(clipId)) {
      await studio.removeTimelineClip(existing.trackId, clipId);
    }
  }

  const currentSubTrack = currentTimeline.tracks.find((track) => track.kind === "subtitle");
  const targetSubTrack = targetTimeline.tracks.find((track) => track.kind === "subtitle");
  if (currentSubTrack && targetSubTrack) {
    const targetCueMap = new Map(targetSubTrack.subtitleCues.map((cue) => [cue.id, cue]));
    const currentCueMap = new Map(currentSubTrack.subtitleCues.map((cue) => [cue.id, cue]));
    for (const cue of currentSubTrack.subtitleCues) {
      if (!targetCueMap.has(cue.id)) {
        await studio.removeSubtitleCue(cue.id);
      }
    }
    for (const cue of targetSubTrack.subtitleCues) {
      const existing = currentCueMap.get(cue.id);
      if (
        !existing ||
        existing.text !== cue.text ||
        existing.startMs !== cue.startMs ||
        existing.endMs !== cue.endMs
      ) {
        await studio.upsertSubtitleCue(cue);
      }
    }
  }
}

function toHistoryWorkspaceKind(mode: ProStudioMode): HistoryWorkspaceKind {
  if (mode === "storyboard") return "timeline";
  if (mode === "bible") return "photo";
  return mode;
}

const selectPhotoHistogramDiagnostic = (s: PhotoProState) => s.histogramDiagnostic;
const selectPhotoExtendedTool = (s: PhotoProState) => s.extendedTool;

export function App({
  client,
  windowChrome,
  initialStudioMode,
  initialHistoryOpen = false,
  initialProjectSettingsOpen = false,
  initialAssetLibraryOpen = false,
  historyStore: externalHistoryStore,
}: AppProps) {
  const [activeStudioMode, setActiveStudioMode] = useState<ProStudioMode>(
    () => initialStudioMode ?? readInitialStudioModeFromQuery("photo"),
  );
  const [projectSettingsOpen, setProjectSettingsOpen] = useState<boolean>(
    initialProjectSettingsOpen,
  );
  const [assetLibraryOpen, setAssetLibraryOpen] = useState<boolean>(initialAssetLibraryOpen);
  const studio = useStudioState(client, {
    activeStudioMode,
    modalOpen: projectSettingsOpen || assetLibraryOpen,
  });
  const anyStudioModalOpen = Boolean(
    projectSettingsOpen ||
      assetLibraryOpen ||
      studio.openProjectModalOpen ||
      studio.saveProjectModalOpen,
  );
  const detectedWindowChrome = useDesktopWindowChrome(isTauriRuntime());
  const activeWindowChrome = windowChrome ?? detectedWindowChrome;
  const recovery = useRecoveryState();
  const photoHistogramDiagnostic = usePhotoProSelector(selectPhotoHistogramDiagnostic);
  const photoExtendedTool = usePhotoProSelector(selectPhotoExtendedTool);
  const timelineEditing = useTimelineEditingSession();
  const playbackMixerState = useAudioMixerState();
  const storyboardState = useStoryboardState();
  const worldBibleState = useWorldBibleState();
  const activeProjectId = studio.project?.id ?? null;
  const activeWorldBibleContext: WorldBibleContext = useMemo(
    () => ({
      projectId: studio.project?.id ?? null,
      projectTitle: studio.project?.name ?? null,
      seriesId: studio.project?.productionContext?.seriesId ?? null,
      seriesTitle: studio.project?.productionContext?.seriesTitle ?? null,
      sharedScopeId: studio.project?.productionContext?.sharedScopeId,
      episodeId: studio.project?.productionContext?.episodeId ?? null,
      episodeTitle: studio.project?.productionContext?.episodeTitle ?? null,
      episodeNumber: studio.project?.productionContext?.episodeNumber ?? null,
    }),
    [
      studio.project?.id,
      studio.project?.name,
      studio.project?.productionContext?.episodeId,
      studio.project?.productionContext?.episodeNumber,
      studio.project?.productionContext?.episodeTitle,
      studio.project?.productionContext?.seriesId,
      studio.project?.productionContext?.seriesTitle,
      studio.project?.productionContext?.sharedScopeId,
    ],
  );
  useEffect(() => {
    if (!activeWorldBibleContext.projectId) return;
    worldBibleActions.syncContext(activeWorldBibleContext);
    shotCastingActions.syncContext(activeWorldBibleContext);
  }, [activeWorldBibleContext]);
  const fairlightSession = useFairlightStudioSession(activeProjectId);

  const [compactPhotoTab, setCompactPhotoTab] = useState<"adjust" | "layers">("adjust");
  const [historyPanelOpen, setHistoryPanelOpen] = useState<boolean>(initialHistoryOpen);
  const [captured3DFrames, setCaptured3DFrames] = useState<Captured3DCompositeAsset[]>([]);
  const captured3DSeqRef = useRef(0);
  const latestProjectIdRef = useRef<string | null>(null);
  latestProjectIdRef.current = studio.project?.id ?? null;
  const [projectSettings, setProjectSettings] = useState<ProjectSettingsDraft>(() =>
    buildInitialProjectSettings(studio),
  );
  const [hasCustomProjectSettings, setHasCustomProjectSettings] = useState(false);
  const audioChainsByTarget = fairlightSession.audioChainsByTarget;
  const [selectedAudioTargetId, setSelectedAudioTargetId] = useState<string | null>(null);
  const [clipSyncInFlight, setClipSyncInFlight] = useState(false);
  const prevSelectedTimelineClipIdRef = useRef<string | null>(studio.selectedClipId);
  const lastSyncedClipDspKeyRef = useRef<Map<string, string>>(new Map());
  const activeBoundClipIdRef = useRef<string | null>(null);
  const pendingClipSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingClipSyncTaskRef = useRef<(() => void) | null>(null);

  const historyStore = useMemo(
    () => externalHistoryStore ?? createHistoryStore<StudioHistorySnapshot>(),
    [externalHistoryStore],
  );
  const historyState = useSyncExternalStore(
    historyStore.subscribe,
    historyStore.getState,
    historyStore.getState,
  );
  const historySummary = useMemo(() => computeUndoStackSummary(historyState), [historyState]);

  const prevStudioWorkspaceRef = useRef(studio.workspace);
  const prevProjectIdRef = useRef<string | null>(null);
  const prevProjectRevisionRef = useRef<number | null>(null);
  const prevProjectAdjustmentRef = useRef<string>("");
  const prevProjectCropRef = useRef<string>("");
  const prevTimelineFingerprintRef = useRef<string>("");
  const prevScene3DFingerprintRef = useRef<string>(
    computeScene3DHistoryFingerprint(getScene3DState()),
  );
  const suppressProjectHistoryRef = useRef(false);
  const suppressTimelineHistoryRef = useRef(false);
  const suppressScene3DHistoryRef = useRef(false);

  const wasDirtyRef = useRef(false);
  const lastSurfacedErrorRef = useRef<string | null>(null);
  const latestRecoverySnapshotRef = useRef({
    isDirty: studio.isDirty,
    project: studio.project,
    timeline: studio.timeline,
    workspace: studio.workspace,
    playheadMs: studio.playheadMs,
  });
  latestRecoverySnapshotRef.current = {
    isDirty: studio.isDirty,
    project: studio.project,
    timeline: studio.timeline,
    workspace: studio.workspace,
    playheadMs: studio.playheadMs,
  };

  // Sync external studio.workspace switches (e.g. Alt+1 / Alt+2 or project open)
  useEffect(() => {
    if (studio.workspace !== prevStudioWorkspaceRef.current) {
      prevStudioWorkspaceRef.current = studio.workspace;
      setActiveStudioMode(studio.workspace);
    }
  }, [studio.workspace]);

  // Sync project settings when a new or different project loads
  useEffect(() => {
    const nextProjectId = studio.project?.id ?? null;
    if (!nextProjectId || nextProjectId === prevProjectIdRef.current) return;
    prevProjectIdRef.current = nextProjectId;
    const defaults = buildInitialProjectSettings(studio);
    setProjectSettings(defaults);
    setHasCustomProjectSettings(false);
  }, [studio]);

  const audioTargets = useMemo(
    () =>
      resolveAudioStudioTargets(
        studio.timeline,
        studio.selectedTrackId,
        studio.selectedClipId,
        studio.mediaAssets,
      ),
    [studio.mediaAssets, studio.selectedClipId, studio.selectedTrackId, studio.timeline],
  );

  // Follow timeline clip selection automatically when the user picks a clip in Timeline
  useEffect(() => {
    if (studio.selectedClipId === prevSelectedTimelineClipIdRef.current) return;
    prevSelectedTimelineClipIdRef.current = studio.selectedClipId;
    if (studio.selectedClipId) {
      setSelectedAudioTargetId(`clip:${studio.selectedClipId}`);
    }
  }, [studio.selectedClipId]);

  const activeAudioTarget = useMemo(() => {
    if (selectedAudioTargetId) {
      const matched = audioTargets.find((target) => target.id === selectedAudioTargetId);
      if (matched) return matched;
    }
    const firstClipTarget = audioTargets.find((target) => Boolean(target.clipId));
    if (firstClipTarget) return firstClipTarget;
    return audioTargets.find((target) => target.id === "master") ?? audioTargets[0];
  }, [audioTargets, selectedAudioTargetId]);

  const boundBackendClip = useMemo(
    () =>
      resolveBoundBackendAudioClip(
        studio.timeline,
        activeAudioTarget.id,
        studio.selectedTrackId,
        studio.selectedClipId,
        studio.mediaAssets,
      ),
    [
      activeAudioTarget.id,
      studio.mediaAssets,
      studio.selectedClipId,
      studio.selectedTrackId,
      studio.timeline,
    ],
  );

  const boundBackendClipKey = useMemo(
    () => (boundBackendClip ? serializeClipAudioDspSnapshot(boundBackendClip.clip) : null),
    [boundBackendClip],
  );

  const activeAudioChain = useMemo(
    () => audioChainsByTarget[activeAudioTarget.id] ?? createDefaultFairlightChain(),
    [activeAudioTarget.id, audioChainsByTarget],
  );

  const activeVolumeAutomation = fairlightSession.volumeAutomationByTarget[activeAudioTarget.id];
  const activeClipCrossfade =
    fairlightSession.clipCrossfadeByTarget[activeAudioTarget.id] ??
    createDefaultFairlightCrossfade();

  const boundClipSyncStatus = useMemo(
    () =>
      boundBackendClip
        ? {
            mode: (clipSyncInFlight ? "syncing" : "synced") as "syncing" | "synced",
            clipId: boundBackendClip.clip.id,
            clipName: boundBackendClip.displayName,
            trackName: boundBackendClip.track.name,
          }
        : { mode: "local" as const },
    [boundBackendClip, clipSyncInFlight],
  );

  const cancelPendingClipSync = useCallback(() => {
    if (pendingClipSyncTimerRef.current !== null) {
      clearTimeout(pendingClipSyncTimerRef.current);
      pendingClipSyncTimerRef.current = null;
    }
    pendingClipSyncTaskRef.current = null;
  }, []);

  const flushPendingClipSync = useCallback(() => {
    if (pendingClipSyncTimerRef.current !== null) {
      clearTimeout(pendingClipSyncTimerRef.current);
      pendingClipSyncTimerRef.current = null;
    }
    const task = pendingClipSyncTaskRef.current;
    pendingClipSyncTaskRef.current = null;
    if (task) {
      task();
    }
  }, []);

  useEffect(() => {
    return () => {
      flushPendingClipSync();
    };
  }, [flushPendingClipSync]);

  // Reset backend sync tracking cleanly when switching projects
  const prevClipSyncProjectIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (activeProjectId === prevClipSyncProjectIdRef.current) return;
    prevClipSyncProjectIdRef.current = activeProjectId;
    cancelPendingClipSync();
    lastSyncedClipDspKeyRef.current.clear();
    activeBoundClipIdRef.current = null;
  }, [activeProjectId, cancelPendingClipSync]);

  // Backend / AI Agent -> Fairlight GUI live hydration (guarded by canonical serialized key)
  useEffect(() => {
    if (!boundBackendClip || !boundBackendClipKey) {
      if (activeBoundClipIdRef.current !== null) {
        flushPendingClipSync();
        activeBoundClipIdRef.current = null;
      }
      return;
    }

    const clipId = boundBackendClip.clip.id;
    const switchedClip = activeBoundClipIdRef.current !== clipId;
    const lastKey = lastSyncedClipDspKeyRef.current.get(clipId);

    if (switchedClip) {
      flushPendingClipSync();
      activeBoundClipIdRef.current = clipId;
    }

    if (!switchedClip && lastKey === boundBackendClipKey) {
      return;
    }

    if (!switchedClip) {
      // External backend / AI agent update supersedes any stale local debounced write
      cancelPendingClipSync();
    }

    const currentSession = fairlightStudioActions.getSession(activeProjectId);
    const hydrated = clipDspToFairlightRackState(
      boundBackendClip.clip.audioDsp,
      boundBackendClip.clip.durationMs,
      {
        baseChain: currentSession.audioChainsByTarget[activeAudioTarget.id],
        baseAutomation: currentSession.volumeAutomationByTarget[activeAudioTarget.id],
        clipAudioGainDb: boundBackendClip.clip.audioGainDb,
      },
    );
    lastSyncedClipDspKeyRef.current.set(clipId, boundBackendClipKey);
    fairlightStudioActions.hydrateTargetFromClipDsp(
      activeProjectId,
      activeAudioTarget.id,
      hydrated,
    );
  }, [
    activeAudioTarget.id,
    activeProjectId,
    boundBackendClip,
    boundBackendClipKey,
    cancelPendingClipSync,
    flushPendingClipSync,
  ]);

  const scheduleClipDspPersist = useCallback(
    (
      targetBound: BoundBackendAudioClip | null,
      nextChain: FairlightAudioChain,
      nextAutomation: { enabled: boolean; points: AudioAutomationPoint[] } | null | undefined,
      nextCrossfade: FairlightCrossfadeState,
      immediate: boolean,
    ) => {
      if (!targetBound || !studio.project?.id || !studio.setClipAudioMix) {
        return;
      }
      const payload = fairlightStateToClipAudioMixPatch(
        { chain: nextChain, crossfade: nextCrossfade },
        nextAutomation,
        {
          projectId: studio.project.id,
          clip: targetBound.clip,
        },
      );
      const canonicalKey = serializeSetClipAudioMixPayload(payload, targetBound.clip.durationMs);
      if (lastSyncedClipDspKeyRef.current.get(targetBound.clip.id) === canonicalKey) {
        return;
      }

      const execute = () => {
        lastSyncedClipDspKeyRef.current.set(targetBound.clip.id, canonicalKey);
        setClipSyncInFlight(true);
        void studio
          .setClipAudioMix?.(
            payload.clipId,
            payload.audioGainDb ?? 0,
            payload.fadeInMs,
            payload.fadeOutMs,
            {
              volumeKeyframes: payload.volumeKeyframes,
              eq: payload.eq,
              compressor: payload.compressor,
              noiseReduction: payload.noiseReduction,
              reverb: payload.reverb,
              echo: payload.echo,
              panKeyframes: payload.panKeyframes,
              pitchSemitones: payload.pitchSemitones,
              crossfadeInMs: payload.crossfadeInMs,
              crossfadeOutMs: payload.crossfadeOutMs,
            },
          )
          .finally(() => {
            setClipSyncInFlight(false);
          });
      };

      cancelPendingClipSync();
      if (immediate) {
        execute();
      } else {
        pendingClipSyncTaskRef.current = execute;
        pendingClipSyncTimerRef.current = setTimeout(() => {
          pendingClipSyncTimerRef.current = null;
          const task = pendingClipSyncTaskRef.current;
          pendingClipSyncTaskRef.current = null;
          task?.();
        }, 120);
      }
    },
    [cancelPendingClipSync, studio],
  );

  const timelineSpeechRanges = useMemo(
    () => extractSpeechRangesFromTimeline(studio.timeline, activeAudioTarget.trackId ?? null),
    [activeAudioTarget.trackId, studio.timeline],
  );

  // Keep persistent Fairlight mixer state synchronized with real Timeline tracks & ducking rules
  useEffect(() => {
    if (!studio.timeline) return;
    fairlightStudioActions.syncFromTimeline(
      activeProjectId,
      studio.timeline,
      studio.mediaAssets,
      playbackMixerState,
    );
  }, [activeProjectId, playbackMixerState, studio.mediaAssets, studio.timeline]);

  useEffect(() => {
    if (studio.timeline?.trimPaths) {
      trimPathStoreActions.hydrateFromTimeline(studio.timeline.trimPaths);
    }
    if (studio.timeline?.tracks) {
      imageSequenceStoreActions.hydrateFromTimelineClips(studio.timeline.tracks);
    }
  }, [studio.timeline?.trimPaths, studio.timeline?.tracks]);

  useEffect(() => {
    if (studio.timeline?.clipTrackMattes !== undefined) {
      trackMatteStoreActions.hydrateFromTimeline(studio.timeline.clipTrackMattes);
    }
  }, [studio.timeline?.clipTrackMattes]);

  useEffect(() => {
    if (studio.timeline?.particleLayers) {
      particleStoreActions.hydrateFromTimeline(studio.timeline.particleLayers, activeProjectId);
    } else if (activeProjectId === null) {
      particleStoreActions.reset();
    }
  }, [activeProjectId, studio.timeline?.particleLayers]);

  const timelineProjectIdForDepth = studio.timeline?.projectId ?? null;
  const timelineDepthCamera = studio.timeline?.depthCamera;
  const timelineClipDepthPlanes = studio.timeline?.clipDepthPlanes;
  useEffect(() => {
    if (
      timelineProjectIdForDepth &&
      (timelineDepthCamera !== undefined || timelineClipDepthPlanes !== undefined)
    ) {
      depthCameraStoreActions.hydrateFromTimeline(
        timelineProjectIdForDepth,
        depthCameraDtoToConfig(timelineDepthCamera),
        clipDepthPlaneDtoMapToRecord(timelineClipDepthPlanes),
      );
    }
  }, [timelineProjectIdForDepth, timelineDepthCamera, timelineClipDepthPlanes]);

  const effectiveFairlightMixerState = useMemo(() => {
    if (!studio.timeline) {
      return fairlightSession.mixerState;
    }
    const shouldHydrateDucking =
      studio.timeline.revision !== fairlightSession.lastSyncedTimelineRevision &&
      studio.timeline.duckingRules.length > 0;
    return syncFairlightMixerWithTimeline(
      fairlightSession.mixerState,
      studio.timeline,
      studio.mediaAssets,
      playbackMixerState,
      { hydrateDuckingFromTimeline: shouldHydrateDucking },
    );
  }, [
    fairlightSession.lastSyncedTimelineRevision,
    fairlightSession.mixerState,
    playbackMixerState,
    studio.mediaAssets,
    studio.timeline,
  ]);

  const handleFairlightMixerStateChange = useCallback(
    (nextMixerState: FairlightMixerState) => {
      const diff = computeFairlightMixerTimelineDiff(
        effectiveFairlightMixerState,
        nextMixerState,
        studio.timeline,
      );
      fairlightStudioActions.setMixerState(activeProjectId, nextMixerState);

      for (const update of diff.trackMixUpdates) {
        setMixerTrackVolumeDb(update.trackId, update.gainDb);
        setMixerTrackPan(update.trackId, update.panNormalized);
        if (studio.setTrackAudioMix) {
          const targetGainDb = update.gainDb;
          const targetPan = update.pan;
          void studio
            .setTrackAudioMix(update.trackId, update.gainDbToPersist, update.panNormalized)
            .finally(() => {
              const latest = fairlightStudioActions
                .getSession(activeProjectId)
                .mixerState.tracks.find((track) => track.id === update.trackId);
              if (
                latest &&
                Math.abs(latest.gainDb - targetGainDb) < 1e-4 &&
                latest.pan === targetPan
              ) {
                clearMixerTrackOverride(update.trackId);
              }
            });
        }
      }

      for (const trackId of diff.muteToggleTrackIds) {
        studio.toggleTrackMute(trackId);
      }

      for (const trackId of diff.soloToggleTrackIds) {
        studio.toggleTrackSolo(trackId);
      }

      if (diff.masterGainDb !== null) {
        setMixerMasterVolumeDb(diff.masterGainDb);
      }

      if (diff.masterMuted !== null && getAudioMixerState().masterMuted !== diff.masterMuted) {
        toggleMixerMasterMute();
      }

      if (diff.duckingRule) {
        void studio.upsertDuckingRule(diff.duckingRule);
      }
    },
    [activeProjectId, effectiveFairlightMixerState, studio],
  );

  const buildHistorySnapshot = useCallback(
    (overrides?: Partial<StudioHistorySnapshot>): StudioHistorySnapshot => ({
      studioMode: overrides?.studioMode ?? activeStudioMode,
      projectRevision: overrides?.projectRevision ?? studio.project?.revision ?? 0,
      masterAdjustment: overrides?.masterAdjustment ?? studio.project?.masterAdjustment,
      crop: overrides?.crop !== undefined ? overrides.crop : (studio.project?.crop ?? null),
      timeline: overrides?.timeline !== undefined ? overrides.timeline : studio.timeline,
      audioChains: overrides?.audioChains ?? audioChainsByTarget,
      activeAudioTargetId: overrides?.activeAudioTargetId ?? activeAudioTarget.id,
      scene3d: overrides?.scene3d ?? captureScene3DHistorySlice(getScene3DState()),
      projectSettings: overrides?.projectSettings ?? projectSettings,
    }),
    [
      activeAudioTarget.id,
      activeStudioMode,
      audioChainsByTarget,
      projectSettings,
      studio.project?.crop,
      studio.project?.masterAdjustment,
      studio.project?.revision,
      studio.timeline,
    ],
  );

  // Seed initial history entry & record Photo project revisions into HistoryStore
  useEffect(() => {
    const project = studio.project;
    if (!project) return;
    const adjDigest = JSON.stringify(project.masterAdjustment);
    const cropDigest = JSON.stringify(project.crop ?? null);

    if (prevProjectRevisionRef.current === null) {
      prevProjectRevisionRef.current = project.revision;
      prevProjectAdjustmentRef.current = adjDigest;
      prevProjectCropRef.current = cropDigest;
      if (historyStore.getState().entries.length === 0) {
        historyStore.pushEntry({
          label: "プロジェクト開始",
          workspace: "photo",
          summary: `${project.name} (${project.canvas.width}×${project.canvas.height})`,
          origin: "system",
          snapshot: buildHistorySnapshot({ projectRevision: project.revision }),
        });
      }
      return;
    }

    if (project.revision === prevProjectRevisionRef.current) return;
    const prevAdj = prevProjectAdjustmentRef.current;
    const prevCrop = prevProjectCropRef.current;
    prevProjectRevisionRef.current = project.revision;
    prevProjectAdjustmentRef.current = adjDigest;
    prevProjectCropRef.current = cropDigest;

    if (suppressProjectHistoryRef.current) {
      suppressProjectHistoryRef.current = false;
      return;
    }

    let label = "Photo 編集";
    let coalesceKey: string | undefined;
    if (cropDigest !== prevCrop) {
      label = project.crop
        ? `クロップ適用 (${project.crop.width}×${project.crop.height})`
        : "クロップ解除";
    } else if (adjDigest !== prevAdj) {
      label = "色調補正";
      coalesceKey = "photo:master-adjustment";
    } else {
      label = `レイヤー・キャンバス更新 (${project.layers.length}層)`;
    }

    historyStore.pushEntry({
      label,
      workspace: "photo",
      summary: `rev.${project.revision}`,
      coalesceKey,
      snapshot: buildHistorySnapshot({ projectRevision: project.revision }),
    });
  }, [buildHistorySnapshot, historyStore, studio.project]);

  // Record Timeline mutations into HistoryStore so Timeline Undo/Redo & jump work
  useEffect(() => {
    const timeline = studio.timeline;
    const nextFingerprint = computeTimelineHistoryFingerprint(timeline);
    if (!timeline) return;

    if (!prevTimelineFingerprintRef.current) {
      prevTimelineFingerprintRef.current = nextFingerprint;
      return;
    }

    if (nextFingerprint === prevTimelineFingerprintRef.current) return;
    prevTimelineFingerprintRef.current = nextFingerprint;

    if (suppressTimelineHistoryRef.current) {
      suppressTimelineHistoryRef.current = false;
      return;
    }

    const totalClips = timeline.tracks.reduce((sum, track) => sum + track.clips.length, 0);
    historyStore.pushEntry({
      label: "タイムライン編集",
      workspace: "timeline",
      summary: `${totalClips} クリップ · ${audioMixPresetLabel(timeline.activeMixPreset)}`,
      coalesceKey: "timeline:edit",
      snapshot: buildHistorySnapshot({ timeline }),
    });
  }, [buildHistorySnapshot, historyStore, studio.timeline]);

  // Record 3D Studio edits into HistoryStore
  useEffect(() => {
    return subscribeScene3D(() => {
      const currentScene = getScene3DState();
      const nextFingerprint = computeScene3DHistoryFingerprint(currentScene);
      if (nextFingerprint === prevScene3DFingerprintRef.current) return;
      prevScene3DFingerprintRef.current = nextFingerprint;

      if (suppressScene3DHistoryRef.current) {
        suppressScene3DHistoryRef.current = false;
        return;
      }

      historyStore.pushEntry({
        label: currentScene.statusMessage || "3D シーン編集",
        workspace: "scene3d",
        summary: `オブジェクト ${currentScene.objects.length} 個`,
        coalesceKey: "scene3d:edit",
        snapshot: buildHistorySnapshot({
          studioMode: "scene3d",
          scene3d: captureScene3DHistorySlice(currentScene),
        }),
      });
    });
  }, [buildHistorySnapshot, historyStore]);

  const operationErrorToastIdRef = useRef<string | null>(null);

  const handleSelectStudioMode = useCallback(
    (mode: ProStudioMode) => {
      dispatchClosePhotoPopovers();
      if (operationErrorToastIdRef.current) {
        recoveryStoreActions.dismissToast(operationErrorToastIdRef.current);
        operationErrorToastIdRef.current = null;
      }
      lastSurfacedErrorRef.current = null;
      studio.clearError?.();
      setActiveStudioMode(mode);
      if (mode === "photo" || mode === "timeline") {
        prevStudioWorkspaceRef.current = mode;
        if (studio.workspace !== mode) {
          void studio.switchWorkspace(mode);
        }
      } else {
        studio.setIsPlaying(false);
      }
      if (mode === "scene3d" && studio.timeline && studio.timeline.totalDurationMs > 0) {
        scene3dActions.setTimelineDurationMs(studio.timeline.totalDurationMs);
      }
    },
    [studio],
  );

  useStudioShortcuts(studio, {
    activeStudioMode,
    modalOpen: anyStudioModalOpen,
    onSelectStudioMode: handleSelectStudioMode,
    onCloseModal: () => {
      if (studio.saveProjectModalOpen) {
        studio.setSaveProjectModalOpen?.(false);
        return true;
      }
      if (studio.openProjectModalOpen) {
        studio.setOpenProjectModalOpen?.(false);
        return true;
      }
      if (assetLibraryOpen) {
        setAssetLibraryOpen(false);
        return true;
      }
      if (projectSettingsOpen) {
        setProjectSettingsOpen(false);
        return true;
      }
      return false;
    },
  });

  const handleToggleHistoryPanel = useCallback(() => {
    setHistoryPanelOpen((prev) => {
      const next = !prev;
      if (next) {
        studio.setPresetsPanelOpen?.(false);
      }
      return next;
    });
  }, [studio]);

  const handleAudioChainChange = useCallback(
    (nextChain: FairlightAudioChain, meta?: { immediate?: boolean }) => {
      const targetId = activeAudioTarget.id;
      const targetLabel = activeAudioTarget.label;
      const updatedSession = fairlightStudioActions.setAudioChain(
        activeProjectId,
        targetId,
        nextChain,
      );
      const nextMap = updatedSession.audioChainsByTarget;
      const nextAuto = updatedSession.volumeAutomationByTarget[targetId];
      const nextCrossfade =
        updatedSession.clipCrossfadeByTarget[targetId] ?? createDefaultFairlightCrossfade();
      scheduleClipDspPersist(
        boundBackendClip,
        nextChain,
        nextAuto,
        nextCrossfade,
        Boolean(meta?.immediate),
      );
      const presetMeta = nextChain.activePresetId
        ? FAIRLIGHT_PRESETS.find((item) => item.id === nextChain.activePresetId)
        : null;
      const label = presetMeta
        ? `Fairlight プリセット: ${presetMeta.labelJa}`
        : "Fairlight DSP 調整";
      historyStore.pushEntry({
        label,
        workspace: "audio",
        summary: `${targetLabel} · 出力 ${nextChain.outputGainDb >= 0 ? "+" : ""}${nextChain.outputGainDb.toFixed(1)}dB`,
        coalesceKey: presetMeta ? undefined : `audio:${targetId}`,
        snapshot: buildHistorySnapshot({
          studioMode: "audio",
          audioChains: nextMap,
          activeAudioTargetId: targetId,
        }),
      });
    },
    [
      activeAudioTarget.id,
      activeAudioTarget.label,
      activeProjectId,
      boundBackendClip,
      buildHistorySnapshot,
      historyStore,
      scheduleClipDspPersist,
    ],
  );

  const handleVolumeAutomationPointsChange = useCallback(
    (nextPoints: AudioAutomationPoint[], enabled: boolean, meta?: { immediate?: boolean }) => {
      const targetId = activeAudioTarget.id;
      const targetLabel = activeAudioTarget.label;
      const updatedSession = fairlightStudioActions.setVolumeAutomationCurve(
        activeProjectId,
        targetId,
        nextPoints,
        { enabled },
      );
      const nextChain =
        updatedSession.audioChainsByTarget[targetId] ?? createDefaultFairlightChain();
      const nextAuto = updatedSession.volumeAutomationByTarget[targetId];
      const nextCrossfade =
        updatedSession.clipCrossfadeByTarget[targetId] ?? createDefaultFairlightCrossfade();
      scheduleClipDspPersist(
        boundBackendClip,
        nextChain,
        nextAuto,
        nextCrossfade,
        meta?.immediate ?? true,
      );
      historyStore.pushEntry({
        label: "音量オートメーション調整",
        workspace: "audio",
        summary: `${targetLabel} · ${nextPoints.length}点`,
        coalesceKey: `audio-auto:${targetId}`,
        snapshot: buildHistorySnapshot({
          studioMode: "audio",
          audioChains: updatedSession.audioChainsByTarget,
          activeAudioTargetId: targetId,
        }),
      });
    },
    [
      activeAudioTarget.id,
      activeAudioTarget.label,
      activeProjectId,
      boundBackendClip,
      buildHistorySnapshot,
      historyStore,
      scheduleClipDspPersist,
    ],
  );

  const handleClipCrossfadeChange = useCallback(
    (nextCrossfade: FairlightCrossfadeState, meta?: { immediate?: boolean }) => {
      const targetId = activeAudioTarget.id;
      const updatedSession = fairlightStudioActions.setClipCrossfade(
        activeProjectId,
        targetId,
        nextCrossfade,
      );
      const nextChain =
        updatedSession.audioChainsByTarget[targetId] ?? createDefaultFairlightChain();
      const nextAuto = updatedSession.volumeAutomationByTarget[targetId];
      scheduleClipDspPersist(
        boundBackendClip,
        nextChain,
        nextAuto,
        nextCrossfade,
        Boolean(meta?.immediate),
      );
    },
    [activeAudioTarget.id, activeProjectId, boundBackendClip, scheduleClipDspPersist],
  );

  const handleDuckingCurveOptionsChange = useCallback(
    (nextOptions: Required<AutoDuckingCurveOptions>) => {
      fairlightStudioActions.setVolumeAutomationDuckingOptions(
        activeProjectId,
        activeAudioTarget.id,
        nextOptions,
      );
    },
    [activeAudioTarget.id, activeProjectId],
  );

  const handleSelectLoudnessStandard = useCallback(
    (standardId: LoudnessStandardId) => {
      fairlightStudioActions.setMasteringStandard(activeProjectId, standardId);
    },
    [activeProjectId],
  );

  const handleApplyMasteringPreset = useCallback(
    (presetId: FairlightMasteringPresetId) => {
      const targetId = activeAudioTarget.id;
      const targetLabel = activeAudioTarget.label;
      const updatedSession = fairlightStudioActions.applyMasteringPreset(
        activeProjectId,
        presetId,
        targetId,
      );
      const nextChain =
        updatedSession.audioChainsByTarget[targetId] ?? createDefaultFairlightChain();
      const nextAuto = updatedSession.volumeAutomationByTarget[targetId];
      const nextCrossfade =
        updatedSession.clipCrossfadeByTarget[targetId] ?? createDefaultFairlightCrossfade();
      scheduleClipDspPersist(boundBackendClip, nextChain, nextAuto, nextCrossfade, true);
      const presetMeta = FAIRLIGHT_MASTERING_PRESETS.find((item) => item.id === presetId);
      historyStore.pushEntry({
        label: `Fairlight マスタリング: ${presetMeta?.labelJa ?? presetId}`,
        workspace: "audio",
        summary: targetLabel,
        snapshot: buildHistorySnapshot({
          studioMode: "audio",
          audioChains: updatedSession.audioChainsByTarget,
          activeAudioTargetId: targetId,
        }),
      });
    },
    [
      activeAudioTarget.id,
      activeAudioTarget.label,
      activeProjectId,
      boundBackendClip,
      buildHistorySnapshot,
      historyStore,
      scheduleClipDspPersist,
    ],
  );

  const handleToggleMasteringAbCompare = useCallback(() => {
    const targetId = activeAudioTarget.id;
    const updatedSession = fairlightStudioActions.toggleMasteringAbCompare(
      activeProjectId,
      targetId,
    );
    const nextChain = updatedSession.audioChainsByTarget[targetId] ?? createDefaultFairlightChain();
    const nextAuto = updatedSession.volumeAutomationByTarget[targetId];
    const nextCrossfade =
      updatedSession.clipCrossfadeByTarget[targetId] ?? createDefaultFairlightCrossfade();
    scheduleClipDspPersist(boundBackendClip, nextChain, nextAuto, nextCrossfade, true);
  }, [activeAudioTarget.id, activeProjectId, boundBackendClip, scheduleClipDspPersist]);

  const handleAutoLoudnessNormalize = useCallback(
    (measurement: LoudnessAnalysisResult) => {
      const targetId = activeAudioTarget.id;
      const targetLabel = activeAudioTarget.label;
      const { session: updatedSession, plan } = fairlightStudioActions.applyAutoLoudnessNormalize(
        activeProjectId,
        {
          targetId,
          integratedLufs: measurement.integratedLufs,
          truePeakDbtp: measurement.truePeakDbtp,
        },
      );
      const nextChain =
        updatedSession.audioChainsByTarget[targetId] ?? createDefaultFairlightChain();
      const nextAuto = updatedSession.volumeAutomationByTarget[targetId];
      const nextCrossfade =
        updatedSession.clipCrossfadeByTarget[targetId] ?? createDefaultFairlightCrossfade();
      scheduleClipDspPersist(boundBackendClip, nextChain, nextAuto, nextCrossfade, true);
      if (targetId === "master") {
        setMixerMasterVolumeDb(updatedSession.mixerState.buses.master.gainDb);
      } else {
        const matchedTrack = updatedSession.mixerState.tracks.find((t) => t.id === targetId);
        if (matchedTrack) {
          setMixerTrackVolumeDb(matchedTrack.id, matchedTrack.gainDb);
        }
      }
      historyStore.pushEntry({
        label: `自動ラウドネス正規化 (${plan.gainDb >= 0 ? "+" : ""}${plan.gainDb.toFixed(1)} dB)`,
        workspace: "audio",
        summary: `${targetLabel} · 目標 ${updatedSession.masteringStandardId}`,
        snapshot: buildHistorySnapshot({
          studioMode: "audio",
          audioChains: updatedSession.audioChainsByTarget,
          activeAudioTargetId: targetId,
        }),
      });
    },
    [
      activeAudioTarget.id,
      activeAudioTarget.label,
      activeProjectId,
      boundBackendClip,
      buildHistorySnapshot,
      historyStore,
      scheduleClipDspPersist,
    ],
  );

  const handleApplyProjectSettings = useCallback(
    async (next: ProjectSettingsDraft) => {
      setProjectSettings(next);
      setHasCustomProjectSettings(true);
      await studio.updateProjectSettings?.({
        width: next.width,
        height: next.height,
        fps: next.fps,
      });
      studio.setMonitorAspectId(inferAspectPresetFromCanvas(next.width, next.height));
      historyStore.pushEntry({
        label: `作品設定変更 (${next.width}×${next.height} · ${next.fps}fps)`,
        workspace: toHistoryWorkspaceKind(activeStudioMode),
        summary: `${next.colorSpace.toUpperCase()} · ${(next.audioSampleRateHz / 1000).toFixed(1)}kHz · ${next.resizePolicy}`,
        snapshot: buildHistorySnapshot({ projectSettings: next }),
      });
    },
    [activeStudioMode, buildHistorySnapshot, historyStore, studio],
  );

  const handleApplyHistoryEntry = useCallback(
    (entry: HistoryEntry<StudioHistorySnapshot>, reason: HistoryApplyReason) => {
      const snap = entry.snapshot;
      if (!snap) return;

      if (snap.audioChains) {
        fairlightStudioActions.setAudioChainsByTarget(activeProjectId, snap.audioChains);
      }
      if (snap.activeAudioTargetId) {
        setSelectedAudioTargetId(snap.activeAudioTargetId);
      }
      if (snap.projectSettings) {
        setProjectSettings(snap.projectSettings);
        setHasCustomProjectSettings(true);
        studio.setMonitorAspectId(
          inferAspectPresetFromCanvas(snap.projectSettings.width, snap.projectSettings.height),
        );
      }
      if (snap.scene3d) {
        suppressScene3DHistoryRef.current = true;
        restoreScene3DHistorySlice(snap.scene3d);
        prevScene3DFingerprintRef.current = computeScene3DHistoryFingerprint(getScene3DState());
      }

      if (entry.workspace === "photo") {
        suppressProjectHistoryRef.current = true;
        if (reason === "undo" && studio.project?.canUndo) {
          void studio.undo();
        } else if (reason === "redo" && studio.project?.canRedo) {
          void studio.redo();
        } else if (studio.project) {
          if (
            snap.masterAdjustment &&
            JSON.stringify(snap.masterAdjustment) !==
              JSON.stringify(studio.project.masterAdjustment)
          ) {
            void studio.applyMasterAdjustment(snap.masterAdjustment);
          }
          if (
            snap.crop !== undefined &&
            JSON.stringify(snap.crop) !== JSON.stringify(studio.project.crop ?? null)
          ) {
            void studio.applyCrop(snap.crop);
          }
        }
      }

      if (snap.timeline && studio.timeline) {
        const currentFp = computeTimelineHistoryFingerprint(studio.timeline);
        const targetFp = computeTimelineHistoryFingerprint(snap.timeline);
        if (currentFp !== targetFp) {
          suppressTimelineHistoryRef.current = true;
          void applyTimelineHistorySnapshot(studio, studio.timeline, snap.timeline);
        }
      }
    },
    [activeProjectId, studio],
  );

  const handleRestoreProjectSnapshot = useCallback(
    (record: ProjectSnapshotRecord, reason: "restore" | "ab_compare", slot?: CompareSlotId) => {
      const payload = safeDeepClone(record.payload);
      const statusLabel =
        reason === "ab_compare" && slot
          ? `A/B比較 (${slot}): ${record.name}`
          : `スナップショット復元: ${record.name}`;

      if (payload.audioChains) {
        fairlightStudioActions.setAudioChainsByTarget(
          activeProjectId,
          payload.audioChains as Record<string, FairlightAudioChain>,
        );
      }
      if (payload.activeAudioTargetId) {
        setSelectedAudioTargetId(payload.activeAudioTargetId);
      }
      if (payload.projectSettings) {
        const nextSettings = payload.projectSettings as unknown as ProjectSettingsDraft;
        setProjectSettings(nextSettings);
        setHasCustomProjectSettings(true);
        studio.setMonitorAspectId(
          inferAspectPresetFromCanvas(nextSettings.width, nextSettings.height),
        );
      }
      if (payload.scene3d) {
        suppressScene3DHistoryRef.current = true;
        restoreScene3DHistorySlice(payload.scene3d as unknown as Scene3DHistorySlice);
        prevScene3DFingerprintRef.current = computeScene3DHistoryFingerprint(getScene3DState());
      }

      const restoredProject = payload.projectSnapshot as unknown as
        | ProjectSnapshotDto_Serialize
        | null
        | undefined;
      if (restoredProject && studio.syncProjectSnapshot) {
        const nextRevision = Math.max(
          restoredProject.revision ?? 0,
          (studio.project?.revision ?? 0) + 1,
        );
        suppressProjectHistoryRef.current = true;
        studio.syncProjectSnapshot(
          {
            ...restoredProject,
            revision: nextRevision,
          },
          statusLabel,
        );
      } else if (studio.project) {
        suppressProjectHistoryRef.current = true;
        if (
          payload.masterAdjustment &&
          JSON.stringify(payload.masterAdjustment) !==
            JSON.stringify(studio.project.masterAdjustment)
        ) {
          void studio.applyMasterAdjustment(
            payload.masterAdjustment as unknown as ColorAdjustmentDto,
          );
        }
        if (
          payload.crop !== undefined &&
          JSON.stringify(payload.crop) !== JSON.stringify(studio.project.crop ?? null)
        ) {
          void studio.applyCrop(payload.crop as unknown as CropRectDto | null);
        }
      }

      const restoredTimeline = payload.timeline as unknown as
        | TimelineSnapshotDto_Serialize
        | null
        | undefined;
      if (restoredTimeline && studio.timeline) {
        const currentFp = computeTimelineHistoryFingerprint(studio.timeline);
        const targetFp = computeTimelineHistoryFingerprint(restoredTimeline);
        if (currentFp !== targetFp) {
          suppressTimelineHistoryRef.current = true;
          void applyTimelineHistorySnapshot(studio, studio.timeline, restoredTimeline);
        }
      }

      historyStore.pushEntry({
        label: statusLabel,
        workspace: record.workspace,
        summary:
          record.note ||
          `${record.summary.resolutionLabel} · レイヤー ${record.summary.layerCount}`,
        targetId: record.id,
        snapshot: buildHistorySnapshot({
          studioMode: record.workspace,
          masterAdjustment:
            (restoredProject?.masterAdjustment as ColorAdjustmentDto | undefined) ??
            (payload.masterAdjustment as ColorAdjustmentDto | undefined),
          crop:
            restoredProject !== undefined && restoredProject !== null
              ? restoredProject.crop
              : (payload.crop as CropRectDto | null | undefined),
          timeline: restoredTimeline ?? studio.timeline,
          audioChains: payload.audioChains as Record<string, FairlightAudioChain> | undefined,
          activeAudioTargetId: payload.activeAudioTargetId ?? undefined,
          scene3d: payload.scene3d as unknown as Scene3DHistorySlice | undefined,
          projectSettings: payload.projectSettings as unknown as ProjectSettingsDraft | undefined,
        }),
      });
    },
    [activeProjectId, buildHistorySnapshot, historyStore, studio],
  );

  const getCurrentProjectSnapshotPayload = useCallback((): ProjectSnapshotPayload => {
    return {
      studioMode: toHistoryWorkspaceKind(activeStudioMode),
      projectRevision: studio.project?.revision ?? 0,
      canvasWidth: studio.project?.canvas.width ?? projectSettings.width,
      canvasHeight: studio.project?.canvas.height ?? projectSettings.height,
      fps: projectSettings.fps,
      layerCount: studio.project?.layers.length ?? 0,
      mediaAssetCount: studio.mediaAssets.length,
      masterAdjustment: studio.project?.masterAdjustment ?? null,
      crop: (studio.project?.crop as unknown as Record<string, unknown> | null) ?? null,
      projectSnapshot: (studio.project as unknown as Record<string, unknown> | null) ?? null,
      timeline: (studio.timeline as unknown as Record<string, unknown> | null) ?? null,
      audioChains: audioChainsByTarget as unknown as Record<string, unknown>,
      activeAudioTargetId: activeAudioTarget.id,
      scene3d: captureScene3DHistorySlice(getScene3DState()) as unknown as Record<string, unknown>,
      projectSettings: projectSettings as unknown as Record<string, unknown>,
    };
  }, [
    activeAudioTarget.id,
    activeStudioMode,
    audioChainsByTarget,
    projectSettings,
    studio.mediaAssets.length,
    studio.project,
    studio.timeline,
  ]);

  const handleUnifiedUndo = useCallback(() => {
    if (activeStudioMode === "storyboard" && storyboardActions.undo()) {
      return;
    }
    if (activeStudioMode === "bible") {
      const castingActive = getShotCastingState().activeTab === "casting";
      if (castingActive ? shotCastingActions.undo() : worldBibleActions.undo()) {
        return;
      }
    }
    if (historyStore.canUndo()) {
      const restored = historyStore.undo();
      if (restored) {
        handleApplyHistoryEntry(restored, "undo");
        return;
      }
    }
    if (studio.project?.canUndo) {
      void studio.undo();
    }
  }, [activeStudioMode, handleApplyHistoryEntry, historyStore, studio]);

  const handleUnifiedRedo = useCallback(() => {
    if (activeStudioMode === "storyboard" && storyboardActions.redo()) {
      return;
    }
    if (activeStudioMode === "bible") {
      const castingActive = getShotCastingState().activeTab === "casting";
      if (castingActive ? shotCastingActions.redo() : worldBibleActions.redo()) {
        return;
      }
    }
    if (historyStore.canRedo()) {
      const restored = historyStore.redo();
      if (restored) {
        handleApplyHistoryEntry(restored, "redo");
        return;
      }
    }
    if (studio.project?.canRedo) {
      void studio.redo();
    }
  }, [activeStudioMode, handleApplyHistoryEntry, historyStore, studio]);

  // Pro Studio keyboard shortcuts: Escape drawer/modal close,
  // and Cmd/Ctrl+Z/Y unified undo/redo outside Photo-only native stack.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onProKeyDown = (event: KeyboardEvent) => {
      if (isEditableKeyboardTarget(event.target)) return;
      const mod = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();
      const recoveryState = getRecoveryState();

      if (event.key === "Escape") {
        if (recoveryState.pendingGuard || recoveryState.shortcutsModalOpen) {
          return;
        }
        if (assetLibraryOpen) {
          event.preventDefault();
          event.stopImmediatePropagation();
          setAssetLibraryOpen(false);
          return;
        }
        if (projectSettingsOpen) {
          event.preventDefault();
          event.stopImmediatePropagation();
          setProjectSettingsOpen(false);
          return;
        }
        if (historyPanelOpen && !studio.exportModalOpen) {
          event.preventDefault();
          event.stopImmediatePropagation();
          setHistoryPanelOpen(false);
          return;
        }
      }

      if (
        recoveryState.pendingGuard ||
        recoveryState.shortcutsModalOpen ||
        anyStudioModalOpen ||
        studio.exportModalOpen
      ) {
        return;
      }

      if (mod && !event.altKey && key === "z" && activeStudioMode !== "photo") {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.shiftKey) {
          handleUnifiedRedo();
        } else {
          handleUnifiedUndo();
        }
        return;
      }
      if (mod && !event.altKey && key === "y" && activeStudioMode !== "photo") {
        event.preventDefault();
        event.stopImmediatePropagation();
        handleUnifiedRedo();
      }
    };
    window.addEventListener("keydown", onProKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onProKeyDown, true);
    };
  }, [
    activeStudioMode,
    anyStudioModalOpen,
    assetLibraryOpen,
    handleUnifiedRedo,
    handleUnifiedUndo,
    historyPanelOpen,
    projectSettingsOpen,
    studio.exportModalOpen,
  ]);

  // Detect any leftover autosave draft from a previous unclean shutdown on startup
  useEffect(() => {
    recoveryStoreActions.hydratePendingRecoveryDraft();
  }, []);

  // Clear autosave draft once dirty edits are cleanly saved or reset
  useEffect(() => {
    if (wasDirtyRef.current && !studio.isDirty) {
      recoveryStoreActions.clearAutosaveDraft();
    }
    wasDirtyRef.current = studio.isDirty;
  }, [studio.isDirty]);

  // Debounced autosave when dirty project/timeline edits occur
  useEffect(() => {
    if (!studio.isDirty || !studio.project) return;
    const projectSnap = studio.project;
    const timelineSnap = studio.timeline;
    const workspaceSnap = studio.workspace;
    const timer = setTimeout(() => {
      const snap = latestRecoverySnapshotRef.current;
      if (snap.isDirty) {
        recoveryStoreActions.saveAutosaveDraft({
          project: projectSnap,
          timeline: timelineSnap,
          workspace: workspaceSnap,
          playheadMs: snap.playheadMs,
        });
      }
    }, AUTOSAVE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [studio.isDirty, studio.project, studio.timeline, studio.workspace]);

  // Periodic autosave heartbeat while unsaved edits are active
  useEffect(() => {
    if (!studio.isDirty || !studio.project) return;
    const interval = setInterval(() => {
      const snap = latestRecoverySnapshotRef.current;
      if (snap.isDirty && snap.project) {
        recoveryStoreActions.saveAutosaveDraft({
          project: snap.project,
          timeline: snap.timeline,
          workspace: snap.workspace,
          playheadMs: snap.playheadMs,
        });
      }
    }, AUTOSAVE_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [studio.isDirty, studio.project]);

  // Warn before unloading when unsaved changes exist (and flush latest autosave draft)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      handleStudioBeforeUnload(event, latestRecoverySnapshotRef.current);
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, []);

  // Automatically close floating Photo option popovers when opening drawers or modals
  useEffect(() => {
    if (
      studio.presetsPanelOpen ||
      historyPanelOpen ||
      studio.exportModalOpen ||
      anyStudioModalOpen
    ) {
      dispatchClosePhotoPopovers();
    }
  }, [studio.presetsPanelOpen, historyPanelOpen, studio.exportModalOpen, anyStudioModalOpen]);

  // Surface full error messages to the readable bottom-center toast stack
  useEffect(() => {
    if (studio.lastError && studio.lastError !== lastSurfacedErrorRef.current) {
      lastSurfacedErrorRef.current = studio.lastError;
      if (operationErrorToastIdRef.current) {
        recoveryStoreActions.dismissToast(operationErrorToastIdRef.current);
        operationErrorToastIdRef.current = null;
      }
      const exportDiag = getPhotoProState().exportDiagnostic;
      if (exportDiag && studio.lastError.includes(exportDiag.title)) {
        operationErrorToastIdRef.current = recoveryStoreActions.pushToast({
          severity: "error",
          title: exportDiag.title,
          message: formatPhotoDiagnosticSummary(exportDiag),
          autoDismissMs: null,
        });
      } else {
        operationErrorToastIdRef.current = recoveryStoreActions.pushToast({
          severity: "error",
          title: "操作エラー",
          message: formatUserFacingOperationError(studio.lastError),
          autoDismissMs: null,
        });
      }
    } else if (!studio.lastError) {
      lastSurfacedErrorRef.current = null;
      if (operationErrorToastIdRef.current) {
        recoveryStoreActions.dismissToast(operationErrorToastIdRef.current);
        operationErrorToastIdRef.current = null;
      }
    }
  }, [studio.lastError]);

  const isCompact = studio.density === "compact";
  const rightDockWidthClass =
    studio.density === "desktop"
      ? "w-[300px]"
      : studio.density === "laptop"
        ? "w-[280px]"
        : "w-[256px]";

  // Wire Tauri IPC persistence bridges when running inside desktop Tauri runtime,
  // and keep timeline.adjustmentClips synced in browser mode as well.
  const syncTimelineSnapshotRef = useRef(studio.syncTimelineSnapshot);
  syncTimelineSnapshotRef.current = studio.syncTimelineSnapshot;
  const syncAdjustmentClipsToTimelineRef = useRef(studio.syncAdjustmentClipsToTimeline);
  syncAdjustmentClipsToTimelineRef.current = studio.syncAdjustmentClipsToTimeline;

  useEffect(() => {
    if (studio.clientMode === "tauri") {
      presetStoreActions.setIpcBridge(createTauriPresetIpcBridge());
      void presetStoreActions.syncFromIpcBridge();
      photoProActions.setRetouchIpcBridge(createTauriPhotoRetouchBridge());
      proEditsStoreActions.setIpcBridge(
        createTauriProEditsIpcBridge(
          () => latestProjectIdRef.current,
          commands,
          (updatedTimeline) => {
            syncTimelineSnapshotRef.current?.(updatedTimeline);
          },
        ),
      );
      trimPathStoreActions.setIpcBridge({
        async upsertTrimPath(overlay) {
          const projectId = latestProjectIdRef.current;
          if (!projectId) return;
          try {
            const updated = await commands.upsertTrimPath({
              projectId,
              trimPath: trimPathSpecToDto(overlay),
            });
            syncTimelineSnapshotRef.current?.(updated);
          } catch (err) {
            recoveryStoreActions.pushToast({
              severity: "warning",
              title: "パスのトリミングの同期に失敗しました",
              message: err instanceof Error ? err.message : "バックエンドへの保存に失敗しました",
              autoDismissMs: 5000,
            });
          }
        },
        async removeTrimPath(trimPathId) {
          const projectId = latestProjectIdRef.current;
          if (!projectId) return;
          try {
            const updated = await commands.removeTrimPath({ projectId, trimPathId });
            syncTimelineSnapshotRef.current?.(updated);
          } catch (err) {
            recoveryStoreActions.pushToast({
              severity: "warning",
              title: "パスのトリミングの削除同期に失敗しました",
              message: err instanceof Error ? err.message : "バックエンドへの保存に失敗しました",
              autoDismissMs: 5000,
            });
          }
        },
      });
      trackMatteStoreActions.setIpcBridge({
        async setClipTrackMatte(clipId, spec) {
          const projectId = latestProjectIdRef.current;
          if (!projectId) return;
          try {
            const updated = await commands.setClipTrackMatte({
              projectId,
              clipId,
              trackMatte: spec ? clipTrackMatteSpecToDto(spec) : null,
            });
            syncTimelineSnapshotRef.current?.(updated);
          } catch {
            // IPC failure surfaces through timeline error banner
          }
        },
      });
      particleStoreActions.setIpcBridge({
        async upsertParticleLayer(layer) {
          const projectId = latestProjectIdRef.current;
          if (!projectId) return true;
          try {
            const updated = await commands.upsertParticleLayer({
              projectId,
              particleLayer: particleLayerSpecToDto(layer),
            });
            syncTimelineSnapshotRef.current?.(updated);
            return true;
          } catch (err) {
            recoveryStoreActions.pushToast({
              severity: "warning",
              title: "パーティクル演出の同期に失敗しました",
              message: err instanceof Error ? err.message : "バックエンドへの保存に失敗しました",
              autoDismissMs: 5000,
            });
            return false;
          }
        },
        async removeParticleLayer(particleLayerId) {
          const projectId = latestProjectIdRef.current;
          if (!projectId) return true;
          try {
            const updated = await commands.removeParticleLayer({ projectId, particleLayerId });
            syncTimelineSnapshotRef.current?.(updated);
            return true;
          } catch (err) {
            recoveryStoreActions.pushToast({
              severity: "warning",
              title: "パーティクル演出の削除同期に失敗しました",
              message: err instanceof Error ? err.message : "バックエンドへの保存に失敗しました",
              autoDismissMs: 5000,
            });
            return false;
          }
        },
      });
      depthCameraStoreActions.setIpcBridge({
        async setDepthCamera(config) {
          const projectId = latestProjectIdRef.current;
          if (!projectId) return;
          try {
            const updated = await commands.setDepthCamera({
              projectId,
              depthCamera: config ? depthCameraConfigToDto(config) : null,
            });
            syncTimelineSnapshotRef.current?.(updated);
          } catch (err) {
            recoveryStoreActions.pushToast({
              severity: "warning",
              title: "多層カメラ設定の同期に失敗しました",
              message: err instanceof Error ? err.message : "バックエンドへの保存に失敗しました",
              autoDismissMs: 5000,
            });
          }
        },
        async setClipDepthPlane(clipId, plane) {
          const projectId = latestProjectIdRef.current;
          if (!projectId) return;
          try {
            const updated = await commands.setClipDepthPlane({
              projectId,
              clipId,
              depthPlane: plane ? clipDepthPlaneConfigToDto(plane) : null,
            });
            syncTimelineSnapshotRef.current?.(updated);
          } catch (err) {
            recoveryStoreActions.pushToast({
              severity: "warning",
              title: "奥行き面設定の同期に失敗しました",
              message: err instanceof Error ? err.message : "バックエンドへの保存に失敗しました",
              autoDismissMs: 5000,
            });
          }
        },
      });
      imageSequenceStoreActions.setIpcBridge({
        async importImageSequenceClip(params) {
          const projectId = latestProjectIdRef.current;
          if (!projectId) return;
          try {
            const updated = await commands.importImageSequenceClip({
              projectId,
              trackId: params.trackId,
              clipId: params.clipId,
              name: params.name,
              dirPath: params.dirPath ?? undefined,
              paths: params.paths ?? undefined,
              gapPolicy: params.gapPolicy,
              substitutePath: params.substitutePath ?? undefined,
              startFrame: params.startFrame ?? 0,
            });
            syncTimelineSnapshotRef.current?.(updated);
          } catch (err) {
            recoveryStoreActions.pushToast({
              severity: "warning",
              title: "透過PNG連番の読み込みに失敗しました",
              message: err instanceof Error ? err.message : "バックエンドへの保存に失敗しました",
              autoDismissMs: 5000,
            });
          }
        },
        async setClipImageSequenceGapPolicy(params) {
          const projectId = latestProjectIdRef.current;
          if (!projectId) return;
          try {
            const updated = await commands.setClipImageSequenceGapPolicy({
              projectId,
              clipId: params.clipId,
              gapPolicy: params.gapPolicy,
              substitutePath: params.substitutePath ?? undefined,
            });
            syncTimelineSnapshotRef.current?.(updated);
          } catch (err) {
            recoveryStoreActions.pushToast({
              severity: "warning",
              title: "欠番ポリシーの更新に失敗しました",
              message: err instanceof Error ? err.message : "バックエンドへの保存に失敗しました",
              autoDismissMs: 5000,
            });
          }
        },
        async replaceClipImageSequenceFrame(params) {
          const projectId = latestProjectIdRef.current;
          if (!projectId) return;
          try {
            const updated = await commands.replaceClipImageSequenceFrame({
              projectId,
              clipId: params.clipId,
              frameNumber: params.frameNumber,
              newPath: params.newPath,
            });
            syncTimelineSnapshotRef.current?.(updated);
          } catch (err) {
            recoveryStoreActions.pushToast({
              severity: "warning",
              title: "連番フレームの差し替えに失敗しました",
              message: err instanceof Error ? err.message : "バックエンドへの保存に失敗しました",
              autoDismissMs: 5000,
            });
          }
        },
        async exportTimelinePngSequence(params) {
          const projectId = latestProjectIdRef.current;
          if (!projectId) return null;
          const outcome = await commands.exportTimelinePngSequence({
            projectId,
            outputDir: params.outputDir,
            prefix: params.prefix,
            startNumber: params.startNumber,
            padWidth: params.padWidth,
            transparentBackground: params.transparentBackground,
          });
          return {
            frameCount: outcome.frameCount,
            exportedPaths: outcome.exportedPaths,
          };
        },
      });
      return () => {
        presetStoreActions.setIpcBridge(null);
        photoProActions.setRetouchIpcBridge(null);
        proEditsStoreActions.setIpcBridge(null);
        trimPathStoreActions.setIpcBridge(null);
        trackMatteStoreActions.setIpcBridge(null);
        particleStoreActions.setIpcBridge(null);
        depthCameraStoreActions.setIpcBridge(null);
        imageSequenceStoreActions.setIpcBridge(null);
      };
    }
    presetStoreActions.setIpcBridge(null);
    photoProActions.setRetouchIpcBridge(null);
    trimPathStoreActions.setIpcBridge(null);
    trackMatteStoreActions.setIpcBridge(null);
    particleStoreActions.setIpcBridge(null);
    depthCameraStoreActions.setIpcBridge(null);
    imageSequenceStoreActions.setIpcBridge(null);
    proEditsStoreActions.setIpcBridge({
      async upsertAdjustmentClip() {
        syncAdjustmentClipsToTimelineRef.current?.(
          getProEditsState().adjustmentClips.map(adjustmentClipSpecToDto),
        );
      },
      async removeAdjustmentClip() {
        syncAdjustmentClipsToTimelineRef.current?.(
          getProEditsState().adjustmentClips.map(adjustmentClipSpecToDto),
        );
      },
    });
    return () => {
      proEditsStoreActions.setIpcBridge(null);
    };
  }, [studio.clientMode]);

  // Hydrate GUI proEditsStore adjustment clips when switching projects that already contain saved adjustmentClips
  const lastHydratedAdjustmentProjectRef = useRef<string | null>(null);
  useEffect(() => {
    const projectId = studio.project?.id ?? null;
    if (!projectId) return;
    if (lastHydratedAdjustmentProjectRef.current === projectId) return;
    lastHydratedAdjustmentProjectRef.current = projectId;
    const saved = studio.timeline?.adjustmentClips ?? [];
    if (saved.length > 0) {
      proEditsStoreActions.hydrateAdjustmentClips(saved.map(adjustmentClipDtoToSpec));
    }
  }, [studio.project?.id, studio.timeline?.adjustmentClips]);

  // Keep Photo retouch sync context aligned with active project & selected layer
  const fallbackLayerId =
    studio.selectedLayerId ?? studio.project?.layers[studio.project.layers.length - 1]?.id ?? null;
  useEffect(() => {
    photoProActions.setRetouchSyncContext({
      enabled: studio.clientMode === "tauri",
      projectId: studio.project?.id ?? null,
      selectedLayerId: fallbackLayerId,
      canvasWidth: projectSettings.width,
      canvasHeight: projectSettings.height,
    });
  }, [
    fallbackLayerId,
    projectSettings.height,
    projectSettings.width,
    studio.clientMode,
    studio.project?.id,
  ]);

  const handleExecuteActionMacroStep = useCallback(
    async (step: MacroActionStep) => {
      const readNum = (key: string, fallback: number): number => {
        const val = step.params[key];
        return typeof val === "number" && Number.isFinite(val) ? val : fallback;
      };

      switch (step.kind) {
        case "photo_color_grade": {
          if (!studio.project) {
            return { status: "skipped" as const, messageJa: "写真プロジェクトが未選択です" };
          }
          const current = studio.project.masterAdjustment;
          await studio.applyMasterAdjustment({
            ...current,
            exposure: readNum("exposure", current.exposure ?? 0),
            contrast: readNum("contrast", current.contrast ?? 0),
            saturation: readNum("saturation", current.saturation ?? 0),
            temperature: readNum("temperature", current.temperature ?? 0),
          });
          return { status: "applied" as const };
        }

        case "photo_smart_filter": {
          const projectId = studio.project?.id ?? null;
          const rawFilter = typeof step.params.filter === "string" ? step.params.filter : "sharpen";
          const filterKind: SmartFilterKind =
            rawFilter === "denoise"
              ? "denoise"
              : rawFilter === "film_grain"
                ? "film_grain"
                : rawFilter === "vignette"
                  ? "vignette"
                  : rawFilter === "tilt_shift"
                    ? "tilt_shift"
                    : rawFilter === "halftone"
                      ? "halftone"
                      : rawFilter === "chromatic_aberration"
                        ? "chromatic_aberration"
                        : "unsharp_mask";
          const stack = photoProActions.addSmartFilter(filterKind, projectId);
          const added = stack.filters[stack.filters.length - 1];
          if (added) {
            if (added.kind === "unsharp_mask") {
              photoProActions.updateSmartFilter(
                {
                  ...added,
                  params: {
                    ...added.params,
                    amount: readNum("amount", added.params.amount),
                    radius: readNum("radius", added.params.radius),
                    threshold: readNum("threshold", added.params.threshold),
                  },
                },
                projectId,
              );
            } else if (added.kind === "denoise") {
              photoProActions.updateSmartFilter(
                {
                  ...added,
                  params: {
                    ...added.params,
                    strength: readNum("strength", added.params.strength),
                    spatialRadius: readNum("spatialRadius", added.params.spatialRadius),
                  },
                },
                projectId,
              );
            } else if (added.kind === "film_grain") {
              photoProActions.updateSmartFilter(
                {
                  ...added,
                  params: {
                    ...added.params,
                    amount: readNum("amount", added.params.amount),
                    size: readNum("size", added.params.size),
                    monochrome:
                      typeof step.params.monochrome === "boolean"
                        ? step.params.monochrome
                        : added.params.monochrome,
                  },
                },
                projectId,
              );
            } else if (added.kind === "vignette") {
              photoProActions.updateSmartFilter(
                {
                  ...added,
                  params: {
                    ...added.params,
                    amount: readNum("amount", added.params.amount),
                    midpoint: readNum("midpoint", added.params.midpoint),
                    feather: readNum("feather", added.params.feather),
                  },
                },
                projectId,
              );
            }
          }
          return { status: "applied" as const };
        }

        case "photo_layer_style": {
          if (!fallbackLayerId) {
            return { status: "skipped" as const, messageJa: "対象レイヤーが見つかりません" };
          }
          const presetParam = typeof step.params.preset === "string" ? step.params.preset : null;
          const knownPresets = new Set<LayerStylePresetId>([
            "youtube-punch-title",
            "neon-cyber-glow",
            "gold-metallic-emboss",
            "sticker-cutout",
            "editorial-soft-shadow",
          ]);
          if (presetParam && knownPresets.has(presetParam as LayerStylePresetId)) {
            photoProActions.applyLayerStylePresetToLayer(
              fallbackLayerId,
              presetParam as LayerStylePresetId,
            );
          } else {
            const styleKind =
              typeof step.params.style === "string" ? step.params.style : "drop_shadow";
            if (styleKind === "stroke") {
              photoProActions.updateLayerStyleEffectForLayer(fallbackLayerId, "stroke", {
                enabled: true,
                sizePx: readNum("strokeSizePx", 6),
                colorHex:
                  typeof step.params.strokeColor === "string" ? step.params.strokeColor : "#ffffff",
              });
            } else if (styleKind === "outer_glow") {
              photoProActions.updateLayerStyleEffectForLayer(fallbackLayerId, "outerGlow", {
                enabled: true,
                blurPx: readNum("glowBlurPx", 18),
                colorHex:
                  typeof step.params.glowColor === "string" ? step.params.glowColor : "#ffe08a",
              });
            } else {
              photoProActions.updateLayerStyleEffectForLayer(fallbackLayerId, "dropShadow", {
                enabled: true,
                opacity: readNum("shadowOpacity", 0.78),
              });
            }
          }
          return { status: "applied" as const };
        }

        case "timeline_preset": {
          const presetId = typeof step.params.presetId === "string" ? step.params.presetId : null;
          if (!presetId) {
            return { status: "skipped" as const, messageJa: "適用するプリセットが未指定です" };
          }
          const preset = presetStoreActions.getPreset(presetId) ?? findBuiltinPreset(presetId);
          if (!preset) {
            return { status: "skipped" as const, messageJa: "該当プリセットが見つかりません" };
          }
          await studio.applyCreativePreset?.(preset);
          return { status: "applied" as const };
        }

        case "timeline_color_look": {
          const adjustment = {
            exposure: readNum("exposure", 0),
            contrast: readNum("contrast", 0),
            highlights: 0,
            shadows: 0,
            saturation: readNum("saturation", 0),
            temperature: readNum("temperature", 0),
            tint: 0,
          };
          if (activeStudioMode === "timeline" && studio.selectedClipId) {
            await studio.updateSelectedClipAdjustment(adjustment);
            return { status: "applied" as const };
          }
          if (studio.project) {
            await studio.applyMasterAdjustment({
              ...studio.project.masterAdjustment,
              ...adjustment,
            });
            return { status: "applied" as const };
          }
          return { status: "skipped" as const, messageJa: "色調の適用対象がありません" };
        }

        case "subtitle_style": {
          const styleKey = typeof step.params.style === "string" ? step.params.style : "punch";
          const presetId =
            typeof step.params.presetId === "string"
              ? step.params.presetId
              : styleKey === "cinema"
                ? "builtin_subtitle_cinematic_thin"
                : styleKey === "vlog"
                  ? "builtin_subtitle_standard_bottom"
                  : "builtin_subtitle_emphasis_box";
          const preset = presetStoreActions.getPreset(presetId) ?? findBuiltinPreset(presetId);
          if (!preset) {
            return { status: "skipped" as const, messageJa: "字幕スタイルが見つかりません" };
          }
          await studio.applyCreativePreset?.(preset);
          return { status: "applied" as const };
        }
      }
    },
    [activeStudioMode, fallbackLayerId, studio],
  );

  const activePresetTargetLabel =
    activeStudioMode === "photo"
      ? "適用先: Photo 色調・切り抜き・エフェクト"
      : activeStudioMode === "audio"
        ? `適用先: Fairlight 音響プリセット (${activeAudioTarget.label})`
        : activeStudioMode === "scene3d"
          ? "3D 画面: 閲覧・調整専用（適用は Photo / Timeline 画面）"
          : activeStudioMode === "storyboard"
            ? "絵コンテ画面: タイムライン反映後に本編へ適用"
            : activeStudioMode === "bible"
              ? "設定資料画面: 作品・シリーズの決まりと見本を整理"
              : studio.selectedClipId
                ? "適用先: Timeline 選択クリップ / 字幕 / 音響"
                : "適用先: Timeline 先頭クリップ / 字幕 / 音響";

  const effectiveWidth = hasCustomProjectSettings
    ? projectSettings.width
    : (studio.project?.canvas.width ?? studio.timeline?.width ?? projectSettings.width);
  const effectiveHeight = hasCustomProjectSettings
    ? projectSettings.height
    : (studio.project?.canvas.height ?? studio.timeline?.height ?? projectSettings.height);
  const effectiveFps = hasCustomProjectSettings
    ? projectSettings.fps
    : (studio.timeline?.fps ?? studio.project?.canvas.fps ?? projectSettings.fps);

  const exportStudio = useMemo(
    () => buildExportStudioController(studio, projectSettings, hasCustomProjectSettings),
    [hasCustomProjectSettings, projectSettings, studio],
  );

  const exportIoRangeMs = useMemo(() => {
    const { inMs, outMs } = timelineEditing.inOutRange;
    if (inMs === null && outMs === null) return null;
    return { inPointMs: inMs, outPointMs: outMs };
  }, [timelineEditing.inOutRange]);

  const scene3dBackgroundUrl = useMemo(() => resolveScene3DBackgroundPreviewUrl(studio), [studio]);

  const handleCapture3DCompositeFrame = useCallback(
    (dataUrl: string) => {
      const nextSeq = captured3DSeqRef.current + 1;
      captured3DSeqRef.current = nextSeq;
      void materializeCaptured3DCompositeFrame({
        dataUrl,
        width: effectiveWidth,
        height: effectiveHeight,
        sequenceNumber: nextSeq,
        destination: "photo",
        studio,
      })
        .then((asset) => {
          if (!asset) {
            recoveryStoreActions.pushToast({
              severity: "warning",
              title: "3D 合成フレーム取得エラー",
              message: "有効な画像フレームを取得できませんでした。",
            });
            return;
          }
          setCaptured3DFrames((prev) => [asset, ...prev].slice(0, 8));
          historyStore.pushEntry({
            label: `3D 透過合成レイヤーを取り込み (${asset.name})`,
            workspace: "scene3d",
            summary: `${asset.width}×${asset.height} PNG レイヤー追加`,
            snapshot: buildHistorySnapshot({ studioMode: "scene3d" }),
          });
          recoveryStoreActions.pushToast({
            severity: "success",
            title: "Photo へレイヤー追加しました",
            message: `「${asset.name}」(${asset.width}×${asset.height}) を Photo レイヤーへ追加しました。`,
          });
        })
        .catch((err) => {
          recoveryStoreActions.pushToast({
            severity: "error",
            title: "Photo への追加に失敗しました",
            message: err instanceof Error ? err.message : "フレームの取り込みに失敗しました",
            autoDismissMs: null,
          });
        });
    },
    [buildHistorySnapshot, effectiveHeight, effectiveWidth, historyStore, studio],
  );

  const handleSend3DCompositeToTimeline = useCallback(
    (dataUrl: string) => {
      const nextSeq = captured3DSeqRef.current + 1;
      captured3DSeqRef.current = nextSeq;
      const durationMs = Math.max(1000, getScene3DState().timelineDurationMs || 5000);
      void materializeCaptured3DCompositeFrame({
        dataUrl,
        width: effectiveWidth,
        height: effectiveHeight,
        sequenceNumber: nextSeq,
        destination: "timeline",
        durationMs,
        studio,
      })
        .then((asset) => {
          if (!asset) {
            recoveryStoreActions.pushToast({
              severity: "warning",
              title: "3D カット取得エラー",
              message: "有効な画像フレームを取得できませんでした。",
            });
            return;
          }
          setCaptured3DFrames((prev) => [asset, ...prev].slice(0, 8));
          historyStore.pushEntry({
            label: `3D カットをタイムライン / 素材へ追加 (${asset.name})`,
            workspace: "scene3d",
            summary: `${asset.width}×${asset.height} · ${(durationMs / 1000).toFixed(1)}s クリップ追加`,
            snapshot: buildHistorySnapshot({ studioMode: "scene3d" }),
          });
          recoveryStoreActions.pushToast({
            severity: "success",
            title: "タイムライン / 素材へ追加しました",
            message: `「${asset.name}」(${asset.width}×${asset.height}) を素材一覧と動画タイムラインへ追加しました。`,
          });
        })
        .catch((err) => {
          recoveryStoreActions.pushToast({
            severity: "error",
            title: "タイムラインへの追加に失敗しました",
            message: err instanceof Error ? err.message : "タイムラインへの追加に失敗しました",
            autoDismissMs: null,
          });
        });
    },
    [buildHistorySnapshot, effectiveHeight, effectiveWidth, historyStore, studio],
  );

  const handleSyncStoryboardToTimeline = useCallback(
    async (cuts: readonly StoryboardCut[]) => {
      const result = await studio.syncStoryboardCutsToTimeline?.(cuts);
      if (!result) return null;
      historyStore.pushEntry({
        label: `絵コンテを本編タイムラインへ反映 (${result.syncedCutCount} カット)`,
        workspace: "timeline",
        summary: `合計 ${(result.totalDurationMs / 1000).toFixed(1)}秒 · 字幕 ${result.syncedSubtitleCount} 件`,
        snapshot: buildHistorySnapshot({
          studioMode: "storyboard",
          timeline: result.timeline,
        }),
      });
      recoveryStoreActions.pushToast({
        severity: "success",
        title: "本編タイムラインへ反映しました",
        message: `絵コンテ ${result.syncedCutCount} カット（合計 ${(result.totalDurationMs / 1000).toFixed(1)}秒）と字幕 ${result.syncedSubtitleCount} 件を同期しました。`,
      });
      return result;
    },
    [buildHistorySnapshot, historyStore, studio],
  );

  const storyboardLayout = useMemo(
    () => computeStoryboardTimelineLayout(storyboardState.session.cuts),
    [storyboardState.session.cuts],
  );

  const visibleWorldBibleCount = useMemo(
    () =>
      worldBibleState.entries.filter((entry) =>
        isEntryVisibleInContext(entry, activeWorldBibleContext),
      ).length,
    [activeWorldBibleContext, worldBibleState.entries],
  );

  const handleOpenAssetLibraryFromBible = useCallback((assetId?: string | null) => {
    if (assetId) {
      assetLibraryActions.selectEntry(assetId);
    }
    setAssetLibraryOpen(true);
  }, []);

  const handleOpenBibleEntryFromLibrary = useCallback(
    (entryId: string) => {
      worldBibleActions.selectEntry(entryId);
      setAssetLibraryOpen(false);
      handleSelectStudioMode("bible");
    },
    [handleSelectStudioMode],
  );

  const shortcutPlatform = isMacShortcutPlatform() ? "mac" : "win";

  return (
    <div
      data-testid="app-window-frame"
      className={`relative flex h-full w-full flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)] ${
        activeWindowChrome.config.showOuterFrameBorder
          ? "border border-[var(--border-default)]"
          : ""
      }`}
    >
      {activeWindowChrome.config.showCustomResizeHandles && (
        <WindowResizeHandles onStartResize={activeWindowChrome.startResize} />
      )}
      <TopBar
        studio={studio}
        windowChrome={activeWindowChrome}
        activeStudioMode={activeStudioMode}
        onSelectStudioMode={handleSelectStudioMode}
        historyPanelOpen={historyPanelOpen}
        onToggleHistoryPanel={handleToggleHistoryPanel}
        historyStepCount={historySummary.totalCount}
        historyCanUndo={
          activeStudioMode === "storyboard"
            ? storyboardState.session.past.length > 0 || historySummary.canUndo
            : activeStudioMode === "bible"
              ? worldBibleState.past.length > 0 || historySummary.canUndo
              : historySummary.canUndo
        }
        historyCanRedo={
          activeStudioMode === "storyboard"
            ? storyboardState.session.future.length > 0 || historySummary.canRedo
            : activeStudioMode === "bible"
              ? worldBibleState.future.length > 0 || historySummary.canRedo
              : historySummary.canRedo
        }
        onHistoryUndo={handleUnifiedUndo}
        onHistoryRedo={handleUnifiedRedo}
        projectSettings={{
          width: effectiveWidth,
          height: effectiveHeight,
          fps: effectiveFps,
          colorSpace: projectSettings.colorSpace,
          audioSampleRateHz: projectSettings.audioSampleRateHz,
        }}
        onOpenProjectSettings={() => setProjectSettingsOpen(true)}
        assetLibraryOpen={assetLibraryOpen}
        onOpenAssetLibrary={() => setAssetLibraryOpen(true)}
      />

      {/* Main 4-Workspace Area + Dockable Presets & Unified History Drawers */}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {activeStudioMode === "photo" ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <PhotoOptionBar studio={studio} />

            <div className="flex min-h-0 flex-1 overflow-hidden">
              <PhotoToolBar studio={studio} />
              <PhotoViewport studio={studio} />

              {/* Right Dock (RGB Histogram + Inspector + Layers) */}
              {!studio.docksHidden && (
                <aside
                  aria-label="Photo 右ドック"
                  className={`flex ${rightDockWidthClass} shrink-0 flex-col overflow-hidden border-l border-[var(--border-default)] bg-[var(--bg-panel)]`}
                >
                  {isCompact ? (
                    <>
                      <div className="grid h-[28px] shrink-0 grid-cols-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] text-[11px]">
                        <button
                          type="button"
                          onClick={() => setCompactPhotoTab("adjust")}
                          className={`font-medium ${
                            compactPhotoTab === "adjust"
                              ? "border-b-2 border-[var(--accent-focus)] text-[var(--text-primary)]"
                              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          調整・クロップ
                        </button>
                        <button
                          type="button"
                          onClick={() => setCompactPhotoTab("layers")}
                          className={`font-medium ${
                            compactPhotoTab === "layers"
                              ? "border-b-2 border-[var(--accent-focus)] text-[var(--text-primary)]"
                              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          レイヤー ({studio.project?.layers.length ?? 0})
                        </button>
                      </div>
                      {compactPhotoTab === "adjust" ? (
                        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                          <RgbHistogram
                            histogram={studio.histogram}
                            compact
                            diagnostic={photoHistogramDiagnostic}
                            onRetry={() => photoProActions.requestPreviewReload()}
                          />
                          <PhotoInspector studio={studio} />
                        </div>
                      ) : (
                        <LayersPanel studio={studio} />
                      )}
                    </>
                  ) : (
                    <>
                      <RgbHistogram
                        histogram={studio.histogram}
                        compact={studio.density === "laptop"}
                        collapsible
                        defaultCollapsed={studio.density === "laptop"}
                        diagnostic={photoHistogramDiagnostic}
                        onRetry={() => photoProActions.requestPreviewReload()}
                      />
                      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                        <div
                          className={`flex min-h-0 flex-col overflow-hidden ${
                            studio.density === "laptop" ? "flex-[58]" : "flex-[56]"
                          }`}
                        >
                          <PhotoInspector studio={studio} />
                        </div>
                        <div
                          className={`flex min-h-[240px] flex-col overflow-hidden ${
                            studio.density === "laptop" ? "flex-[42]" : "flex-[44]"
                          }`}
                        >
                          <LayersPanel studio={studio} />
                        </div>
                      </div>
                    </>
                  )}
                </aside>
              )}
            </div>
          </div>
        ) : activeStudioMode === "timeline" ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {/* Upper 3-Pane: Media Pool | Program Monitor | Inspector */}
            <div className="flex min-h-0 flex-[54] overflow-hidden">
              {isCompact ? (
                <>
                  {/* Compact 32px left drawer rail */}
                  <div className="flex w-[32px] shrink-0 flex-col items-center gap-1 border-r border-[var(--border-default)] bg-[var(--bg-surface)] py-1.5">
                    <button
                      type="button"
                      aria-label="メディアプールを表示"
                      aria-pressed={studio.compactDrawer === "media"}
                      onClick={() => studio.setCompactDrawer("media")}
                      title="メディアプール"
                      className={`flex h-6 w-6 items-center justify-center rounded-[2px] ${
                        studio.compactDrawer === "media"
                          ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                          : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <FolderOpen className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label="インスペクタを表示"
                      aria-pressed={studio.compactDrawer === "inspector"}
                      onClick={() => studio.setCompactDrawer("inspector")}
                      title="インスペクタ"
                      className={`flex h-6 w-6 items-center justify-center rounded-[2px] ${
                        studio.compactDrawer === "inspector"
                          ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                          : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      }`}
                    >
                      <SlidersHorizontal className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  {studio.compactDrawer === "media" && <MediaPool studio={studio} />}
                  <ProgramMonitor studio={studio} />
                  {studio.compactDrawer === "inspector" && <TimelineInspector studio={studio} />}
                </>
              ) : (
                <>
                  <MediaPool studio={studio} />
                  <ProgramMonitor studio={studio} />
                  <TimelineInspector studio={studio} />
                </>
              )}
            </div>

            {/* Lower Multi-Track Timeline */}
            <div className="flex min-h-[210px] flex-[46] flex-col overflow-hidden">
              <MultiTrackTimeline studio={studio} modalOpen={anyStudioModalOpen} />
            </div>
          </div>
        ) : activeStudioMode === "audio" ? (
          <div
            data-testid="audio-studio-workspace"
            className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]"
          >
            <FairlightRackPanel
              projectId={activeProjectId ?? undefined}
              chain={activeAudioChain}
              onChange={handleAudioChainChange}
              onVoiceCleanupChange={(trackId, nextState) => {
                void studio.syncTrackVoiceCleanup?.(
                  trackId,
                  nextState?.spec ?? null,
                  nextState?.bypassCompare ?? false,
                );
              }}
              targetLabel={activeAudioTarget.label}
              targetOptions={audioTargets}
              selectedTargetId={activeAudioTarget.id}
              onSelectTargetId={setSelectedAudioTargetId}
              boundClipSyncStatus={boundClipSyncStatus}
              clipCrossfade={activeClipCrossfade}
              onClipCrossfadeChange={handleClipCrossfadeChange}
              sampleRateLabel={`${(projectSettings.audioSampleRateHz / 1000).toFixed(1)} kHz`}
              mixPresetLabel={audioMixPresetLabel(studio.timeline?.activeMixPreset ?? "full_mix")}
              durationMs={activeAudioTarget.durationMs}
              view={fairlightSession.activeView}
              onViewChange={(nextView) =>
                fairlightStudioActions.setActiveView(activeProjectId, nextView)
              }
              section={fairlightSession.activeSection}
              onSectionChange={(nextSection) =>
                fairlightStudioActions.setActiveSection(activeProjectId, nextSection)
              }
              selectedMixerStripId={fairlightSession.selectedStripId}
              onSelectedMixerStripIdChange={(stripId) =>
                fairlightStudioActions.setSelectedStripId(activeProjectId, stripId)
              }
              ipcDrawerOpen={fairlightSession.ipcDrawerOpen}
              onIpcDrawerOpenChange={(open) =>
                fairlightStudioActions.setIpcDrawerOpen(activeProjectId, open)
              }
              mixerState={effectiveFairlightMixerState}
              onMixerStateChange={handleFairlightMixerStateChange}
              mixerTracks={effectiveFairlightMixerState.tracks}
              loudnessStandardId={fairlightSession.masteringStandardId}
              onLoudnessStandardChange={handleSelectLoudnessStandard}
              activeMasteringPresetId={fairlightSession.activeMasteringPresetId}
              onApplyMasteringPreset={handleApplyMasteringPreset}
              masteringAbCompareMode={fairlightSession.masteringAbCompare.mode}
              onToggleMasteringAbCompare={handleToggleMasteringAbCompare}
              onAutoLoudnessNormalize={handleAutoLoudnessNormalize}
              lastNormalizeDeltaDb={fairlightSession.lastNormalizeDeltaDb}
              lastNormalizeCeilingLimited={fairlightSession.lastNormalizeCeilingLimited}
              speechRanges={timelineSpeechRanges}
              volumeAutomationPoints={activeVolumeAutomation?.points}
              onVolumeAutomationPointsChange={handleVolumeAutomationPointsChange}
              duckingCurveOptions={activeVolumeAutomation?.duckingOptions}
              onDuckingCurveOptionsChange={handleDuckingCurveOptionsChange}
              isPlaying={studio.isPlaying}
              onAddAudioTrack={(kind) => void studio.addTrack(kind ?? "audio_ambient")}
              compact={isCompact}
              className="min-h-0 flex-1 rounded-none border-0"
            />
          </div>
        ) : activeStudioMode === "storyboard" ? (
          <StoryboardWorkspace
            projectId={activeProjectId}
            fps={effectiveFps}
            mediaPool={studio.mediaPool}
            mediaThumbUrls={studio.mediaThumbUrls}
            onSyncToTimeline={handleSyncStoryboardToTimeline}
            onOpenTimelineWorkspace={() => handleSelectStudioMode("timeline")}
          />
        ) : activeStudioMode === "bible" ? (
          <WorldBibleWorkspace
            context={activeWorldBibleContext}
            timeline={studio.timeline}
            onOpenAssetLibrary={handleOpenAssetLibraryFromBible}
          />
        ) : (
          <div
            data-testid="scene3d-studio-workspace"
            className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]"
          >
            <Scene3DStudioPanel
              backgroundImageUrl={scene3dBackgroundUrl}
              onCaptureCompositeFrame={handleCapture3DCompositeFrame}
              onSendToTimeline={handleSend3DCompositeToTimeline}
              onSaveModelToAssetLibrary={(payload: Scene3DAssetLibraryHandoff) => {
                assetLibraryActions.openRegisterFormWithPrefill({
                  kind: payload.kind,
                  title: payload.title,
                  sourcePath: payload.sourcePath,
                  tagsText: payload.tagsText,
                  styleSummary: payload.styleSummary,
                  qualityNotes: payload.qualityNotes,
                  rating: payload.diagnostics.degenerateTriangleCount === 0 ? 5 : 4,
                });
                setAssetLibraryOpen(true);
              }}
              className="min-h-0 flex-1 rounded-none border-0"
            />
            {captured3DFrames.length > 0 && (
              <div
                data-testid="scene3d-captured-composite-bar"
                className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px]"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <img
                    src={captured3DFrames[0].dataUrl}
                    alt={captured3DFrames[0].name}
                    className="h-7 w-11 shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] object-contain"
                  />
                  <div className="min-w-0">
                    <div className="truncate font-medium text-[var(--text-primary)]">
                      {captured3DFrames[0].name}
                    </div>
                    <div className="text-[10px] tabular-nums text-[var(--text-secondary)]">
                      {captured3DFrames[0].width}×{captured3DFrames[0].height} PNG ·{" "}
                      {captured3DFrames[0].destination === "timeline"
                        ? "タイムライン / 素材追加済み"
                        : "Photo レイヤー追加済み"}
                      （保持 {captured3DFrames.length} 件）
                    </div>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="scene3d-open-captured-in-photo"
                    onClick={() => handleSelectStudioMode("photo")}
                    className="flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <ImageIcon className="h-3 w-3" />
                    <span>Photo で編集</span>
                  </button>
                  <button
                    type="button"
                    data-testid="scene3d-open-captured-in-timeline"
                    onClick={() => handleSelectStudioMode("timeline")}
                    className="flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 text-[10px] font-medium text-[var(--tone-amber-fg)] hover:bg-[var(--tone-amber-bg-hover)]"
                  >
                    <Film className="h-3 w-3" />
                    <span>Timeline で編集</span>
                  </button>
                  <a
                    data-testid="scene3d-download-captured-png"
                    href={captured3DFrames[0].dataUrl}
                    download={`${captured3DFrames[0].name}.png`}
                    className="flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    <Download className="h-3 w-3" />
                    <span>PNG 保存</span>
                  </a>
                  <button
                    type="button"
                    aria-label="3D 合成プレビュー帯を閉じる"
                    onClick={() => setCaptured3DFrames([])}
                    className="flex h-[22px] w-[22px] items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {studio.presetsPanelOpen && (
          <aside
            data-testid="presets-studio-drawer"
            aria-label="プリセット・独自マクロパネル"
            className="absolute inset-y-0 right-0 z-40 flex w-full max-w-full flex-col border-l border-[var(--border-default)] bg-[var(--bg-panel)] shadow-2xl sm:w-[min(840px,94vw)]"
          >
            <div className="flex h-[30px] shrink-0 items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11px]">
              <div className="flex min-w-0 items-center gap-2">
                <SlidersHorizontal
                  className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]"
                  strokeWidth={1.6}
                />
                <span className="shrink-0 font-semibold text-[var(--text-primary)]">
                  プリセット / 独自マクロ
                </span>
                <span className="truncate rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0 text-[10px] text-[var(--text-secondary)]">
                  {activePresetTargetLabel}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <span className="hidden rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1 py-0 text-[10px] text-[var(--text-muted)] sm:inline">
                  Shift+P / Esc
                </span>
                <button
                  type="button"
                  data-testid="presets-drawer-close"
                  aria-label="プリセットパネルを閉じる"
                  onClick={() => studio.setPresetsPanelOpen?.(false)}
                  className="flex h-[20px] w-[20px] items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
            <PresetsStudioPanel
              activeStudioMode={
                activeStudioMode === "storyboard"
                  ? "timeline"
                  : activeStudioMode === "bible"
                    ? "photo"
                    : activeStudioMode
              }
              onApplyPreset={(preset) => void studio.applyCreativePreset?.(preset)}
              onExecuteActionStep={handleExecuteActionMacroStep}
              className="min-h-0 flex-1 rounded-none border-0"
            />
          </aside>
        )}

        {historyPanelOpen && (
          <aside
            data-testid="history-studio-drawer"
            aria-label="統合ヒストリーパネルドロワー"
            className="absolute inset-y-0 right-0 z-40 flex w-full max-w-full flex-col border-l border-[var(--border-default)] bg-[var(--bg-panel)] shadow-2xl sm:w-[340px]"
          >
            <div className="flex h-[30px] shrink-0 items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11px]">
              <div className="flex min-w-0 items-center gap-1.5">
                <History
                  className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]"
                  strokeWidth={1.6}
                />
                <span className="truncate font-semibold text-[var(--text-primary)]">
                  統合履歴 / スナップショット
                </span>
              </div>
              <button
                type="button"
                data-testid="history-drawer-close"
                aria-label="履歴パネルを閉じる"
                onClick={() => setHistoryPanelOpen(false)}
                className="flex h-[20px] w-[20px] items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <HistoryPanel
              store={historyStore}
              onApplyEntry={handleApplyHistoryEntry}
              shortcutPlatform={shortcutPlatform}
              projectId={activeProjectId ?? "default"}
              activeWorkspace={toHistoryWorkspaceKind(activeStudioMode)}
              getCurrentSnapshotPayload={getCurrentProjectSnapshotPayload}
              onRestoreProjectSnapshot={handleRestoreProjectSnapshot}
              className="min-h-0 flex-1"
            />
          </aside>
        )}
      </div>

      {/* Bottom 22px Micro Status Bar */}
      <footer className="flex h-[22px] shrink-0 items-center justify-between gap-3 border-t border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[10px] text-[var(--text-secondary)] tabular-nums">
        <div className="flex min-w-0 items-center gap-3 overflow-hidden">
          {activeStudioMode === "photo" ? (
            <>
              <span className="shrink-0">
                {studio.project ? `${effectiveWidth} × ${effectiveHeight} px · 32bit 高精度` : "—"}
              </span>
              <span className="shrink-0 text-[var(--text-muted)]">|</span>
              <span className="shrink-0">
                ズーム: {studio.fitMode ? "Fit" : `${Math.round(studio.zoom * 100)}%`}
              </span>
              <span className="shrink-0 text-[var(--text-muted)]">|</span>
              <span data-testid="photo-statusbar-tool" className="shrink-0">
                ツール: {formatPhotoStatusBarToolLabel(photoExtendedTool ?? studio.activeTool)}
              </span>
              {studio.cursorInfo && (
                <>
                  <span className="hidden shrink-0 text-[var(--text-muted)] md:inline">|</span>
                  <span className="hidden shrink-0 md:inline">
                    X:{studio.cursorInfo.x} Y:{studio.cursorInfo.y} RGBA(
                    {studio.cursorInfo.rgba.join(",")})
                  </span>
                </>
              )}
            </>
          ) : activeStudioMode === "audio" ? (
            <>
              <span className="shrink-0">Fairlight DSP · {activeAudioTarget.label}</span>
              <span className="shrink-0 text-[var(--text-muted)]">|</span>
              <span className="shrink-0">
                {(projectSettings.audioSampleRateHz / 1000).toFixed(1)} kHz · 6-Band EQ / Dynamics /
                FX
              </span>
            </>
          ) : activeStudioMode === "storyboard" ? (
            <>
              <span className="shrink-0">絵コンテ / アニマティック</span>
              <span className="shrink-0 text-[var(--text-muted)]">|</span>
              <span className="shrink-0">
                {storyboardLayout.cutCount} カット · 合計{" "}
                {formatDurationSecondsAndFrames(storyboardLayout.totalDurationMs, effectiveFps)}
              </span>
              <span className="shrink-0 text-[var(--text-muted)]">|</span>
              <span className="shrink-0">
                出力基準: {effectiveWidth}×{effectiveHeight} · {effectiveFps}fps
              </span>
            </>
          ) : activeStudioMode === "bible" ? (
            <>
              <span className="shrink-0">設定資料 / ワールドバイブル</span>
              <span className="shrink-0 text-[var(--text-muted)]">|</span>
              <span className="shrink-0">表示中の設定 {visibleWorldBibleCount} 件</span>
              <span className="shrink-0 text-[var(--text-muted)]">|</span>
              <span className="shrink-0">
                {activeWorldBibleContext.seriesId
                  ? `シリーズ: ${activeWorldBibleContext.seriesTitle || activeWorldBibleContext.seriesId}`
                  : "単発作品スコープ"}
              </span>
            </>
          ) : activeStudioMode === "scene3d" ? (
            <>
              <span className="shrink-0">3Dスタジオ</span>
              <span className="shrink-0 text-[var(--text-muted)]">|</span>
              <span className="shrink-0">
                出力解像度: {effectiveWidth}×{effectiveHeight} · {effectiveFps}fps
              </span>
              <span className="shrink-0 text-[var(--text-muted)]">|</span>
              <span className="shrink-0">色域: {projectSettings.colorSpace.toUpperCase()}</span>
            </>
          ) : (
            <>
              <span className="shrink-0">
                {studio.timeline
                  ? `${effectiveWidth} × ${effectiveHeight} · ${formatRationalFpsLabel(
                      resolveRationalFps(
                        effectiveFps,
                        studio.timeline.fpsNum,
                        studio.timeline.fpsDen,
                      ),
                      Boolean(studio.timeline.dropFrameTimecode),
                    )}`
                  : "—"}
              </span>
              <span className="shrink-0 text-[var(--text-muted)]">|</span>
              <span className="shrink-0">
                総尺:{" "}
                {studio.timeline
                  ? formatTimecode(
                      studio.timeline.totalDurationMs,
                      effectiveFps,
                      resolveRationalFps(
                        effectiveFps,
                        studio.timeline.fpsNum,
                        studio.timeline.fpsDen,
                      ),
                      Boolean(studio.timeline.dropFrameTimecode),
                    )
                  : "00:00:00:00"}
              </span>
              <span className="shrink-0 text-[var(--text-muted)]">|</span>
              <span className="shrink-0">
                ミックス: {audioMixPresetLabel(studio.timeline?.activeMixPreset ?? "full_mix")}
              </span>
            </>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2 truncate">
          <span
            className={`truncate ${
              studio.lastError ? "text-[var(--btn-danger-fg)]" : "text-[var(--text-muted)]"
            }`}
          >
            {studio.statusMessage}
          </span>
          {recovery.lastAutosavedAtIso && studio.isDirty && (
            <>
              <span className="text-[var(--text-muted)]">·</span>
              <span
                data-testid="footer-autosave-indicator"
                title={`自動保存ドラフト更新: ${formatDraftClockLabel(recovery.lastAutosavedAtIso)}`}
                className="shrink-0 text-[var(--status-ok)]"
              >
                自動保存 {formatDraftClockLabel(recovery.lastAutosavedAtIso).slice(0, 5)}
              </span>
            </>
          )}
          <span className="text-[var(--text-muted)]">·</span>
          <span className="text-[var(--text-secondary)]">rev.{studio.project?.revision ?? 0}</span>
        </div>
      </footer>

      <ExportModal
        studio={exportStudio}
        initialTarget={
          activeStudioMode === "timeline" ||
          activeStudioMode === "audio" ||
          activeStudioMode === "storyboard"
            ? "video"
            : "photo"
        }
        initialRangeMode={
          exportIoRangeMs &&
          exportIoRangeMs.inPointMs !== null &&
          exportIoRangeMs.outPointMs !== null &&
          exportIoRangeMs.outPointMs > exportIoRangeMs.inPointMs
            ? "io_range"
            : "full"
        }
        ioRangeMs={exportIoRangeMs}
        onOpenProjectSettings={() => {
          studio.setExportModalOpen(false);
          setProjectSettingsOpen(true);
        }}
      />
      <ProjectSettingsModal
        open={projectSettingsOpen}
        studio={studio}
        initialSettings={projectSettings}
        onClose={() => setProjectSettingsOpen(false)}
        onApply={handleApplyProjectSettings}
      />
      <SharedAssetLibraryModal
        open={assetLibraryOpen}
        studio={studio}
        onClose={() => setAssetLibraryOpen(false)}
        onOpenBibleEntry={handleOpenBibleEntryFromLibrary}
      />
      <OpenProjectModal
        open={Boolean(studio.openProjectModalOpen)}
        studio={studio}
        onClose={() => studio.setOpenProjectModalOpen?.(false)}
      />
      <SaveProjectModal
        open={Boolean(studio.saveProjectModalOpen)}
        studio={studio}
        onClose={() => studio.setSaveProjectModalOpen?.(false)}
      />
      <TrackMatteStudioModal studio={studio} />
      <StudioOverlays studio={studio} />
    </div>
  );
}
