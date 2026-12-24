import {
  Activity,
  ArrowLeftToLine,
  ArrowRightToLine,
  Bookmark,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  Eye,
  EyeOff,
  FolderOpen,
  Layers,
  Lock,
  Magnet,
  Maximize2,
  Minus,
  MousePointer2,
  Music,
  Plus,
  Scissors,
  SlidersVertical,
  Trash2,
  Ungroup,
  Unlock,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import {
  type PointerEvent,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  attachActiveDragAbortListeners,
  isImeComposingKeyEvent,
  matchesActivePointerId,
  releasePointerCaptureSafely,
  trySetPointerCapture,
} from "../../app/pointerImeGuards";
import {
  DEFAULT_CLIP_TRANSFORM,
  formatTimelineBlendModeLabel,
  formatTrackDisplayName,
  type ProjectAspectPresetId,
  ZERO_CLIP_ADJUSTMENT,
} from "../../app/studioTypes";
import {
  computeDuckingGainAtMs,
  formatRulerLabel,
  isTrackExcludedByMixPreset,
} from "../../app/timecode";
import {
  isStudioBlockingModalOpen,
  type ShortcutKeyboardEventLike,
  type StudioShortcutOptions,
} from "../../app/useStudioShortcuts";
import type { StudioStateController } from "../../app/useStudioState";
import type {
  KeyframeSpecDto,
  SubtitleCueDto,
  TimelineClipDto_Serialize,
  TimelineSnapshotDto_Serialize,
  TimelineTrackDto_Serialize,
} from "../../generated/bindings";
import { findPresetInState } from "../presets/presetStore";
import { recoveryStoreActions } from "../recovery/recoveryStore";
import { AudioMixerPanel, persistClipAudioMix } from "./AudioMixerPanel";
import { CompoundSequenceBar } from "./CompoundSequenceBar";
import { getClipColorTagMeta } from "./clipAttributesTagsEngine";
import {
  resolveProjectClipAttributesTags,
  useClipAttributesTagsStore,
} from "./clipAttributesTagsStore";
import {
  type ActiveEditableContext,
  type CompoundUsageSummary,
  compoundSequenceStoreActions,
  createProjectSequencesState,
  createSequenceFromTimelineSnapshot,
  extractCompoundIdFromClip,
  findNextNonOverlappingStartMs,
  getActiveEditableContext,
  getActiveSequence,
  getCompoundSequenceState,
  getCompoundUsageSummary,
  isCompoundProxyClip,
  type ProjectSequencesState,
  removeClipFromCompound,
  type SequenceClipRef,
  type SequencePresetId,
  updateSequenceTracks,
  useCompoundSequenceState,
} from "./compoundSequenceStore";
import {
  clampKeyframeTimeMs,
  getKeyframePropertyColor,
  getKeyframePropertyMeta,
} from "./keyframeCurveMath";
import { MarkersBeatPanel } from "./MarkersBeatPanel";
import {
  getAudioMixerState,
  notifyShuttleStop,
  resolveClipAudioFade,
  setClipAudioFade,
  useAudioMixerState,
} from "./playbackEngine";
import { formatPreviewCacheStatusLabel, usePreviewCachePlan } from "./previewCacheStore";
import {
  type AdjustmentClipSpec,
  collectTimelineSnapPoints,
  computeSpeedRampSummary,
  findTransitionStyleMeta,
  getVisibleTimelineMarkers,
  mapTransitionStyleToLegacyKind,
  proEditsStoreActions,
  resolveAudioSplitWindow,
  summarizeAdjustmentEffects,
  useProEditsState,
} from "./proEditsStore";
import {
  type ActiveProTrimMode,
  computeRippleTrimPlan,
  computeRollEditPlan,
  computeSlideEditPlan,
  computeSlipEditPlan,
  DEFAULT_MIN_CLIP_DURATION_MS,
  findAdjacentRollPair,
  formatTrimDeltaHud,
  framesToMs,
  getTrimEditModeMeta,
  type ProTrimPlan,
  resolveDefaultRollPairForClip,
  TRIM_EDIT_MODE_OPTIONS,
  type TrimEditMode,
} from "./proTrimEngine";
import { SequenceTimebasePopover } from "./SequenceTimebasePopover";
import { TimelineInterchangeModal } from "./TimelineInterchangeModal";
import {
  clearActiveTimelineDragSession,
  computeDropTimeMs,
  DEFAULT_DROP_SNAP_THRESHOLD_PX,
  hasMediaAssetDragType,
  hasOsFileDragType,
  hasPresetDragType,
  isAssetKindCompatibleWithTrackKind,
  isPresetCompatibleWithTrackKind,
  type MediaAssetDragPayload,
  type PresetDragPayload,
  readMediaAssetDragPayload,
  readPresetDragPayload,
  resolveTargetTrackForVerticalDrag,
  type TrackRowRect,
  VERTICAL_TRACK_DRAG_THRESHOLD_PX,
} from "./timelineDirectDnd";
import {
  applyInOutRangeEditPlanToTracks,
  buildWaveformSvgGeometry,
  type ClipRef,
  collectSubtitleSnapPoints,
  computeBatchMovePlan,
  computeCloseAllTrackGapsPlan,
  computeCloseGapPlan,
  computeFadeHandleDragMs,
  computeInOutRangeEditPlan,
  computeInOutRangeMetrics,
  computeRippleDeletePlan,
  computeRippleTrimToPlayheadPlan,
  computeSubtitleCueMove,
  computeSubtitleCueTrimLeft,
  computeSubtitleCueTrimRight,
  detectAllTimelineGaps,
  detectTrackGaps,
  type InOutRangeEditMode,
  isClipInSelection,
  isTrackLocked,
  MIN_SUBTITLE_CUE_DURATION_MS,
  pruneClipSelection,
  type RippleTrimDirection,
  sampleAudioClipPeaks64,
  selectClipRangeOnTrack,
  splitSubtitleCueAtTime,
  type TimelineGap,
  timelineEditingStoreActions,
  useTimelineEditingSession,
  WAVEFORM_SAMPLE_COUNT,
} from "./timelineEditingMath";
import {
  type BeatGridConfig,
  computeBeatGridTicks,
  findNextMarker,
  findPrevMarker,
  formatMarkerTimecode,
  getMarkerColorMeta,
  type TimelineMarker,
  type TimelineMarkerDraft,
} from "./timelineMarkersBeat";
import {
  getTimelineMarkersState,
  resolveTimelineClipDragSnap,
  resolveTimelineMarkersForProject,
  resolveTimelineScrubSnap,
  timelineMarkersStoreActions,
  useTimelineMarkersState,
} from "./timelineMarkersStore";

export interface MultiTrackTimelineProps {
  studio: StudioStateController;
  modalOpen?: boolean;
  initialMixerOpen?: boolean;
  initialMarkersPanelOpen?: boolean;
  initialTrimMode?: TrimEditMode;
  initialTrimPreviewDeltaMs?: number | null;
}

export interface MultiTrackTimelineShortcutHandlers {
  readonly playheadMs: number;
  readonly rippleDelete: () => void | Promise<void>;
  readonly quickAddMarker: () => void;
  readonly selectTrimMode: (mode: TrimEditMode) => void;
  readonly setInPoint: (timeMs: number) => void;
  readonly setOutPoint: (timeMs: number) => void;
  readonly clearInOutRange: () => void;
  readonly rippleTrimHead?: () => void | Promise<void>;
  readonly rippleTrimTail?: () => void | Promise<void>;
  readonly liftInOutRange?: () => void | Promise<void>;
  readonly extractInOutRange?: () => void | Promise<void>;
  readonly jumpToInPoint?: () => void;
  readonly jumpToOutPoint?: () => void;
}

function isEditableTimelineShortcutTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const maybeEl = target as { tagName?: unknown; isContentEditable?: unknown };
  const tag = typeof maybeEl.tagName === "string" ? maybeEl.tagName.toUpperCase() : "";
  return (
    tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || maybeEl.isContentEditable === true
  );
}

export function handleMultiTrackTimelineKeyDown(
  event: Pick<
    ShortcutKeyboardEventLike,
    | "key"
    | "code"
    | "metaKey"
    | "ctrlKey"
    | "shiftKey"
    | "altKey"
    | "defaultPrevented"
    | "target"
    | "preventDefault"
  > & {
    isComposing?: boolean;
    keyCode?: number;
    nativeEvent?: { isComposing?: boolean; keyCode?: number };
  },
  studio: Pick<StudioStateController, "workspace" | "activeStudioMode" | "exportModalOpen">,
  handlers: MultiTrackTimelineShortcutHandlers,
  options?: Pick<StudioShortcutOptions, "modalOpen">,
): boolean {
  if (event.defaultPrevented) {
    return false;
  }
  if (isImeComposingKeyEvent(event)) {
    return false;
  }
  const effectiveMode = studio.activeStudioMode ?? studio.workspace;
  if (effectiveMode !== "timeline") {
    return false;
  }
  if (isEditableTimelineShortcutTarget(event.target)) {
    return false;
  }
  if (isStudioBlockingModalOpen(studio, options)) {
    return false;
  }

  const key = event.key.toLowerCase();

  if (event.altKey && !event.metaKey && !event.ctrlKey && (key === "x" || event.code === "KeyX")) {
    event.preventDefault();
    handlers.clearInOutRange();
    return true;
  }

  if (
    event.shiftKey &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    (event.key === "Delete" || event.key === "Backspace")
  ) {
    event.preventDefault();
    void handlers.rippleDelete();
    return true;
  }

  if (
    event.shiftKey &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    (key === "i" || event.code === "KeyI") &&
    handlers.jumpToInPoint
  ) {
    event.preventDefault();
    handlers.jumpToInPoint();
    return true;
  }

  if (
    event.shiftKey &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    (key === "o" || event.code === "KeyO") &&
    handlers.jumpToOutPoint
  ) {
    event.preventDefault();
    handlers.jumpToOutPoint();
    return true;
  }

  // Extract In/Out range ('): allow Shift on JIS keyboards where ' is Shift+7
  if (
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    event.key === "'" &&
    handlers.extractInOutRange
  ) {
    event.preventDefault();
    void handlers.extractInOutRange();
    return true;
  }

  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
    return false;
  }

  if (key === "q" && handlers.rippleTrimHead) {
    event.preventDefault();
    void handlers.rippleTrimHead();
    return true;
  }
  if (key === "w" && handlers.rippleTrimTail) {
    event.preventDefault();
    void handlers.rippleTrimTail();
    return true;
  }
  if (event.key === ";" && handlers.liftInOutRange) {
    event.preventDefault();
    void handlers.liftInOutRange();
    return true;
  }
  if (key === "m") {
    event.preventDefault();
    handlers.quickAddMarker();
    return true;
  }
  if (key === "i") {
    event.preventDefault();
    handlers.setInPoint(handlers.playheadMs);
    return true;
  }
  if (key === "o") {
    event.preventDefault();
    handlers.setOutPoint(handlers.playheadMs);
    return true;
  }
  if (key === "r") {
    event.preventDefault();
    handlers.selectTrimMode("roll");
    return true;
  }
  if (key === "y") {
    event.preventDefault();
    handlers.selectTrimMode("slip");
    return true;
  }
  if (key === "u") {
    event.preventDefault();
    handlers.selectTrimMode("slide");
    return true;
  }
  if (key === "t") {
    event.preventDefault();
    handlers.selectTrimMode("ripple");
    return true;
  }
  if (key === "v") {
    handlers.selectTrimMode("select");
    return true;
  }
  return false;
}

export async function applyProTrimPlanWithDispatcher(
  plan: ProTrimPlan,
  dispatchTrim: (
    trackId: string,
    clipId: string,
    patch: { startMs?: number; durationMs?: number; sourceInMs?: number },
  ) => Promise<void>,
): Promise<ProTrimPlan> {
  if (plan.steps.length === 0 || plan.appliedDeltaMs === 0) {
    return plan;
  }
  for (const step of plan.steps) {
    await dispatchTrim(step.trackId, step.clipId, {
      startMs: step.startMs,
      durationMs: step.durationMs,
      sourceInMs: step.sourceInMs,
    });
  }
  return plan;
}

export function createMultiTrackMarkersToolbarActions(params: {
  readonly projectId: string;
  readonly playheadMs: number;
  readonly totalDurationMs: number;
  readonly onSeekMs: (timeMs: number) => void;
}) {
  const { projectId, playheadMs, totalDurationMs, onSeekMs } = params;
  const ensureProject = () => {
    if (getTimelineMarkersState().projectId !== projectId) {
      timelineMarkersStoreActions.activateProject(projectId);
    }
  };
  const currentMarkers = () =>
    resolveTimelineMarkersForProject(getTimelineMarkersState(), projectId).markers;

  return {
    addMarkerAtPlayhead(
      options?: Partial<
        Pick<TimelineMarkerDraft, "color" | "name" | "note" | "isChapter" | "durationMs">
      >,
    ): TimelineMarker {
      ensureProject();
      const { added } = timelineMarkersStoreActions.addMarker(
        {
          timeMs: playheadMs,
          ...options,
        },
        totalDurationMs,
      );
      return added;
    },
    jumpToPrevMarker(): TimelineMarker | null {
      const target = findPrevMarker(currentMarkers(), playheadMs);
      if (target) {
        onSeekMs(target.timeMs);
      }
      return target;
    },
    jumpToNextMarker(): TimelineMarker | null {
      const target = findNextMarker(currentMarkers(), playheadMs);
      if (target) {
        onSeekMs(target.timeMs);
      }
      return target;
    },
    clickMarkerPin(markerId: string): TimelineMarker | null {
      const target = currentMarkers().find((marker) => marker.id === markerId) ?? null;
      if (target) {
        onSeekMs(target.timeMs);
      }
      return target;
    },
    toggleMarkersPanel(): boolean {
      ensureProject();
      return timelineMarkersStoreActions.togglePanelOpen().panelOpen;
    },
  };
}

interface TrackPalette {
  bg: string;
  bar: string;
  selected: string;
}

interface TrackDropPreview {
  trackId: string;
  startMs: number;
  guideX: number;
  durationMs: number;
  label: string;
  compatible: boolean;
  sourceKind: "media-asset" | "os-file";
  incompatibilityReason?: string;
}

interface ClipPresetDropTarget {
  trackId: string;
  clipId: string;
  presetName: string;
  category: string;
  compatible: boolean;
}

type ClipDragInteraction =
  | {
      kind: "move";
      fromTrackId: string;
      toTrackId: string;
      hoveredTrackId: string;
      isTargetCompatible: boolean;
      clipId: string;
      clipName: string;
      origStartMs: number;
      origDurationMs: number;
      startClientX: number;
      startClientY: number;
      currentStartMs: number;
      snapGuideMs: number | null;
      moved: boolean;
    }
  | {
      kind: "trim-left";
      trackId: string;
      clipId: string;
      origStartMs: number;
      origDurationMs: number;
      origSourceInMs: number;
      startClientX: number;
      currentStartMs: number;
      currentDurationMs: number;
      currentSourceInMs: number;
    }
  | {
      kind: "trim-right";
      trackId: string;
      clipId: string;
      origStartMs: number;
      origDurationMs: number;
      startClientX: number;
      currentDurationMs: number;
    }
  | {
      kind: "batch-move";
      anchorTrackId: string;
      anchorClipId: string;
      anchorOrigStartMs: number;
      anchorDurationMs: number;
      selectedClips: ClipRef[];
      startClientX: number;
      deltaMs: number;
      snapGuideMs: number | null;
      moved: boolean;
    }
  | {
      kind: "fade-in";
      trackId: string;
      clipId: string;
      clipDurationMs: number;
      audioGainDb: number;
      origFadeInMs: number;
      oppositeFadeOutMs: number;
      hadFadeOverride: boolean;
      origFadeOverride: { fadeInMs: number; fadeOutMs: number } | null;
      startClientX: number;
      currentFadeInMs: number;
    }
  | {
      kind: "fade-out";
      trackId: string;
      clipId: string;
      clipDurationMs: number;
      audioGainDb: number;
      origFadeOutMs: number;
      oppositeFadeInMs: number;
      hadFadeOverride: boolean;
      origFadeOverride: { fadeInMs: number; fadeOutMs: number } | null;
      startClientX: number;
      currentFadeOutMs: number;
    }
  | {
      kind: "adj-move";
      adjId: string;
      origStartMs: number;
      origDurationMs: number;
      startClientX: number;
      currentStartMs: number;
      snapGuideMs: number | null;
      moved: boolean;
    }
  | {
      kind: "subtitle-move";
      trackId: string;
      cue: SubtitleCueDto;
      origStartMs: number;
      origEndMs: number;
      startClientX: number;
      currentStartMs: number;
      currentEndMs: number;
      snapGuideMs: number | null;
      moved: boolean;
    }
  | {
      kind: "subtitle-trim-left";
      trackId: string;
      cue: SubtitleCueDto;
      origStartMs: number;
      origEndMs: number;
      startClientX: number;
      currentStartMs: number;
      currentEndMs: number;
      snapGuideMs: number | null;
    }
  | {
      kind: "subtitle-trim-right";
      trackId: string;
      cue: SubtitleCueDto;
      origStartMs: number;
      origEndMs: number;
      startClientX: number;
      currentStartMs: number;
      currentEndMs: number;
      snapGuideMs: number | null;
    }
  | {
      kind: "pro-trim";
      mode: ActiveProTrimMode;
      trackId: string;
      clipId: string;
      leftClipId?: string;
      rightClipId?: string;
      edge?: "start" | "end";
      startClientX: number;
      anchorTimeMs: number;
      deltaMs: number;
      plan: ProTrimPlan;
      moved: boolean;
    }
  | {
      kind: "keyframe-move";
      trackId: string;
      clipId: string;
      clipStartMs: number;
      clipDurationMs: number;
      keyframe: KeyframeSpecDto;
      origTimeMs: number;
      startClientX: number;
      currentTimeMs: number;
      snapGuideMs: number | null;
      moved: boolean;
    };

export function mapSequencePresetToMonitorAspect(
  presetId: SequencePresetId,
): ProjectAspectPresetId {
  if (presetId === "vertical_9_16") return "vertical_9_16";
  if (presetId === "square_1_1") return "square_1_1";
  return "landscape_16_9";
}

function syncPrimarySequenceWithStudioTimeline(
  current: ProjectSequencesState,
  studioTimeline: TimelineSnapshotDto_Serialize,
): ProjectSequencesState | null {
  const primarySeq = current.sequences[0];
  if (!primarySeq || current.activeSequenceId !== primarySeq.id) {
    return null;
  }
  const hasServerCompounds = Boolean(
    studioTimeline.compoundDefinitions &&
      Object.keys(studioTimeline.compoundDefinitions).length > 0,
  );
  // Preserve pure client-local compounds when the studio snapshot carries no server definitions
  // and revision has not advanced past the store's primary sequence.
  if (
    !hasServerCompounds &&
    Object.keys(primarySeq.compoundClips).length > 0 &&
    studioTimeline.revision <= primarySeq.revision
  ) {
    return null;
  }
  const rebuilt = createSequenceFromTimelineSnapshot(studioTimeline, {
    id: primarySeq.id,
    name: primarySeq.name,
    presetId: primarySeq.presetId,
  });
  const updatedPrimary = {
    ...rebuilt,
    playheadMs: primarySeq.playheadMs,
    reframeMeta: primarySeq.reframeMeta,
    revision: Math.max(primarySeq.revision, studioTimeline.revision),
  };
  const nextBreadcrumbs = current.breadcrumbStack
    .filter((entry) => Boolean(updatedPrimary.compoundClips[entry.compoundId]))
    .map((entry) => {
      const refreshed = updatedPrimary.compoundClips[entry.compoundId];
      return {
        ...entry,
        name: refreshed.name,
        hostTrackId: refreshed.hostTrackId,
        startMs: refreshed.startMs,
        durationMs: refreshed.durationMs,
      };
    });
  return {
    ...current,
    sequences: current.sequences.map((seq, idx) => (idx === 0 ? updatedPrimary : seq)),
    breadcrumbStack: nextBreadcrumbs,
  };
}

function buildActiveTimelineSnapshot(
  studioTimeline: TimelineSnapshotDto_Serialize,
  context: ActiveEditableContext,
): TimelineSnapshotDto_Serialize {
  return {
    ...studioTimeline,
    width: context.sequence.width,
    height: context.sequence.height,
    fps: context.sequence.fps,
    tracks: context.tracks,
    totalDurationMs: context.totalDurationMs,
  };
}

function applyTimelineClipMoveOnTracks(
  tracks: TimelineTrackDto_Serialize[],
  fromTrackId: string,
  clipId: string,
  toTrackId: string,
  targetStartMs: number,
): TimelineTrackDto_Serialize[] {
  let movingClip: TimelineClipDto_Serialize | null = null;
  const clampedStart = Math.max(0, Math.round(targetStartMs));
  const stripped = tracks.map((track) => {
    if (track.id !== fromTrackId) return track;
    const found = track.clips.find((clip) => clip.id === clipId);
    if (!found) return track;
    movingClip = { ...found, startMs: clampedStart };
    return {
      ...track,
      clips: track.clips.filter((clip) => clip.id !== clipId),
    };
  });
  if (!movingClip) return tracks;
  const placedClip = movingClip;
  const targetExists = stripped.some((track) => track.id === toTrackId);
  const resolvedTrackId = targetExists ? toTrackId : fromTrackId;
  return stripped.map((track) => {
    if (track.id !== resolvedTrackId) return track;
    return {
      ...track,
      clips: [...track.clips, placedClip].sort((a, b) => a.startMs - b.startMs),
    };
  });
}

function applyTimelineClipTrimOnTracks(
  tracks: TimelineTrackDto_Serialize[],
  trackId: string,
  clipId: string,
  patch: { startMs?: number; durationMs?: number; sourceInMs?: number },
): TimelineTrackDto_Serialize[] {
  return tracks.map((track) => {
    if (track.id !== trackId) return track;
    return {
      ...track,
      clips: track.clips
        .map((clip) => {
          if (clip.id !== clipId) return clip;
          return {
            ...clip,
            startMs:
              patch.startMs !== undefined ? Math.max(0, Math.round(patch.startMs)) : clip.startMs,
            durationMs:
              patch.durationMs !== undefined
                ? Math.max(100, Math.round(patch.durationMs))
                : clip.durationMs,
            sourceInMs:
              patch.sourceInMs !== undefined
                ? Math.max(0, Math.round(patch.sourceInMs))
                : clip.sourceInMs,
          };
        })
        .sort((a, b) => a.startMs - b.startMs),
    };
  });
}

function applySubtitleCueUpsertOnTracks(
  tracks: TimelineTrackDto_Serialize[],
  trackId: string,
  cue: SubtitleCueDto,
): TimelineTrackDto_Serialize[] {
  return tracks.map((track) => {
    if (track.id !== trackId) return track;
    const exists = track.subtitleCues.some((item) => item.id === cue.id);
    const nextCues = exists
      ? track.subtitleCues.map((item) => (item.id === cue.id ? cue : item))
      : [...track.subtitleCues, cue];
    nextCues.sort((a, b) => a.startMs - b.startMs);
    return {
      ...track,
      subtitleCues: nextCues,
    };
  });
}

export function getTrackPalette(
  track: TimelineTrackDto_Serialize,
  clip?: TimelineClipDto_Serialize,
): TrackPalette {
  if (clip && isCompoundProxyClip(clip)) {
    return {
      bg: "var(--track-compound-bg)",
      bar: "#a78bfa",
      selected: "#ddd6fe",
    };
  }
  if (track.kind === "video") {
    const ext = clip?.sourcePath.split(".").pop()?.toLowerCase() ?? "";
    const isPhoto =
      clip?.name.toLowerCase().startsWith("photo:") ||
      ["png", "jpg", "jpeg", "webp", "avif", "bmp", "tif", "tiff", "psd", "svg"].includes(ext);
    if (isPhoto) {
      return {
        bg: "var(--track-photo-bg)",
        bar: "var(--track-photo-bar)",
        selected: "var(--track-photo-sel)",
      };
    }
    return {
      bg: "var(--track-video-bg)",
      bar: "var(--track-video-bar)",
      selected: "var(--track-video-sel)",
    };
  }
  if (track.kind === "subtitle") {
    return {
      bg: "var(--track-subtitle-bg)",
      bar: "var(--track-subtitle-bar)",
      selected: "var(--track-subtitle-sel)",
    };
  }
  if (track.kind === "audio_bgm") {
    return {
      bg: "var(--track-bgm-bg)",
      bar: "var(--track-bgm-bar)",
      selected: "var(--track-bgm-sel)",
    };
  }
  if (track.kind === "audio_ambient") {
    return {
      bg: "var(--track-ambient-bg)",
      bar: "var(--track-ambient-bar)",
      selected: "var(--track-ambient-sel)",
    };
  }
  return {
    bg: "var(--track-sfx-bg)",
    bar: "var(--track-sfx-bar)",
    selected: "var(--track-sfx-sel)",
  };
}

export function MultiTrackTimeline({
  studio,
  modalOpen = false,
  initialMixerOpen = false,
  initialMarkersPanelOpen = false,
  initialTrimMode = "select",
  initialTrimPreviewDeltaMs = null,
}: MultiTrackTimelineProps) {
  const lanesRef = useRef<HTMLDivElement>(null);
  const trackRowRefs = useRef<Map<string, HTMLElement>>(new Map());
  const pointerCapturedRef = useRef(false);
  const activePointerIdRef = useRef<number | null>(null);
  const activePointerTargetRef = useRef<HTMLElement | null>(null);
  const dragAbortCleanupRef = useRef<(() => void) | null>(null);
  const scrubbingRef = useRef(false);
  const rulerCapturedRef = useRef(false);
  const [isRulerScrubbing, setIsRulerScrubbing] = useState(false);
  const scrubPointerIdRef = useRef<number | null>(null);
  const scrubTargetRef = useRef<HTMLDivElement | null>(null);
  const scrubStartPlayheadMsRef = useRef<number>(0);
  const scrubAbortCleanupRef = useRef<(() => void) | null>(null);
  const cancelActiveClipDragRef = useRef<() => void>(() => {});
  const cancelRulerScrubRef = useRef<() => void>(() => {});
  const [dragState, setDragState] = useState<ClipDragInteraction | null>(null);
  const dragStateRef = useRef<ClipDragInteraction | null>(null);
  const updateDragState = (next: ClipDragInteraction | null) => {
    dragStateRef.current = next;
    setDragState(next);
  };

  useEffect(
    () => () => {
      cancelActiveClipDragRef.current();
      cancelRulerScrubRef.current();
    },
    [],
  );
  const [trackDropPreview, setTrackDropPreview] = useState<TrackDropPreview | null>(null);
  const [clipPresetDropTarget, setClipPresetDropTarget] = useState<ClipPresetDropTarget | null>(
    null,
  );
  const [trimMode, setTrimMode] = useState<TrimEditMode>(initialTrimMode);
  const [lastTrimFeedback, setLastTrimFeedback] = useState<{
    mode: TrimEditMode;
    appliedDeltaMs: number;
    hudLabel: string;
    summaryJa: string;
    clamped: boolean;
  } | null>(() => {
    if (initialTrimPreviewDeltaMs === null || initialTrimMode === "select") {
      return null;
    }
    const initialFps = studio.timeline?.fps ?? 30;
    const hudLabel = formatTrimDeltaHud(initialTrimMode, initialTrimPreviewDeltaMs, initialFps);
    return {
      mode: initialTrimMode,
      appliedDeltaMs: initialTrimPreviewDeltaMs,
      hudLabel,
      summaryJa: hudLabel,
      clamped: false,
    };
  });
  const [rulerSnapGuideMs, setRulerSnapGuideMs] = useState<number | null>(null);
  const [mixerOpen, setMixerOpen] = useState(initialMixerOpen);
  const [interchangeModalOpen, setInterchangeModalOpen] = useState(false);
  const interchangeTriggerRef = useRef<HTMLElement | null>(null);
  const [initialMarkersOverride, setInitialMarkersOverride] = useState(initialMarkersPanelOpen);
  const [clipContextMenu, setClipContextMenu] = useState<{
    trackId: string;
    clipId: string;
    clipName: string;
    muted: boolean;
    compoundId: string | null;
    x: number;
    y: number;
  } | null>(null);
  const mixerState = useAudioMixerState();
  const previewCachePlan = usePreviewCachePlan(studio.project?.id ?? null);
  const proEdits = useProEditsState();
  const clipAttrsTagsSnapshot = useClipAttributesTagsStore();
  const projectClipAttrsTags = resolveProjectClipAttributesTags(
    clipAttrsTagsSnapshot,
    studio.project?.id ?? studio.timeline?.projectId,
  );
  const markersStoreState = useTimelineMarkersState();
  const editingSession = useTimelineEditingSession();
  const compoundState = useCompoundSequenceState();
  const lastSyncedTimelineRef = useRef<TimelineSnapshotDto_Serialize | null>(null);
  const studioTimeline = studio.timeline;
  const resolvedMarkersProjectId = studio.project?.id ?? studioTimeline?.projectId ?? "default";

  useEffect(() => {
    if (getTimelineMarkersState().projectId !== resolvedMarkersProjectId) {
      timelineMarkersStoreActions.activateProject(resolvedMarkersProjectId);
    }
  }, [resolvedMarkersProjectId]);

  const resolvedMarkersSnapshot = useMemo(
    () => resolveTimelineMarkersForProject(markersStoreState, resolvedMarkersProjectId),
    [markersStoreState, resolvedMarkersProjectId],
  );
  const activeMarkers = resolvedMarkersSnapshot.markers;
  const activeBeatConfig = resolvedMarkersSnapshot.beatConfig;
  const markersPanelOpen = markersStoreState.panelOpen || initialMarkersOverride;

  useEffect(() => {
    if (!studioTimeline) return;
    const current = getCompoundSequenceState();
    if (current.projectId !== studioTimeline.projectId) {
      compoundSequenceStoreActions.initFromTimeline(studioTimeline);
      lastSyncedTimelineRef.current = studioTimeline;
      return;
    }
    if (lastSyncedTimelineRef.current === studioTimeline) {
      return;
    }
    lastSyncedTimelineRef.current = studioTimeline;

    const synced = syncPrimarySequenceWithStudioTimeline(current, studioTimeline);
    if (synced) {
      compoundSequenceStoreActions.hydrate(synced);
    }
  }, [studioTimeline]);

  const isStoreAligned = Boolean(
    studioTimeline && compoundState.projectId === studioTimeline.projectId,
  );

  const effectiveCompoundState = useMemo<ProjectSequencesState | null>(() => {
    if (!studioTimeline) return null;
    if (compoundState.projectId === studioTimeline.projectId) {
      return compoundState;
    }
    return createProjectSequencesState({
      projectId: studioTimeline.projectId,
      initialTimeline: studioTimeline,
    });
  }, [compoundState, studioTimeline]);

  const activeContext = useMemo<ActiveEditableContext | null>(
    () => (effectiveCompoundState ? getActiveEditableContext(effectiveCompoundState) : null),
    [effectiveCompoundState],
  );

  const primarySequenceId = effectiveCompoundState?.sequences[0]?.id ?? null;
  const isOnPrimaryRootWithoutCompounds = Boolean(
    activeContext &&
      activeContext.depth === 0 &&
      activeContext.sequence.id === primarySequenceId &&
      Object.keys(activeContext.sequence.compoundClips).length === 0,
  );
  const hasPendingStudioTimelineSync = Boolean(
    studioTimeline &&
      lastSyncedTimelineRef.current !== null &&
      lastSyncedTimelineRef.current !== studioTimeline,
  );

  const timeline = useMemo<TimelineSnapshotDto_Serialize | null>(() => {
    if (!studioTimeline) return null;
    if (!isStoreAligned || (isOnPrimaryRootWithoutCompounds && hasPendingStudioTimelineSync)) {
      return studioTimeline;
    }
    return activeContext
      ? buildActiveTimelineSnapshot(studioTimeline, activeContext)
      : studioTimeline;
  }, [
    activeContext,
    hasPendingStudioTimelineSync,
    isOnPrimaryRootWithoutCompounds,
    isStoreAligned,
    studioTimeline,
  ]);

  const handleCloseInterchangeModal = useCallback(() => {
    setInterchangeModalOpen(false);
  }, []);
  const interchangeTimelineProp = useMemo<TimelineSnapshotDto_Serialize | null>(() => {
    if (!interchangeModalOpen || !timeline) return null;
    if (timeline.markers && timeline.markers.length > 0) return timeline;
    return {
      ...timeline,
      markers: activeMarkers.map((m) => ({
        id: m.id,
        timeMs: m.timeMs,
        label: m.name,
        colorHex: getMarkerColorMeta(m.color).hex,
        kind: "manual" as const,
      })),
    };
  }, [interchangeModalOpen, timeline, activeMarkers]);
  const interchangeMediaPaths = useMemo(
    () => (studio.mediaAssets ?? []).map((a) => a.path),
    [studio.mediaAssets],
  );

  const shouldRouteMutationsToStore = Boolean(
    activeContext && isStoreAligned && !isOnPrimaryRootWithoutCompounds,
  );

  const effectiveSelectedClips = useMemo<ClipRef[]>(() => {
    const pruned = pruneClipSelection(editingSession.selectedClips, timeline);
    if (pruned.length > 0) return pruned;
    if (timeline && studio.selectedTrackId && studio.selectedClipId) {
      const track = timeline.tracks.find((item) => item.id === studio.selectedTrackId);
      if (track?.clips.some((clip) => clip.id === studio.selectedClipId)) {
        return [{ trackId: studio.selectedTrackId, clipId: studio.selectedClipId }];
      }
    }
    return [];
  }, [editingSession.selectedClips, studio.selectedClipId, studio.selectedTrackId, timeline]);

  const selectedProxyClip = useMemo<{
    trackId: string;
    clipId: string;
    compoundId: string;
  } | null>(() => {
    if (!activeContext || activeContext.currentCompound) return null;
    const compounds = activeContext.sequence.compoundClips;
    const ref =
      effectiveSelectedClips.length === 1
        ? effectiveSelectedClips[0]
        : studio.selectedTrackId && studio.selectedClipId
          ? { trackId: studio.selectedTrackId, clipId: studio.selectedClipId }
          : null;
    if (!ref) return null;
    const track = timeline?.tracks.find((item) => item.id === ref.trackId);
    const clip = track?.clips.find((item) => item.id === ref.clipId);
    if (!track || !clip) return null;
    const extracted = clip.compoundClipId ?? extractCompoundIdFromClip(clip);
    if (extracted && compounds[extracted]) {
      return { trackId: track.id, clipId: clip.id, compoundId: extracted };
    }
    if (compounds[clip.id]) {
      return { trackId: track.id, clipId: clip.id, compoundId: clip.id };
    }
    return null;
  }, [
    activeContext,
    effectiveSelectedClips,
    studio.selectedClipId,
    studio.selectedTrackId,
    timeline,
  ]);

  const selectedCompoundClipId = selectedProxyClip?.compoundId ?? null;

  const fallbackEpisodeLabel = useMemo(() => {
    const prod = studio.project?.productionContext;
    if (!prod?.seriesId) return studio.project?.name || undefined;
    const epNum = prod.episodeNumber != null ? `第${prod.episodeNumber}話` : "";
    const role =
      prod.deliverableKind === "trailer" || prod.deliverableKind === "teaser" ? "予告" : "本編";
    return [epNum, role].filter(Boolean).join(" ") || prod.episodeTitle || studio.project?.name;
  }, [studio.project?.name, studio.project?.productionContext]);

  const activeCompoundUsageSummary = useMemo<CompoundUsageSummary | null>(() => {
    if (!activeContext) return null;
    const targetId = activeContext.currentCompound?.id ?? selectedCompoundClipId;
    if (!targetId) return null;
    return getCompoundUsageSummary(activeContext.sequence, targetId, fallbackEpisodeLabel);
  }, [activeContext, fallbackEpisodeLabel, selectedCompoundClipId]);

  const compoundUsageCountMap = useMemo(() => {
    const counts = new Map<string, number>();
    if (!activeContext) return counts;
    for (const track of activeContext.sequence.tracks) {
      for (const clip of track.clips) {
        const cid = clip.compoundClipId ?? extractCompoundIdFromClip(clip);
        if (!cid) continue;
        counts.set(cid, (counts.get(cid) ?? 0) + 1);
      }
    }
    return counts;
  }, [activeContext]);

  const [compoundErrorMessage, setCompoundErrorMessage] = useState<string | null>(null);

  const ensureStoreSyncedForProject = (): ProjectSequencesState | null => {
    if (!studioTimeline) return null;
    const current = getCompoundSequenceState();
    if (current.projectId !== studioTimeline.projectId) {
      lastSyncedTimelineRef.current = studioTimeline;
      return compoundSequenceStoreActions.initFromTimeline(studioTimeline);
    }
    if (lastSyncedTimelineRef.current !== studioTimeline) {
      lastSyncedTimelineRef.current = studioTimeline;
      const synced = syncPrimarySequenceWithStudioTimeline(current, studioTimeline);
      if (synced) {
        return compoundSequenceStoreActions.hydrate(synced);
      }
    }
    return current;
  };

  const syncStudioToActiveSequence = (nextState: ProjectSequencesState) => {
    const nextSeq = getActiveSequence(nextState);
    studio.setMonitorAspectId(mapSequencePresetToMonitorAspect(nextSeq.presetId));
    studio.setPlayheadMs(nextSeq.playheadMs);
    timelineEditingStoreActions.clearClipSelection();
    studio.clearClipSelection();
  };

  const handleSwitchSequence = (sequenceId: string) => {
    const current = ensureStoreSyncedForProject();
    if (!current) return;
    compoundSequenceStoreActions.setSequencePlayhead(current.activeSequenceId, studio.playheadMs);
    const nextState = compoundSequenceStoreActions.switchActiveSequence(sequenceId);
    syncStudioToActiveSequence(nextState);
  };

  const handleCreateSequence = (presetId: SequencePresetId) => {
    const current = ensureStoreSyncedForProject();
    if (!current) return;
    compoundSequenceStoreActions.setSequencePlayhead(current.activeSequenceId, studio.playheadMs);
    compoundSequenceStoreActions.createSequence({ presetId });
    syncStudioToActiveSequence(getCompoundSequenceState());
  };

  const handleDuplicateSequence = (sequenceId: string) => {
    const current = ensureStoreSyncedForProject();
    if (!current) return;
    compoundSequenceStoreActions.setSequencePlayhead(current.activeSequenceId, studio.playheadMs);
    compoundSequenceStoreActions.duplicateSequence(sequenceId);
    syncStudioToActiveSequence(getCompoundSequenceState());
  };

  const handleRenameSequence = (sequenceId: string, nextName: string) => {
    if (!ensureStoreSyncedForProject()) return;
    compoundSequenceStoreActions.renameSequence(sequenceId, nextName);
  };

  const handleDeleteSequence = (sequenceId: string) => {
    if (!ensureStoreSyncedForProject()) return;
    const nextState = compoundSequenceStoreActions.deleteSequence(sequenceId);
    syncStudioToActiveSequence(nextState);
  };

  const handleReframeToShort = (sourceSequenceId: string) => {
    const current = ensureStoreSyncedForProject();
    if (!current) return;
    compoundSequenceStoreActions.setSequencePlayhead(current.activeSequenceId, studio.playheadMs);
    const created = compoundSequenceStoreActions.reframeSequenceToVerticalShort(sourceSequenceId);
    if (created) {
      syncStudioToActiveSequence(getCompoundSequenceState());
    }
  };

  const handleCreateCompoundClip = (selectedClips: readonly SequenceClipRef[]) => {
    const current = ensureStoreSyncedForProject();
    if (!current) return;
    const isPrimaryRoot =
      current.activeSequenceId === current.sequences[0]?.id && current.breadcrumbStack.length === 0;
    if (isPrimaryRoot && studio.createCompoundClip) {
      void studio.createCompoundClip(selectedClips).then((result) => {
        if (!result) return;
        const synced = syncPrimarySequenceWithStudioTimeline(
          getCompoundSequenceState(),
          result.timeline,
        );
        if (synced) {
          lastSyncedTimelineRef.current = result.timeline;
          compoundSequenceStoreActions.hydrate(synced);
        }
        const hostTrack =
          result.timeline.tracks.find((track) =>
            track.clips.some(
              (clip) => clip.id === result.compoundId || clip.compoundClipId === result.compoundId,
            ),
          )?.id ?? selectedClips[0]?.trackId;
        if (hostTrack) {
          timelineEditingStoreActions.setSelectedClips([
            { trackId: hostTrack, clipId: result.compoundId },
          ]);
          studio.selectClip(hostTrack, result.compoundId);
        }
      });
      return;
    }
    const created = compoundSequenceStoreActions.nestClipsIntoCompound(selectedClips);
    if (created) {
      timelineEditingStoreActions.setSelectedClips([
        { trackId: created.hostTrackId, clipId: created.id },
      ]);
      studio.selectClip(created.hostTrackId, created.id);
    }
  };

  const handleOpenCompoundClip = (compoundId: string) => {
    if (!ensureStoreSyncedForProject()) return;
    compoundSequenceStoreActions.openCompoundClip(compoundId);
    timelineEditingStoreActions.clearClipSelection();
    studio.clearClipSelection();
    studio.setPlayheadMs(0);
  };

  const handleDecomposeCompoundClip = (compoundId: string) => {
    const current = ensureStoreSyncedForProject();
    if (!current) return;
    const isPrimary = current.activeSequenceId === current.sequences[0]?.id;
    const primaryCompound = current.sequences[0]?.compoundClips[compoundId];
    const targetTrackId =
      selectedProxyClip?.compoundId === compoundId
        ? selectedProxyClip.trackId
        : primaryCompound?.hostTrackId;
    const targetClipId =
      selectedProxyClip?.compoundId === compoundId
        ? selectedProxyClip.clipId
        : primaryCompound?.hostClipId;
    if (isPrimary && targetTrackId && targetClipId && studio.decomposeCompoundClip) {
      void studio.decomposeCompoundClip(targetTrackId, targetClipId).then((result) => {
        if (!result) return;
        const synced = syncPrimarySequenceWithStudioTimeline(
          getCompoundSequenceState(),
          result.timeline,
        );
        if (synced) {
          lastSyncedTimelineRef.current = result.timeline;
          compoundSequenceStoreActions.hydrate(synced);
        }
        if (result.restoredClips.length > 0) {
          timelineEditingStoreActions.setSelectedClips(result.restoredClips);
          studio.selectClip(result.restoredClips[0].trackId, result.restoredClips[0].clipId);
        } else {
          timelineEditingStoreActions.clearClipSelection();
          studio.clearClipSelection();
        }
      });
      return;
    }
    const restored = compoundSequenceStoreActions.decomposeCompoundClip(compoundId, {
      targetClipId: targetClipId ?? undefined,
    });
    if (restored.length > 0) {
      timelineEditingStoreActions.setSelectedClips(restored);
      studio.selectClip(restored[0].trackId, restored[0].clipId);
    } else {
      timelineEditingStoreActions.clearClipSelection();
      studio.clearClipSelection();
    }
  };

  const handlePlaceLinkedCompound = (compoundId: string) => {
    const current = ensureStoreSyncedForProject();
    if (!current) return;
    setCompoundErrorMessage(null);
    const seq = getActiveSequence(current);
    const spec = seq.compoundClips[compoundId];
    if (!spec) return;
    const targetTrack =
      seq.tracks.find((t) => t.id === (selectedProxyClip?.trackId ?? spec.hostTrackId)) ??
      seq.tracks.find((t) => t.kind === "video");
    if (!targetTrack) return;
    const nextStartMs = findNextNonOverlappingStartMs(targetTrack, spec.durationMs);
    const nextIdx = (compoundUsageCountMap.get(compoundId) ?? 1) + 1;
    const usageLabel = nextIdx === 2 ? "本編 末尾" : `共有配置 #${nextIdx}`;

    const isPrimaryRoot =
      current.activeSequenceId === current.sequences[0]?.id && current.breadcrumbStack.length === 0;
    if (isPrimaryRoot && studio.placeCompoundClipReference) {
      void studio
        .placeCompoundClipReference(compoundId, targetTrack.id, nextStartMs, {
          usageLabel,
          episodeLabel: fallbackEpisodeLabel,
        })
        .then((result) => {
          if (!result) return;
          const synced = syncPrimarySequenceWithStudioTimeline(
            getCompoundSequenceState(),
            result.timeline,
          );
          if (synced) {
            lastSyncedTimelineRef.current = result.timeline;
            compoundSequenceStoreActions.hydrate(synced);
          }
          timelineEditingStoreActions.setSelectedClips([
            { trackId: targetTrack.id, clipId: result.clipId },
          ]);
          studio.selectClip(targetTrack.id, result.clipId);
        });
      return;
    }
    const placed = compoundSequenceStoreActions.placeCompoundReference(compoundId, {
      targetTrackId: targetTrack.id,
      startMs: nextStartMs,
      usageLabel,
      episodeLabel: fallbackEpisodeLabel,
    });
    if (placed) {
      timelineEditingStoreActions.setSelectedClips([
        { trackId: targetTrack.id, clipId: placed.id },
      ]);
      studio.selectClip(targetTrack.id, placed.id);
    }
  };

  const handleDuplicateIndependentCompound = (compoundId: string, sourceClipId?: string) => {
    const current = ensureStoreSyncedForProject();
    if (!current) return;
    setCompoundErrorMessage(null);
    const seq = getActiveSequence(current);
    const spec = seq.compoundClips[compoundId];
    if (!spec) return;
    const targetTrack =
      seq.tracks.find((t) => t.id === (selectedProxyClip?.trackId ?? spec.hostTrackId)) ??
      seq.tracks.find((t) => t.kind === "video");
    if (!targetTrack) return;
    const nextStartMs = findNextNonOverlappingStartMs(targetTrack, spec.durationMs);

    const isPrimaryRoot =
      current.activeSequenceId === current.sequences[0]?.id && current.breadcrumbStack.length === 0;
    if (isPrimaryRoot && studio.duplicateCompoundClipIndependent) {
      void studio
        .duplicateCompoundClipIndependent(compoundId, targetTrack.id, nextStartMs, {
          sourceClipId,
          usageLabel: "独立写し",
          episodeLabel: fallbackEpisodeLabel,
        })
        .then((result) => {
          if (!result) return;
          const synced = syncPrimarySequenceWithStudioTimeline(
            getCompoundSequenceState(),
            result.timeline,
          );
          if (synced) {
            lastSyncedTimelineRef.current = result.timeline;
            compoundSequenceStoreActions.hydrate(synced);
          }
          timelineEditingStoreActions.setSelectedClips([
            { trackId: targetTrack.id, clipId: result.clipId },
          ]);
          studio.selectClip(targetTrack.id, result.clipId);
        });
      return;
    }
    const res = compoundSequenceStoreActions.duplicateCompoundIndependent(compoundId, {
      sourceClipId,
      targetTrackId: targetTrack.id,
      startMs: nextStartMs,
      usageLabel: "独立写し",
      episodeLabel: fallbackEpisodeLabel,
    });
    if (res.clip) {
      timelineEditingStoreActions.setSelectedClips([
        { trackId: targetTrack.id, clipId: res.clip.id },
      ]);
      studio.selectClip(targetTrack.id, res.clip.id);
    }
  };

  const handleUnlinkCompoundInstance = (trackId: string, clipId: string) => {
    const current = ensureStoreSyncedForProject();
    if (!current) return;
    setCompoundErrorMessage(null);
    const isPrimaryRoot =
      current.activeSequenceId === current.sequences[0]?.id && current.breadcrumbStack.length === 0;
    if (isPrimaryRoot && studio.unlinkCompoundClipInstance) {
      void studio.unlinkCompoundClipInstance(trackId, clipId).then((result) => {
        if (!result) return;
        const synced = syncPrimarySequenceWithStudioTimeline(
          getCompoundSequenceState(),
          result.timeline,
        );
        if (synced) {
          lastSyncedTimelineRef.current = result.timeline;
          compoundSequenceStoreActions.hydrate(synced);
        }
        timelineEditingStoreActions.setSelectedClips([{ trackId, clipId }]);
        studio.selectClip(trackId, clipId);
      });
      return;
    }
    compoundSequenceStoreActions.unlinkCompoundInstance(trackId, clipId);
  };

  const handleExitCompoundClip = () => {
    const current = ensureStoreSyncedForProject();
    if (!current) return;
    const popped = current.breadcrumbStack[current.breadcrumbStack.length - 1];
    compoundSequenceStoreActions.exitCompoundClip();
    if (popped) {
      timelineEditingStoreActions.setSelectedClips([
        { trackId: popped.hostTrackId, clipId: popped.compoundId },
      ]);
      studio.selectClip(popped.hostTrackId, popped.compoundId);
    } else {
      timelineEditingStoreActions.clearClipSelection();
      studio.clearClipSelection();
    }
  };

  const handleExitToBreadcrumbDepth = (depth: number) => {
    if (!ensureStoreSyncedForProject()) return;
    compoundSequenceStoreActions.exitToBreadcrumbDepth(depth);
    timelineEditingStoreActions.clearClipSelection();
    studio.clearClipSelection();
  };

  const dispatchMoveClip = async (
    fromTrackId: string,
    clipId: string,
    toTrackId: string,
    targetStartMs: number,
  ) => {
    if (!shouldRouteMutationsToStore || !activeContext) {
      await studio.moveTimelineClip(fromTrackId, clipId, toTrackId, targetStartMs);
      return;
    }
    if (activeContext.currentCompound) {
      if (activeContext.sequence.id === primarySequenceId && studio.updateCompoundNestedClip) {
        const updated = await studio.updateCompoundNestedClip(
          activeContext.currentCompound.id,
          fromTrackId,
          clipId,
          { startMs: Math.max(0, Math.round(targetStartMs)) },
        );
        if (updated) return;
      }
      compoundSequenceStoreActions.updateNestedClipInCompound(
        activeContext.currentCompound.id,
        fromTrackId,
        clipId,
        (clip) => ({ ...clip, startMs: Math.max(0, Math.round(targetStartMs)) }),
      );
      return;
    }
    if (activeContext.sequence.compoundClips[clipId]) {
      if (activeContext.sequence.id === primarySequenceId) {
        await studio.moveTimelineClip(fromTrackId, clipId, toTrackId, targetStartMs);
        return;
      }
      compoundSequenceStoreActions.moveCompoundClipOnParent(clipId, targetStartMs, toTrackId);
      return;
    }
    compoundSequenceStoreActions.hydrate(
      updateSequenceTracks(getCompoundSequenceState(), activeContext.sequence.id, (tracks) =>
        applyTimelineClipMoveOnTracks(tracks, fromTrackId, clipId, toTrackId, targetStartMs),
      ),
    );
  };

  const dispatchTrimClip = async (
    trackId: string,
    clipId: string,
    patch: { startMs?: number; durationMs?: number; sourceInMs?: number },
  ) => {
    if (!shouldRouteMutationsToStore || !activeContext) {
      await studio.trimTimelineClip(trackId, clipId, patch);
      return;
    }
    if (activeContext.currentCompound) {
      if (activeContext.sequence.id === primarySequenceId && studio.updateCompoundNestedClip) {
        const updated = await studio.updateCompoundNestedClip(
          activeContext.currentCompound.id,
          trackId,
          clipId,
          {
            ...(patch.startMs !== undefined
              ? { startMs: Math.max(0, Math.round(patch.startMs)) }
              : {}),
            ...(patch.durationMs !== undefined
              ? { durationMs: Math.max(100, Math.round(patch.durationMs)) }
              : {}),
            ...(patch.sourceInMs !== undefined
              ? { sourceInMs: Math.max(0, Math.round(patch.sourceInMs)) }
              : {}),
          },
        );
        if (updated) return;
      }
      compoundSequenceStoreActions.updateNestedClipInCompound(
        activeContext.currentCompound.id,
        trackId,
        clipId,
        (clip) => ({
          ...clip,
          startMs:
            patch.startMs !== undefined ? Math.max(0, Math.round(patch.startMs)) : clip.startMs,
          durationMs:
            patch.durationMs !== undefined
              ? Math.max(100, Math.round(patch.durationMs))
              : clip.durationMs,
          sourceInMs:
            patch.sourceInMs !== undefined
              ? Math.max(0, Math.round(patch.sourceInMs))
              : clip.sourceInMs,
        }),
      );
      return;
    }
    compoundSequenceStoreActions.hydrate(
      updateSequenceTracks(getCompoundSequenceState(), activeContext.sequence.id, (tracks) =>
        applyTimelineClipTrimOnTracks(tracks, trackId, clipId, patch),
      ),
    );
  };

  const dispatchRemoveClip = async (trackId: string, clipId: string) => {
    if (!shouldRouteMutationsToStore || !activeContext) {
      await studio.removeTimelineClip(trackId, clipId);
      return;
    }
    if (activeContext.currentCompound) {
      compoundSequenceStoreActions.hydrate(
        removeClipFromCompound(
          getCompoundSequenceState(),
          activeContext.currentCompound.id,
          trackId,
          clipId,
        ),
      );
      return;
    }
    compoundSequenceStoreActions.hydrate(
      updateSequenceTracks(getCompoundSequenceState(), activeContext.sequence.id, (tracks) =>
        tracks.map((track) =>
          track.id === trackId
            ? { ...track, clips: track.clips.filter((clip) => clip.id !== clipId) }
            : track,
        ),
      ),
    );
  };

  const dispatchUpsertSubtitleCue = async (trackId: string, cue: SubtitleCueDto) => {
    if (!shouldRouteMutationsToStore || !activeContext) {
      await studio.upsertSubtitleCue(cue);
      return;
    }
    compoundSequenceStoreActions.hydrate(
      updateSequenceTracks(getCompoundSequenceState(), activeContext.sequence.id, (tracks) =>
        applySubtitleCueUpsertOnTracks(tracks, trackId, cue),
      ),
    );
  };

  const lockedTrackIds = editingSession.lockedTrackIds;
  const isTrackProtected = (trackId: string): boolean => isTrackLocked(lockedTrackIds, trackId);

  const allTimelineGaps = useMemo<TimelineGap[]>(
    () =>
      timeline
        ? detectAllTimelineGaps(timeline).filter(
            (gap) => !isTrackLocked(lockedTrackIds, gap.trackId),
          )
        : [],
    [timeline, lockedTrackIds],
  );

  const activeSelectedGap = useMemo<TimelineGap | null>(() => {
    const candidate = editingSession.selectedGap;
    if (!candidate) return null;
    if (isTrackLocked(lockedTrackIds, candidate.trackId)) return null;
    return allTimelineGaps.find((gap) => gap.id === candidate.id) ?? null;
  }, [allTimelineGaps, editingSession.selectedGap, lockedTrackIds]);

  const inOutMetrics = useMemo(
    () => computeInOutRangeMetrics(editingSession.inOutRange),
    [editingSession.inOutRange],
  );

  const rippleTrimHeadPlan = useMemo(
    () =>
      timeline
        ? computeRippleTrimToPlayheadPlan(timeline, studio.playheadMs, "head", {
            selectedClips: effectiveSelectedClips,
            lockedTrackIds,
          })
        : null,
    [timeline, studio.playheadMs, effectiveSelectedClips, lockedTrackIds],
  );

  const rippleTrimTailPlan = useMemo(
    () =>
      timeline
        ? computeRippleTrimToPlayheadPlan(timeline, studio.playheadMs, "tail", {
            selectedClips: effectiveSelectedClips,
            lockedTrackIds,
          })
        : null,
    [timeline, studio.playheadMs, effectiveSelectedClips, lockedTrackIds],
  );

  const inOutLiftPlan = useMemo(
    () =>
      timeline && inOutMetrics.isComplete
        ? computeInOutRangeEditPlan(timeline, editingSession.inOutRange, "lift", {
            lockedTrackIds,
          })
        : null,
    [timeline, inOutMetrics.isComplete, editingSession.inOutRange, lockedTrackIds],
  );

  const inOutExtractPlan = useMemo(
    () =>
      timeline && inOutMetrics.isComplete
        ? computeInOutRangeEditPlan(timeline, editingSession.inOutRange, "extract", {
            lockedTrackIds,
          })
        : null,
    [timeline, inOutMetrics.isComplete, editingSession.inOutRange, lockedTrackIds],
  );

  const canRippleTrimHead = Boolean(rippleTrimHeadPlan && rippleTrimHeadPlan.trims.length > 0);
  const canRippleTrimTail = Boolean(rippleTrimTailPlan && rippleTrimTailPlan.trims.length > 0);
  const canLiftInOutRange = Boolean(inOutLiftPlan && inOutLiftPlan.affectedCount > 0);
  const canExtractInOutRange = Boolean(inOutExtractPlan && inOutExtractPlan.affectedCount > 0);

  const executeRippleTrimToPlayhead = async (direction: RippleTrimDirection) => {
    if (!timeline) return;
    const plan = computeRippleTrimToPlayheadPlan(timeline, studio.playheadMs, direction, {
      selectedClips: effectiveSelectedClips,
      lockedTrackIds,
    });
    if (plan.trims.length === 0) return;

    for (const step of plan.trims) {
      await dispatchTrimClip(step.trackId, step.clipId, {
        startMs: step.startMs,
        durationMs: step.durationMs,
        sourceInMs: step.sourceInMs,
      });
    }
    for (const shift of plan.shifts) {
      await dispatchMoveClip(shift.fromTrackId, shift.clipId, shift.toTrackId, shift.targetStartMs);
    }
    seekPlayheadClamped(plan.nextPlayheadMs);
  };

  const executeInOutRangeEdit = async (mode: InOutRangeEditMode) => {
    if (!timeline) return;
    const plan = computeInOutRangeEditPlan(timeline, editingSession.inOutRange, mode, {
      lockedTrackIds,
    });
    if (plan.affectedCount === 0) return;

    if (shouldRouteMutationsToStore && activeContext && !activeContext.currentCompound) {
      compoundSequenceStoreActions.hydrate(
        updateSequenceTracks(getCompoundSequenceState(), activeContext.sequence.id, (tracks) =>
          applyInOutRangeEditPlanToTracks(tracks, plan),
        ),
      );
    } else {
      // 1. Splits first: split at outMs creates right half at outMs, then trim left half to leftDurationMs
      for (const splitStep of plan.splits) {
        let rightClipId: string | null = null;
        if (studio.splitTimelineClipWithId) {
          rightClipId = await studio.splitTimelineClipWithId(
            splitStep.trackId,
            splitStep.clipId,
            splitStep.splitAtMs,
          );
        } else {
          await studio.splitTimelineClip(splitStep.trackId, splitStep.clipId, splitStep.splitAtMs);
        }
        await dispatchTrimClip(splitStep.trackId, splitStep.clipId, {
          durationMs: splitStep.leftDurationMs,
        });
        if (
          mode === "extract" &&
          typeof rightClipId === "string" &&
          rightClipId.length > 0 &&
          splitStep.rightTargetStartMs !== splitStep.splitAtMs
        ) {
          await dispatchMoveClip(
            splitStep.trackId,
            rightClipId,
            splitStep.trackId,
            splitStep.rightTargetStartMs,
          );
        }
      }
      // 2. Removals wholly inside range
      for (const rem of plan.removals) {
        await dispatchRemoveClip(rem.trackId, rem.clipId);
      }
      // 3. Straddling trims
      for (const trimStep of plan.trims) {
        await dispatchTrimClip(trimStep.trackId, trimStep.clipId, {
          startMs: trimStep.startMs,
          durationMs: trimStep.durationMs,
          sourceInMs: trimStep.sourceInMs,
        });
      }
      // 4. Downstream shifts in extract mode (ascending startMs order)
      for (const shift of plan.shifts) {
        await dispatchMoveClip(
          shift.fromTrackId,
          shift.clipId,
          shift.toTrackId,
          shift.targetStartMs,
        );
      }
    }

    timelineEditingStoreActions.clearClipSelection();
    studio.clearClipSelection();
    seekPlayheadClamped(plan.nextPlayheadMs);
    if (mode === "extract") {
      timelineEditingStoreActions.clearInOutRange();
    }
  };

  const executeCloseGap = async (explicitGap?: TimelineGap) => {
    if (!timeline) return;
    const targetGap = explicitGap ?? activeSelectedGap;
    if (targetGap && isTrackProtected(targetGap.trackId)) return;
    let steps = targetGap ? computeCloseGapPlan(timeline, targetGap) : [];
    if (!targetGap) {
      const preferredTrack =
        studio.selectedTrackId && !isTrackProtected(studio.selectedTrackId)
          ? studio.selectedTrackId
          : undefined;
      steps = computeCloseAllTrackGapsPlan(timeline, preferredTrack, 50, lockedTrackIds);
      if (steps.length === 0) {
        steps = computeCloseAllTrackGapsPlan(timeline, undefined, 50, lockedTrackIds);
      }
    }
    for (const step of steps) {
      await dispatchMoveClip(step.fromTrackId, step.clipId, step.toTrackId, step.targetStartMs);
    }
    timelineEditingStoreActions.selectGap(null);
  };

  const executeRippleDelete = async () => {
    if (!timeline) return;
    const unlockedSelected = effectiveSelectedClips.filter((ref) => !isTrackProtected(ref.trackId));
    if (activeSelectedGap && unlockedSelected.length === 0) {
      await executeCloseGap(activeSelectedGap);
      return;
    }
    if (unlockedSelected.length === 0) return;
    const plan = computeRippleDeletePlan(timeline, unlockedSelected, lockedTrackIds);
    for (const rem of plan.removals) {
      await dispatchRemoveClip(rem.trackId, rem.clipId);
    }
    for (const step of plan.shifts) {
      await dispatchMoveClip(step.fromTrackId, step.clipId, step.toTrackId, step.targetStartMs);
    }
    timelineEditingStoreActions.clearClipSelection();
    studio.clearClipSelection();
  };

  const executeDeleteSelectedClips = async () => {
    const unlockedSelected = effectiveSelectedClips.filter((ref) => !isTrackProtected(ref.trackId));
    if (unlockedSelected.length === 0) return;
    if (unlockedSelected.length > 1) {
      for (const ref of unlockedSelected) {
        await dispatchRemoveClip(ref.trackId, ref.clipId);
      }
      timelineEditingStoreActions.clearClipSelection();
      studio.clearClipSelection();
      return;
    }
    if (shouldRouteMutationsToStore && unlockedSelected.length === 1) {
      const onlyRef = unlockedSelected[0];
      await dispatchRemoveClip(onlyRef.trackId, onlyRef.clipId);
      timelineEditingStoreActions.clearClipSelection();
      studio.clearClipSelection();
      return;
    }
    const onlyRef = unlockedSelected[0];
    await dispatchRemoveClip(onlyRef.trackId, onlyRef.clipId);
    timelineEditingStoreActions.clearClipSelection();
    studio.clearClipSelection();
  };

  const handleToggleClipMute = (
    track: TimelineTrackDto_Serialize,
    clip: TimelineClipDto_Serialize,
  ) => {
    if (isTrackProtected(track.id)) return;
    if (!shouldRouteMutationsToStore || !activeContext) {
      void studio.setClipMuted?.(track.id, clip.id, !clip.muted);
      return;
    }
    if (activeContext.currentCompound) {
      if (activeContext.sequence.id === primarySequenceId && studio.updateCompoundNestedClip) {
        void studio.updateCompoundNestedClip(activeContext.currentCompound.id, track.id, clip.id, {
          muted: !clip.muted,
        });
        return;
      }
      compoundSequenceStoreActions.updateNestedClipInCompound(
        activeContext.currentCompound.id,
        track.id,
        clip.id,
        (item) => ({ ...item, muted: !item.muted }),
      );
      return;
    }
    compoundSequenceStoreActions.hydrate(
      updateSequenceTracks(getCompoundSequenceState(), activeContext.sequence.id, (tracks) =>
        tracks.map((itemTrack) =>
          itemTrack.id === track.id
            ? {
                ...itemTrack,
                clips: itemTrack.clips.map((itemClip) =>
                  itemClip.id === clip.id ? { ...itemClip, muted: !itemClip.muted } : itemClip,
                ),
              }
            : itemTrack,
        ),
      ),
    );
  };

  const handleClipContextMenu = (
    e: ReactMouseEvent<HTMLButtonElement>,
    track: TimelineTrackDto_Serialize,
    clip: TimelineClipDto_Serialize,
  ) => {
    e.preventDefault();
    e.stopPropagation();
    studio.selectClip(track.id, clip.id);
    const extractedCompoundId = extractCompoundIdFromClip(clip);
    const resolvedCompoundId =
      extractedCompoundId && activeContext?.sequence.compoundClips[extractedCompoundId]
        ? extractedCompoundId
        : null;
    setClipContextMenu({
      trackId: track.id,
      clipId: clip.id,
      clipName: clip.name,
      muted: Boolean(clip.muted),
      compoundId: resolvedCompoundId,
      x: e.clientX,
      y: e.clientY,
    });
  };

  useEffect(() => {
    if (!clipContextMenu) return;
    const dismiss = () => setClipContextMenu(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setClipContextMenu(null);
      }
    };
    window.addEventListener("pointerdown", dismiss);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", dismiss);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [clipContextMenu]);

  const pxPerSecond = 38 * studio.timelineZoom;
  const minVisibleMs = Math.ceil((Math.max(1200, studio.viewportWidth - 180) / pxPerSecond) * 1000);
  const totalMs = Math.max(20000, minVisibleMs, (timeline?.totalDurationMs ?? 0) + 4000);

  const prevTimelineMarker = useMemo(
    () => findPrevMarker(activeMarkers, studio.playheadMs),
    [activeMarkers, studio.playheadMs],
  );
  const nextTimelineMarker = useMemo(
    () => findNextMarker(activeMarkers, studio.playheadMs),
    [activeMarkers, studio.playheadMs],
  );

  const allBeatGridTicks = useMemo(
    () => computeBeatGridTicks(activeBeatConfig, totalMs),
    [activeBeatConfig, totalMs],
  );
  const visibleBeatGridTicks = useMemo(
    () =>
      activeBeatConfig.snapToDownbeatsOnly || allBeatGridTicks.length > 1500
        ? allBeatGridTicks.filter((tick) => tick.isDownbeat)
        : allBeatGridTicks,
    [activeBeatConfig.snapToDownbeatsOnly, allBeatGridTicks],
  );

  const seekPlayheadClamped = (timeMs: number) => {
    notifyShuttleStop();
    studio.setIsPlaying(false);
    studio.setPlayheadMs(Math.max(0, Math.min(totalMs, Math.round(timeMs))));
  };

  const markersToolbarActions = createMultiTrackMarkersToolbarActions({
    projectId: resolvedMarkersProjectId,
    playheadMs: studio.playheadMs,
    totalDurationMs: totalMs,
    onSeekMs: seekPlayheadClamped,
  });

  const handleChangeMarkers = (next: TimelineMarker[]) => {
    if (getTimelineMarkersState().projectId !== resolvedMarkersProjectId) {
      timelineMarkersStoreActions.activateProject(resolvedMarkersProjectId);
    }
    timelineMarkersStoreActions.setMarkers(next);
  };

  const handleChangeBeatConfig = (next: BeatGridConfig) => {
    if (getTimelineMarkersState().projectId !== resolvedMarkersProjectId) {
      timelineMarkersStoreActions.activateProject(resolvedMarkersProjectId);
    }
    timelineMarkersStoreActions.setBeatConfig(next);
  };

  const handleToggleMarkersPanel = () => {
    const nextOpen = !markersPanelOpen;
    setInitialMarkersOverride(false);
    if (getTimelineMarkersState().projectId !== resolvedMarkersProjectId) {
      timelineMarkersStoreActions.activateProject(resolvedMarkersProjectId);
    }
    timelineMarkersStoreActions.setPanelOpen(nextOpen);
    if (nextOpen && studio.density !== "desktop") {
      setMixerOpen(false);
    }
  };

  const shortcutHandlersRef = useRef<{
    studio: StudioStateController;
    modalOpen: boolean;
    handlers: MultiTrackTimelineShortcutHandlers;
  }>({
    studio,
    modalOpen,
    handlers: {
      playheadMs: studio.playheadMs,
      rippleDelete: executeRippleDelete,
      quickAddMarker: () => markersToolbarActions.addMarkerAtPlayhead(),
      selectTrimMode: (mode: TrimEditMode) => {
        setTrimMode(mode);
        studio.setTimelineTool("select");
      },
      setInPoint: (timeMs: number) => timelineEditingStoreActions.setInPoint(timeMs),
      setOutPoint: (timeMs: number) => timelineEditingStoreActions.setOutPoint(timeMs),
      clearInOutRange: () => timelineEditingStoreActions.clearInOutRange(),
      rippleTrimHead: () => executeRippleTrimToPlayhead("head"),
      rippleTrimTail: () => executeRippleTrimToPlayhead("tail"),
      liftInOutRange: () => executeInOutRangeEdit("lift"),
      extractInOutRange: () => executeInOutRangeEdit("extract"),
      jumpToInPoint: () => {
        if (editingSession.inOutRange.inMs !== null) {
          seekPlayheadClamped(editingSession.inOutRange.inMs);
        }
      },
      jumpToOutPoint: () => {
        if (editingSession.inOutRange.outMs !== null) {
          seekPlayheadClamped(editingSession.inOutRange.outMs);
        }
      },
    },
  });
  shortcutHandlersRef.current = {
    studio,
    modalOpen,
    handlers: {
      playheadMs: studio.playheadMs,
      rippleDelete: executeRippleDelete,
      quickAddMarker: () => markersToolbarActions.addMarkerAtPlayhead(),
      selectTrimMode: (mode: TrimEditMode) => {
        setTrimMode(mode);
        studio.setTimelineTool("select");
      },
      setInPoint: (timeMs: number) => timelineEditingStoreActions.setInPoint(timeMs),
      setOutPoint: (timeMs: number) => timelineEditingStoreActions.setOutPoint(timeMs),
      clearInOutRange: () => timelineEditingStoreActions.clearInOutRange(),
      rippleTrimHead: () => executeRippleTrimToPlayhead("head"),
      rippleTrimTail: () => executeRippleTrimToPlayhead("tail"),
      liftInOutRange: () => executeInOutRangeEdit("lift"),
      extractInOutRange: () => executeInOutRangeEdit("extract"),
      jumpToInPoint: () => {
        if (editingSession.inOutRange.inMs !== null) {
          seekPlayheadClamped(editingSession.inOutRange.inMs);
        }
      },
      jumpToOutPoint: () => {
        if (editingSession.inOutRange.outMs !== null) {
          seekPlayheadClamped(editingSession.inOutRange.outMs);
        }
      },
    },
  };

  const windowPointerHandlersRef = useRef<{
    onMove: (clientX: number, clientY: number) => void;
    onUp: () => void;
    onCancel: () => void;
  }>({
    onMove: () => {},
    onUp: () => {},
    onCancel: () => {},
  });

  useEffect(() => {
    if (!dragState || pointerCapturedRef.current) return;
    const onPointerMove = (event: globalThis.PointerEvent) => {
      if (!matchesActivePointerId(activePointerIdRef.current, event.pointerId)) return;
      windowPointerHandlersRef.current.onMove(event.clientX, event.clientY);
    };
    const onPointerUp = (event: globalThis.PointerEvent) => {
      if (!matchesActivePointerId(activePointerIdRef.current, event.pointerId)) return;
      windowPointerHandlersRef.current.onUp();
    };
    const onPointerCancel = (event: globalThis.PointerEvent) => {
      if (!matchesActivePointerId(activePointerIdRef.current, event.pointerId)) return;
      windowPointerHandlersRef.current.onCancel();
    };
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
    };
  }, [dragState]);

  const windowScrubHandlersRef = useRef<{
    onMove: (clientX: number) => void;
    onUp: () => void;
    onCancel: () => void;
  }>({
    onMove: () => {},
    onUp: () => {},
    onCancel: () => {},
  });

  useEffect(() => {
    if (!isRulerScrubbing || rulerCapturedRef.current) return;
    const onPointerMove = (event: globalThis.PointerEvent) => {
      if (!matchesActivePointerId(scrubPointerIdRef.current, event.pointerId)) return;
      windowScrubHandlersRef.current.onMove(event.clientX);
    };
    const onPointerUp = (event: globalThis.PointerEvent) => {
      if (!matchesActivePointerId(scrubPointerIdRef.current, event.pointerId)) return;
      windowScrubHandlersRef.current.onUp();
    };
    const onPointerCancel = (event: globalThis.PointerEvent) => {
      if (!matchesActivePointerId(scrubPointerIdRef.current, event.pointerId)) return;
      windowScrubHandlersRef.current.onCancel();
    };
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
    };
  }, [isRulerScrubbing]);

  // Bind M (color marker at playhead), I (In point), O (Out point), Alt+X (clear I/O),
  // Shift+Delete (ripple delete), and R/Y/U/T/V (DaVinci Pro Trim Edit Modes)
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const current = shortcutHandlersRef.current;
      handleMultiTrackTimelineKeyDown(event, current.studio, current.handlers, {
        modalOpen: current.modalOpen,
      });
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Order tracks cleanly: upper video tracks on top (V3 -> V2 -> V1), then Subtitle (S1), then Audio (A1, A2, A3)
  const { orderedTracks, firstAudioIndex, videoTrackCount } = useMemo(() => {
    if (!timeline) return { orderedTracks: [], firstAudioIndex: 0, videoTrackCount: 0 };
    const videoTracks = timeline.tracks
      .filter((t) => t.kind === "video")
      .slice()
      .reverse();
    const subtitleTracks = timeline.tracks.filter((t) => t.kind === "subtitle");
    const audioTracks = timeline.tracks.filter(
      (t) => t.kind === "audio_bgm" || t.kind === "audio_ambient" || t.kind === "audio_sfx",
    );
    const upper = [...videoTracks, ...subtitleTracks];
    return {
      orderedTracks: [...upper, ...audioTracks],
      firstAudioIndex: upper.length,
      videoTrackCount: videoTracks.length,
    };
  }, [timeline]);

  if (!timeline) {
    return null;
  }

  const timelineWidthPx = Math.max(780, Math.round((totalMs / 1000) * pxPerSecond) + 80);
  const msToPx = (ms: number) => (ms / 1000) * pxPerSecond;
  const pxToMs = (px: number) => Math.round((px / pxPerSecond) * 1000);

  const headerWidthClass =
    studio.density === "desktop"
      ? "w-[168px]"
      : studio.density === "laptop"
        ? "w-[146px]"
        : "w-[116px]";
  const trackRowHeight = studio.density === "desktop" ? 42 : studio.density === "laptop" ? 36 : 31;

  const adjustmentRowHeight = 28;
  const hasAdjustmentClips = proEdits.adjustmentClips.length > 0;
  const beatMarkerCount = proEdits.markers.filter((m) => m.kind === "beat").length;
  const visibleProEditsMarkers = getVisibleTimelineMarkers(
    proEdits.markers,
    proEdits.beatMarkerDisplayMode,
  );

  const snapPointsMs = (ignoreClipId?: string): number[] =>
    collectTimelineSnapPoints(
      timeline,
      studio.playheadMs,
      visibleProEditsMarkers,
      proEdits.adjustmentClips,
      ignoreClipId,
    );

  const subtitleSnapPointsMs = (ignoreCueId: string): number[] => {
    const extraSnapPoints: number[] = [];
    for (const marker of visibleProEditsMarkers) {
      extraSnapPoints.push(marker.timeMs);
    }
    for (const marker of activeMarkers) {
      extraSnapPoints.push(marker.timeMs);
    }
    if (activeBeatConfig.enabled && activeBeatConfig.snapToBeat) {
      for (const tick of visibleBeatGridTicks) {
        extraSnapPoints.push(Math.round(tick.timeMs));
      }
    }
    for (const adj of proEdits.adjustmentClips) {
      extraSnapPoints.push(adj.startMs, adj.startMs + adj.durationMs);
    }
    return collectSubtitleSnapPoints(timeline, studio.playheadMs, extraSnapPoints, ignoreCueId);
  };

  const applyMagneticSnap = (
    rawMs: number,
    clipDurationMs: number,
    ignoreClipId: string,
  ): { snappedMs: number; guideMs: number | null } => {
    const outcome = resolveTimelineClipDragSnap({
      rawStartMs: rawMs,
      clipDurationMs,
      totalDurationMs: totalMs,
      snapEnabled: studio.snapEnabled,
      baseSnapPoints: snapPointsMs(ignoreClipId),
      baseThresholdMs: Math.max(120, pxToMs(10)),
      markers: activeMarkers,
      beatConfig: activeBeatConfig,
    });
    return { snappedMs: outcome.snappedMs, guideMs: outcome.guideMs };
  };

  const updatePlayheadFromClientX = (clientX: number) => {
    const el = lanesRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const offsetX = clientX - rect.left + el.scrollLeft;
    const rawMs = Math.max(0, Math.min(totalMs, Math.round((offsetX / pxPerSecond) * 1000)));
    const markerAndClipPoints = collectTimelineSnapPoints(
      timeline,
      0,
      visibleProEditsMarkers,
      proEdits.adjustmentClips,
    );
    const { snappedMs, guideMs } = resolveTimelineScrubSnap({
      rawMs,
      totalDurationMs: totalMs,
      snapEnabled: studio.snapEnabled,
      baseSnapPoints: markerAndClipPoints,
      baseThresholdMs: Math.max(90, pxToMs(7)),
      markers: activeMarkers,
      beatConfig: activeBeatConfig,
    });
    setRulerSnapGuideMs(guideMs);
    studio.setPlayheadMs(Math.max(0, Math.min(totalMs, snappedMs)));
  };

  const handleDetectBeatsToolbar = () => {
    const bgmTrack = timeline.tracks.find((t) => t.kind === "audio_bgm");
    const firstBgmClip = bgmTrack?.clips[0];
    const matchedAsset = firstBgmClip
      ? studio.mediaAssets.find((a) => a.path === firstBgmClip.sourcePath)
      : undefined;
    const durationMs =
      firstBgmClip?.durationMs ?? Math.max(8000, timeline.totalDurationMs || 12000);
    void proEditsStoreActions.detectBeatsToMarkers({
      projectId: studio.project?.id,
      sourcePath: firstBgmClip?.sourcePath,
      sourceName: firstBgmClip?.name ?? "タイムライン BGM",
      timelineOffsetMs: firstBgmClip?.startMs ?? 0,
      durationMs,
      targetBpm: proEdits.beatTargetBpm,
      sensitivity: proEdits.beatSensitivity,
      waveformPeaks: matchedAsset?.waveformPeaks.filter((v): v is number => typeof v === "number"),
      replaceExistingBeats: true,
    });
  };

  const clearDragAbortListeners = () => {
    const cleanup = dragAbortCleanupRef.current;
    dragAbortCleanupRef.current = null;
    cleanup?.();
  };

  const clearScrubAbortListeners = () => {
    const cleanup = scrubAbortCleanupRef.current;
    scrubAbortCleanupRef.current = null;
    cleanup?.();
  };

  const releaseActiveClipDragState = () => {
    const pointerId = activePointerIdRef.current;
    const target = activePointerTargetRef.current;
    pointerCapturedRef.current = false;
    activePointerIdRef.current = null;
    activePointerTargetRef.current = null;
    clearDragAbortListeners();
    updateDragState(null);
    releasePointerCaptureSafely(target, pointerId);
  };

  const cancelActiveClipDrag = () => {
    const active = dragStateRef.current;
    if (!active) return;
    releaseActiveClipDragState();
    // fade-in/fade-out もドラッグ中はローカル下書きのみなのでグローバル復元・クリア不要
  };
  cancelActiveClipDragRef.current = cancelActiveClipDrag;

  const beginTimelineDragCapture = (target: HTMLElement, pointerId: number) => {
    clearDragAbortListeners();
    activePointerIdRef.current = pointerId;
    activePointerTargetRef.current = target;
    pointerCapturedRef.current = trySetPointerCapture(target, pointerId);
    dragAbortCleanupRef.current = attachActiveDragAbortListeners({
      onCancel: () => cancelActiveClipDragRef.current(),
    });
  };

  const finishRulerScrub = (restorePlayhead: boolean) => {
    if (!scrubbingRef.current) return;
    const pointerId = scrubPointerIdRef.current;
    const target = scrubTargetRef.current;
    const startPlayheadMs = scrubStartPlayheadMsRef.current;
    scrubbingRef.current = false;
    rulerCapturedRef.current = false;
    setIsRulerScrubbing(false);
    scrubPointerIdRef.current = null;
    scrubTargetRef.current = null;
    clearScrubAbortListeners();
    setRulerSnapGuideMs(null);
    releasePointerCaptureSafely(target, pointerId);
    if (restorePlayhead) {
      studio.setPlayheadMs(startPlayheadMs);
    }
  };
  cancelRulerScrubRef.current = () => finishRulerScrub(true);

  const handleAdjustmentPointerDown = (
    e: PointerEvent<HTMLButtonElement>,
    adj: AdjustmentClipSpec,
  ) => {
    if (e.button !== 0 || dragStateRef.current) return;
    e.stopPropagation();
    proEditsStoreActions.selectAdjustmentClip(adj.id);
    beginTimelineDragCapture(e.currentTarget, e.pointerId);
    updateDragState({
      kind: "adj-move",
      adjId: adj.id,
      origStartMs: adj.startMs,
      origDurationMs: adj.durationMs,
      startClientX: e.clientX,
      currentStartMs: adj.startMs,
      snapGuideMs: null,
      moved: false,
    });
  };

  const onRulerPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || scrubbingRef.current || dragStateRef.current) return;
    scrubbingRef.current = true;
    scrubPointerIdRef.current = e.pointerId;
    scrubTargetRef.current = e.currentTarget;
    scrubStartPlayheadMsRef.current = studio.playheadMs;
    rulerCapturedRef.current = trySetPointerCapture(e.currentTarget, e.pointerId);
    setIsRulerScrubbing(true);
    scrubAbortCleanupRef.current = attachActiveDragAbortListeners({
      onCancel: () => cancelRulerScrubRef.current(),
    });
    notifyShuttleStop();
    studio.setIsPlaying(false);
    updatePlayheadFromClientX(e.clientX);
  };

  const onRulerPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!scrubbingRef.current) return;
    if (!matchesActivePointerId(scrubPointerIdRef.current, e.pointerId)) return;
    updatePlayheadFromClientX(e.clientX);
  };

  const onRulerPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!scrubbingRef.current) return;
    if (!matchesActivePointerId(scrubPointerIdRef.current, e.pointerId)) return;
    finishRulerScrub(false);
  };

  const onRulerPointerCancel = (e: PointerEvent<HTMLDivElement>) => {
    if (!scrubbingRef.current) return;
    if (!matchesActivePointerId(scrubPointerIdRef.current, e.pointerId)) return;
    finishRulerScrub(true);
  };

  const collectTrackRowRects = (): TrackRowRect[] => {
    const fallbackTopBase =
      (lanesRef.current?.getBoundingClientRect().top ?? 0) +
      22 +
      (hasAdjustmentClips ? adjustmentRowHeight : 0);
    return orderedTracks.map((track, idx) => {
      const el = trackRowRefs.current.get(track.id);
      const rect = el?.getBoundingClientRect();
      if (rect && rect.height > 0) {
        return {
          trackId: track.id,
          trackKind: track.kind,
          top: rect.top,
          bottom: rect.bottom,
        };
      }
      const top = fallbackTopBase + idx * trackRowHeight;
      return {
        trackId: track.id,
        trackKind: track.kind,
        top,
        bottom: top + trackRowHeight,
      };
    });
  };

  const resolveVerticalTrackMove = (fromTrackId: string, clientY: number, startClientY: number) => {
    const fromTrack = orderedTracks.find((t) => t.id === fromTrackId);
    if (!fromTrack) {
      return {
        targetTrackId: fromTrackId,
        hoveredTrackId: fromTrackId,
        isCrossTrack: false,
        compatible: true,
      };
    }
    const resolved = resolveTargetTrackForVerticalDrag(
      clientY,
      collectTrackRowRects(),
      fromTrack.kind,
      {
        sourceTrackId: fromTrackId,
        startPointerY: startClientY,
        verticalThresholdPx: VERTICAL_TRACK_DRAG_THRESHOLD_PX,
      },
    );
    if (resolved.targetTrackId && isTrackProtected(resolved.targetTrackId)) {
      return {
        ...resolved,
        targetTrackId: fromTrackId,
        compatible: false,
      };
    }
    return resolved;
  };

  const dispatchDropMediaAsset = async (
    payload: MediaAssetDragPayload,
    track: TimelineTrackDto_Serialize,
    startMs: number,
  ) => {
    if (!shouldRouteMutationsToStore || !activeContext) {
      if (studio.dropMediaAssetToTimeline) {
        await studio.dropMediaAssetToTimeline({
          assetId: payload.assetId,
          kind: payload.kind,
          name: payload.name,
          durationMs: payload.durationMs,
          sourcePath: payload.sourcePath,
          trackId: track.id,
          startMs,
        });
      } else {
        await studio.appendMediaClipsToTimeline([payload.assetId], "exact", {
          trackId: track.id,
          startMs,
        });
      }
      return;
    }

    const newClipId = `dnd_${payload.assetId}_${Date.now().toString(36)}`;
    const matchedAsset = studio.mediaAssets.find((item) => item.id === payload.assetId);
    const newClip: TimelineClipDto_Serialize = {
      id: newClipId,
      name: payload.name,
      sourcePath: payload.sourcePath ?? matchedAsset?.path ?? `local://${payload.name}`,
      startMs: Math.max(0, Math.round(startMs)),
      durationMs: Math.max(100, Math.round(payload.durationMs || 5000)),
      sourceInMs: 0,
      transform: { ...DEFAULT_CLIP_TRANSFORM },
      adjustment: { ...ZERO_CLIP_ADJUSTMENT },
      transitionIn: null,
      keyframes: [],
      effects: [],
      volumeDb: 0,
      muted: false,
    };
    compoundSequenceStoreActions.hydrate(
      updateSequenceTracks(getCompoundSequenceState(), activeContext.sequence.id, (tracks) =>
        tracks.map((itemTrack) =>
          itemTrack.id === track.id
            ? {
                ...itemTrack,
                clips: [...itemTrack.clips, newClip].sort((a, b) => a.startMs - b.startMs),
              }
            : itemTrack,
        ),
      ),
    );
    studio.selectClip(track.id, newClipId);
  };

  const applyDroppedPresetToClip = async (
    payload: PresetDragPayload,
    track: TimelineTrackDto_Serialize,
    clip: TimelineClipDto_Serialize,
  ) => {
    studio.selectClip(track.id, clip.id);
    const isDirectTransitionCard =
      payload.presetId.startsWith("transition_style:") || payload.presetId.startsWith("preset_tr_");

    if (payload.transitionStyle && isDirectTransitionCard) {
      const meta = findTransitionStyleMeta(payload.transitionStyle);
      const durationMs = Math.max(50, Math.round(payload.durationMs ?? meta.defaultDurationMs));
      proEditsStoreActions.setStyledTransition(clip.id, {
        clipId: clip.id,
        style: payload.transitionStyle,
        durationMs,
        intensity: 1.0,
        colorHex: meta.supportsColor ? (meta.defaultColorHex ?? "#ffffff") : null,
        angleDeg: meta.supportsAngle ? (meta.defaultAngleDeg ?? 35) : null,
      });
      const legacyKind =
        payload.transitionKind ?? mapTransitionStyleToLegacyKind(payload.transitionStyle);
      if (studio.setClipTransitionForTarget) {
        await studio.setClipTransitionForTarget(track.id, clip.id, {
          kind: legacyKind,
          durationMs,
        });
      } else {
        await studio.setSelectedClipTransition({
          kind: legacyKind,
          durationMs,
        });
      }
      recoveryStoreActions.pushToast({
        severity: "success",
        title: `トランジションを適用しました: ${payload.name}`,
        message: `${clip.name} (${formatTrackDisplayName(track)}) に適用`,
        autoDismissMs: 3200,
      });
      return;
    }

    const creativePreset = findPresetInState(payload.presetId);
    if (creativePreset) {
      if (creativePreset.category === "transition" && payload.transitionStyle) {
        const meta = findTransitionStyleMeta(payload.transitionStyle);
        const durationMs = Math.max(
          50,
          Math.round(creativePreset.duration_ms ?? payload.durationMs ?? meta.defaultDurationMs),
        );
        proEditsStoreActions.setStyledTransition(clip.id, {
          clipId: clip.id,
          style: payload.transitionStyle,
          durationMs,
          intensity: 1.0,
          colorHex: meta.supportsColor ? (meta.defaultColorHex ?? "#ffffff") : null,
          angleDeg: meta.supportsAngle ? (meta.defaultAngleDeg ?? 35) : null,
        });
      }
      await studio.applyCreativePreset?.(creativePreset, {
        trackId: track.id,
        clipId: clip.id,
      });
      recoveryStoreActions.pushToast({
        severity: "success",
        title: `プリセットを適用しました: ${creativePreset.name}`,
        message: `${clip.name} (${formatTrackDisplayName(track)}) に適用`,
        autoDismissMs: 3200,
      });
      return;
    }

    if (payload.transitionStyle) {
      const meta = findTransitionStyleMeta(payload.transitionStyle);
      const durationMs = Math.max(50, Math.round(payload.durationMs ?? meta.defaultDurationMs));
      proEditsStoreActions.setStyledTransition(clip.id, {
        clipId: clip.id,
        style: payload.transitionStyle,
        durationMs,
        intensity: 1.0,
        colorHex: meta.supportsColor ? (meta.defaultColorHex ?? "#ffffff") : null,
        angleDeg: meta.supportsAngle ? (meta.defaultAngleDeg ?? 35) : null,
      });
      await studio.setClipTransitionForTarget?.(track.id, clip.id, {
        kind: payload.transitionKind ?? mapTransitionStyleToLegacyKind(payload.transitionStyle),
        durationMs,
      });
      recoveryStoreActions.pushToast({
        severity: "success",
        title: `トランジションを適用しました: ${payload.name}`,
        message: `${clip.name} に適用`,
        autoDismissMs: 3200,
      });
    }
  };

  const computeLaneDropPosition = (clientX: number, laneEl: HTMLElement) => {
    const scrollContainer = lanesRef.current;
    const laneRect = scrollContainer
      ? scrollContainer.getBoundingClientRect()
      : laneEl.getBoundingClientRect();
    const scrollLeft = scrollContainer ? scrollContainer.scrollLeft : 0;
    const snapTargets = studio.snapEnabled ? snapPointsMs() : [];
    return computeDropTimeMs(
      clientX,
      laneRect,
      pxPerSecond,
      scrollLeft,
      snapTargets,
      studio.snapEnabled ? DEFAULT_DROP_SNAP_THRESHOLD_PX : 0,
    );
  };

  const handleTrackLaneDragOver = (
    e: ReactDragEvent<HTMLElement>,
    track: TimelineTrackDto_Serialize,
  ) => {
    const isMediaDrag = hasMediaAssetDragType(e.dataTransfer);
    const isOsFileDrag = hasOsFileDragType(e.dataTransfer);
    if (!isMediaDrag && !isOsFileDrag) {
      return;
    }
    e.preventDefault();
    if (isTrackProtected(track.id)) {
      e.dataTransfer.dropEffect = "none";
      const dropCalc = computeLaneDropPosition(e.clientX, e.currentTarget);
      setTrackDropPreview({
        trackId: track.id,
        startMs: dropCalc.startMs,
        guideX: dropCalc.guideX,
        durationMs: 5000,
        label: "トラック保護中",
        compatible: false,
        sourceKind: isMediaDrag ? "media-asset" : "os-file",
        incompatibilityReason: "保護ロック中のトラックには配置できません",
      });
      return;
    }
    const dropCalc = computeLaneDropPosition(e.clientX, e.currentTarget);

    if (isMediaDrag) {
      const payload = readMediaAssetDragPayload(e.dataTransfer);
      const compatible = payload
        ? isAssetKindCompatibleWithTrackKind(payload.kind, track.kind)
        : track.kind !== "subtitle";
      e.dataTransfer.dropEffect = compatible ? "copy" : "none";
      setClipPresetDropTarget(null);
      setTrackDropPreview({
        trackId: track.id,
        startMs: dropCalc.startMs,
        guideX: dropCalc.guideX,
        durationMs: payload?.durationMs ?? 5000,
        label: payload?.name ?? "メディア素材",
        compatible,
        sourceKind: "media-asset",
        incompatibilityReason: compatible
          ? undefined
          : track.kind === "subtitle"
            ? "字幕トラックには配置できません"
            : track.kind === "video"
              ? "音声素材は音声トラックへ配置してください"
              : "映像・画像素材は映像トラックへ配置してください",
      });
      return;
    }

    e.dataTransfer.dropEffect = "copy";
    setClipPresetDropTarget(null);
    setTrackDropPreview({
      trackId: track.id,
      startMs: dropCalc.startMs,
      guideX: dropCalc.guideX,
      durationMs: 5000,
      label: "OSファイルを配置",
      compatible: true,
      sourceKind: "os-file",
    });
  };

  const handleTrackLaneDragLeave = (e: ReactDragEvent<HTMLElement>, trackId: string) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) {
      return;
    }
    setTrackDropPreview((prev) => (prev?.trackId === trackId ? null : prev));
  };

  const handleTrackLaneDrop = (
    e: ReactDragEvent<HTMLElement>,
    track: TimelineTrackDto_Serialize,
  ) => {
    if (isTrackProtected(track.id)) {
      e.preventDefault();
      setTrackDropPreview(null);
      setClipPresetDropTarget(null);
      clearActiveTimelineDragSession();
      return;
    }
    const mediaPayload = readMediaAssetDragPayload(e.dataTransfer);
    const droppedFiles = e.dataTransfer.files;
    const isPresetOnly =
      !mediaPayload &&
      (!droppedFiles || droppedFiles.length === 0) &&
      hasPresetDragType(e.dataTransfer);

    if (isPresetOnly) {
      e.preventDefault();
      setTrackDropPreview(null);
      setClipPresetDropTarget(null);
      clearActiveTimelineDragSession();
      recoveryStoreActions.pushToast({
        severity: "info",
        title: "クリップ上へドロップしてください",
        message: "プリセット・トランジションは配置済みクリップの上へドロップして適用します",
        autoDismissMs: 3000,
      });
      return;
    }

    if (!mediaPayload && (!droppedFiles || droppedFiles.length === 0)) {
      return;
    }

    e.preventDefault();
    const dropCalc = computeLaneDropPosition(e.clientX, e.currentTarget);
    setTrackDropPreview(null);
    setClipPresetDropTarget(null);
    clearActiveTimelineDragSession();

    if (mediaPayload) {
      if (!isAssetKindCompatibleWithTrackKind(mediaPayload.kind, track.kind)) {
        recoveryStoreActions.pushToast({
          severity: "warning",
          title: "トラック種別が一致しません",
          message: `「${mediaPayload.name}」は ${formatTrackDisplayName(track)} に配置できません`,
          autoDismissMs: 3200,
        });
        return;
      }
      void dispatchDropMediaAsset(mediaPayload, track, dropCalc.startMs);
      return;
    }

    if (droppedFiles && droppedFiles.length > 0) {
      void studio.dropOsFilesToTimeline?.(droppedFiles, track.id, dropCalc.startMs);
    }
  };

  const handleClipPresetDragOver = (
    e: ReactDragEvent<HTMLElement>,
    track: TimelineTrackDto_Serialize,
    clip: TimelineClipDto_Serialize,
  ) => {
    if (!hasPresetDragType(e.dataTransfer)) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const payload = readPresetDragPayload(e.dataTransfer);
    const compatible = payload
      ? isPresetCompatibleWithTrackKind(payload.category, track.kind)
      : track.kind === "video";
    e.dataTransfer.dropEffect = compatible ? "copy" : "none";
    setTrackDropPreview(null);
    setClipPresetDropTarget({
      trackId: track.id,
      clipId: clip.id,
      presetName: payload?.name ?? "プリセット",
      category: payload?.category ?? "effect_look",
      compatible,
    });
  };

  const handleClipPresetDragLeave = (e: ReactDragEvent<HTMLElement>, clipId: string) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) {
      return;
    }
    setClipPresetDropTarget((prev) => (prev?.clipId === clipId ? null : prev));
  };

  const handleClipPresetDrop = (
    e: ReactDragEvent<HTMLElement>,
    track: TimelineTrackDto_Serialize,
    clip: TimelineClipDto_Serialize,
  ) => {
    const payload = readPresetDragPayload(e.dataTransfer);
    if (!payload) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    setClipPresetDropTarget(null);
    setTrackDropPreview(null);
    clearActiveTimelineDragSession();

    if (!isPresetCompatibleWithTrackKind(payload.category, track.kind)) {
      recoveryStoreActions.pushToast({
        severity: "warning",
        title: "このクリップには適用できません",
        message: `「${payload.name}」は ${formatTrackDisplayName(track)} のクリップには非対応です`,
        autoDismissMs: 3200,
      });
      return;
    }
    void applyDroppedPresetToClip(payload, track, clip);
  };

  const resolveMediaSourceDurationMs = (sourcePath: string): number | undefined => {
    const matched = studio.mediaAssets.find((asset) => asset.path === sourcePath);
    if (!matched || matched.durationMs === null || !Number.isFinite(matched.durationMs)) {
      return undefined;
    }
    return matched.durationMs;
  };

  const computePlanForProTrimMode = (
    mode: ActiveProTrimMode,
    track: TimelineTrackDto_Serialize,
    clip: TimelineClipDto_Serialize,
    deltaMs: number,
    options?: {
      edge?: "start" | "end";
      leftClipId?: string;
      rightClipId?: string;
    },
  ): ProTrimPlan => {
    const fps = timeline.fps;
    if (mode === "roll") {
      const pair =
        options?.leftClipId && options?.rightClipId
          ? { leftClipId: options.leftClipId, rightClipId: options.rightClipId }
          : resolveDefaultRollPairForClip(track, clip.id);
      if (!pair) {
        return computeRollEditPlan(track, clip.id, "", deltaMs, DEFAULT_MIN_CLIP_DURATION_MS, {
          fps,
        });
      }
      const leftClip = track.clips.find((item) => item.id === pair.leftClipId);
      const rightClip = track.clips.find((item) => item.id === pair.rightClipId);
      return computeRollEditPlan(
        track,
        pair.leftClipId,
        pair.rightClipId,
        deltaMs,
        DEFAULT_MIN_CLIP_DURATION_MS,
        {
          fps,
          leftSourceDurationMs: leftClip
            ? resolveMediaSourceDurationMs(leftClip.sourcePath)
            : undefined,
          rightSourceDurationMs: rightClip
            ? resolveMediaSourceDurationMs(rightClip.sourcePath)
            : undefined,
        },
      );
    }

    if (mode === "slip") {
      return computeSlipEditPlan(clip, deltaMs, resolveMediaSourceDurationMs(clip.sourcePath), {
        trackId: track.id,
        fps,
      });
    }

    if (mode === "slide") {
      return computeSlideEditPlan(track, clip.id, deltaMs, DEFAULT_MIN_CLIP_DURATION_MS, { fps });
    }

    return computeRippleTrimPlan(
      track,
      clip.id,
      options?.edge ?? "end",
      deltaMs,
      DEFAULT_MIN_CLIP_DURATION_MS,
      {
        fps,
        sourceDurationMs: resolveMediaSourceDurationMs(clip.sourcePath),
      },
    );
  };

  const executeProTrimPlan = async (plan: ProTrimPlan) => {
    await applyProTrimPlanWithDispatcher(plan, dispatchTrimClip);
    setLastTrimFeedback({
      mode: plan.mode,
      appliedDeltaMs: plan.appliedDeltaMs,
      hudLabel: plan.hudLabel,
      summaryJa: plan.summaryJa,
      clamped: plan.clamped,
    });
  };

  const activeTrimTarget = (() => {
    const primaryRef =
      effectiveSelectedClips[0] ??
      (studio.selectedTrackId && studio.selectedClipId
        ? { trackId: studio.selectedTrackId, clipId: studio.selectedClipId }
        : null);
    if (!primaryRef) return null;
    const track = timeline.tracks.find((item) => item.id === primaryRef.trackId);
    if (!track || track.kind === "subtitle") return null;
    const clip = track.clips.find((item) => item.id === primaryRef.clipId);
    return clip ? { track, clip } : null;
  })();

  const handleProTrimNudgeFrames = async (frames: number) => {
    if (trimMode === "select" || !activeTrimTarget) return;
    const deltaMs = framesToMs(frames, timeline.fps);
    const plan = computePlanForProTrimMode(
      trimMode,
      activeTrimTarget.track,
      activeTrimTarget.clip,
      deltaMs,
    );
    await executeProTrimPlan(plan);
  };

  const handleClipBodyPointerDown = (
    e: PointerEvent<HTMLButtonElement>,
    track: TimelineTrackDto_Serialize,
    clip: TimelineClipDto_Serialize,
  ) => {
    if (e.button !== 0 || dragStateRef.current) return;
    e.stopPropagation();
    if (isTrackProtected(track.id)) {
      return;
    }

    // Blade tool: split immediately at clicked timestamp
    if (studio.timelineTool === "blade") {
      const el = lanesRef.current;
      if (el) {
        const rect = el.getBoundingClientRect();
        const offsetX = e.clientX - rect.left + el.scrollLeft;
        const clickMs = Math.round((offsetX / pxPerSecond) * 1000);
        if (clickMs > clip.startMs + 80 && clickMs < clip.startMs + clip.durationMs - 80) {
          void studio.splitTimelineClip(track.id, clip.id, clickMs);
          return;
        }
      }
    }

    const clickedRef: ClipRef = { trackId: track.id, clipId: clip.id };
    const isAdditiveMod = e.metaKey || e.ctrlKey;
    const isRangeShift = e.shiftKey;

    if (isAdditiveMod) {
      const next = timelineEditingStoreActions.toggleClipSelection(clickedRef, true);
      if (next.length > 0) {
        const primary = isClipInSelection(next, track.id, clip.id)
          ? clickedRef
          : next[next.length - 1];
        studio.selectClip(primary.trackId, primary.clipId);
      } else {
        studio.clearClipSelection();
      }
      return;
    }

    if (isRangeShift) {
      const anchorOnSameTrack =
        studio.selectedTrackId === track.id && studio.selectedClipId
          ? studio.selectedClipId
          : effectiveSelectedClips.find((ref) => ref.trackId === track.id)?.clipId;
      if (anchorOnSameTrack) {
        const rangeSelection = selectClipRangeOnTrack(track, anchorOnSameTrack, clip.id);
        timelineEditingStoreActions.setSelectedClips(rangeSelection);
      } else {
        timelineEditingStoreActions.setSelectedClips([...effectiveSelectedClips, clickedRef]);
      }
      studio.selectClip(track.id, clip.id);
      return;
    }

    if (trimMode !== "select" && studio.timelineTool !== "blade") {
      timelineEditingStoreActions.setSelectedClips([clickedRef]);
      studio.selectClip(track.id, clip.id);
      const rect = e.currentTarget.getBoundingClientRect();
      const relX = rect.width > 0 ? (e.clientX - rect.left) / rect.width : 0.5;

      if (trimMode === "roll") {
        const preferredEdge: "start" | "end" = relX < 0.5 ? "start" : "end";
        const pair =
          findAdjacentRollPair(track, clip.id, preferredEdge) ??
          resolveDefaultRollPairForClip(track, clip.id);
        if (pair) {
          const initialPlan = computePlanForProTrimMode("roll", track, clip, 0, {
            leftClipId: pair.leftClipId,
            rightClipId: pair.rightClipId,
          });
          beginTimelineDragCapture(e.currentTarget, e.pointerId);
          updateDragState({
            kind: "pro-trim",
            mode: "roll",
            trackId: track.id,
            clipId: clip.id,
            leftClipId: pair.leftClipId,
            rightClipId: pair.rightClipId,
            startClientX: e.clientX,
            anchorTimeMs: pair.cutPointMs,
            deltaMs: 0,
            plan: initialPlan,
            moved: false,
          });
          return;
        }
      } else if (trimMode === "slip" || trimMode === "slide") {
        const initialPlan = computePlanForProTrimMode(trimMode, track, clip, 0);
        beginTimelineDragCapture(e.currentTarget, e.pointerId);
        updateDragState({
          kind: "pro-trim",
          mode: trimMode,
          trackId: track.id,
          clipId: clip.id,
          startClientX: e.clientX,
          anchorTimeMs: clip.startMs + Math.round(clip.durationMs / 2),
          deltaMs: 0,
          plan: initialPlan,
          moved: false,
        });
        return;
      } else if (trimMode === "ripple") {
        const edge: "start" | "end" = relX < 0.35 ? "start" : "end";
        const initialPlan = computePlanForProTrimMode("ripple", track, clip, 0, { edge });
        beginTimelineDragCapture(e.currentTarget, e.pointerId);
        updateDragState({
          kind: "pro-trim",
          mode: "ripple",
          trackId: track.id,
          clipId: clip.id,
          edge,
          startClientX: e.clientX,
          anchorTimeMs: edge === "start" ? clip.startMs : clip.startMs + clip.durationMs,
          deltaMs: 0,
          plan: initialPlan,
          moved: false,
        });
        return;
      }
    }

    const alreadyInMultiSelection =
      effectiveSelectedClips.length > 1 &&
      isClipInSelection(effectiveSelectedClips, track.id, clip.id);

    if (alreadyInMultiSelection) {
      studio.selectClip(track.id, clip.id);
      beginTimelineDragCapture(e.currentTarget, e.pointerId);
      updateDragState({
        kind: "batch-move",
        anchorTrackId: track.id,
        anchorClipId: clip.id,
        anchorOrigStartMs: clip.startMs,
        anchorDurationMs: clip.durationMs,
        selectedClips: effectiveSelectedClips,
        startClientX: e.clientX,
        deltaMs: 0,
        snapGuideMs: null,
        moved: false,
      });
      return;
    }

    timelineEditingStoreActions.setSelectedClips([clickedRef]);
    studio.selectClip(track.id, clip.id);
    beginTimelineDragCapture(e.currentTarget, e.pointerId);
    updateDragState({
      kind: "move",
      fromTrackId: track.id,
      toTrackId: track.id,
      hoveredTrackId: track.id,
      isTargetCompatible: true,
      clipId: clip.id,
      clipName: clip.name,
      origStartMs: clip.startMs,
      origDurationMs: clip.durationMs,
      startClientX: e.clientX,
      startClientY: e.clientY,
      currentStartMs: clip.startMs,
      snapGuideMs: null,
      moved: false,
    });
  };

  const handleFadeInPointerDown = (
    e: PointerEvent<HTMLButtonElement>,
    track: TimelineTrackDto_Serialize,
    clip: TimelineClipDto_Serialize,
    currentFadeInMs: number,
    currentFadeOutMs: number,
  ) => {
    if (e.button !== 0 || dragStateRef.current) return;
    e.stopPropagation();
    if (isTrackProtected(track.id)) return;
    const existingOverride = getAudioMixerState().clipFades[clip.id] ?? null;
    studio.selectClip(track.id, clip.id);
    beginTimelineDragCapture(e.currentTarget, e.pointerId);
    updateDragState({
      kind: "fade-in",
      trackId: track.id,
      clipId: clip.id,
      clipDurationMs: clip.durationMs,
      audioGainDb: clip.audioGainDb ?? clip.volumeDb ?? 0,
      origFadeInMs: currentFadeInMs,
      oppositeFadeOutMs: currentFadeOutMs,
      hadFadeOverride: existingOverride !== null,
      origFadeOverride: existingOverride ? { ...existingOverride } : null,
      startClientX: e.clientX,
      currentFadeInMs,
    });
  };

  const handleFadeOutPointerDown = (
    e: PointerEvent<HTMLButtonElement>,
    track: TimelineTrackDto_Serialize,
    clip: TimelineClipDto_Serialize,
    currentFadeInMs: number,
    currentFadeOutMs: number,
  ) => {
    if (e.button !== 0 || dragStateRef.current) return;
    e.stopPropagation();
    if (isTrackProtected(track.id)) return;
    const existingOverride = getAudioMixerState().clipFades[clip.id] ?? null;
    studio.selectClip(track.id, clip.id);
    beginTimelineDragCapture(e.currentTarget, e.pointerId);
    updateDragState({
      kind: "fade-out",
      trackId: track.id,
      clipId: clip.id,
      clipDurationMs: clip.durationMs,
      audioGainDb: clip.audioGainDb ?? clip.volumeDb ?? 0,
      origFadeOutMs: currentFadeOutMs,
      oppositeFadeInMs: currentFadeInMs,
      hadFadeOverride: existingOverride !== null,
      origFadeOverride: existingOverride ? { ...existingOverride } : null,
      startClientX: e.clientX,
      currentFadeOutMs,
    });
  };

  const handleTrimLeftPointerDown = (
    e: PointerEvent<HTMLButtonElement>,
    track: TimelineTrackDto_Serialize,
    clip: TimelineClipDto_Serialize,
  ) => {
    if (e.button !== 0 || dragStateRef.current) return;
    e.stopPropagation();
    if (isTrackProtected(track.id)) return;
    studio.selectClip(track.id, clip.id);
    beginTimelineDragCapture(e.currentTarget, e.pointerId);

    if (trimMode === "roll") {
      const pair = findAdjacentRollPair(track, clip.id, "start");
      if (pair) {
        const initialPlan = computePlanForProTrimMode("roll", track, clip, 0, {
          leftClipId: pair.leftClipId,
          rightClipId: pair.rightClipId,
        });
        updateDragState({
          kind: "pro-trim",
          mode: "roll",
          trackId: track.id,
          clipId: clip.id,
          leftClipId: pair.leftClipId,
          rightClipId: pair.rightClipId,
          startClientX: e.clientX,
          anchorTimeMs: pair.cutPointMs,
          deltaMs: 0,
          plan: initialPlan,
          moved: false,
        });
        return;
      }
    } else if (trimMode === "ripple") {
      const initialPlan = computePlanForProTrimMode("ripple", track, clip, 0, { edge: "start" });
      updateDragState({
        kind: "pro-trim",
        mode: "ripple",
        trackId: track.id,
        clipId: clip.id,
        edge: "start",
        startClientX: e.clientX,
        anchorTimeMs: clip.startMs,
        deltaMs: 0,
        plan: initialPlan,
        moved: false,
      });
      return;
    } else if (trimMode === "slip" || trimMode === "slide") {
      const initialPlan = computePlanForProTrimMode(trimMode, track, clip, 0);
      updateDragState({
        kind: "pro-trim",
        mode: trimMode,
        trackId: track.id,
        clipId: clip.id,
        startClientX: e.clientX,
        anchorTimeMs: clip.startMs + Math.round(clip.durationMs / 2),
        deltaMs: 0,
        plan: initialPlan,
        moved: false,
      });
      return;
    }

    updateDragState({
      kind: "trim-left",
      trackId: track.id,
      clipId: clip.id,
      origStartMs: clip.startMs,
      origDurationMs: clip.durationMs,
      origSourceInMs: clip.sourceInMs,
      startClientX: e.clientX,
      currentStartMs: clip.startMs,
      currentDurationMs: clip.durationMs,
      currentSourceInMs: clip.sourceInMs,
    });
  };

  const handleTrimRightPointerDown = (
    e: PointerEvent<HTMLButtonElement>,
    track: TimelineTrackDto_Serialize,
    clip: TimelineClipDto_Serialize,
  ) => {
    if (e.button !== 0 || dragStateRef.current) return;
    e.stopPropagation();
    if (isTrackProtected(track.id)) return;
    studio.selectClip(track.id, clip.id);
    beginTimelineDragCapture(e.currentTarget, e.pointerId);

    if (trimMode === "roll") {
      const pair = findAdjacentRollPair(track, clip.id, "end");
      if (pair) {
        const initialPlan = computePlanForProTrimMode("roll", track, clip, 0, {
          leftClipId: pair.leftClipId,
          rightClipId: pair.rightClipId,
        });
        updateDragState({
          kind: "pro-trim",
          mode: "roll",
          trackId: track.id,
          clipId: clip.id,
          leftClipId: pair.leftClipId,
          rightClipId: pair.rightClipId,
          startClientX: e.clientX,
          anchorTimeMs: pair.cutPointMs,
          deltaMs: 0,
          plan: initialPlan,
          moved: false,
        });
        return;
      }
    } else if (trimMode === "ripple") {
      const initialPlan = computePlanForProTrimMode("ripple", track, clip, 0, { edge: "end" });
      updateDragState({
        kind: "pro-trim",
        mode: "ripple",
        trackId: track.id,
        clipId: clip.id,
        edge: "end",
        startClientX: e.clientX,
        anchorTimeMs: clip.startMs + clip.durationMs,
        deltaMs: 0,
        plan: initialPlan,
        moved: false,
      });
      return;
    } else if (trimMode === "slip" || trimMode === "slide") {
      const initialPlan = computePlanForProTrimMode(trimMode, track, clip, 0);
      updateDragState({
        kind: "pro-trim",
        mode: trimMode,
        trackId: track.id,
        clipId: clip.id,
        startClientX: e.clientX,
        anchorTimeMs: clip.startMs + Math.round(clip.durationMs / 2),
        deltaMs: 0,
        plan: initialPlan,
        moved: false,
      });
      return;
    }

    updateDragState({
      kind: "trim-right",
      trackId: track.id,
      clipId: clip.id,
      origStartMs: clip.startMs,
      origDurationMs: clip.durationMs,
      startClientX: e.clientX,
      currentDurationMs: clip.durationMs,
    });
  };

  const executeSplitSubtitleCue = (
    track: TimelineTrackDto_Serialize,
    cue: SubtitleCueDto,
    splitMs: number,
  ): boolean => {
    if (isTrackProtected(track.id)) return false;
    const existingIds = new Set(track.subtitleCues.map((item) => item.id));
    const splitResult = splitSubtitleCueAtTime(cue, splitMs, {
      minSegmentMs: MIN_SUBTITLE_CUE_DURATION_MS,
      existingCueIds: existingIds,
    });
    if (!splitResult) return false;

    void (async () => {
      await dispatchUpsertSubtitleCue(track.id, splitResult.firstCue);
      await dispatchUpsertSubtitleCue(track.id, splitResult.secondCue);
      studio.setSelectedSubtitleCueId(splitResult.secondCue.id);
    })();
    return true;
  };

  const handleSubtitleBodyPointerDown = (
    e: PointerEvent<HTMLButtonElement>,
    track: TimelineTrackDto_Serialize,
    cue: SubtitleCueDto,
  ) => {
    if (e.button !== 0 || dragStateRef.current) return;
    e.stopPropagation();
    if (isTrackProtected(track.id)) return;

    if (studio.timelineTool === "blade") {
      const el = lanesRef.current;
      if (el) {
        const rect = el.getBoundingClientRect();
        const offsetX = e.clientX - rect.left + el.scrollLeft;
        const clickMs = Math.round((offsetX / pxPerSecond) * 1000);
        if (executeSplitSubtitleCue(track, cue, clickMs)) {
          return;
        }
      }
    }

    studio.setSelectedSubtitleCueId(cue.id);
    beginTimelineDragCapture(e.currentTarget, e.pointerId);
    updateDragState({
      kind: "subtitle-move",
      trackId: track.id,
      cue,
      origStartMs: cue.startMs,
      origEndMs: cue.endMs,
      startClientX: e.clientX,
      currentStartMs: cue.startMs,
      currentEndMs: cue.endMs,
      snapGuideMs: null,
      moved: false,
    });
  };

  const handleSubtitleTrimLeftPointerDown = (
    e: PointerEvent<HTMLButtonElement>,
    track: TimelineTrackDto_Serialize,
    cue: SubtitleCueDto,
  ) => {
    if (e.button !== 0 || dragStateRef.current) return;
    e.stopPropagation();
    if (isTrackProtected(track.id)) return;
    studio.setSelectedSubtitleCueId(cue.id);
    beginTimelineDragCapture(e.currentTarget, e.pointerId);
    updateDragState({
      kind: "subtitle-trim-left",
      trackId: track.id,
      cue,
      origStartMs: cue.startMs,
      origEndMs: cue.endMs,
      startClientX: e.clientX,
      currentStartMs: cue.startMs,
      currentEndMs: cue.endMs,
      snapGuideMs: null,
    });
  };

  const handleSubtitleTrimRightPointerDown = (
    e: PointerEvent<HTMLButtonElement>,
    track: TimelineTrackDto_Serialize,
    cue: SubtitleCueDto,
  ) => {
    if (e.button !== 0 || dragStateRef.current) return;
    e.stopPropagation();
    if (isTrackProtected(track.id)) return;
    studio.setSelectedSubtitleCueId(cue.id);
    beginTimelineDragCapture(e.currentTarget, e.pointerId);
    updateDragState({
      kind: "subtitle-trim-right",
      trackId: track.id,
      cue,
      origStartMs: cue.startMs,
      origEndMs: cue.endMs,
      startClientX: e.clientX,
      currentStartMs: cue.startMs,
      currentEndMs: cue.endMs,
      snapGuideMs: null,
    });
  };

  const handleClipPointerMoveCoords = (clientX: number, clientY: number) => {
    const activeDrag = dragStateRef.current;
    if (!activeDrag) return;
    const dx = clientX - activeDrag.startClientX;
    const deltaMs = pxToMs(dx);

    if (activeDrag.kind === "keyframe-move") {
      const moved = activeDrag.moved || Math.abs(dx) > 2;
      const rawLocalMs = clampKeyframeTimeMs(
        activeDrag.origTimeMs + deltaMs,
        activeDrag.clipDurationMs,
      );
      let nextLocalMs = rawLocalMs;
      let snapGuideMs: number | null = null;
      if (studio.snapEnabled) {
        const thresholdMs = Math.max(80, pxToMs(8));
        const absRaw = activeDrag.clipStartMs + rawLocalMs;
        const snapTargets = [studio.playheadMs, ...activeMarkers.map((m) => m.timeMs)];
        let bestDist = thresholdMs + 1;
        let bestAbs: number | null = null;
        for (const targetMs of snapTargets) {
          const dist = Math.abs(targetMs - absRaw);
          if (dist <= thresholdMs && dist < bestDist) {
            bestDist = dist;
            bestAbs = targetMs;
          }
        }
        if (bestAbs !== null) {
          nextLocalMs = clampKeyframeTimeMs(
            bestAbs - activeDrag.clipStartMs,
            activeDrag.clipDurationMs,
          );
          snapGuideMs = activeDrag.clipStartMs + nextLocalMs;
        }
      }
      updateDragState({
        ...activeDrag,
        currentTimeMs: nextLocalMs,
        snapGuideMs,
        moved,
      });
      return;
    }

    if (activeDrag.kind === "pro-trim") {
      const targetTrack = timeline.tracks.find((item) => item.id === activeDrag.trackId);
      const targetClip = targetTrack?.clips.find((item) => item.id === activeDrag.clipId);
      if (!targetTrack || !targetClip) return;
      const nextPlan = computePlanForProTrimMode(
        activeDrag.mode,
        targetTrack,
        targetClip,
        deltaMs,
        {
          edge: activeDrag.edge,
          leftClipId: activeDrag.leftClipId,
          rightClipId: activeDrag.rightClipId,
        },
      );
      updateDragState({
        ...activeDrag,
        deltaMs,
        plan: nextPlan,
        moved: activeDrag.moved || Math.abs(dx) > 2,
      });
      return;
    }

    if (activeDrag.kind === "move") {
      const dy = clientY - activeDrag.startClientY;
      const moved =
        activeDrag.moved || Math.abs(dx) > 3 || Math.abs(dy) >= VERTICAL_TRACK_DRAG_THRESHOLD_PX;
      const rawStart = Math.max(0, activeDrag.origStartMs + deltaMs);
      const { snappedMs, guideMs } = applyMagneticSnap(
        rawStart,
        activeDrag.origDurationMs,
        activeDrag.clipId,
      );
      const verticalResolution = resolveVerticalTrackMove(
        activeDrag.fromTrackId,
        clientY,
        activeDrag.startClientY,
      );
      updateDragState({
        ...activeDrag,
        toTrackId: verticalResolution.targetTrackId ?? activeDrag.fromTrackId,
        hoveredTrackId: verticalResolution.hoveredTrackId ?? activeDrag.fromTrackId,
        isTargetCompatible: verticalResolution.compatible,
        currentStartMs: snappedMs,
        snapGuideMs: guideMs,
        moved,
      });
      return;
    }

    if (activeDrag.kind === "trim-left") {
      const minDur = 200;
      const maxDelta = activeDrag.origDurationMs - minDur;
      const clampedDelta = Math.max(-activeDrag.origStartMs, Math.min(maxDelta, deltaMs));
      const nextStart = activeDrag.origStartMs + clampedDelta;
      const nextDur = activeDrag.origDurationMs - clampedDelta;
      const nextSourceIn = Math.max(0, activeDrag.origSourceInMs + clampedDelta);
      updateDragState({
        ...activeDrag,
        currentStartMs: nextStart,
        currentDurationMs: nextDur,
        currentSourceInMs: nextSourceIn,
      });
      return;
    }

    if (activeDrag.kind === "trim-right") {
      const nextDur = Math.max(200, activeDrag.origDurationMs + deltaMs);
      updateDragState({
        ...activeDrag,
        currentDurationMs: nextDur,
      });
      return;
    }

    if (activeDrag.kind === "batch-move") {
      const moved = activeDrag.moved || Math.abs(dx) > 3;
      const rawAnchorStart = Math.max(0, activeDrag.anchorOrigStartMs + deltaMs);
      const { snappedMs, guideMs } = applyMagneticSnap(
        rawAnchorStart,
        activeDrag.anchorDurationMs,
        activeDrag.anchorClipId,
      );
      const proposedDelta = snappedMs - activeDrag.anchorOrigStartMs;
      const previewPlan = computeBatchMovePlan(timeline, activeDrag.selectedClips, proposedDelta);
      updateDragState({
        ...activeDrag,
        deltaMs: previewPlan.clampedDeltaMs,
        snapGuideMs: guideMs,
        moved,
      });
      return;
    }

    if (activeDrag.kind === "fade-in") {
      const nextFadeInMs = computeFadeHandleDragMs({
        edge: "in",
        origFadeMs: activeDrag.origFadeInMs,
        deltaPx: dx,
        pxPerSecond,
        clipDurationMs: activeDrag.clipDurationMs,
        oppositeFadeMs: activeDrag.oppositeFadeOutMs,
      });
      // ドラッグ中はローカル下書きのみ更新（確定までグローバル clipFades を汚染しない）
      updateDragState({
        ...activeDrag,
        currentFadeInMs: nextFadeInMs,
      });
      return;
    }

    if (activeDrag.kind === "fade-out") {
      const nextFadeOutMs = computeFadeHandleDragMs({
        edge: "out",
        origFadeMs: activeDrag.origFadeOutMs,
        deltaPx: dx,
        pxPerSecond,
        clipDurationMs: activeDrag.clipDurationMs,
        oppositeFadeMs: activeDrag.oppositeFadeInMs,
      });
      // ドラッグ中はローカル下書きのみ更新（確定までグローバル clipFades を汚染しない）
      updateDragState({
        ...activeDrag,
        currentFadeOutMs: nextFadeOutMs,
      });
      return;
    }

    if (activeDrag.kind === "adj-move") {
      const moved = activeDrag.moved || Math.abs(dx) > 3;
      const rawStart = Math.max(0, activeDrag.origStartMs + deltaMs);
      const { snappedMs, guideMs } = applyMagneticSnap(
        rawStart,
        activeDrag.origDurationMs,
        activeDrag.adjId,
      );
      updateDragState({
        ...activeDrag,
        currentStartMs: snappedMs,
        snapGuideMs: guideMs,
        moved,
      });
      return;
    }

    if (activeDrag.kind === "subtitle-move") {
      const moved = activeDrag.moved || Math.abs(dx) > 3;
      const next = computeSubtitleCueMove({
        origStartMs: activeDrag.origStartMs,
        origEndMs: activeDrag.origEndMs,
        deltaMs,
        snapPointsMs: subtitleSnapPointsMs(activeDrag.cue.id),
        snapEnabled: studio.snapEnabled,
        snapThresholdMs: Math.max(120, pxToMs(10)),
      });
      updateDragState({
        ...activeDrag,
        currentStartMs: next.startMs,
        currentEndMs: next.endMs,
        snapGuideMs: next.snapGuideMs,
        moved,
      });
      return;
    }

    if (activeDrag.kind === "subtitle-trim-left") {
      const next = computeSubtitleCueTrimLeft({
        origStartMs: activeDrag.origStartMs,
        origEndMs: activeDrag.origEndMs,
        deltaMs,
        minDurationMs: MIN_SUBTITLE_CUE_DURATION_MS,
        snapPointsMs: subtitleSnapPointsMs(activeDrag.cue.id),
        snapEnabled: studio.snapEnabled,
        snapThresholdMs: Math.max(120, pxToMs(10)),
      });
      updateDragState({
        ...activeDrag,
        currentStartMs: next.startMs,
        currentEndMs: next.endMs,
        snapGuideMs: next.snapGuideMs,
      });
      return;
    }

    if (activeDrag.kind === "subtitle-trim-right") {
      const next = computeSubtitleCueTrimRight({
        origStartMs: activeDrag.origStartMs,
        origEndMs: activeDrag.origEndMs,
        deltaMs,
        minDurationMs: MIN_SUBTITLE_CUE_DURATION_MS,
        snapPointsMs: subtitleSnapPointsMs(activeDrag.cue.id),
        snapEnabled: studio.snapEnabled,
        snapThresholdMs: Math.max(120, pxToMs(10)),
      });
      updateDragState({
        ...activeDrag,
        currentStartMs: next.startMs,
        currentEndMs: next.endMs,
        snapGuideMs: next.snapGuideMs,
      });
    }
  };

  const handleClipPointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    if (!dragStateRef.current) return;
    if (!matchesActivePointerId(activePointerIdRef.current, e.pointerId)) return;
    handleClipPointerMoveCoords(e.clientX, e.clientY);
  };

  const commitActiveClipPointerUp = () => {
    const active = dragStateRef.current;
    if (!active) return;
    dragStateRef.current = null;
    releaseActiveClipDragState();

    if (active.kind === "keyframe-move") {
      studio.selectClip(active.trackId, active.clipId);
      if (active.moved && active.currentTimeMs !== active.origTimeMs) {
        if (studio.updateClipKeyframe) {
          void studio.updateClipKeyframe(active.trackId, active.clipId, active.keyframe.id, {
            timeMs: active.currentTimeMs,
          });
        } else {
          void studio.upsertClipKeyframe({
            ...active.keyframe,
            timeMs: active.currentTimeMs,
          });
        }
      } else {
        studio.setPlayheadMs(active.clipStartMs + active.origTimeMs);
      }
      return;
    }

    if (active.kind === "pro-trim") {
      if (active.moved && active.plan.appliedDeltaMs !== 0 && active.plan.steps.length > 0) {
        void executeProTrimPlan(active.plan);
      }
      return;
    }

    if (active.kind === "batch-move") {
      if (active.moved && active.deltaMs !== 0) {
        const plan = computeBatchMovePlan(timeline, active.selectedClips, active.deltaMs);
        void (async () => {
          for (const step of plan.steps) {
            await dispatchMoveClip(
              step.fromTrackId,
              step.clipId,
              step.toTrackId,
              step.targetStartMs,
            );
          }
          studio.selectClip(active.anchorTrackId, active.anchorClipId);
        })();
      }
      return;
    }

    if (active.kind === "fade-in") {
      if (active.currentFadeInMs !== active.origFadeInMs) {
        setClipAudioFade(
          active.clipId,
          { fadeInMs: active.currentFadeInMs, fadeOutMs: active.oppositeFadeOutMs },
          active.clipDurationMs,
        );
        void persistClipAudioMix(
          studio,
          active.clipId,
          active.audioGainDb,
          active.currentFadeInMs,
          active.oppositeFadeOutMs,
        );
      }
      return;
    }

    if (active.kind === "fade-out") {
      if (active.currentFadeOutMs !== active.origFadeOutMs) {
        setClipAudioFade(
          active.clipId,
          { fadeInMs: active.oppositeFadeInMs, fadeOutMs: active.currentFadeOutMs },
          active.clipDurationMs,
        );
        void persistClipAudioMix(
          studio,
          active.clipId,
          active.audioGainDb,
          active.oppositeFadeInMs,
          active.currentFadeOutMs,
        );
      }
      return;
    }

    if (active.kind === "adj-move") {
      if (active.moved && active.currentStartMs !== active.origStartMs) {
        proEditsStoreActions.updateAdjustmentClip(active.adjId, {
          startMs: active.currentStartMs,
        });
      }
      return;
    }

    if (active.kind === "move") {
      if (
        active.moved &&
        (active.currentStartMs !== active.origStartMs || active.toTrackId !== active.fromTrackId)
      ) {
        void dispatchMoveClip(
          active.fromTrackId,
          active.clipId,
          active.toTrackId,
          active.currentStartMs,
        );
      }
      return;
    }

    if (active.kind === "trim-left") {
      if (
        active.currentStartMs !== active.origStartMs ||
        active.currentDurationMs !== active.origDurationMs
      ) {
        void dispatchTrimClip(active.trackId, active.clipId, {
          startMs: active.currentStartMs,
          durationMs: active.currentDurationMs,
          sourceInMs: active.currentSourceInMs,
        });
      }
      return;
    }

    if (active.kind === "trim-right" && active.currentDurationMs !== active.origDurationMs) {
      void dispatchTrimClip(active.trackId, active.clipId, {
        durationMs: active.currentDurationMs,
      });
      return;
    }

    if (active.kind === "subtitle-move") {
      if (!active.moved) {
        studio.setPlayheadMs(active.origStartMs);
        return;
      }
      if (
        active.currentStartMs !== active.origStartMs ||
        active.currentEndMs !== active.origEndMs
      ) {
        void dispatchUpsertSubtitleCue(active.trackId, {
          ...active.cue,
          startMs: active.currentStartMs,
          endMs: active.currentEndMs,
        });
      }
      return;
    }

    if (active.kind === "subtitle-trim-left") {
      if (active.currentStartMs !== active.origStartMs) {
        void dispatchUpsertSubtitleCue(active.trackId, {
          ...active.cue,
          startMs: active.currentStartMs,
          endMs: active.currentEndMs,
        });
      }
      return;
    }

    if (active.kind === "subtitle-trim-right" && active.currentEndMs !== active.origEndMs) {
      void dispatchUpsertSubtitleCue(active.trackId, {
        ...active.cue,
        startMs: active.currentStartMs,
        endMs: active.currentEndMs,
      });
    }
  };

  const handleClipPointerUp = (e: PointerEvent<HTMLButtonElement>) => {
    if (!dragStateRef.current) return;
    if (!matchesActivePointerId(activePointerIdRef.current, e.pointerId)) return;
    commitActiveClipPointerUp();
  };

  const handleClipPointerCancel = (e: PointerEvent<HTMLButtonElement>) => {
    if (!dragStateRef.current) return;
    if (!matchesActivePointerId(activePointerIdRef.current, e.pointerId)) return;
    cancelActiveClipDrag();
  };

  windowPointerHandlersRef.current = {
    onMove: handleClipPointerMoveCoords,
    onUp: commitActiveClipPointerUp,
    onCancel: cancelActiveClipDrag,
  };
  windowScrubHandlersRef.current = {
    onMove: updatePlayheadFromClientX,
    onUp: () => finishRulerScrub(false),
    onCancel: () => finishRulerScrub(true),
  };

  const rulerStepSec = studio.timelineZoom >= 2 ? 1 : studio.timelineZoom >= 1 ? 2 : 5;
  const rulerTicks: number[] = [];
  for (let sec = 0; sec <= Math.ceil(totalMs / 1000) + 1; sec += rulerStepSec) {
    rulerTicks.push(sec * 1000);
  }
  const previewCacheSummaryLabel = formatPreviewCacheStatusLabel(previewCachePlan);
  const isPreviewCacheComplete = Boolean(
    previewCachePlan &&
      previewCachePlan.totalCount > 0 &&
      previewCachePlan.readyCount >= previewCachePlan.totalCount,
  );

  const hasAnyContent =
    proEdits.adjustmentClips.length > 0 ||
    timeline.tracks.some((track) => track.clips.length > 0 || track.subtitleCues.length > 0);

  const splittableClipTargetAtPlayhead = (() => {
    const targetMs = Math.round(studio.playheadMs);
    if (
      studio.selectedTrackId &&
      studio.selectedClipId &&
      !isTrackProtected(studio.selectedTrackId)
    ) {
      const selTrack = timeline.tracks.find((t) => t.id === studio.selectedTrackId);
      const selClip = selTrack?.clips.find((c) => c.id === studio.selectedClipId);
      if (
        selTrack &&
        selClip &&
        targetMs > selClip.startMs &&
        targetMs < selClip.startMs + selClip.durationMs
      ) {
        return { trackId: selTrack.id, clipId: selClip.id };
      }
    }
    for (const track of timeline.tracks) {
      if (track.kind === "subtitle" || isTrackProtected(track.id)) continue;
      const hit = track.clips.find(
        (clip) => targetMs > clip.startMs && targetMs < clip.startMs + clip.durationMs,
      );
      if (hit) {
        return { trackId: track.id, clipId: hit.id };
      }
    }
    return null;
  })();

  const canSplitClipAtPlayhead = splittableClipTargetAtPlayhead !== null;

  const splittableSubtitleAtPlayhead = (() => {
    for (const track of timeline.tracks) {
      if (track.kind !== "subtitle" || isTrackProtected(track.id)) continue;
      if (studio.selectedSubtitleCueId) {
        const selected = track.subtitleCues.find((cue) => cue.id === studio.selectedSubtitleCueId);
        if (
          selected &&
          splitSubtitleCueAtTime(selected, studio.playheadMs, {
            minSegmentMs: MIN_SUBTITLE_CUE_DURATION_MS,
          }) !== null
        ) {
          return { track, cue: selected };
        }
      }
    }
    return null;
  })();

  const canSplitAtPlayhead = canSplitClipAtPlayhead || splittableSubtitleAtPlayhead !== null;

  const handleSplitAtPlayheadClick = () => {
    if (splittableSubtitleAtPlayhead && !studio.selectedClipId) {
      executeSplitSubtitleCue(
        splittableSubtitleAtPlayhead.track,
        splittableSubtitleAtPlayhead.cue,
        studio.playheadMs,
      );
      return;
    }
    if (splittableClipTargetAtPlayhead) {
      void studio.splitTimelineClip(
        splittableClipTargetAtPlayhead.trackId,
        splittableClipTargetAtPlayhead.clipId,
        Math.round(studio.playheadMs),
      );
      return;
    }
    if (splittableSubtitleAtPlayhead) {
      executeSplitSubtitleCue(
        splittableSubtitleAtPlayhead.track,
        splittableSubtitleAtPlayhead.cue,
        studio.playheadMs,
      );
    }
  };

  const activeDragSnapGuideMs =
    dragState &&
    (dragState.kind === "move" ||
      dragState.kind === "batch-move" ||
      dragState.kind === "adj-move" ||
      dragState.kind === "keyframe-move" ||
      dragState.kind === "subtitle-move" ||
      dragState.kind === "subtitle-trim-left" ||
      dragState.kind === "subtitle-trim-right")
      ? dragState.snapGuideMs
      : null;

  const isCompactToolbar = studio.density !== "desktop";
  const activeTrimModeMeta = getTrimEditModeMeta(trimMode);
  const liveTrimHudText =
    dragState?.kind === "pro-trim"
      ? dragState.plan.hudLabel
      : lastTrimFeedback && lastTrimFeedback.mode === trimMode
        ? lastTrimFeedback.hudLabel
        : formatTrimDeltaHud(trimMode, 0, timeline.fps);
  const liveTrimHudClamped =
    dragState?.kind === "pro-trim"
      ? dragState.plan.clamped
      : Boolean(lastTrimFeedback && lastTrimFeedback.mode === trimMode && lastTrimFeedback.clamped);
  const floatingProTrimHud =
    dragState?.kind === "pro-trim"
      ? {
          anchorTimeMs: Math.max(0, dragState.anchorTimeMs + dragState.plan.appliedDeltaMs),
          hudLabel: dragState.plan.hudLabel,
          clamped: dragState.plan.clamped,
        }
      : null;

  return (
    <section
      aria-label="マルチトラックタイムライン"
      className="flex min-h-[210px] flex-1 flex-col overflow-hidden border-t border-[var(--border-default)] bg-[var(--bg-panel)]"
    >
      {/* Multi-Sequence Tabs & Compound Clip Breadcrumb Navigation Bar */}
      {effectiveCompoundState && (
        <CompoundSequenceBar
          state={effectiveCompoundState}
          selectedClips={effectiveSelectedClips}
          selectedCompoundClipId={selectedCompoundClipId}
          selectedProxyClip={selectedProxyClip}
          compoundUsageSummary={activeCompoundUsageSummary}
          compoundErrorMessage={
            compoundErrorMessage ?? (studio.lastError?.includes("循環") ? studio.lastError : null)
          }
          onDismissCompoundError={() => setCompoundErrorMessage(null)}
          onSwitchSequence={handleSwitchSequence}
          onCreateSequence={handleCreateSequence}
          onDuplicateSequence={handleDuplicateSequence}
          onRenameSequence={handleRenameSequence}
          onDeleteSequence={handleDeleteSequence}
          onReframeToShort={handleReframeToShort}
          onOpenTimelineInterchange={(triggerEl) => {
            interchangeTriggerRef.current = triggerEl;
            setInterchangeModalOpen(true);
          }}
          onCreateCompoundClip={handleCreateCompoundClip}
          onOpenCompoundClip={handleOpenCompoundClip}
          onDecomposeCompoundClip={handleDecomposeCompoundClip}
          onPlaceLinkedCompound={handlePlaceLinkedCompound}
          onDuplicateIndependentCompound={handleDuplicateIndependentCompound}
          onUnlinkCompoundInstance={handleUnlinkCompoundInstance}
          onExitCompoundClip={handleExitCompoundClip}
          onExitToBreadcrumbDepth={handleExitToBreadcrumbDepth}
        />
      )}

      {/* Responsive Timeline Toolbar (single-row at wide desktop, clean zero-overflow wrap at 1366px) */}
      <div
        data-testid="timeline-toolbar"
        data-toolbar-density={isCompactToolbar ? "compact" : "desktop"}
        className={`flex min-h-[28px] 2xl:h-[28px] shrink-0 flex-wrap 2xl:flex-nowrap items-center justify-between border-b border-[var(--border-default)] bg-[var(--bg-surface)] py-0.5 text-[10.5px] ${
          isCompactToolbar ? "gap-x-1 gap-y-0.5 px-1.5" : "gap-x-1.5 gap-y-1 px-2"
        }`}
      >
        <div
          data-testid="timeline-toolbar-actions"
          className="flex min-w-0 flex-wrap 2xl:flex-nowrap items-center gap-0.5"
        >
          {/* Unified Edit Tool & Pro Trim Selector (Select / Roll / Slip / Slide / Ripple Trim) */}
          <fieldset
            data-testid="trim-mode-selector"
            aria-label="編集ツール・トリムモード切替"
            className="m-0 inline-flex h-[22px] shrink-0 items-center overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0 text-[10px]"
          >
            {TRIM_EDIT_MODE_OPTIONS.map((option, idx) => {
              const active = studio.timelineTool === "select" && trimMode === option.id;
              return (
                <div key={option.id} className="contents">
                  {idx > 0 && (
                    <span className="h-3 w-[1px] bg-[var(--border-subtle)]" aria-hidden="true" />
                  )}
                  <button
                    type="button"
                    data-testid={`trim-mode-${option.id}`}
                    data-trim-mode={option.id}
                    aria-pressed={active}
                    title={`${option.fullLabel} (${option.shortcut}) · ${option.descriptionJa}`}
                    onClick={() => {
                      setTrimMode(option.id);
                      studio.setTimelineTool("select");
                    }}
                    className={`flex h-full shrink-0 items-center gap-0.5 whitespace-nowrap font-medium transition-colors ${
                      isCompactToolbar ? "px-1 text-[10px]" : "px-1.5 text-[10px]"
                    } ${
                      active
                        ? option.id === "select"
                          ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "bg-[#f59e0b]/25 text-[#fef3c7]"
                        : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {option.id === "select" && <MousePointer2 className="h-3 w-3 shrink-0" />}
                    <span>{option.shortLabel}</span>
                  </button>
                </div>
              );
            })}
          </fieldset>

          <button
            type="button"
            onClick={() => studio.setTimelineTool("blade")}
            aria-pressed={studio.timelineTool === "blade"}
            title="クリック分割ツール (B)"
            className={`flex h-[22px] shrink-0 items-center whitespace-nowrap rounded-[2px] ${
              isCompactToolbar ? "gap-0.5 px-1 text-[10px]" : "gap-1 px-1.5"
            } ${
              studio.timelineTool === "blade"
                ? "bg-[var(--accent-tint)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Scissors className="h-3 w-3 shrink-0" />
            <span>ブレード</span>
          </button>

          <button
            type="button"
            disabled={!canSplitAtPlayhead}
            onClick={handleSplitAtPlayheadClick}
            title="プレイヘッド位置でクリップ・字幕を分割 (B / Cmd+B)"
            aria-label="プレイヘッドで分割"
            className={`flex h-[22px] shrink-0 items-center whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              isCompactToolbar ? "gap-0.5 px-1 text-[10px]" : "gap-1 px-1.5 text-[10px]"
            }`}
          >
            <Scissors className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
            <span>{isCompactToolbar ? "分割" : "現在位置で分割"}</span>
          </button>

          <button
            type="button"
            data-testid="ripple-trim-head-btn"
            disabled={!canRippleTrimHead}
            onClick={() => void executeRippleTrimToPlayhead("head")}
            title="再生位置より前を切り落として詰める (Q)"
            aria-label="前半を再生位置へ詰めてカット (Q)"
            className={`flex h-[22px] shrink-0 items-center whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:border-[var(--tone-amber-border)] hover:bg-[var(--tone-amber-bg)] hover:text-[var(--tone-amber-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              isCompactToolbar ? "gap-0.5 px-1 text-[10px]" : "gap-1 px-1.5 text-[10px]"
            }`}
          >
            <ArrowLeftToLine className="h-3 w-3 shrink-0 text-[var(--tone-amber-fg)]" />
            <span>{isCompactToolbar ? "前半Q" : "前半カット (Q)"}</span>
          </button>

          <button
            type="button"
            data-testid="ripple-trim-tail-btn"
            disabled={!canRippleTrimTail}
            onClick={() => void executeRippleTrimToPlayhead("tail")}
            title="再生位置より後ろを切り落として詰める (W)"
            aria-label="後半を再生位置へ詰めてカット (W)"
            className={`flex h-[22px] shrink-0 items-center whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:border-[var(--tone-amber-border)] hover:bg-[var(--tone-amber-bg)] hover:text-[var(--tone-amber-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              isCompactToolbar ? "gap-0.5 px-1 text-[10px]" : "gap-1 px-1.5 text-[10px]"
            }`}
          >
            <ArrowRightToLine className="h-3 w-3 shrink-0 text-[var(--tone-amber-fg)]" />
            <span>{isCompactToolbar ? "後半W" : "後半カット (W)"}</span>
          </button>

          <button
            type="button"
            disabled={
              effectiveSelectedClips.filter((ref) => !isTrackProtected(ref.trackId)).length === 0
            }
            onClick={() => void executeDeleteSelectedClips()}
            title="選択中のクリップを削除 (Delete)"
            aria-label="選択クリップを削除"
            className={`flex h-[22px] shrink-0 items-center whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--btn-danger-border)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              isCompactToolbar ? "gap-0.5 px-1 text-[10px]" : "gap-1 px-1.5 text-[10px]"
            }`}
          >
            <Trash2 className="h-3 w-3 shrink-0" />
            <span>
              {effectiveSelectedClips.length > 1
                ? `一括削除 (${effectiveSelectedClips.length})`
                : "削除"}
            </span>
          </button>

          <button
            type="button"
            data-testid="ripple-delete-btn"
            disabled={
              effectiveSelectedClips.filter((ref) => !isTrackProtected(ref.trackId)).length === 0 &&
              !activeSelectedGap
            }
            onClick={() => void executeRippleDelete()}
            title="選択クリップをリップル削除して後続を詰める (Shift+Delete)"
            aria-label="リップル削除"
            className={`flex h-[22px] shrink-0 items-center whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:border-[var(--btn-danger-border)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              isCompactToolbar ? "gap-0.5 px-1 text-[10px]" : "gap-1 px-1.5 text-[10px]"
            }`}
          >
            <ArrowLeftToLine className="h-3 w-3 shrink-0 text-[#f59e0b]" />
            <span>詰めて削除</span>
          </button>

          <button
            type="button"
            data-testid="close-gap-btn"
            disabled={allTimelineGaps.length === 0}
            onClick={() => void executeCloseGap()}
            title={
              activeSelectedGap
                ? `選択ギャップ (${(activeSelectedGap.durationMs / 1000).toFixed(1)}s) を詰める`
                : "トラック内の空きギャップを詰める"
            }
            aria-label="ギャップ詰め"
            className={`flex h-[22px] shrink-0 items-center whitespace-nowrap rounded-[2px] border transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              isCompactToolbar ? "gap-0.5 px-1 text-[10px]" : "gap-1 px-1.5 text-[10px]"
            } ${
              activeSelectedGap
                ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
            }`}
          >
            <ChevronsLeft className="h-3 w-3 shrink-0 text-[var(--tone-cyan-fg)]" />
            <span>{isCompactToolbar ? "隙間詰め" : "ギャップ詰め"}</span>
            {allTimelineGaps.length > 0 && (
              <span className="rounded-[2px] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--tone-cyan-fg)] tabular-nums">
                {allTimelineGaps.length}
              </span>
            )}
          </button>

          <span
            className={`h-3.5 w-[1px] shrink-0 bg-[var(--border-default)] ${
              isCompactToolbar ? "mx-0" : "mx-0.5"
            }`}
          />

          {/* DaVinci Resolve / Premiere Pro In/Out Range Controls (I / O / Lift ; / Extract ' / Alt+X) */}
          <button
            type="button"
            data-testid="set-in-point-btn"
            aria-pressed={inOutMetrics.hasIn}
            onClick={() => timelineEditingStoreActions.setInPoint(studio.playheadMs)}
            title="現在位置にイン点を設定 (I · Shift+I で移動)"
            className={`flex h-[22px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border font-semibold tabular-nums ${
              isCompactToolbar ? "px-1 text-[10px]" : "px-1.5 text-[10px]"
            } ${
              inOutMetrics.hasIn
                ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--tone-cyan-border)] hover:text-[var(--text-primary)]"
            }`}
          >
            <span>[I</span>
            {editingSession.inOutRange.inMs !== null && (
              <span className="text-[10px] text-[var(--tone-cyan-fg)]">
                {formatRulerLabel(editingSession.inOutRange.inMs)}
              </span>
            )}
          </button>

          <button
            type="button"
            data-testid="set-out-point-btn"
            aria-pressed={inOutMetrics.hasOut}
            onClick={() => timelineEditingStoreActions.setOutPoint(studio.playheadMs)}
            title="現在位置にアウト点を設定 (O · Shift+O で移動)"
            className={`flex h-[22px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border font-semibold tabular-nums ${
              isCompactToolbar ? "px-1 text-[10px]" : "px-1.5 text-[10px]"
            } ${
              inOutMetrics.hasOut
                ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--tone-cyan-border)] hover:text-[var(--text-primary)]"
            }`}
          >
            <span>O]</span>
            {editingSession.inOutRange.outMs !== null && (
              <span className="text-[10px] text-[var(--tone-cyan-fg)]">
                {formatRulerLabel(editingSession.inOutRange.outMs)}
              </span>
            )}
          </button>

          {inOutMetrics.isComplete && (
            <>
              <button
                type="button"
                data-testid="range-lift-btn"
                disabled={!canLiftInOutRange}
                onClick={() => void executeInOutRangeEdit("lift")}
                title="イン〜アウト範囲を隙間を残して抜き取る (;)"
                aria-label="範囲を抜き取る（隙間を残す）"
                className={`flex h-[22px] shrink-0 items-center whitespace-nowrap rounded-[2px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] font-medium text-[var(--tone-cyan-fg)] hover:bg-[var(--tone-cyan-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  isCompactToolbar ? "px-1 text-[10px]" : "px-1.5 text-[10px]"
                }`}
              >
                <span>{isCompactToolbar ? "抜取り" : "抜取り (;)"}</span>
              </button>
              <button
                type="button"
                data-testid="range-extract-btn"
                disabled={!canExtractInOutRange}
                onClick={() => void executeInOutRangeEdit("extract")}
                title="イン〜アウト範囲を抜き取って後続を詰める (')"
                aria-label="範囲を詰めて抜き取る"
                className={`flex h-[22px] shrink-0 items-center whitespace-nowrap rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] font-medium text-[var(--tone-amber-fg)] hover:bg-[var(--tone-amber-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  isCompactToolbar ? "px-1 text-[10px]" : "px-1.5 text-[10px]"
                }`}
              >
                <span>{isCompactToolbar ? "詰抜取" : "詰めて抜取 (')"}</span>
              </button>
            </>
          )}

          {(inOutMetrics.hasIn || inOutMetrics.hasOut) && (
            <button
              type="button"
              data-testid="clear-inout-btn"
              onClick={() => timelineEditingStoreActions.clearInOutRange()}
              title="イン/アウト点レンジを解除 (Alt+X)"
              aria-label="イン/アウトレンジを解除"
              className="flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg-strong)] px-1 text-[10px] font-medium text-[var(--tone-cyan-fg)] tabular-nums hover:bg-[var(--tone-cyan-bg-hover)]"
            >
              <span>
                {inOutMetrics.isComplete
                  ? `レンジ ${(inOutMetrics.durationMs / 1000).toFixed(1)}s`
                  : "I/O 解除"}
              </span>
              <X className="h-2.5 w-2.5 shrink-0" />
            </button>
          )}

          {effectiveSelectedClips.length > 1 && (
            <span
              data-testid="multi-selection-badge"
              className="flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] px-1.5 text-[10px] font-medium text-[var(--tone-cyan-fg)] tabular-nums"
            >
              <span>{effectiveSelectedClips.length} 件選択中</span>
              <button
                type="button"
                aria-label="複数選択を解除"
                onClick={() => {
                  timelineEditingStoreActions.clearClipSelection();
                  studio.clearClipSelection();
                }}
                className="flex h-3.5 w-3.5 items-center justify-center rounded-[2px] hover:bg-[var(--bg-hover)]"
              >
                <X className="h-2.5 w-2.5" />
              </button>
            </span>
          )}

          <button
            type="button"
            onClick={() => studio.setSnapEnabled(!studio.snapEnabled)}
            aria-pressed={studio.snapEnabled}
            title="スナップ切替 (S)"
            className={`flex h-[22px] shrink-0 items-center whitespace-nowrap rounded-[2px] ${
              isCompactToolbar ? "gap-0.5 px-1 text-[10px]" : "gap-1 px-1.5"
            } ${
              studio.snapEnabled
                ? "bg-[var(--bg-active)] text-[var(--text-primary)]"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Magnet className="h-3 w-3 shrink-0" />
            <span>スナップ</span>
          </button>

          <span
            className={`h-3.5 w-[1px] shrink-0 bg-[var(--border-default)] ${
              isCompactToolbar ? "mx-0" : "mx-0.5"
            }`}
          />

          {/* Compact Grouped Track Add Pill */}
          <div
            data-testid="timeline-add-track-group"
            className={`inline-flex h-[22px] shrink-0 items-center overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] ${
              isCompactToolbar ? "text-[10px]" : "text-[10px]"
            }`}
          >
            <button
              type="button"
              onClick={() => void studio.addTrack("video")}
              title="映像トラックを追加"
              className={`flex h-full items-center gap-0.5 whitespace-nowrap text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${
                isCompactToolbar ? "px-1" : "px-1.5"
              }`}
            >
              <Plus className="h-2.5 w-2.5 shrink-0" />
              <span>映像</span>
            </button>
            <span className="h-3 w-[1px] bg-[var(--border-subtle)]" aria-hidden="true" />
            <button
              type="button"
              onClick={() => void studio.addTrack("subtitle")}
              title="字幕トラックを追加"
              className={`flex h-full items-center gap-0.5 whitespace-nowrap text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${
                isCompactToolbar ? "px-1" : "px-1.5"
              }`}
            >
              <Plus className="h-2.5 w-2.5 shrink-0" />
              <span>字幕</span>
            </button>
            <span className="h-3 w-[1px] bg-[var(--border-subtle)]" aria-hidden="true" />
            <button
              type="button"
              onClick={() => void studio.addTrack("audio_sfx")}
              title="音声トラックを追加"
              className={`flex h-full items-center gap-0.5 whitespace-nowrap text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${
                isCompactToolbar ? "px-1" : "px-1.5"
              }`}
            >
              <Plus className="h-2.5 w-2.5 shrink-0" />
              <span>音声</span>
            </button>
          </div>

          <span
            className={`h-3.5 w-[1px] shrink-0 bg-[var(--border-default)] ${
              isCompactToolbar ? "mx-0" : "mx-0.5"
            }`}
          />

          {/* Compact Grouped Marker + Jump Controls */}
          <div
            data-testid="timeline-marker-action-group"
            className={`inline-flex h-[22px] shrink-0 items-center overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] ${
              isCompactToolbar ? "text-[10px]" : "text-[10px]"
            }`}
          >
            <button
              type="button"
              data-testid="add-marker-btn"
              onClick={() => markersToolbarActions.addMarkerAtPlayhead()}
              title="現在位置にマーカーを追加 (M)"
              aria-label="現在位置にマーカーを追加 (+M)"
              className={`flex h-full items-center whitespace-nowrap text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${
                isCompactToolbar ? "gap-0.5 px-1" : "gap-1 px-1.5"
              }`}
            >
              <Bookmark className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
              <span>{isCompactToolbar ? "+ マーカー" : "+ マーカー (M)"}</span>
            </button>
            <span className="h-3 w-[1px] bg-[var(--border-subtle)]" aria-hidden="true" />
            <button
              type="button"
              data-testid="timeline-marker-jump-prev"
              disabled={prevTimelineMarker === null}
              onClick={() => markersToolbarActions.jumpToPrevMarker()}
              title={
                prevTimelineMarker
                  ? `前のマーカーへ移動: ${prevTimelineMarker.name || formatMarkerTimecode(prevTimelineMarker.timeMs)}`
                  : "前のマーカーなし"
              }
              aria-label="前のマーカーへ移動"
              className={`border border-transparent flex h-full items-center justify-center text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                isCompactToolbar ? "w-[15px]" : "w-[18px]"
              }`}
            >
              <ChevronLeft className="h-3 w-3" />
            </button>
            <span className="h-3 w-[1px] bg-[var(--border-subtle)]" aria-hidden="true" />
            <button
              type="button"
              data-testid="timeline-marker-jump-next"
              disabled={nextTimelineMarker === null}
              onClick={() => markersToolbarActions.jumpToNextMarker()}
              title={
                nextTimelineMarker
                  ? `次のマーカーへ移動: ${nextTimelineMarker.name || formatMarkerTimecode(nextTimelineMarker.timeMs)}`
                  : "次のマーカーなし"
              }
              aria-label="次のマーカーへ移動"
              className={`border border-transparent flex h-full items-center justify-center text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                isCompactToolbar ? "w-[15px]" : "w-[18px]"
              }`}
            >
              <ChevronRight className="h-3 w-3" />
            </button>
          </div>

          <button
            type="button"
            data-testid="detect-beats-btn"
            disabled={proEdits.detectingBeats}
            onClick={handleDetectBeatsToolbar}
            title="BGM からビートマーカーを自動検出"
            className={`flex h-[22px] shrink-0 items-center whitespace-nowrap rounded-[2px] border transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              isCompactToolbar ? "gap-0.5 px-1 text-[10px]" : "gap-1 px-1.5 text-[10px]"
            } ${
              beatMarkerCount > 0
                ? "border-[#f59e0b]/70 bg-[#f59e0b]/15 text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:border-[#f59e0b]"
            }`}
          >
            <Activity className="h-3 w-3 shrink-0 text-[#f59e0b]" />
            <span>ビート検出</span>
            {beatMarkerCount > 0 && (
              <span className="text-[10px] text-[#f59e0b] tabular-nums">{beatMarkerCount}</span>
            )}
          </button>

          <button
            type="button"
            data-testid="add-adjustment-clip-btn"
            onClick={() => proEditsStoreActions.addAdjustmentClip(studio.playheadMs, 2000)}
            title="現在位置に調整クリップ帯を追加"
            className={`flex h-[22px] shrink-0 items-center whitespace-nowrap rounded-[2px] border border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg-strong)] text-[var(--tone-purple-fg)] hover:bg-[var(--tone-purple-bg-hover)] ${
              isCompactToolbar ? "gap-0.5 px-1 text-[10px]" : "gap-1 px-1.5 text-[10px]"
            }`}
          >
            <Layers className="h-3 w-3 shrink-0 text-[var(--tone-purple-icon)]" />
            <span>+ 調整クリップ</span>
          </button>
        </div>

        {/* Zoom Slider + Drawer Toggles */}
        <div
          data-testid="timeline-toolbar-controls"
          className={`ml-auto flex shrink-0 items-center ${isCompactToolbar ? "gap-0.5" : "gap-1"}`}
        >
          <button
            type="button"
            aria-label="タイムライン縮小"
            onClick={() =>
              studio.setTimelineZoom(Math.max(0.5, Number((studio.timelineZoom / 1.25).toFixed(2))))
            }
            className={`flex h-5 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${
              isCompactToolbar ? "w-4" : "w-5"
            }`}
          >
            <Minus className="h-3 w-3" />
          </button>
          <input
            type="range"
            min={0.5}
            max={4}
            step={0.1}
            value={studio.timelineZoom}
            aria-label="タイムラインズーム"
            onChange={(e) => studio.setTimelineZoom(Number.parseFloat(e.target.value))}
            className={`st-range ${isCompactToolbar ? "w-12" : "w-24"}`}
          />
          <button
            type="button"
            aria-label="タイムライン拡大"
            onClick={() =>
              studio.setTimelineZoom(Math.min(4, Number((studio.timelineZoom * 1.25).toFixed(2))))
            }
            className={`flex h-5 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${
              isCompactToolbar ? "w-4" : "w-5"
            }`}
          >
            <Plus className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={() => studio.setTimelineZoom(1)}
            title="全体フィット"
            className={`flex h-5 items-center gap-0.5 rounded-[2px] text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${
              isCompactToolbar ? "px-0.5" : "px-1"
            }`}
          >
            <Maximize2 className="h-3 w-3" />
          </button>

          <span
            className={`h-3.5 w-[1px] bg-[var(--border-default)] ${
              isCompactToolbar ? "mx-0" : "mx-0.5"
            }`}
          />

          <button
            type="button"
            data-testid="toggle-markers-beat-panel"
            aria-pressed={markersPanelOpen}
            onClick={handleToggleMarkersPanel}
            title="マーカー・BPM ビートグリッド・YouTube チャプターパネルを開閉"
            className={`flex h-[22px] items-center whitespace-nowrap rounded-[2px] border font-medium transition-colors ${
              isCompactToolbar ? "gap-0.5 px-1 text-[10px]" : "gap-1 px-1.5 text-[10px]"
            } ${
              markersPanelOpen
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : activeBeatConfig.enabled
                  ? "border-[var(--status-ok)]/60 bg-[var(--status-ok)]/10 text-[var(--text-primary)] hover:border-[var(--status-ok)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Music
              className={`h-3 w-3 shrink-0 ${
                activeBeatConfig.enabled ? "text-[var(--status-ok)]" : "text-[var(--accent-focus)]"
              }`}
            />
            <span>マーカー・拍</span>
            {(activeMarkers.length > 0 || activeBeatConfig.enabled) && (
              <span
                data-testid="markers-beat-toolbar-badge"
                className="rounded-[2px] bg-[var(--bg-surface)] px-1 font-mono text-[10px] tabular-nums text-[var(--text-secondary)]"
              >
                {activeBeatConfig.enabled ? `${activeBeatConfig.bpm}` : activeMarkers.length}
              </span>
            )}
          </button>

          <button
            type="button"
            data-testid="toggle-audio-mixer"
            aria-pressed={mixerOpen}
            onClick={() => {
              setMixerOpen((open) => {
                const nextOpen = !open;
                if (nextOpen && studio.density !== "desktop") {
                  setInitialMarkersOverride(false);
                  timelineMarkersStoreActions.setPanelOpen(false);
                }
                return nextOpen;
              });
            }}
            title="Fairlight オーディオミキサーを開閉"
            className={`flex h-[22px] items-center whitespace-nowrap rounded-[2px] border font-medium transition-colors ${
              isCompactToolbar ? "gap-0.5 px-1 text-[10px]" : "gap-1 px-1.5 text-[10px]"
            } ${
              mixerOpen
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <SlidersVertical className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
            <span>ミキサー</span>
          </button>
        </div>
      </div>

      {/* Compact Pro Trim Nudge & Live Delta HUD Strip (shown ONLY when Roll / Slip / Slide / Ripple is active) */}
      {((studio.timelineTool === "select" && trimMode !== "select") ||
        dragState?.kind === "pro-trim") && (
        <div
          data-testid="pro-trim-control-strip"
          data-active-trim-mode={trimMode}
          className="flex h-[22px] min-h-[22px] shrink-0 items-center justify-between gap-x-2 border-b border-[var(--tone-amber-border)] bg-[var(--toast-warn-bg)] px-2 text-[10px]"
        >
          <div className="flex min-w-0 items-center gap-1.5 overflow-hidden">
            <span className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 text-[10px] font-semibold text-[var(--tone-amber-fg)]">
              {activeTrimModeMeta.fullLabel}
            </span>
            <span
              data-testid="trim-delta-hud"
              role="status"
              aria-live="polite"
              className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 font-mono text-[10px] font-semibold text-[var(--text-primary)] tabular-nums"
            >
              {liveTrimHudText}
            </span>
            {liveTrimHudClamped && (
              <span className="shrink-0 whitespace-nowrap rounded-[2px] bg-[var(--tone-amber-bg)] px-1 text-[10px] font-semibold text-[var(--tone-amber-fg)]">
                範囲上限
              </span>
            )}
            <span className="truncate text-[10px] text-[var(--text-muted)]">
              {activeTrimTarget
                ? `対象: ${activeTrimTarget.clip.name}`
                : activeTrimModeMeta.descriptionJa}
            </span>
          </div>

          <div
            data-testid="trim-nudge-group"
            className="flex shrink-0 items-center gap-1 tabular-nums"
          >
            {(
              [
                { frames: -10, label: "-10f", testId: "trim-nudge-minus-10f" },
                { frames: -1, label: "-1f", testId: "trim-nudge-minus-1f" },
                { frames: 1, label: "+1f", testId: "trim-nudge-plus-1f" },
                { frames: 10, label: "+10f", testId: "trim-nudge-plus-10f" },
              ] as const
            ).map((btn) => (
              <button
                key={btn.testId}
                type="button"
                data-testid={btn.testId}
                disabled={!activeTrimTarget}
                onClick={() => void handleProTrimNudgeFrames(btn.frames)}
                title={`${activeTrimModeMeta.fullLabel}を ${btn.label} 調整`}
                className="flex h-[18px] shrink-0 items-center whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 font-mono text-[10px] font-medium text-[var(--text-primary)] hover:border-[#f59e0b] hover:bg-[#f59e0b]/15 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                {btn.label}
              </button>
            ))}
            <button
              type="button"
              data-testid="trim-mode-exit-btn"
              onClick={() => setTrimMode("select")}
              title="通常選択モードへ戻す (V)"
              className="flex h-[18px] shrink-0 items-center whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              解除
            </button>
          </div>
        </div>
      )}

      {/* Track Headers + Scrollable Lanes + Optional Markers & Beat Drawer / Fairlight Audio Mixer */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {!((mixerOpen || markersPanelOpen) && studio.density === "compact") && (
          <div className="flex min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden">
            {/* Left Track Headers Column */}
            <div
              className={`${headerWidthClass} shrink-0 border-r border-[var(--border-default)] bg-[var(--bg-panel)]`}
            >
              {/* Ruler Header Corner */}
              <div className="flex h-[22px] items-center justify-between gap-1 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-muted)]">
                <span className="truncate">トラック</span>
                <div className="flex shrink-0 items-center gap-1.5">
                  {previewCachePlan && previewCachePlan.totalCount > 0 && (
                    <span
                      data-testid="ruler-smart-cache-summary"
                      data-cache-complete={isPreviewCacheComplete ? "true" : "false"}
                      title={previewCacheSummaryLabel}
                      className={`tabular-nums text-[10px] font-medium ${
                        isPreviewCacheComplete
                          ? "text-[var(--tone-cyan-fg)]"
                          : "text-[var(--status-warn)]"
                      }`}
                    >
                      {previewCachePlan.readyCount}/{previewCachePlan.totalCount}
                    </span>
                  )}
                  <SequenceTimebasePopover
                    timeline={timeline}
                    onSelectDeliveryFps={(next) =>
                      studio.updateProjectSettings?.({
                        width: timeline.width,
                        height: timeline.height,
                        fps: next.fps,
                        fpsNum: next.fpsNum,
                        fpsDen: next.fpsDen,
                        dropFrameTimecode: next.dropFrameTimecode,
                      })
                    }
                  />
                </div>
              </div>

              {/* Dedicated Adjustment Clip Header Row (Top of Video Tracks) */}
              {hasAdjustmentClips && (
                <div
                  data-testid="adjustment-track-header"
                  style={{ height: `${adjustmentRowHeight}px` }}
                  className="relative flex items-center justify-between gap-1 border-b border-[var(--border-default)] bg-[#231d2e] pl-2.5 pr-1.5 text-[10px]"
                >
                  <span className="absolute bottom-0 left-0 top-0 w-[3px] bg-[#a882ff]" />
                  <div className="flex min-w-0 items-center gap-1">
                    <Layers className="h-3 w-3 shrink-0 text-[#c4a7ff]" />
                    <span className="truncate font-semibold text-[#dfd2ff]">ADJ 調整</span>
                  </div>
                  <span className="shrink-0 text-[10px] text-[#a882ff] tabular-nums">
                    {proEdits.adjustmentClips.length}
                  </span>
                </div>
              )}

              {orderedTracks.map((track, idx) => {
                const palette = getTrackPalette(track);
                const excludedByPreset = isTrackExcludedByMixPreset(
                  track,
                  timeline.activeMixPreset,
                );
                const isAudio =
                  track.kind === "audio_bgm" ||
                  track.kind === "audio_ambient" ||
                  track.kind === "audio_sfx";
                const isLocked = isTrackProtected(track.id);
                const displayLabel = formatTrackDisplayName(track, studio.density === "compact");

                return (
                  <div
                    key={track.id}
                    data-testid={`timeline-track-header-${track.id}`}
                    data-track-locked={isLocked ? "true" : "false"}
                    style={{ height: `${trackRowHeight}px` }}
                    className={`relative flex items-center justify-between gap-1 border-b border-[var(--border-subtle)] pl-2.5 pr-1.5 text-[11px] ${
                      idx === firstAudioIndex ? "border-t-2 border-t-[var(--border-default)]" : ""
                    } ${
                      isLocked
                        ? "bg-[var(--tone-amber-bg)]"
                        : excludedByPreset || !track.visible
                          ? "bg-[var(--select-bg-disabled)]"
                          : ""
                    }`}
                  >
                    <span
                      className="absolute bottom-0 left-0 top-0 w-[3px]"
                      style={{
                        backgroundColor: isLocked ? "var(--tone-amber-border)" : palette.bar,
                      }}
                    />

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1">
                        <span
                          className={`truncate font-medium ${
                            excludedByPreset || !track.visible
                              ? "text-[var(--select-fg-disabled)]"
                              : "text-[var(--text-primary)]"
                          }`}
                        >
                          {displayLabel}
                        </span>
                        {isLocked && (
                          <span className="shrink-0 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--bg-panel)] px-1 text-[10px] font-semibold text-[var(--tone-amber-fg)]">
                            保護
                          </span>
                        )}
                      </div>
                      {excludedByPreset && (
                        <div className="truncate text-[10px] text-[var(--status-warn)]">
                          プリセット除外
                        </div>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        data-testid={`track-lock-toggle-${track.id}`}
                        aria-label={`${displayLabel} 保護ロック`}
                        aria-pressed={isLocked}
                        title={
                          isLocked
                            ? `${displayLabel} の保護ロックを解除`
                            : `${displayLabel} を保護ロック（編集・削除・リップルから保護）`
                        }
                        onClick={() => {
                          const nextLocked = timelineEditingStoreActions.toggleTrackLock(track.id);
                          if (
                            nextLocked.includes(track.id) &&
                            studio.selectedTrackId === track.id
                          ) {
                            studio.clearClipSelection();
                          }
                        }}
                        className={`flex h-5 w-5 items-center justify-center rounded-[2px] border transition-colors ${
                          isLocked
                            ? "border-[var(--tone-amber-border)] bg-[var(--bg-panel)] text-[var(--tone-amber-fg)]"
                            : "border-transparent text-[var(--text-muted)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {isLocked ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
                      </button>
                      {isAudio ? (
                        <>
                          <button
                            type="button"
                            aria-label={`${displayLabel} ミュート`}
                            aria-pressed={track.muted}
                            onClick={() => studio.toggleTrackMute(track.id)}
                            className={`flex h-5 w-5 items-center justify-center rounded-[2px] border text-[10px] font-semibold ${
                              track.muted
                                ? "border-transparent bg-[var(--status-danger)] text-[var(--status-danger-on-solid)]"
                                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                          >
                            M
                          </button>
                          <button
                            type="button"
                            aria-label={`${displayLabel} ソロ`}
                            aria-pressed={track.solo}
                            onClick={() => studio.toggleTrackSolo(track.id)}
                            className={`flex h-5 w-5 items-center justify-center rounded-[2px] border text-[10px] font-semibold ${
                              track.solo
                                ? "border-transparent bg-[var(--status-warn)] text-[var(--status-warn-on-solid)]"
                                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                          >
                            S
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          aria-label={`${displayLabel} 可視切替`}
                          aria-pressed={track.visible}
                          onClick={() => void studio.toggleTrackVisible(track.id)}
                          className={`flex h-5 w-5 items-center justify-center rounded-[2px] ${
                            !track.visible
                              ? "text-[var(--text-muted)]"
                              : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          {!track.visible ? (
                            <EyeOff className="h-3.5 w-3.5" />
                          ) : (
                            <Eye className="h-3.5 w-3.5" />
                          )}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Right Scrollable Ruler & Clip Lanes */}
            <div
              ref={lanesRef}
              className="relative min-w-0 flex-1 overflow-x-auto overflow-y-hidden bg-[var(--bg-canvas)]"
            >
              <div style={{ width: `${timelineWidthPx}px`, minWidth: "100%" }} className="relative">
                {/* Time Ruler (22px) */}
                <div
                  onPointerDown={onRulerPointerDown}
                  onPointerMove={onRulerPointerMove}
                  onPointerUp={onRulerPointerUp}
                  onPointerCancel={onRulerPointerCancel}
                  onLostPointerCapture={onRulerPointerCancel}
                  role="slider"
                  aria-label="タイムライン再生位置"
                  aria-valuemin={0}
                  aria-valuemax={totalMs}
                  aria-valuenow={Math.round(studio.playheadMs)}
                  tabIndex={0}
                  className="relative h-[22px] cursor-ew-resize border-b border-[var(--border-default)] bg-[var(--bg-surface)]"
                >
                  {/* DaVinci-Style Smart Render Cache Red-to-Blue Strip (3px along top of ruler) */}
                  {previewCachePlan && previewCachePlan.segments.length > 0 && (
                    <div
                      data-testid="timeline-smart-cache-bar"
                      data-ready-count={String(previewCachePlan.readyCount)}
                      data-total-count={String(previewCachePlan.totalCount)}
                      title={previewCacheSummaryLabel}
                      className="pointer-events-none absolute inset-x-0 top-0 z-10 h-[3px]"
                    >
                      {previewCachePlan.segments.map((seg) => {
                        const segWidthPx = Math.max(2, msToPx(seg.endMs - seg.startMs));
                        const colorClass =
                          seg.state === "ready"
                            ? "bg-[#38bdf8]"
                            : seg.state === "rendering"
                              ? "animate-pulse bg-[#f59e0b]"
                              : seg.state === "error"
                                ? "bg-[#ef4444]"
                                : "bg-[#d97706]";
                        return (
                          <span
                            key={`cache-seg-${seg.index}`}
                            data-testid={`timeline-cache-segment-${seg.index}`}
                            data-cache-state={seg.state}
                            data-cache-hash={seg.hash}
                            style={{
                              left: `${msToPx(seg.startMs)}px`,
                              width: `${segWidthPx}px`,
                            }}
                            className={`absolute top-0 h-[3px] border-r border-[#0c0d10]/60 transition-colors duration-200 ${colorClass}`}
                          />
                        );
                      })}
                    </div>
                  )}

                  {rulerTicks.map((tickMs) => (
                    <div
                      key={tickMs}
                      style={{ left: `${msToPx(tickMs)}px` }}
                      className="pointer-events-none absolute bottom-0 top-0 flex flex-col justify-between border-l border-[var(--border-default)] pl-1"
                    >
                      <span className="text-[10px] text-[var(--text-muted)] tabular-nums">
                        {formatRulerLabel(tickMs)}
                      </span>
                    </div>
                  ))}

                  {/* I/O In-Out Range Highlight Band & Bracket Markers on Ruler */}
                  {inOutMetrics.isComplete &&
                    inOutMetrics.startMs !== null &&
                    inOutMetrics.endMs !== null && (
                      <div
                        data-testid="ruler-inout-range"
                        title={`イン/アウトレンジ: ${formatRulerLabel(inOutMetrics.startMs)} – ${formatRulerLabel(inOutMetrics.endMs)} (${(inOutMetrics.durationMs / 1000).toFixed(1)}s)`}
                        style={{
                          left: `${msToPx(inOutMetrics.startMs)}px`,
                          width: `${Math.max(4, msToPx(inOutMetrics.durationMs))}px`,
                        }}
                        className="pointer-events-none absolute bottom-0 top-0 z-10 border-x border-[#38bdf8] bg-[#38bdf8]/25"
                      >
                        <span className="absolute inset-x-0 top-0 h-[3px] bg-[#38bdf8]" />
                      </div>
                    )}
                  {editingSession.inOutRange.inMs !== null && (
                    <div
                      data-testid="ruler-in-marker"
                      title={`イン点: ${formatRulerLabel(editingSession.inOutRange.inMs)}`}
                      style={{ left: `${msToPx(editingSession.inOutRange.inMs)}px` }}
                      className="pointer-events-none absolute bottom-0 top-0 z-20 w-[6px] border-l-2 border-t-2 border-b-2 border-[#38bdf8]"
                    />
                  )}
                  {editingSession.inOutRange.outMs !== null && (
                    <div
                      data-testid="ruler-out-marker"
                      title={`アウト点: ${formatRulerLabel(editingSession.inOutRange.outMs)}`}
                      style={{
                        left: `${Math.max(0, msToPx(editingSession.inOutRange.outMs) - 6)}px`,
                      }}
                      className="pointer-events-none absolute bottom-0 top-0 z-20 w-[6px] border-r-2 border-t-2 border-b-2 border-[#38bdf8]"
                    />
                  )}

                  {/* BPM Beat Grid Downbeat Ticks on Ruler */}
                  {activeBeatConfig.enabled &&
                    visibleBeatGridTicks
                      .filter((tick) => tick.isDownbeat)
                      .map((tick) => (
                        <span
                          key={`ruler-downbeat-${tick.barIndex}`}
                          data-testid={`ruler-beat-downbeat-${tick.barIndex}`}
                          style={{ left: `${msToPx(tick.timeMs)}px` }}
                          className="pointer-events-none absolute bottom-0 z-10 h-[5px] w-[1px] bg-[var(--status-ok)]/60"
                        />
                      ))}

                  {/* Ruler Marker Pins (Manual Blue + BGM Auto Beat Amber Downbeat / Cyan On-Beat) */}
                  {visibleProEditsMarkers.map((marker) => (
                    <button
                      key={marker.id}
                      type="button"
                      data-testid={`timeline-marker-${marker.id}`}
                      data-marker-kind={marker.kind}
                      data-beat-downbeat={marker.isDownbeat ? "true" : "false"}
                      aria-label={`マーカー ${marker.label} (${formatRulerLabel(marker.timeMs)})`}
                      title={`${marker.label} · ${formatRulerLabel(marker.timeMs)}`}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        studio.setPlayheadMs(marker.timeMs);
                      }}
                      style={{ left: `${msToPx(marker.timeMs)}px` }}
                      className="group absolute bottom-0 top-0 z-20 -translate-x-1/2 cursor-pointer border-0 bg-transparent px-1 py-0"
                    >
                      <span
                        style={{ backgroundColor: marker.colorHex }}
                        className={`block ${
                          marker.kind === "manual"
                            ? "mt-[1px] h-[9px] w-[9px]"
                            : marker.isDownbeat
                              ? "mt-[1px] h-[10px] w-[10px] ring-1 ring-white/40"
                              : "mt-[5px] h-[6px] w-[6px]"
                        } [clip-path:polygon(0_0,100%_0,50%_100%)]`}
                      />
                    </button>
                  ))}

                  {/* Color-Coded Timeline Marker Pins (DaVinci Resolve 8-Color Diamond/Flag Pins) */}
                  {activeMarkers.map((marker) => {
                    const colorMeta = getMarkerColorMeta(marker.color);
                    const tooltipParts = [
                      marker.name || "(無題マーカー)",
                      formatMarkerTimecode(marker.timeMs),
                    ];
                    if (marker.note.trim()) {
                      tooltipParts.push(marker.note.trim());
                    }
                    if (marker.isChapter) {
                      tooltipParts.push("YouTube チャプター");
                    }
                    const tooltipText = tooltipParts.join(" · ");

                    return (
                      <div key={marker.id} className="contents">
                        {marker.durationMs !== undefined && marker.durationMs > 0 && (
                          <span
                            aria-hidden="true"
                            style={{
                              left: `${msToPx(marker.timeMs)}px`,
                              width: `${Math.max(4, msToPx(marker.durationMs))}px`,
                              backgroundColor: colorMeta.hex,
                            }}
                            className="pointer-events-none absolute top-0 z-20 h-[3px] opacity-75"
                          />
                        )}
                        <button
                          type="button"
                          data-testid={`ruler-marker-pin-${marker.id}`}
                          data-ruler-marker-id={marker.id}
                          data-ruler-marker-color={marker.color}
                          data-ruler-marker-chapter={marker.isChapter ? "true" : "false"}
                          aria-label={`マーカー「${marker.name || "無題マーカー"}」へ移動 (${formatMarkerTimecode(marker.timeMs)})`}
                          title={tooltipText}
                          onPointerDown={(e) => {
                            e.stopPropagation();
                            markersToolbarActions.clickMarkerPin(marker.id);
                          }}
                          onClick={(e) => {
                            e.stopPropagation();
                            markersToolbarActions.clickMarkerPin(marker.id);
                          }}
                          style={{ left: `${msToPx(marker.timeMs)}px` }}
                          className="group absolute bottom-0 top-0 z-30 flex -translate-x-1/2 cursor-pointer flex-col items-center justify-end border-0 bg-transparent px-1 pb-[1px] pt-0 focus-visible:outline-none"
                        >
                          <span
                            data-testid={`ruler-marker-pin-head-${marker.id}`}
                            style={{
                              backgroundColor: colorMeta.hex,
                              boxShadow: "0 0 0 1px rgba(10, 12, 16, 0.75)",
                            }}
                            className="block h-[9px] w-[9px] rotate-45 rounded-[1px] transition-transform group-hover:scale-125 group-focus-visible:ring-1 group-focus-visible:ring-white"
                          />
                          {marker.isChapter && (
                            <span
                              aria-hidden="true"
                              style={{ backgroundColor: colorMeta.hex }}
                              className="mt-[1px] block h-[2px] w-[10px] rounded-[1px] opacity-90"
                            />
                          )}
                        </button>
                      </div>
                    );
                  })}
                </div>

                {/* Adjustment Clip Overlay Band Lane (Top of Video Tracks) */}
                {hasAdjustmentClips && (
                  <div
                    data-testid="adjustment-track-lane"
                    style={{ height: `${adjustmentRowHeight}px` }}
                    className="relative border-b border-[var(--border-default)] bg-[#1c1824]/85"
                  >
                    {proEdits.adjustmentClips.map((adj) => {
                      const isSelected = proEdits.selectedAdjustmentClipId === adj.id;
                      const isDraggingAdj =
                        dragState?.kind === "adj-move" && dragState.adjId === adj.id;
                      const displayStart = isDraggingAdj ? dragState.currentStartMs : adj.startMs;
                      const leftPx = msToPx(displayStart);
                      const widthPx = Math.max(28, msToPx(adj.durationMs));
                      const tags = summarizeAdjustmentEffects(adj, timeline.tracks);

                      return (
                        <button
                          key={adj.id}
                          type="button"
                          data-testid={`adjustment-clip-${adj.id}`}
                          aria-label={`${adj.name} (${formatRulerLabel(displayStart)})`}
                          onPointerDown={(e) => handleAdjustmentPointerDown(e, adj)}
                          onPointerMove={handleClipPointerMove}
                          onPointerUp={handleClipPointerUp}
                          onPointerCancel={handleClipPointerCancel}
                          onLostPointerCapture={handleClipPointerCancel}
                          style={{
                            left: `${leftPx}px`,
                            width: `${widthPx}px`,
                          }}
                          className={`absolute bottom-[2px] top-[2px] z-20 overflow-hidden rounded-[2px] border text-left select-none ${
                            isDraggingAdj ? "cursor-grabbing ring-1 ring-[#c4a7ff]" : "cursor-grab"
                          } ${
                            isSelected
                              ? "border-[#c4a7ff] bg-[#7c4dff]/35"
                              : "border-[#8a63c6]/85 bg-[#6f42c1]/25 hover:bg-[#7c4dff]/30"
                          } ${adj.enabled ? "" : "opacity-45"}`}
                        >
                          <span className="pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-[#a882ff]" />
                          <div className="pointer-events-none flex items-center justify-between gap-1 px-1.5 pt-[3px] text-[10px]">
                            <span className="truncate font-semibold text-[#ede5ff]">
                              {adj.name}
                            </span>
                            {tags.length > 0 && (
                              <span className="truncate text-[10px] text-[#cbb8ff]">
                                {tags.slice(0, 2).join(" · ")}
                              </span>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* Translucent Purple Span Projection Over Video Tracks for Active Adjustment Clips */}
                {hasAdjustmentClips && videoTrackCount > 0 && (
                  <div
                    style={{
                      top: `${22 + adjustmentRowHeight}px`,
                      height: `${videoTrackCount * trackRowHeight}px`,
                    }}
                    className="pointer-events-none absolute inset-x-0 z-[5]"
                  >
                    {proEdits.adjustmentClips
                      .filter((adj) => adj.enabled)
                      .map((adj) => {
                        const isDraggingAdj =
                          dragState?.kind === "adj-move" && dragState.adjId === adj.id;
                        const displayStart = isDraggingAdj ? dragState.currentStartMs : adj.startMs;
                        return (
                          <div
                            key={`${adj.id}-span`}
                            style={{
                              left: `${msToPx(displayStart)}px`,
                              width: `${Math.max(28, msToPx(adj.durationMs))}px`,
                            }}
                            className="absolute bottom-0 top-0 border-x border-[#a882ff]/35 bg-[#7c4dff]/10"
                          />
                        );
                      })}
                  </div>
                )}

                {/* I/O Range Vertical Projection Band Across Track Lanes */}
                {inOutMetrics.isComplete &&
                  inOutMetrics.startMs !== null &&
                  inOutMetrics.endMs !== null && (
                    <div
                      data-testid="lanes-inout-range"
                      style={{
                        left: `${msToPx(inOutMetrics.startMs)}px`,
                        width: `${Math.max(4, msToPx(inOutMetrics.durationMs))}px`,
                      }}
                      className="pointer-events-none absolute bottom-0 top-[22px] z-[3] border-x border-[#38bdf8]/40 bg-[#38bdf8]/8"
                    />
                  )}

                {/* BPM Beat-Grid Vertical Guide Lines Across Track Lanes */}
                {activeBeatConfig.enabled && visibleBeatGridTicks.length > 0 && (
                  <div
                    data-testid="timeline-beat-grid-overlay"
                    data-bpm={activeBeatConfig.bpm}
                    data-time-signature={
                      activeBeatConfig.timeSignatureNumerator === 6
                        ? "6/8"
                        : `${activeBeatConfig.timeSignatureNumerator}/4`
                    }
                    className="pointer-events-none absolute inset-x-0 bottom-0 top-[22px] z-[2]"
                  >
                    {visibleBeatGridTicks.map((tick) => (
                      <div
                        key={`beat-${tick.barIndex}-${tick.beatIndex}`}
                        data-testid={
                          tick.isDownbeat
                            ? `beat-grid-downbeat-${tick.barIndex}`
                            : `beat-grid-beat-${tick.barIndex}-${tick.beatIndex}`
                        }
                        data-beat-tick={tick.isDownbeat ? "downbeat" : "beat"}
                        data-beat-time-ms={Math.round(tick.timeMs)}
                        style={{
                          left: `${msToPx(tick.timeMs)}px`,
                          backgroundColor: tick.isDownbeat
                            ? "rgba(255, 255, 255, 0.18)"
                            : "rgba(255, 255, 255, 0.07)",
                        }}
                        className="pointer-events-none absolute bottom-0 top-0 w-[1px]"
                      />
                    ))}
                  </div>
                )}

                {/* Color-Coded Timeline Marker Vertical Alignment Lines */}
                {activeMarkers.map((marker) => {
                  const colorMeta = getMarkerColorMeta(marker.color);
                  return (
                    <div
                      key={`${marker.id}-marker-line`}
                      data-testid={`timeline-marker-line-${marker.id}`}
                      data-marker-line-color={marker.color}
                      style={{
                        left: `${msToPx(marker.timeMs)}px`,
                        backgroundColor: colorMeta.hex,
                        opacity: 0.32,
                      }}
                      className="pointer-events-none absolute bottom-0 top-[22px] z-[6] w-[1px]"
                    />
                  );
                })}

                {/* Marker & Beat Vertical Snap Guidelines */}
                {visibleProEditsMarkers.map((marker) => (
                  <div
                    key={`${marker.id}-guide`}
                    data-marker-guide={marker.kind}
                    data-marker-guide-downbeat={marker.isDownbeat ? "true" : "false"}
                    style={{
                      left: `${msToPx(marker.timeMs)}px`,
                      backgroundColor:
                        marker.kind === "manual"
                          ? "rgba(75, 141, 248, 0.35)"
                          : marker.isDownbeat
                            ? "rgba(245, 158, 11, 0.45)"
                            : "rgba(56, 189, 248, 0.20)",
                    }}
                    className={`pointer-events-none absolute bottom-0 top-[22px] z-[6] ${
                      marker.isDownbeat ? "w-[1.5px]" : "w-[1px]"
                    }`}
                  />
                ))}

                {/* Track Lanes */}
                {orderedTracks.map((track, idx) => {
                  const excludedByPreset = isTrackExcludedByMixPreset(
                    track,
                    timeline.activeMixPreset,
                  );
                  const isAudio =
                    track.kind === "audio_bgm" ||
                    track.kind === "audio_ambient" ||
                    track.kind === "audio_sfx";
                  const isLocked = isTrackProtected(track.id);
                  const isCrossTrackDropTarget =
                    dragState?.kind === "move" &&
                    dragState.moved &&
                    dragState.toTrackId === track.id &&
                    dragState.fromTrackId !== track.id;
                  const isCrossTrackIncompatibleHover =
                    dragState?.kind === "move" &&
                    dragState.moved &&
                    !dragState.isTargetCompatible &&
                    dragState.hoveredTrackId === track.id;
                  const laneDropPreview =
                    trackDropPreview && trackDropPreview.trackId === track.id
                      ? trackDropPreview
                      : null;
                  const isExternalCompatibleDrop = Boolean(laneDropPreview?.compatible);
                  const isExternalIncompatibleDrop = Boolean(
                    laneDropPreview && !laneDropPreview.compatible,
                  );
                  const hoveredPresetClipInLane =
                    clipPresetDropTarget && clipPresetDropTarget.trackId === track.id
                      ? (track.clips.find((c) => c.id === clipPresetDropTarget.clipId) ?? null)
                      : null;
                  const trackGaps = isLocked ? [] : detectTrackGaps(track);

                  return (
                    <section
                      key={track.id}
                      aria-label={`${formatTrackDisplayName(track)} トラックレーン`}
                      ref={(el) => {
                        if (el) {
                          trackRowRefs.current.set(track.id, el);
                        } else {
                          trackRowRefs.current.delete(track.id);
                        }
                      }}
                      data-testid={`timeline-track-lane-${track.id}`}
                      data-track-id={track.id}
                      data-track-kind={track.kind}
                      data-track-locked={isLocked ? "true" : "false"}
                      data-drop-state={
                        isExternalCompatibleDrop || isCrossTrackDropTarget
                          ? "compatible"
                          : isExternalIncompatibleDrop || isCrossTrackIncompatibleHover
                            ? "incompatible"
                            : undefined
                      }
                      onDragOver={(e) => handleTrackLaneDragOver(e, track)}
                      onDragLeave={(e) => handleTrackLaneDragLeave(e, track.id)}
                      onDrop={(e) => handleTrackLaneDrop(e, track)}
                      style={{ height: `${trackRowHeight}px` }}
                      className={`relative border-b border-[var(--border-subtle)] transition-colors ${
                        idx === firstAudioIndex ? "border-t-2 border-t-[var(--border-default)]" : ""
                      } ${isLocked ? "bg-[var(--tone-amber-bg)]/45" : ""} ${
                        track.muted || !track.visible || excludedByPreset ? "opacity-45" : ""
                      } ${
                        isExternalCompatibleDrop || isCrossTrackDropTarget
                          ? "bg-cyan-500/15 ring-1 ring-inset ring-cyan-400/85"
                          : isExternalIncompatibleDrop || isCrossTrackIncompatibleHover
                            ? "bg-rose-500/15 ring-1 ring-inset ring-rose-500/80"
                            : ""
                      }`}
                    >
                      {isLocked && (
                        <div
                          aria-hidden="true"
                          style={{
                            backgroundImage:
                              "repeating-linear-gradient(-45deg, transparent 0 8px, rgba(217, 119, 6, 0.12) 8px 12px)",
                          }}
                          className="pointer-events-none absolute inset-0 z-[15]"
                        />
                      )}
                      {/* Cross-Track Vertical Clip Drag Ghost Preview */}
                      {isCrossTrackDropTarget && dragState?.kind === "move" && (
                        <div
                          data-testid={`cross-track-ghost-${track.id}`}
                          style={{
                            left: `${msToPx(dragState.currentStartMs)}px`,
                            width: `${Math.max(36, msToPx(dragState.origDurationMs))}px`,
                          }}
                          className="pointer-events-none absolute bottom-[3px] top-[3px] z-30 flex items-center gap-1 overflow-hidden rounded-[2px] border border-dashed border-cyan-300 bg-cyan-400/20 px-2 text-[10px] font-semibold text-cyan-100 shadow-[0_0_10px_rgba(34,211,238,0.45)]"
                        >
                          <span className="truncate">
                            {dragState.clipName} → {formatTrackDisplayName(track, true)}
                          </span>
                        </div>
                      )}

                      {/* MediaPool / OS File Direct Drop Ghost Bar & Snap Guide */}
                      {laneDropPreview && (
                        <>
                          <div
                            data-testid={`track-drop-indicator-${track.id}`}
                            style={{ left: `${laneDropPreview.guideX}px` }}
                            className={`pointer-events-none absolute bottom-0 top-0 z-40 w-[2px] ${
                              laneDropPreview.compatible
                                ? "bg-cyan-400 shadow-[0_0_8px_rgba(34,211,238,0.9)]"
                                : "bg-rose-500"
                            }`}
                          />
                          {laneDropPreview.compatible ? (
                            <div
                              data-testid={`track-drop-ghost-${track.id}`}
                              style={{
                                left: `${laneDropPreview.guideX}px`,
                                width: `${Math.max(48, msToPx(laneDropPreview.durationMs))}px`,
                              }}
                              className="pointer-events-none absolute bottom-[3px] top-[3px] z-30 flex items-center gap-1.5 overflow-hidden rounded-[2px] border border-dashed border-cyan-300 bg-cyan-400/20 px-2 text-[10px] font-semibold text-cyan-100 shadow-[0_0_10px_rgba(34,211,238,0.4)]"
                            >
                              <span className="truncate">{laneDropPreview.label}</span>
                              <span className="shrink-0 rounded-[2px] bg-[#0e1b24]/85 px-1 text-[10px] text-cyan-200 tabular-nums">
                                {formatRulerLabel(laneDropPreview.startMs)}
                              </span>
                            </div>
                          ) : (
                            <div
                              data-testid={`track-drop-incompatible-${track.id}`}
                              style={{ left: `${Math.max(8, laneDropPreview.guideX + 6)}px` }}
                              className="pointer-events-none absolute top-1/2 z-40 -translate-y-1/2 whitespace-nowrap rounded-[3px] border border-rose-400/80 bg-[#2b1218]/95 px-2 py-0.5 text-[10px] font-semibold text-rose-200 shadow-md"
                            >
                              {laneDropPreview.incompatibilityReason ??
                                "このトラックには配置できません"}
                            </div>
                          )}
                        </>
                      )}

                      {/* Preset / Transition Direct Drop Floating Tooltip (Unclipped) */}
                      {clipPresetDropTarget && hoveredPresetClipInLane && (
                        <div
                          data-testid={`clip-preset-drop-tooltip-${clipPresetDropTarget.clipId}`}
                          style={{
                            left: `${Math.max(4, msToPx(hoveredPresetClipInLane.startMs))}px`,
                          }}
                          className={`pointer-events-none absolute top-[1px] z-40 whitespace-nowrap rounded-[3px] border px-2 py-0.5 text-[10px] font-semibold shadow-lg ${
                            clipPresetDropTarget.compatible
                              ? "border-cyan-300 bg-[#0b2330]/95 text-cyan-100 shadow-[0_0_10px_rgba(34,211,238,0.55)]"
                              : "border-rose-400 bg-[#2b1218]/95 text-rose-100"
                          }`}
                        >
                          {clipPresetDropTarget.compatible
                            ? `ドロップして適用: ${clipPresetDropTarget.presetName}`
                            : `適用不可: ${clipPresetDropTarget.presetName}`}
                        </div>
                      )}
                      {/* Clickable Track Gaps (Select & Close Gap) */}
                      {trackGaps.map((gap) => {
                        const isGapSelected = activeSelectedGap?.id === gap.id;
                        const gapLeftPx = msToPx(gap.startMs);
                        const gapWidthPx = Math.max(8, msToPx(gap.durationMs));
                        return (
                          <button
                            key={gap.id}
                            type="button"
                            data-testid={`timeline-gap-${gap.trackId}-${gap.startMs}`}
                            aria-label={`空きギャップ ${formatRulerLabel(gap.startMs)} – ${formatRulerLabel(gap.endMs)} (${(gap.durationMs / 1000).toFixed(1)}s)`}
                            aria-pressed={isGapSelected}
                            title={`ギャップ ${(gap.durationMs / 1000).toFixed(1)}s · クリック選択 / ダブルクリックで詰める`}
                            onClick={(e) => {
                              e.stopPropagation();
                              timelineEditingStoreActions.selectGap(isGapSelected ? null : gap);
                              if (!isGapSelected) {
                                studio.clearClipSelection();
                              }
                            }}
                            onDoubleClick={(e) => {
                              e.stopPropagation();
                              void executeCloseGap(gap);
                            }}
                            style={{
                              left: `${gapLeftPx}px`,
                              width: `${gapWidthPx}px`,
                            }}
                            className={`absolute bottom-[4px] top-[4px] z-[4] flex items-center justify-center overflow-hidden rounded-[2px] border border-dashed text-[10px] transition-colors ${
                              isGapSelected
                                ? "border-[#38bdf8] bg-[#38bdf8]/18 text-[#bae6fd]"
                                : "border-white/12 bg-white/[0.02] text-transparent hover:border-white/30 hover:bg-white/[0.06] hover:text-[var(--text-muted)]"
                            }`}
                          >
                            {gapWidthPx >= 46 && (
                              <span className="truncate px-1 tabular-nums">
                                {isGapSelected
                                  ? `ギャップ ${(gap.durationMs / 1000).toFixed(1)}s`
                                  : `空き ${(gap.durationMs / 1000).toFixed(1)}s`}
                              </span>
                            )}
                          </button>
                        );
                      })}
                      {/* J/L Cut Independent Audio Offset Bars (extending beyond clip cut boundaries) */}
                      {!isAudio &&
                        track.clips.map((clip) => {
                          const splitEdit = proEdits.audioSplitEdits[clip.id];
                          if (
                            !splitEdit ||
                            (!splitEdit.detached &&
                              splitEdit.audioLeadInMs <= 0 &&
                              splitEdit.audioTrailOutMs <= 0)
                          ) {
                            return null;
                          }
                          const audioWin = resolveAudioSplitWindow(splitEdit, clip);
                          return (
                            <div
                              key={`${clip.id}-jl-bar`}
                              data-testid={`jl-cut-bar-${clip.id}`}
                              title={
                                (splitEdit.detached
                                  ? `音声独立配置: ${formatRulerLabel(audioWin.startMs)} – ${formatRulerLabel(audioWin.endMs)}`
                                  : `J/L カット: 先行 ${splitEdit.audioLeadInMs}ms / 残響 ${splitEdit.audioTrailOutMs}ms`) +
                                (clip.muted ? "（クリップ消音により無音）" : "")
                              }
                              style={{
                                left: `${msToPx(audioWin.startMs)}px`,
                                width: `${Math.max(16, msToPx(audioWin.durationMs))}px`,
                              }}
                              className={`pointer-events-none absolute bottom-[1px] z-[15] flex h-[12px] items-center justify-between rounded-[1px] border border-[#4db6ac]/80 bg-[#1e4b47]/95 px-1 text-[10px] font-semibold leading-none text-[#9be7df] tabular-nums ${
                                clip.muted ? "opacity-45 line-through" : ""
                              }`}
                            >
                              <span>
                                {splitEdit.detached
                                  ? "独立音声"
                                  : splitEdit.audioLeadInMs > 0
                                    ? `J -${splitEdit.audioLeadInMs}ms`
                                    : ""}
                              </span>
                              <span>
                                {!splitEdit.detached && splitEdit.audioTrailOutMs > 0
                                  ? `L +${splitEdit.audioTrailOutMs}ms`
                                  : ""}
                              </span>
                            </div>
                          );
                        })}

                      {/* Video & Audio Clips */}
                      {track.clips.map((clip) => {
                        const palette = getTrackPalette(track, clip);
                        const isMultiSelected = isClipInSelection(
                          effectiveSelectedClips,
                          track.id,
                          clip.id,
                        );
                        const isSelected = studio.selectedClipId === clip.id || isMultiSelected;
                        const isBatchDraggingThis =
                          dragState?.kind === "batch-move" &&
                          isClipInSelection(dragState.selectedClips, track.id, clip.id);
                        const proTrimPatch =
                          dragState?.kind === "pro-trim" && dragState.trackId === track.id
                            ? dragState.plan.steps.find((step) => step.clipId === clip.id)
                            : undefined;
                        const isProTrimAffected = Boolean(proTrimPatch);
                        const isDraggingThis =
                          isBatchDraggingThis ||
                          isProTrimAffected ||
                          (dragState !== null &&
                            dragState.kind !== "adj-move" &&
                            dragState.kind !== "batch-move" &&
                            dragState.kind !== "keyframe-move" &&
                            dragState.kind !== "subtitle-move" &&
                            dragState.kind !== "subtitle-trim-left" &&
                            dragState.kind !== "subtitle-trim-right" &&
                            dragState.clipId === clip.id);
                        const styledTransition = proEdits.styledTransitions[clip.id] ?? null;
                        const speedRamp = proEdits.speedRamps[clip.id] ?? null;
                        const speedSummary = speedRamp ? computeSpeedRampSummary(speedRamp) : null;
                        const splitEdit = proEdits.audioSplitEdits[clip.id] ?? null;
                        const hasJlCut = Boolean(
                          splitEdit &&
                            (splitEdit.detached ||
                              splitEdit.audioLeadInMs > 0 ||
                              splitEdit.audioTrailOutMs > 0),
                        );

                        const displayStartMs = proTrimPatch
                          ? proTrimPatch.startMs
                          : isBatchDraggingThis
                            ? Math.max(0, clip.startMs + dragState.deltaMs)
                            : dragState && dragState.kind === "move" && dragState.clipId === clip.id
                              ? dragState.currentStartMs
                              : dragState &&
                                  dragState.kind === "trim-left" &&
                                  dragState.clipId === clip.id
                                ? dragState.currentStartMs
                                : clip.startMs;

                        const displayDurationMs = proTrimPatch
                          ? proTrimPatch.durationMs
                          : dragState &&
                              (dragState.kind === "trim-left" || dragState.kind === "trim-right") &&
                              dragState.clipId === clip.id
                            ? dragState.currentDurationMs
                            : clip.durationMs;

                        const leftPx = msToPx(displayStartMs);
                        const widthPx = Math.max(24, msToPx(displayDurationMs));
                        const matchedAsset = isAudio
                          ? studio.mediaAssets.find((asset) => asset.path === clip.sourcePath)
                          : undefined;
                        const resolvedFade = isAudio
                          ? resolveClipAudioFade(clip.id, mixerState, clip)
                          : { fadeInMs: 0, fadeOutMs: 0 };
                        const liveFadeInMs =
                          isAudio && dragState?.kind === "fade-in" && dragState.clipId === clip.id
                            ? dragState.currentFadeInMs
                            : resolvedFade.fadeInMs;
                        const liveFadeOutMs =
                          isAudio && dragState?.kind === "fade-out" && dragState.clipId === clip.id
                            ? dragState.currentFadeOutMs
                            : resolvedFade.fadeOutMs;
                        const waveformSvg = isAudio
                          ? (() => {
                              const peaks64 = sampleAudioClipPeaks64(
                                clip,
                                matchedAsset,
                                WAVEFORM_SAMPLE_COUNT,
                              );
                              const duckingGains = peaks64.map((_, sampleIdx) => {
                                const ratio =
                                  peaks64.length > 1 ? sampleIdx / (peaks64.length - 1) : 0;
                                const sampleMs = displayStartMs + ratio * displayDurationMs;
                                return computeDuckingGainAtMs(
                                  track.id,
                                  sampleMs,
                                  timeline.tracks,
                                  timeline.duckingRules,
                                  timeline.activeMixPreset,
                                );
                              });
                              return buildWaveformSvgGeometry({
                                peaks: peaks64,
                                width: 256,
                                height: 32,
                                clipDurationMs: displayDurationMs,
                                fadeInMs: liveFadeInMs,
                                fadeOutMs: liveFadeOutMs,
                                duckingGains,
                              });
                            })()
                          : null;
                        const fadeInHandleOffsetPx =
                          isAudio && displayDurationMs > 0
                            ? Math.min(
                                Math.max(0, widthPx - 14),
                                Math.max(0, (liveFadeInMs / displayDurationMs) * widthPx),
                              )
                            : 0;
                        const fadeOutHandleOffsetPx =
                          isAudio && displayDurationMs > 0
                            ? Math.min(
                                Math.max(0, widthPx - 14),
                                Math.max(0, (liveFadeOutMs / displayDurationMs) * widthPx),
                              )
                            : 0;

                        const isClipMuted = Boolean(clip.muted);
                        const clipColorTagId = projectClipAttrsTags.clipTags[clip.id] ?? "none";
                        const clipColorTagMeta =
                          clipColorTagId !== "none" ? getClipColorTagMeta(clipColorTagId) : null;
                        const isDimmedByColorFilter =
                          projectClipAttrsTags.activeColorFilter !== "all" &&
                          clipColorTagId !== projectClipAttrsTags.activeColorFilter;
                        const compoundId = extractCompoundIdFromClip(clip);
                        const compoundSpec =
                          compoundId && activeContext
                            ? (activeContext.sequence.compoundClips[compoundId] ?? null)
                            : null;

                        const isPresetDropHovered =
                          clipPresetDropTarget?.trackId === track.id &&
                          clipPresetDropTarget?.clipId === clip.id;

                        return (
                          <article
                            key={clip.id}
                            aria-label={`${clip.name} クリップ`}
                            data-clip-id={clip.id}
                            data-compound-clip-id={compoundSpec ? compoundSpec.id : undefined}
                            data-clip-muted={isClipMuted ? "true" : "false"}
                            data-clip-color-tag={clipColorTagId}
                            data-color-filter-dimmed={isDimmedByColorFilter ? "true" : undefined}
                            data-preset-drop-hover={isPresetDropHovered ? "true" : undefined}
                            data-multi-selected={
                              effectiveSelectedClips.length > 1 && isMultiSelected
                                ? "true"
                                : undefined
                            }
                            onDragOver={(e) => handleClipPresetDragOver(e, track, clip)}
                            onDragLeave={(e) => handleClipPresetDragLeave(e, clip.id)}
                            onDrop={(e) => handleClipPresetDrop(e, track, clip)}
                            style={{
                              left: `${leftPx}px`,
                              width: `${widthPx}px`,
                              backgroundColor: palette.bg,
                              borderColor: isPresetDropHovered
                                ? clipPresetDropTarget?.compatible
                                  ? "#22d3ee"
                                  : "#f43f5e"
                                : isSelected
                                  ? palette.selected
                                  : isClipMuted
                                    ? "rgba(248, 113, 113, 0.72)"
                                    : "var(--border-default)",
                            }}
                            className={`group absolute bottom-[3px] top-[3px] overflow-hidden rounded-[2px] border text-left select-none transition-opacity ${
                              isDimmedByColorFilter ? "opacity-35" : ""
                            } ${
                              isPresetDropHovered
                                ? clipPresetDropTarget?.compatible
                                  ? "z-30 ring-2 ring-cyan-400 shadow-[0_0_12px_rgba(34,211,238,0.65)]"
                                  : "z-30 ring-2 ring-rose-500"
                                : isProTrimAffected
                                  ? "z-30 shadow-lg ring-1 ring-[#f59e0b]"
                                  : isDraggingThis
                                    ? "z-30 shadow-lg ring-1 ring-[var(--accent-focus)]"
                                    : effectiveSelectedClips.length > 1 && isMultiSelected
                                      ? "z-20 ring-1 ring-[#38bdf8]"
                                      : "z-10"
                            }`}
                          >
                            {/* Main Clip Body Interactive Button */}
                            <button
                              type="button"
                              aria-label={`${clip.name} (${formatRulerLabel(displayStartMs)})${compoundSpec ? ` · 複合クリップ (${compoundSpec.containedClips.length} 件)` : ""}${isClipMuted ? " · 音声消音中" : ""}`}
                              title={
                                compoundSpec
                                  ? `${clip.name} · 複合クリップ (${compoundSpec.containedClips.length} クリップ内包) · ダブルクリックで中身を編集`
                                  : undefined
                              }
                              onPointerDown={(e) => handleClipBodyPointerDown(e, track, clip)}
                              onPointerMove={handleClipPointerMove}
                              onPointerUp={handleClipPointerUp}
                              onPointerCancel={handleClipPointerCancel}
                              onLostPointerCapture={handleClipPointerCancel}
                              onDoubleClick={
                                compoundSpec
                                  ? (e) => {
                                      e.stopPropagation();
                                      handleOpenCompoundClip(compoundSpec.id);
                                    }
                                  : undefined
                              }
                              onContextMenu={(e) => handleClipContextMenu(e, track, clip)}
                              className={`absolute inset-0 block h-full w-full border-0 bg-transparent p-0 text-left ${
                                studio.timelineTool === "blade"
                                  ? "cursor-crosshair"
                                  : trimMode !== "select"
                                    ? "cursor-ew-resize"
                                    : "cursor-grab active:cursor-grabbing"
                              }`}
                            />

                            {/* Top Accent Bar (3px DaVinci Color Tag Strip when tagged, else 2px Family Bar) */}
                            {clipColorTagMeta?.barAccentHex ? (
                              <span
                                data-testid={`clip-color-tag-strip-${clip.id}`}
                                data-tag-id={clipColorTagMeta.id}
                                title={`色タグ: ${clipColorTagMeta.label}`}
                                className="pointer-events-none absolute inset-x-0 top-0 z-10 h-[3px]"
                                style={{ backgroundColor: clipColorTagMeta.barAccentHex }}
                              />
                            ) : (
                              <span
                                className="pointer-events-none absolute inset-x-0 top-0 h-[2px]"
                                style={{ backgroundColor: palette.bar }}
                              />
                            )}

                            {/* Left Edge Trim Handle */}
                            <button
                              type="button"
                              aria-label={`${clip.name} の左端をトリム`}
                              onPointerDown={(e) => handleTrimLeftPointerDown(e, track, clip)}
                              onPointerMove={handleClipPointerMove}
                              onPointerUp={handleClipPointerUp}
                              onPointerCancel={handleClipPointerCancel}
                              onLostPointerCapture={handleClipPointerCancel}
                              title="左端ドラッグで開始位置をトリム"
                              className="absolute bottom-0 left-0 top-0 z-20 w-[7px] cursor-ew-resize border-0 bg-transparent p-0 hover:bg-white/20"
                            />

                            {/* Right Edge Trim Handle */}
                            <button
                              type="button"
                              aria-label={`${clip.name} の右端をトリム`}
                              onPointerDown={(e) => handleTrimRightPointerDown(e, track, clip)}
                              onPointerMove={handleClipPointerMove}
                              onPointerUp={handleClipPointerUp}
                              onPointerCancel={handleClipPointerCancel}
                              onLostPointerCapture={handleClipPointerCancel}
                              title="右端ドラッグで尺をトリム"
                              className="absolute bottom-0 right-0 top-0 z-20 w-[7px] cursor-ew-resize border-0 bg-transparent p-0 hover:bg-white/20"
                            />

                            {/* Transition In Badge (11-Style or Legacy) */}
                            {(styledTransition || clip.transitionIn) && (
                              <span
                                title={
                                  styledTransition
                                    ? `トランジション: ${findTransitionStyleMeta(styledTransition.style).label} (${styledTransition.durationMs}ms · 強度 ${Math.round(styledTransition.intensity * 100)}%)`
                                    : `トランジション: ${clip.transitionIn?.kind} (${clip.transitionIn?.durationMs}ms)`
                                }
                                style={{
                                  width: `${Math.max(10, msToPx(styledTransition?.durationMs ?? clip.transitionIn?.durationMs ?? 500))}px`,
                                }}
                                className="pointer-events-none absolute bottom-0 left-0 top-[2px] border-r border-white/35 bg-white/12"
                              />
                            )}

                            {/* Clip Label + Audio Mute Badge + Pro Badges (Transition / Speed Ramp / J-L / FX) */}
                            <div
                              className={`pointer-events-none relative z-20 flex items-center justify-between gap-1 pt-0.5 ${
                                isAudio ? "px-3.5" : "px-2"
                              }`}
                            >
                              <span
                                data-testid={`timeline-clip-label-${clip.id}`}
                                className="flex min-w-0 items-center gap-1 truncate text-[10px] font-medium text-[var(--track-clip-fg)]"
                              >
                                {compoundSpec && (
                                  <>
                                    <span
                                      data-testid={`compound-clip-badge-${compoundSpec.id}`}
                                      className="inline-flex shrink-0 items-center gap-0.5 rounded-[2px] border border-[#a78bfa]/70 bg-[#2e1065]/80 px-1 text-[10px] font-semibold text-[#ede9fe] tabular-nums"
                                    >
                                      <Layers className="h-2.5 w-2.5 text-[#c4b5fd]" />
                                      <span>複合·{compoundSpec.containedClips.length}</span>
                                    </span>
                                    {(() => {
                                      const count = compoundUsageCountMap.get(compoundSpec.id) ?? 1;
                                      const isShared = count > 1;
                                      const meta =
                                        activeContext?.sequence.compoundInstanceMetadata?.[clip.id];
                                      return (
                                        <span
                                          data-testid={`compound-link-badge-${clip.id}`}
                                          data-compound-shared={isShared ? "true" : "false"}
                                          className={`inline-flex shrink-0 items-center rounded-[2px] border px-1 text-[10px] font-semibold tabular-nums ${
                                            isShared
                                              ? "border-[#38bdf8]/70 bg-[#0c4a6e]/85 text-[#e0f2fe]"
                                              : "border-[#10b981]/65 bg-[#064e3b]/85 text-[#d1fae5]"
                                          }`}
                                        >
                                          {isShared ? `連動×${count}` : "独立"}
                                          {meta?.usageLabel ? `·${meta.usageLabel}` : ""}
                                        </span>
                                      );
                                    })()}
                                  </>
                                )}
                                <span className="truncate">{clip.name}</span>
                              </span>
                              <div className="flex shrink-0 items-center gap-0.5">
                                <button
                                  type="button"
                                  data-testid={
                                    isClipMuted
                                      ? `clip-mute-badge-${clip.id}`
                                      : `clip-mute-toggle-${clip.id}`
                                  }
                                  data-clip-mute-toggle={clip.id}
                                  aria-pressed={isClipMuted}
                                  aria-label={
                                    isClipMuted
                                      ? `${clip.name} の音声ミュートを解除`
                                      : `${clip.name} の音声を消音`
                                  }
                                  title={
                                    isClipMuted
                                      ? "音声のみ消音中（映像は維持）· クリックで消音を解除"
                                      : "クリックでクリップの音声のみを消音（映像は維持）"
                                  }
                                  onPointerDown={(e) => e.stopPropagation()}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleToggleClipMute(track, clip);
                                  }}
                                  className={`pointer-events-auto relative z-30 flex h-[14px] items-center gap-0.5 rounded-[2px] px-1 text-[10px] font-semibold transition-opacity ${
                                    isClipMuted
                                      ? "border border-[#f87171]/85 bg-[#7f1d1d]/95 text-[#fee2e2] opacity-100 hover:bg-[#991b1b]"
                                      : "border border-white/15 bg-[#141518]/75 text-[var(--track-clip-fg-muted)] opacity-0 hover:border-white/40 hover:text-white group-hover:opacity-100 focus-visible:opacity-100"
                                  }`}
                                >
                                  {isClipMuted ? (
                                    <>
                                      <VolumeX className="h-2.5 w-2.5 shrink-0" />
                                      <span>消音</span>
                                    </>
                                  ) : (
                                    <Volume2 className="h-2.5 w-2.5 shrink-0" />
                                  )}
                                </button>
                                {styledTransition && (
                                  <span
                                    data-testid={`clip-transition-badge-${clip.id}`}
                                    className="rounded-[2px] bg-[#141518]/80 px-1 text-[10px] font-medium text-[#9cc2ff]"
                                  >
                                    {findTransitionStyleMeta(styledTransition.style).shortLabel}
                                  </span>
                                )}
                                {speedSummary && (
                                  <span
                                    data-testid={`clip-speed-ramp-badge-${clip.id}`}
                                    className="rounded-[2px] border border-[#38bdf8]/45 bg-[#141518]/85 px-1 text-[10px] font-semibold text-[#38bdf8] tabular-nums"
                                  >
                                    {speedSummary.minSpeed.toFixed(1)}–
                                    {speedSummary.maxSpeed.toFixed(1)}x
                                  </span>
                                )}
                                {hasJlCut && (
                                  <span
                                    data-testid={`clip-jl-badge-${clip.id}`}
                                    className="rounded-[2px] bg-[#141518]/85 px-1 text-[10px] font-semibold text-[#4db6ac]"
                                  >
                                    {splitEdit?.detached ? "独立音声" : "J/L"}
                                  </span>
                                )}
                                {clip.blendMode && clip.blendMode !== "normal" && (
                                  <span
                                    data-testid={`clip-blend-badge-${clip.id}`}
                                    className="rounded-[2px] border border-[#f59e0b]/45 bg-[#141518]/85 px-1 text-[10px] font-semibold text-[#fbbf24]"
                                  >
                                    {formatTimelineBlendModeLabel(clip.blendMode, true)}
                                  </span>
                                )}
                                {clip.effects.length > 0 && (
                                  <span className="rounded-[2px] bg-[#141518]/75 px-1 text-[10px] font-semibold text-[#ab87e3] tabular-nums">
                                    FX {clip.effects.length}
                                  </span>
                                )}
                              </div>
                            </div>

                            {/* Speed Ramp Micro Profile Bars */}
                            {speedRamp && speedRamp.segments.length > 0 && (
                              <div className="pointer-events-none absolute inset-x-1 bottom-[9px] z-10 flex h-[6px] items-end gap-[1px] opacity-85">
                                {speedRamp.segments.map((seg) => {
                                  const heightPct = Math.max(
                                    20,
                                    Math.min(100, Math.round((seg.speed / 4.0) * 100)),
                                  );
                                  const weight = Math.max(1, seg.endMs - seg.startMs);
                                  return (
                                    <span
                                      key={seg.id}
                                      style={{ flexGrow: weight, height: `${heightPct}%` }}
                                      className="rounded-t-[1px] bg-[#38bdf8]/80"
                                    />
                                  );
                                })}
                              </div>
                            )}

                            {/* Draggable Keyframe Diamond Markers */}
                            {clip.keyframes.length > 0 && (
                              <div
                                data-testid={`clip-keyframe-track-${clip.id}`}
                                className="pointer-events-none absolute inset-x-0 bottom-[1px] z-20 h-3"
                              >
                                {clip.keyframes.map((kf) => {
                                  const isDraggingKf =
                                    dragState?.kind === "keyframe-move" &&
                                    dragState.clipId === clip.id &&
                                    dragState.keyframe.id === kf.id;
                                  const liveTimeMs = isDraggingKf
                                    ? dragState.currentTimeMs
                                    : kf.timeMs;
                                  const pct = Math.max(
                                    2,
                                    Math.min(98, (liveTimeMs / Math.max(1, clip.durationMs)) * 100),
                                  );
                                  const meta = getKeyframePropertyMeta(kf.property);
                                  const diamondColor = getKeyframePropertyColor(kf.property);
                                  const commitKeyframeNudge = (nextMs: number) => {
                                    const clamped = clampKeyframeTimeMs(nextMs, clip.durationMs);
                                    if (clamped === kf.timeMs) return;
                                    studio.selectClip(track.id, clip.id);
                                    if (studio.updateClipKeyframe) {
                                      void studio.updateClipKeyframe(track.id, clip.id, kf.id, {
                                        timeMs: clamped,
                                      });
                                    } else {
                                      void studio.upsertClipKeyframe({
                                        ...kf,
                                        timeMs: clamped,
                                      });
                                    }
                                  };
                                  return (
                                    <button
                                      key={kf.id}
                                      type="button"
                                      data-testid={`clip-keyframe-diamond-${clip.id}-${kf.id}`}
                                      data-keyframe-id={kf.id}
                                      data-keyframe-time-ms={liveTimeMs}
                                      aria-label={`キーフレーム ${meta.label} (${liveTimeMs}ms) — ドラッグで時刻移動`}
                                      title={`${meta.label}: ${kf.value} @ ${liveTimeMs}ms（ドラッグまたは左右キーで時刻移動）`}
                                      style={{
                                        left: `${pct}%`,
                                        backgroundColor: isDraggingKf ? "#ffffff" : diamondColor,
                                        borderColor: isDraggingKf ? "#f0c05a" : "#121418",
                                      }}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                      }}
                                      onPointerDown={(e) => {
                                        if (e.button !== 0 || dragStateRef.current) return;
                                        e.stopPropagation();
                                        beginTimelineDragCapture(e.currentTarget, e.pointerId);
                                        studio.selectClip(track.id, clip.id);
                                        updateDragState({
                                          kind: "keyframe-move",
                                          trackId: track.id,
                                          clipId: clip.id,
                                          clipStartMs: clip.startMs,
                                          clipDurationMs: clip.durationMs,
                                          keyframe: kf,
                                          origTimeMs: kf.timeMs,
                                          startClientX: e.clientX,
                                          currentTimeMs: kf.timeMs,
                                          snapGuideMs: null,
                                          moved: false,
                                        });
                                      }}
                                      onPointerMove={(e) => {
                                        if (dragState?.kind !== "keyframe-move") return;
                                        e.stopPropagation();
                                        handleClipPointerMove(e);
                                      }}
                                      onPointerUp={(e) => {
                                        if (dragState?.kind !== "keyframe-move") return;
                                        e.stopPropagation();
                                        handleClipPointerUp(e);
                                      }}
                                      onPointerCancel={(e) => {
                                        if (dragStateRef.current?.kind !== "keyframe-move") return;
                                        e.stopPropagation();
                                        handleClipPointerCancel(e);
                                      }}
                                      onLostPointerCapture={(e) => {
                                        if (dragStateRef.current?.kind !== "keyframe-move") return;
                                        e.stopPropagation();
                                        handleClipPointerCancel(e);
                                      }}
                                      onKeyDown={(e) => {
                                        if (isImeComposingKeyEvent(e)) return;
                                        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                                          e.preventDefault();
                                          e.stopPropagation();
                                          const step = e.shiftKey ? 250 : 50;
                                          commitKeyframeNudge(
                                            kf.timeMs + (e.key === "ArrowRight" ? step : -step),
                                          );
                                        }
                                      }}
                                      className={`pointer-events-auto absolute top-[2px] h-2 w-2 -translate-x-1/2 rotate-45 cursor-ew-resize border transition-transform hover:scale-125 focus:scale-125 focus:outline-none ${
                                        isDraggingKf
                                          ? "scale-125 shadow-[0_0_0_2px_rgba(240,192,90,0.45)]"
                                          : ""
                                      }`}
                                    />
                                  );
                                })}
                              </div>
                            )}

                            {/* Audio Real 64-Point Waveform SVG + Ducking Attenuation + Fade IN/OUT Drag Handles */}
                            {isAudio && waveformSvg && (
                              <>
                                <svg
                                  data-testid={`audio-waveform-svg-${clip.id}`}
                                  data-waveform-points={waveformSvg.pointCount}
                                  data-waveform-muted={isClipMuted ? "true" : "false"}
                                  viewBox="0 0 256 32"
                                  preserveAspectRatio="none"
                                  aria-hidden="true"
                                  className={`pointer-events-none absolute inset-x-0.5 bottom-0.5 top-3.5 h-[calc(100%-16px)] w-[calc(100%-4px)] transition-opacity ${
                                    isClipMuted ? "opacity-30 saturate-0" : ""
                                  }`}
                                >
                                  <line
                                    x1="0"
                                    y1="16"
                                    x2="256"
                                    y2="16"
                                    stroke="rgba(255,255,255,0.12)"
                                    strokeWidth="0.6"
                                  />
                                  {waveformSvg.duckedSegments.map((seg) => (
                                    <rect
                                      key={`${clip.id}-duck-${seg.x}`}
                                      x={seg.x}
                                      y="0"
                                      width={seg.width}
                                      height="32"
                                      fill="rgba(217, 164, 65, 0.2)"
                                    />
                                  ))}
                                  <path
                                    data-testid={`audio-waveform-path-${clip.id}`}
                                    d={waveformSvg.mirrorPath}
                                    fill={palette.bar}
                                    fillOpacity={isClipMuted ? "0.24" : "0.68"}
                                    stroke={palette.bar}
                                    strokeWidth="0.6"
                                    strokeDasharray={isClipMuted ? "2 2" : undefined}
                                  />
                                  {waveformSvg.fadeInWidthPx > 0 && (
                                    <>
                                      <polygon
                                        points={`0,0 ${waveformSvg.fadeInWidthPx},0 0,32`}
                                        fill="rgba(14, 16, 19, 0.45)"
                                      />
                                      <path
                                        data-testid={`audio-fade-in-curve-${clip.id}`}
                                        d={waveformSvg.fadeInCurvePath}
                                        fill="none"
                                        stroke="#e0f2fe"
                                        strokeWidth="1.2"
                                      />
                                    </>
                                  )}
                                  {waveformSvg.fadeOutWidthPx > 0 && (
                                    <>
                                      <polygon
                                        points={`${256 - waveformSvg.fadeOutWidthPx},0 256,0 256,32`}
                                        fill="rgba(14, 16, 19, 0.45)"
                                      />
                                      <path
                                        data-testid={`audio-fade-out-curve-${clip.id}`}
                                        d={waveformSvg.fadeOutCurvePath}
                                        fill="none"
                                        stroke="#e0f2fe"
                                        strokeWidth="1.2"
                                      />
                                    </>
                                  )}
                                </svg>

                                {/* Top-Left Fade IN Drag Handle */}
                                <button
                                  type="button"
                                  data-testid={`clip-fade-in-handle-${clip.id}`}
                                  aria-label={`${clip.name} フェードイン調整 (${liveFadeInMs}ms)`}
                                  title={`フェードイン ${liveFadeInMs}ms · ドラッグで調整 / ダブルクリックで 0ms`}
                                  onPointerDown={(e) =>
                                    handleFadeInPointerDown(
                                      e,
                                      track,
                                      clip,
                                      liveFadeInMs,
                                      liveFadeOutMs,
                                    )
                                  }
                                  onPointerMove={handleClipPointerMove}
                                  onPointerUp={handleClipPointerUp}
                                  onPointerCancel={handleClipPointerCancel}
                                  onLostPointerCapture={handleClipPointerCancel}
                                  onDoubleClick={(e) => {
                                    e.stopPropagation();
                                    setClipAudioFade(clip.id, { fadeInMs: 0 }, clip.durationMs);
                                    void persistClipAudioMix(
                                      studio,
                                      clip.id,
                                      clip.audioGainDb ?? clip.volumeDb ?? 0,
                                      0,
                                      liveFadeOutMs,
                                    );
                                  }}
                                  style={{ left: `${Math.max(1, fadeInHandleOffsetPx)}px` }}
                                  className="absolute top-[2px] z-30 flex h-[10px] w-[10px] cursor-ew-resize items-center justify-center rounded-br-[3px] border border-white/75 bg-[#38bdf8]/85 p-0 shadow-sm hover:scale-110 hover:bg-[#7dd3fc]"
                                >
                                  <span className="h-[3px] w-[3px] rounded-full bg-[#0f172a]" />
                                </button>

                                {/* Top-Right Fade OUT Drag Handle */}
                                <button
                                  type="button"
                                  data-testid={`clip-fade-out-handle-${clip.id}`}
                                  aria-label={`${clip.name} フェードアウト調整 (${liveFadeOutMs}ms)`}
                                  title={`フェードアウト ${liveFadeOutMs}ms · ドラッグで調整 / ダブルクリックで 0ms`}
                                  onPointerDown={(e) =>
                                    handleFadeOutPointerDown(
                                      e,
                                      track,
                                      clip,
                                      liveFadeInMs,
                                      liveFadeOutMs,
                                    )
                                  }
                                  onPointerMove={handleClipPointerMove}
                                  onPointerUp={handleClipPointerUp}
                                  onPointerCancel={handleClipPointerCancel}
                                  onLostPointerCapture={handleClipPointerCancel}
                                  onDoubleClick={(e) => {
                                    e.stopPropagation();
                                    setClipAudioFade(clip.id, { fadeOutMs: 0 }, clip.durationMs);
                                    void persistClipAudioMix(
                                      studio,
                                      clip.id,
                                      clip.audioGainDb ?? clip.volumeDb ?? 0,
                                      liveFadeInMs,
                                      0,
                                    );
                                  }}
                                  style={{ right: `${Math.max(1, fadeOutHandleOffsetPx)}px` }}
                                  className="absolute top-[2px] z-30 flex h-[10px] w-[10px] cursor-ew-resize items-center justify-center rounded-bl-[3px] border border-white/75 bg-[#38bdf8]/85 p-0 shadow-sm hover:scale-110 hover:bg-[#7dd3fc]"
                                >
                                  <span className="h-[3px] w-[3px] rounded-full bg-[#0f172a]" />
                                </button>
                              </>
                            )}
                          </article>
                        );
                      })}

                      {/* Subtitle Track Cues (Direct Drag Move, Edge Trim & Blade Split) */}
                      {track.kind === "subtitle" &&
                        track.subtitleCues.map((cue) => {
                          const palette = getTrackPalette(track);
                          const isSelectedCue = studio.selectedSubtitleCueId === cue.id;
                          const isDraggingCue =
                            dragState !== null &&
                            (dragState.kind === "subtitle-move" ||
                              dragState.kind === "subtitle-trim-left" ||
                              dragState.kind === "subtitle-trim-right") &&
                            dragState.cue.id === cue.id;
                          const displayStartMs = isDraggingCue
                            ? dragState.currentStartMs
                            : cue.startMs;
                          const displayEndMs = isDraggingCue ? dragState.currentEndMs : cue.endMs;
                          const displayDurationMs = Math.max(
                            MIN_SUBTITLE_CUE_DURATION_MS,
                            displayEndMs - displayStartMs,
                          );
                          const leftPx = msToPx(displayStartMs);
                          const widthPx = Math.max(24, msToPx(displayDurationMs));
                          const durationSecLabel = `${(
                            Math.max(0, displayEndMs - displayStartMs) / 1000
                          ).toFixed(1)}s`;

                          return (
                            <div
                              key={cue.id}
                              data-testid={`subtitle-cue-${cue.id}`}
                              data-subtitle-cue-id={cue.id}
                              data-subtitle-start-ms={displayStartMs}
                              data-subtitle-end-ms={displayEndMs}
                              style={{
                                left: `${leftPx}px`,
                                width: `${widthPx}px`,
                                backgroundColor: palette.bg,
                                borderColor: isSelectedCue ? palette.selected : palette.bar,
                              }}
                              className={`group absolute bottom-[3px] top-[3px] overflow-hidden rounded-[2px] border text-left select-none ${
                                isDraggingCue
                                  ? "z-30 shadow-lg ring-1 ring-[var(--accent-focus)]"
                                  : isSelectedCue
                                    ? "z-20"
                                    : "z-10"
                              }`}
                            >
                              {/* Main Subtitle Body Interactive Button (Drag Move / Blade Split / Click Select) */}
                              <button
                                type="button"
                                data-testid={`subtitle-cue-body-${cue.id}`}
                                aria-label={`字幕「${cue.text}」 (${formatRulerLabel(displayStartMs)}–${formatRulerLabel(displayEndMs)})`}
                                title={
                                  studio.timelineTool === "blade"
                                    ? `クリック位置で字幕を分割 · ${cue.text}`
                                    : `ドラッグで字幕タイミングを移動 / クリックで選択 · ${formatRulerLabel(displayStartMs)}–${formatRulerLabel(displayEndMs)} (${durationSecLabel})`
                                }
                                onPointerDown={(e) => handleSubtitleBodyPointerDown(e, track, cue)}
                                onPointerMove={handleClipPointerMove}
                                onPointerUp={handleClipPointerUp}
                                onPointerCancel={handleClipPointerCancel}
                                onLostPointerCapture={handleClipPointerCancel}
                                onClick={(e) => {
                                  if (e.detail === 0) {
                                    studio.setSelectedSubtitleCueId(cue.id);
                                    studio.setPlayheadMs(cue.startMs);
                                  }
                                }}
                                className={`absolute inset-0 block h-full w-full border-0 bg-transparent p-0 text-left ${
                                  studio.timelineTool === "blade"
                                    ? "cursor-crosshair"
                                    : "cursor-grab active:cursor-grabbing"
                                }`}
                              />

                              {/* Top 2px Subtitle Family Accent Bar */}
                              <span
                                className="pointer-events-none absolute inset-x-0 top-0 h-[2px]"
                                style={{ backgroundColor: palette.bar }}
                              />

                              {/* Left Edge Trim Handle */}
                              <button
                                type="button"
                                data-testid={`subtitle-trim-left-${cue.id}`}
                                aria-label={`字幕「${cue.text}」の左端をトリム`}
                                onPointerDown={(e) =>
                                  handleSubtitleTrimLeftPointerDown(e, track, cue)
                                }
                                onPointerMove={handleClipPointerMove}
                                onPointerUp={handleClipPointerUp}
                                onPointerCancel={handleClipPointerCancel}
                                onLostPointerCapture={handleClipPointerCancel}
                                title="左端ドラッグで字幕の開始時刻をトリム"
                                className="absolute bottom-0 left-0 top-0 z-20 w-[7px] cursor-ew-resize border-0 bg-transparent p-0 hover:bg-white/25"
                              />

                              {/* Right Edge Trim Handle */}
                              <button
                                type="button"
                                data-testid={`subtitle-trim-right-${cue.id}`}
                                aria-label={`字幕「${cue.text}」の右端をトリム`}
                                onPointerDown={(e) =>
                                  handleSubtitleTrimRightPointerDown(e, track, cue)
                                }
                                onPointerMove={handleClipPointerMove}
                                onPointerUp={handleClipPointerUp}
                                onPointerCancel={handleClipPointerCancel}
                                onLostPointerCapture={handleClipPointerCancel}
                                title="右端ドラッグで字幕の終了時刻をトリム"
                                className="absolute bottom-0 right-0 top-0 z-20 w-[7px] cursor-ew-resize border-0 bg-transparent p-0 hover:bg-white/25"
                              />

                              {/* Subtitle Text & Live Duration Label */}
                              <div className="pointer-events-none relative z-10 flex h-full items-center justify-between gap-1 px-2 pt-[2px]">
                                <span className="truncate text-[10px] font-medium text-[#f2e2c4]">
                                  {cue.text}
                                </span>
                                {widthPx >= 72 && (
                                  <span className="shrink-0 text-[10px] text-[#f2e2c4]/70 tabular-nums">
                                    {durationSecLabel}
                                  </span>
                                )}
                              </div>
                            </div>
                          );
                        })}
                    </section>
                  );
                })}

                {/* Clean Empty Timeline Guidance */}
                {!hasAnyContent && (
                  <div className="pointer-events-none absolute inset-x-0 bottom-0 top-[22px] flex items-center justify-center">
                    <span className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)]/90 px-3 py-1.5 text-[11px] text-[var(--text-muted)]">
                      メディアプールから写真・動画・音声を追加するとここへ順番に並びます
                    </span>
                  </div>
                )}

                {/* Magnetic Snap Guide Line */}
                {activeDragSnapGuideMs !== null || rulerSnapGuideMs !== null ? (
                  <div
                    style={{
                      left: `${msToPx(activeDragSnapGuideMs ?? rulerSnapGuideMs ?? 0)}px`,
                    }}
                    className="pointer-events-none absolute bottom-0 top-0 z-20 w-[1px] bg-[var(--accent-focus)]"
                  />
                ) : null}

                {/* Live Floating Pro Trim Delta HUD */}
                {floatingProTrimHud && (
                  <div
                    data-testid="trim-delta-floating-hud"
                    role="status"
                    aria-live="polite"
                    style={{
                      left: `${Math.max(56, msToPx(floatingProTrimHud.anchorTimeMs))}px`,
                    }}
                    className="pointer-events-none absolute top-[26px] z-40 -translate-x-1/2 whitespace-nowrap rounded-[3px] border border-[#f59e0b]/85 bg-[#11151d]/95 px-2 py-0.5 font-mono text-[10px] font-semibold text-[#fef3c7] shadow-lg tabular-nums"
                  >
                    <span>{floatingProTrimHud.hudLabel}</span>
                    {floatingProTrimHud.clamped && (
                      <span className="ml-1.5 rounded-[2px] bg-[#f59e0b]/25 px-1 text-[10px] text-[#fcd34d]">
                        上限
                      </span>
                    )}
                  </div>
                )}

                {/* Playhead Line (#e05a5a) penetrating ruler and all tracks */}
                <div
                  style={{ left: `${msToPx(studio.playheadMs)}px` }}
                  className="pointer-events-none absolute bottom-0 top-0 z-20 w-[1px] bg-[var(--status-danger)]"
                >
                  <div className="absolute -left-[5px] top-0 h-[10px] w-[11px] bg-[var(--status-danger)] [clip-path:polygon(0_0,100%_0,100%_55%,50%_100%,0_55%)]" />
                </div>
              </div>
            </div>
          </div>
        )}

        {markersPanelOpen && (
          <aside
            aria-label="マーカー・拍パネルドロワー"
            data-testid="markers-beat-drawer"
            className={`flex min-h-0 flex-col overflow-y-auto bg-[var(--bg-panel)] ${
              studio.density === "compact"
                ? "flex-1 p-1.5"
                : "w-[336px] shrink-0 border-l border-[var(--border-default)] p-1.5 xl:w-[364px]"
            }`}
          >
            <MarkersBeatPanel
              markers={activeMarkers}
              beatConfig={activeBeatConfig}
              playheadMs={studio.playheadMs}
              totalDurationMs={totalMs}
              onChangeMarkers={handleChangeMarkers}
              onChangeBeatConfig={handleChangeBeatConfig}
              onSeekMs={seekPlayheadClamped}
            />
          </aside>
        )}

        {mixerOpen && <AudioMixerPanel studio={studio} compact={studio.density === "compact"} />}
      </div>

      {/* Clip Context Menu (Rough-Cut Q/W / Compound / Audio Mute / Delete) */}
      {clipContextMenu &&
        (() => {
          const menuTrackLocked = isTrackProtected(clipContextMenu.trackId);
          const menuTrack = timeline.tracks.find((t) => t.id === clipContextMenu.trackId);
          const menuClip = menuTrack?.clips.find((c) => c.id === clipContextMenu.clipId);
          const playheadInsideClip = Boolean(
            menuClip &&
              studio.playheadMs > menuClip.startMs + 100 &&
              studio.playheadMs < menuClip.startMs + menuClip.durationMs - 100,
          );
          return (
            <div
              role="menu"
              data-testid="timeline-clip-context-menu"
              aria-label={`${clipContextMenu.clipName} のクリップ操作`}
              onPointerDown={(e) => e.stopPropagation()}
              style={{ left: `${clipContextMenu.x}px`, top: `${clipContextMenu.y}px` }}
              className="fixed z-50 min-w-[236px] rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] py-1 text-[11px] shadow-xl"
            >
              <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-2.5 py-1 text-[10px] font-medium text-[var(--text-muted)]">
                <span className="truncate">{clipContextMenu.clipName}</span>
                {menuTrackLocked && (
                  <span className="shrink-0 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1 text-[10px] font-semibold text-[var(--tone-amber-fg)]">
                    保護ロック中
                  </span>
                )}
              </div>
              {playheadInsideClip && (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="clip-context-ripple-trim-head"
                    disabled={menuTrackLocked}
                    onClick={() => {
                      if (!menuTrackLocked) {
                        void executeRippleTrimToPlayhead("head");
                      }
                      setClipContextMenu(null);
                    }}
                    className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <ArrowLeftToLine className="h-3.5 w-3.5 text-[var(--tone-amber-fg)]" />
                    <span>前半を現在位置へ詰めてカット (Q)</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="clip-context-ripple-trim-tail"
                    disabled={menuTrackLocked}
                    onClick={() => {
                      if (!menuTrackLocked) {
                        void executeRippleTrimToPlayhead("tail");
                      }
                      setClipContextMenu(null);
                    }}
                    className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <ArrowRightToLine className="h-3.5 w-3.5 text-[var(--tone-amber-fg)]" />
                    <span>後半を現在位置へ詰めてカット (W)</span>
                  </button>
                </>
              )}
              {clipContextMenu.compoundId && (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="clip-context-open-compound"
                    onClick={() => {
                      if (clipContextMenu.compoundId) {
                        handleOpenCompoundClip(clipContextMenu.compoundId);
                      }
                      setClipContextMenu(null);
                    }}
                    className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[var(--tone-purple-fg)] hover:bg-[var(--bg-hover)]"
                  >
                    <FolderOpen className="h-3.5 w-3.5 text-[var(--tone-purple-icon)]" />
                    <span>複合クリップの中身を開く</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="clip-context-decompose-compound"
                    disabled={menuTrackLocked}
                    onClick={() => {
                      if (!menuTrackLocked && clipContextMenu.compoundId) {
                        handleDecomposeCompoundClip(clipContextMenu.compoundId);
                      }
                      setClipContextMenu(null);
                    }}
                    className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[var(--tone-amber-fg)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <Ungroup className="h-3.5 w-3.5 text-[var(--tone-amber-fg)]" />
                    <span>複合クリップを展開（分解）</span>
                  </button>
                </>
              )}
              {!clipContextMenu.compoundId && effectiveSelectedClips.length >= 2 && (
                <button
                  type="button"
                  role="menuitem"
                  data-testid="clip-context-nest-compound"
                  disabled={menuTrackLocked}
                  onClick={() => {
                    if (!menuTrackLocked) {
                      handleCreateCompoundClip(effectiveSelectedClips);
                    }
                    setClipContextMenu(null);
                  }}
                  className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[var(--tone-purple-fg)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <Layers className="h-3.5 w-3.5 text-[var(--tone-purple-icon)]" />
                  <span>選択クリップを複合クリップ化 ({effectiveSelectedClips.length})</span>
                </button>
              )}
              <button
                type="button"
                role="menuitem"
                data-testid="clip-context-mute-toggle"
                disabled={menuTrackLocked}
                onClick={() => {
                  if (menuTrackLocked) {
                    setClipContextMenu(null);
                    return;
                  }
                  if (menuTrack && menuClip) {
                    handleToggleClipMute(menuTrack, menuClip);
                  } else {
                    void studio.setClipMuted?.(
                      clipContextMenu.trackId,
                      clipContextMenu.clipId,
                      !clipContextMenu.muted,
                    );
                  }
                  setClipContextMenu(null);
                }}
                className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                {clipContextMenu.muted ? (
                  <>
                    <Volume2 className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                    <span>クリップの消音を解除</span>
                  </>
                ) : (
                  <>
                    <VolumeX className="h-3.5 w-3.5 text-[var(--btn-danger-fg)]" />
                    <span>クリップの音を消す（映像は維持）</span>
                  </>
                )}
              </button>
              <button
                type="button"
                role="menuitem"
                data-testid="clip-context-delete"
                disabled={menuTrackLocked}
                onClick={() => {
                  if (!menuTrackLocked) {
                    void dispatchRemoveClip(clipContextMenu.trackId, clipContextMenu.clipId);
                  }
                  setClipContextMenu(null);
                }}
                className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[var(--btn-danger-fg)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>クリップを削除</span>
              </button>
            </div>
          );
        })()}
      {interchangeModalOpen && interchangeTimelineProp && (
        <TimelineInterchangeModal
          open={interchangeModalOpen}
          onClose={handleCloseInterchangeModal}
          timeline={interchangeTimelineProp}
          projectTitle={studio.project?.name}
          mediaSourcePaths={interchangeMediaPaths}
          returnFocusRef={interchangeTriggerRef}
        />
      )}
    </section>
  );
}
