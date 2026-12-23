import {
  AlertTriangle,
  ArrowLeftToLine,
  ChevronDown,
  ChevronRight,
  ClipboardPaste,
  CopyPlus,
  Diamond,
  Disc,
  Download,
  FolderOpen,
  Gauge,
  Layers,
  Link2,
  MessageSquareText,
  RefreshCw,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Unlink,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { PrecisionSlider } from "../../app/PrecisionSlider";
import { isImeComposingStudioKey } from "../../app/studioCanvasPointerGuards";
import {
  DEFAULT_CLIP_TRANSFORM,
  TIMELINE_BLEND_MODE_OPTIONS,
  ZERO_CLIP_ADJUSTMENT,
} from "../../app/studioTypes";
import {
  audioMixPresetLabel,
  formatRulerLabel,
  frameCountForDurationMs,
  frameIndexForTimeMs,
  timeMsForFrameIndex,
} from "../../app/timecode";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import type { StudioStateController } from "../../app/useStudioState";
import type {
  AudioMixPresetDto,
  ClipColorAdjustmentDto,
  ClipTransformDto,
  KeyframePropertyDto,
  TimelineBlendModeDto,
} from "../../generated/bindings";
import { CelTimesheetStudioModal } from "../cel_timesheet/CelTimesheetStudioModal";
import { ClipAttributesTagsPanel } from "./ClipAttributesTagsPanel";
import { ColorWheelsPanel } from "./ColorWheelsPanel";
import { getClipColorTagMeta } from "./clipAttributesTagsEngine";
import {
  resolveProjectClipAttributesTags,
  useClipAttributesTagsStore,
} from "./clipAttributesTagsStore";
import {
  applyClipSpeedRampToTimeline,
  clipSpeedRampActions,
  computeClipPlayheadOffsetMs,
  computeTimelinePlayheadForSourceOffset,
  isSpeedRampConfigActive,
  useClipSpeedRampHistoryStatus,
  useClipSpeedRampState,
  useSpeedRampClipboard,
} from "./clipSpeedRampStore";
import { applyColorGradeClipboard, type ColorGradeClipboard } from "./colorWheelsModel";
import {
  compoundSequenceStoreActions,
  detectCompoundCycleError,
  extractCompoundIdFromClip,
  findNextNonOverlappingStartMs,
  getActiveEditableContext,
  getCompoundUsageSummary,
  isCompoundProxyClip,
  useCompoundSequenceState,
} from "./compoundSequenceStore";
import { EffectsInspectorTab } from "./EffectsInspectorTab";
import { ImageSequencePanel } from "./ImageSequencePanel";
import { KeyframeInspectorTab } from "./KeyframeInspectorTab";
import { ParentAnchorSection } from "./ParentAnchorSection";
import { ProEditsInspectorTab } from "./ProEditsInspectorTab";
import {
  findTransitionStyleMeta,
  mapLegacyKindToTransitionStyle,
  mapTransitionStyleToLegacyKind,
  proEditsStoreActions,
  TRANSITION_STYLE_CATALOG,
  type TransitionStyleId,
  useProEditsState,
} from "./proEditsStore";
import { SpeedRampPanel } from "./SpeedRampPanel";
import { SubtitleInspectorTab, type SubtitleInspectorView } from "./SubtitleInspectorTab";
import {
  computeRetimedDurationMs,
  formatDurationSeconds,
  formatSpeedMultiplier,
  type SpeedRampConfig,
} from "./speedRampCurve";
import {
  computeInOutRangeMetrics,
  computeRippleDeletePlan,
  pruneClipSelection,
  timelineEditingStoreActions,
  useTimelineEditingSession,
} from "./timelineEditingMath";

export interface TimelineInspectorProps {
  studio: StudioStateController;
  initialTab?: InspectorTabId;
  initialSubtitleView?: SubtitleInspectorView;
  initialSpeedRampOpen?: boolean;
  initialAudioMixOpen?: boolean;
  initialAttrsTagsOpen?: boolean;
  onSpeedRampApply?: (clipId: string, config: SpeedRampConfig, retimedDurationMs: number) => void;
}

export type InspectorTabId = "clip" | "pro" | "color" | "subtitle" | "keyframe" | "effects";

const MIX_PRESETS: AudioMixPresetDto[] = ["full_mix", "music_only", "voice_only"];
const STRICT_INTEGER_RE = /^[+-]?\d+$/;

function normalizeIntegerInputText(raw: string): string {
  return raw
    .trim()
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/．/g, ".")
    .replace(/＋/g, "+")
    .replace(/[－ー]/g, "-");
}

function parseStrictMinInteger(raw: string, min: number): number | null {
  const normalized = normalizeIntegerInputText(raw);
  if (!STRICT_INTEGER_RE.test(normalized)) return null;
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || !Number.isSafeInteger(parsed)) return null;
  return Math.max(min, parsed);
}

export function TimelineInspector({
  studio,
  initialTab = "clip",
  initialSubtitleView = "editor",
  initialSpeedRampOpen = false,
  initialAudioMixOpen = false,
  initialAttrsTagsOpen = false,
  onSpeedRampApply,
}: TimelineInspectorProps) {
  const [activeTab, setActiveTab] = useState<InspectorTabId>(initialTab);
  const [requestedKeyframeProperty, setRequestedKeyframeProperty] =
    useState<KeyframePropertyDto | null>(null);
  const [audioMixOpen, setAudioMixOpen] = useState(initialAudioMixOpen);
  const [attrsTagsOpen, setAttrsTagsOpen] = useState(initialAttrsTagsOpen);
  const [colorClipboard, setColorClipboard] = useState<ColorGradeClipboard | null>(null);
  const [transformOpen, setTransformOpen] = useState(true);
  const [speedRampOpen, setSpeedRampOpen] = useState(initialSpeedRampOpen);
  const [gradeOpen, setGradeOpen] = useState(true);
  const [duckingOpen, setDuckingOpen] = useState(false);
  const proEdits = useProEditsState();
  const editingSession = useTimelineEditingSession();
  const clipAttrsTagsSnapshot = useClipAttributesTagsStore();
  const projectClipAttrsTags = resolveProjectClipAttributesTags(
    clipAttrsTagsSnapshot,
    studio.project?.id ?? studio.timeline?.projectId,
  );

  const timeline = studio.timeline;
  const compoundState = useCompoundSequenceState();
  const activeCompoundContext = useMemo(() => {
    if (!timeline || compoundState.projectId !== timeline.projectId) return null;
    return getActiveEditableContext(compoundState);
  }, [compoundState, timeline]);
  const currentCompound = activeCompoundContext?.currentCompound ?? null;
  const effectiveTracks = currentCompound
    ? (activeCompoundContext?.tracks ?? [])
    : (timeline?.tracks ?? []);
  const timelineFps = Math.max(1, timeline?.fps ?? 30);
  const playheadFrame = frameIndexForTimeMs(studio.playheadMs, timelineFps);
  const selectedTrack = effectiveTracks.find((t) => t.id === studio.selectedTrackId) ?? null;
  const selectedClip = selectedTrack?.clips.find((c) => c.id === studio.selectedClipId) ?? null;
  const selectedCompoundId = useMemo(() => {
    if (!selectedClip || currentCompound || !activeCompoundContext) return null;
    if (!isCompoundProxyClip(selectedClip) && !selectedClip.compoundClipId) return null;
    const cid = selectedClip.compoundClipId ?? extractCompoundIdFromClip(selectedClip);
    return cid && activeCompoundContext.sequence.compoundClips[cid] ? cid : null;
  }, [activeCompoundContext, currentCompound, selectedClip]);
  const selectedCompoundSpec = selectedCompoundId
    ? (activeCompoundContext?.sequence.compoundClips[selectedCompoundId] ?? null)
    : null;
  const fallbackEpisodeLabel = useMemo(() => {
    const prod = studio.project?.productionContext;
    if (!prod?.seriesId) return studio.project?.name || undefined;
    const epNum = prod.episodeNumber != null ? `第${prod.episodeNumber}話` : "";
    const role =
      prod.deliverableKind === "trailer" || prod.deliverableKind === "teaser" ? "予告" : "本編";
    return [epNum, role].filter(Boolean).join(" ") || prod.episodeTitle || studio.project?.name;
  }, [studio.project?.name, studio.project?.productionContext]);
  const activeCompoundUsageSummary = useMemo(() => {
    if (!activeCompoundContext) return null;
    const targetId = currentCompound?.id ?? selectedCompoundId;
    if (!targetId) return null;
    return getCompoundUsageSummary(activeCompoundContext.sequence, targetId, fallbackEpisodeLabel);
  }, [activeCompoundContext, currentCompound?.id, fallbackEpisodeLabel, selectedCompoundId]);
  const [nestedSourceDraft, setNestedSourceDraft] = useState(() => selectedClip?.sourcePath ?? "");
  const [celSheetOpen, setCelSheetOpen] = useState(false);
  const [nestedNameDraft, setNestedNameDraft] = useState(() => selectedClip?.name ?? "");
  const [compoundCycleError, setCompoundCycleError] = useState<string | null>(null);
  const [frameEditError, setFrameEditError] = useState<string | null>(null);
  const [batchError, setBatchError] = useState<string | null>(null);
  const [compoundActionError, setCompoundActionError] = useState<string | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);
  const [compoundBusy, setCompoundBusy] = useState(false);
  const batchBusyRef = useRef(false);
  const compoundBusyRef = useRef(false);
  const isMountedRef = useRef(true);
  const latestStudioErrorRef = useRef<string | null>(studio.lastError ?? null);
  latestStudioErrorRef.current = studio.lastError ?? null;
  const nestedEscapeUnregRef = useRef<(() => void) | null>(null);
  const selectionKey = `${currentCompound?.id ?? "root"}:${selectedTrack?.id ?? ""}:${selectedClip?.id ?? ""}`;
  const activeSelectionKeyRef = useRef(selectionKey);
  activeSelectionKeyRef.current = selectionKey;

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      nestedEscapeUnregRef.current?.();
      nestedEscapeUnregRef.current = null;
    };
  }, []);

  const prevNestedSyncRef = useRef({
    selectionKey,
    sourcePath: selectedClip?.sourcePath ?? "",
    name: selectedClip?.name ?? "",
  });
  useEffect(() => {
    const nextSourcePath = selectedClip?.sourcePath ?? "";
    const nextName = selectedClip?.name ?? "";
    const prev = prevNestedSyncRef.current;
    if (
      prev.selectionKey !== selectionKey ||
      prev.sourcePath !== nextSourcePath ||
      prev.name !== nextName
    ) {
      prevNestedSyncRef.current = { selectionKey, sourcePath: nextSourcePath, name: nextName };
      setNestedSourceDraft(nextSourcePath);
      setNestedNameDraft(nextName);
      setCompoundCycleError(null);
      setFrameEditError(null);
      setBatchError(null);
      setCompoundActionError(null);
    }
  }, [selectionKey, selectedClip?.sourcePath, selectedClip?.name]);
  const isSelectedVideoClip = Boolean(selectedClip && selectedTrack?.kind === "video");
  const isSelectedFrameBased = Boolean(
    selectedClip && (selectedClip.startFrame != null || selectedClip.durationFrames != null),
  );
  const selectedClipStartFrame = selectedClip
    ? (selectedClip.startFrame ?? frameIndexForTimeMs(selectedClip.startMs, timelineFps))
    : 0;
  const selectedClipDurationFrames = selectedClip
    ? Math.max(
        1,
        selectedClip.durationFrames ??
          frameCountForDurationMs(selectedClip.durationMs, timelineFps),
      )
    : 1;

  const [startFrameDraft, setStartFrameDraft] = useState(() => String(selectedClipStartFrame));
  const [durationFramesDraft, setDurationFramesDraft] = useState(() =>
    String(selectedClipDurationFrames),
  );
  const startFrameFocusedRef = useRef(false);
  const durationFramesFocusedRef = useRef(false);
  const startFrameEscUnregRef = useRef<(() => void) | null>(null);
  const durationFramesEscUnregRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      startFrameEscUnregRef.current?.();
      startFrameEscUnregRef.current = null;
      durationFramesEscUnregRef.current?.();
      durationFramesEscUnregRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!startFrameFocusedRef.current) {
      setStartFrameDraft(String(selectedClipStartFrame));
    }
  }, [selectedClipStartFrame]);

  useEffect(() => {
    if (!durationFramesFocusedRef.current) {
      setDurationFramesDraft(String(selectedClipDurationFrames));
    }
  }, [selectedClipDurationFrames]);

  const latestFrameValuesRef = useRef({
    start: selectedClipStartFrame,
    duration: selectedClipDurationFrames,
  });
  latestFrameValuesRef.current = {
    start: selectedClipStartFrame,
    duration: selectedClipDurationFrames,
  };
  const prevFrameSelectionKeyRef = useRef(selectionKey);
  useEffect(() => {
    if (prevFrameSelectionKeyRef.current !== selectionKey) {
      prevFrameSelectionKeyRef.current = selectionKey;
      setStartFrameDraft(String(latestFrameValuesRef.current.start));
      setDurationFramesDraft(String(latestFrameValuesRef.current.duration));
      startFrameFocusedRef.current = false;
      durationFramesFocusedRef.current = false;
      startFrameEscUnregRef.current?.();
      startFrameEscUnregRef.current = null;
      durationFramesEscUnregRef.current?.();
      durationFramesEscUnregRef.current = null;
    }
  }, [selectionKey]);

  const handleSetVideoClipStartFrame = async (nextStartFrame: number) => {
    if (!selectedClip || !selectedTrack || selectedTrack.kind !== "video") return;
    const reqKey = activeSelectionKeyRef.current;
    const prevValue = selectedClipStartFrame;
    const clampedStart = Math.max(0, Math.floor(nextStartFrame));
    const targetStartMs = timeMsForFrameIndex(clampedStart, timelineFps);
    setFrameEditError(null);
    setStartFrameDraft(String(clampedStart));
    try {
      await studio.moveTimelineClip(
        selectedTrack.id,
        selectedClip.id,
        selectedTrack.id,
        targetStartMs,
        clampedStart,
      );
    } catch {
      if (!isMountedRef.current || activeSelectionKeyRef.current !== reqKey) return;
      setStartFrameDraft(String(prevValue));
      setFrameEditError("開始コマの更新に失敗しました。元の値へ戻しました。");
    }
  };

  const handleSetVideoClipDurationFrames = async (nextDurationFrames: number) => {
    if (!selectedClip || !selectedTrack || selectedTrack.kind !== "video") return;
    const reqKey = activeSelectionKeyRef.current;
    const prevValue = selectedClipDurationFrames;
    const clampedDuration = Math.max(1, Math.floor(nextDurationFrames));
    setFrameEditError(null);
    setDurationFramesDraft(String(clampedDuration));
    try {
      await studio.trimTimelineClip(selectedTrack.id, selectedClip.id, {
        startFrame: selectedClipStartFrame,
        durationFrames: clampedDuration,
      });
    } catch {
      if (!isMountedRef.current || activeSelectionKeyRef.current !== reqKey) return;
      setDurationFramesDraft(String(prevValue));
      setFrameEditError("表示コマ数の更新に失敗しました。元の値へ戻しました。");
    }
  };

  const commitStartFrameDraft = (raw: string) => {
    const parsed = parseStrictMinInteger(raw, 0);
    if (parsed === null) {
      setStartFrameDraft(String(selectedClipStartFrame));
      return;
    }
    setStartFrameDraft(String(parsed));
    if (parsed !== selectedClipStartFrame) {
      void handleSetVideoClipStartFrame(parsed);
    }
  };

  const cancelStartFrameDraft = () => {
    startFrameFocusedRef.current = false;
    setStartFrameDraft(String(latestFrameValuesRef.current.start));
  };

  const commitDurationFramesDraft = (raw: string) => {
    const parsed = parseStrictMinInteger(raw, 1);
    if (parsed === null) {
      setDurationFramesDraft(String(latestFrameValuesRef.current.duration));
      return;
    }
    setDurationFramesDraft(String(parsed));
    if (parsed !== latestFrameValuesRef.current.duration) {
      void handleSetVideoClipDurationFrames(parsed);
    }
  };

  const cancelDurationFramesDraft = () => {
    durationFramesFocusedRef.current = false;
    setDurationFramesDraft(String(latestFrameValuesRef.current.duration));
  };
  const activeSpeedRamp = useClipSpeedRampState(selectedClip);
  const speedRampHistory = useClipSpeedRampHistoryStatus(selectedClip?.id ?? null);
  const speedRampClipboard = useSpeedRampClipboard();
  const [speedRampOpsStatus, setSpeedRampOpsStatus] = useState<string | null>(null);
  const clipPlayheadOffsetMs = useMemo(() => {
    if (!selectedClip || !activeSpeedRamp) return 0;
    return computeClipPlayheadOffsetMs(selectedClip, studio.playheadMs, activeSpeedRamp);
  }, [selectedClip, studio.playheadMs, activeSpeedRamp]);
  const liveSpeedRampRetimedMs = useMemo(() => {
    if (!activeSpeedRamp) return 0;
    return computeRetimedDurationMs(activeSpeedRamp.config, activeSpeedRamp.baseSourceDurationMs);
  }, [activeSpeedRamp]);
  const hasActiveSpeedRamp = Boolean(
    activeSpeedRamp && (activeSpeedRamp.applied || isSpeedRampConfigActive(activeSpeedRamp.config)),
  );
  const speedRampStatusBadge =
    !selectedClip || !activeSpeedRamp
      ? "未選択"
      : activeSpeedRamp.applied
        ? `${activeSpeedRamp.config.reverse ? "逆 " : ""}${formatSpeedMultiplier(activeSpeedRamp.lastEffectiveSpeed)}`
        : isSpeedRampConfigActive(activeSpeedRamp.config)
          ? `${activeSpeedRamp.config.reverse ? "逆 · " : ""}${formatDurationSeconds(liveSpeedRampRetimedMs)}`
          : "1.00x";
  const multiSelectedEntries = useMemo(() => {
    if (!timeline) return [];
    const pruned = pruneClipSelection(editingSession.selectedClips, timeline);
    return pruned
      .map((ref) => {
        const track = timeline.tracks.find((item) => item.id === ref.trackId);
        const clip = track?.clips.find((item) => item.id === ref.clipId);
        return track && clip ? { ref, track, clip } : null;
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  }, [editingSession.selectedClips, timeline]);
  const inOutMetrics = useMemo(
    () => computeInOutRangeMetrics(editingSession.inOutRange),
    [editingSession.inOutRange],
  );

  const handleBatchDeleteSelected = async () => {
    if (batchBusyRef.current || multiSelectedEntries.length === 0) return;
    batchBusyRef.current = true;
    setBatchBusy(true);
    setBatchError(null);
    try {
      for (const entry of multiSelectedEntries) {
        await studio.removeTimelineClip(entry.ref.trackId, entry.ref.clipId);
      }
      if (!isMountedRef.current) return;
      timelineEditingStoreActions.clearClipSelection();
      studio.clearClipSelection();
    } catch {
      if (!isMountedRef.current) return;
      setBatchError("一括削除の途中で失敗したため、選択状態を保持しました。再度ご確認ください。");
    } finally {
      batchBusyRef.current = false;
      if (isMountedRef.current) setBatchBusy(false);
    }
  };

  const handleBatchRippleDeleteSelected = async () => {
    if (batchBusyRef.current || !timeline || multiSelectedEntries.length === 0) return;
    batchBusyRef.current = true;
    setBatchBusy(true);
    setBatchError(null);
    try {
      const plan = computeRippleDeletePlan(
        timeline,
        multiSelectedEntries.map((entry) => entry.ref),
      );
      for (const rem of plan.removals) {
        await studio.removeTimelineClip(rem.trackId, rem.clipId);
      }
      for (const step of plan.shifts) {
        await studio.moveTimelineClip(
          step.fromTrackId,
          step.clipId,
          step.toTrackId,
          step.targetStartMs,
        );
      }
      if (!isMountedRef.current) return;
      timelineEditingStoreActions.clearClipSelection();
      studio.clearClipSelection();
    } catch {
      if (!isMountedRef.current) return;
      setBatchError(
        "一括リップル削除の途中で失敗したため、選択状態を保持しました。再度ご確認ください。",
      );
    } finally {
      batchBusyRef.current = false;
      if (isMountedRef.current) setBatchBusy(false);
    }
  };
  const selectedStyledTransition = selectedClip
    ? (proEdits.styledTransitions[selectedClip.id] ?? null)
    : null;
  const effectiveTransitionStyleValue: "" | TransitionStyleId = selectedStyledTransition
    ? selectedStyledTransition.style
    : selectedClip?.transitionIn
      ? mapLegacyKindToTransitionStyle(selectedClip.transitionIn.kind)
      : "";

  const transform: ClipTransformDto = selectedClip?.transform ?? DEFAULT_CLIP_TRANSFORM;
  const clipAdj: ClipColorAdjustmentDto = selectedClip?.adjustment ?? ZERO_CLIP_ADJUSTMENT;

  const bgmTrackId = timeline?.tracks.find((t) => t.kind === "audio_bgm")?.id ?? "a_bgm";
  const ambientTrackId =
    timeline?.tracks.find((t) => t.kind === "audio_ambient")?.id ?? "a_ambient";

  const duckingRule = timeline?.duckingRules[0] ?? {
    id: "duck_bgm_on_voice",
    triggerTrackId: ambientTrackId,
    targetTrackId: bgmTrackId,
    attenuationDb: -12,
    attackMs: 120,
    releaseMs: 420,
    enabled: false,
  };

  const subtitleCount =
    timeline?.tracks
      .filter((t) => t.kind === "subtitle")
      .reduce((acc, t) => acc + t.subtitleCues.length, 0) ?? 0;

  const widthClass =
    studio.density === "desktop"
      ? "w-[312px]"
      : studio.density === "laptop"
        ? "w-[284px]"
        : "w-[260px]";

  const updateTransform = (patch: Partial<ClipTransformDto>) => {
    if (!selectedClip) return;
    const nextTransform = { ...transform, ...patch };
    if (currentCompound && selectedTrack) {
      if (studio.updateCompoundNestedClip) {
        void studio.updateCompoundNestedClip(
          currentCompound.id,
          selectedTrack.id,
          selectedClip.id,
          {
            transform: nextTransform,
          },
        );
        return;
      }
      compoundSequenceStoreActions.updateNestedClipInCompound(
        currentCompound.id,
        selectedTrack.id,
        selectedClip.id,
        (clip) => ({ ...clip, transform: nextTransform }),
      );
      return;
    }
    void studio.updateSelectedClipTransform(nextTransform);
  };

  const updateClipGrade = (patch: Partial<ClipColorAdjustmentDto>) => {
    if (!selectedClip) return;
    const nextAdjustment = { ...clipAdj, ...patch };
    if (currentCompound && selectedTrack) {
      if (studio.updateCompoundNestedClip) {
        void studio.updateCompoundNestedClip(
          currentCompound.id,
          selectedTrack.id,
          selectedClip.id,
          {
            adjustment: nextAdjustment,
          },
        );
        return;
      }
      compoundSequenceStoreActions.updateNestedClipInCompound(
        currentCompound.id,
        selectedTrack.id,
        selectedClip.id,
        (clip) => ({ ...clip, adjustment: nextAdjustment }),
      );
      return;
    }
    void studio.updateSelectedClipAdjustment(nextAdjustment);
  };

  const handleApplyNestedSourceSwap = async (nextSourcePath?: string, nextName?: string) => {
    if (!currentCompound || !selectedTrack || !selectedClip) return;
    const reqKey = activeSelectionKeyRef.current;
    const resolvedPath = (nextSourcePath ?? nestedSourceDraft).trim();
    if (!resolvedPath) {
      setCompoundCycleError("差し替え先の素材パスを入力してください。");
      return;
    }
    if (activeCompoundContext) {
      const cycleErr = detectCompoundCycleError(
        activeCompoundContext.sequence,
        currentCompound.id,
        resolvedPath,
      );
      if (cycleErr) {
        setCompoundCycleError(cycleErr);
        return;
      }
    }
    setCompoundCycleError(null);
    const resolvedName = (nextName ?? nestedNameDraft).trim() || selectedClip.name;
    if (studio.updateCompoundNestedClip) {
      try {
        const updated = await studio.updateCompoundNestedClip(
          currentCompound.id,
          selectedTrack.id,
          selectedClip.id,
          {
            sourcePath: resolvedPath,
            name: resolvedName,
          },
        );
        if (!isMountedRef.current || activeSelectionKeyRef.current !== reqKey) return;
        if (!updated) {
          setCompoundCycleError(
            latestStudioErrorRef.current ??
              "素材の差し替えに失敗しました。パスと状態をご確認ください。",
          );
        }
      } catch {
        if (!isMountedRef.current || activeSelectionKeyRef.current !== reqKey) return;
        setCompoundCycleError("素材の差し替えに失敗しました。パスと状態をご確認ください。");
      }
      return;
    }
    compoundSequenceStoreActions.updateNestedClipInCompound(
      currentCompound.id,
      selectedTrack.id,
      selectedClip.id,
      (clip) => ({ ...clip, sourcePath: resolvedPath, name: resolvedName }),
    );
  };

  const handleInspectorPlaceLinked = async () => {
    if (compoundBusyRef.current || !selectedCompoundSpec || !activeCompoundContext) return;
    const reqKey = activeSelectionKeyRef.current;
    const targetTrack =
      activeCompoundContext.sequence.tracks.find(
        (t) => t.id === (selectedTrack?.id ?? selectedCompoundSpec.hostTrackId),
      ) ?? activeCompoundContext.sequence.tracks.find((t) => t.kind === "video");
    if (!targetTrack) return;
    compoundBusyRef.current = true;
    setCompoundBusy(true);
    setCompoundActionError(null);
    try {
      const nextStartMs = findNextNonOverlappingStartMs(
        targetTrack,
        selectedCompoundSpec.durationMs,
      );
      const nextIdx = (activeCompoundUsageSummary?.usageCount ?? 1) + 1;
      const usageLabel = nextIdx === 2 ? "本編 末尾" : `共有配置 #${nextIdx}`;
      if (studio.placeCompoundClipReference) {
        const res = await studio.placeCompoundClipReference(
          selectedCompoundSpec.id,
          targetTrack.id,
          nextStartMs,
          { usageLabel, episodeLabel: fallbackEpisodeLabel },
        );
        if (!isMountedRef.current || activeSelectionKeyRef.current !== reqKey) return;
        if (res) {
          timelineEditingStoreActions.setSelectedClips([
            { trackId: targetTrack.id, clipId: res.clipId },
          ]);
          studio.selectClip(targetTrack.id, res.clipId);
        } else {
          setCompoundActionError(
            latestStudioErrorRef.current ??
              "共有配置の作成に失敗しました。時間をおいて再度お試しください。",
          );
        }
        return;
      }
      const placed = compoundSequenceStoreActions.placeCompoundReference(selectedCompoundSpec.id, {
        targetTrackId: targetTrack.id,
        startMs: nextStartMs,
        usageLabel,
        episodeLabel: fallbackEpisodeLabel,
      });
      if (!isMountedRef.current || activeSelectionKeyRef.current !== reqKey) return;
      if (placed) {
        timelineEditingStoreActions.setSelectedClips([
          { trackId: targetTrack.id, clipId: placed.id },
        ]);
        studio.selectClip(targetTrack.id, placed.id);
      } else {
        setCompoundActionError("共有配置の作成に失敗しました。時間をおいて再度お試しください。");
      }
    } catch {
      if (isMountedRef.current && activeSelectionKeyRef.current === reqKey) {
        setCompoundActionError("共有配置の作成に失敗しました。時間をおいて再度お試しください。");
      }
    } finally {
      compoundBusyRef.current = false;
      if (isMountedRef.current) setCompoundBusy(false);
    }
  };

  const handleInspectorDuplicateIndependent = async () => {
    if (compoundBusyRef.current || !selectedCompoundSpec || !activeCompoundContext) return;
    const reqKey = activeSelectionKeyRef.current;
    const targetTrack =
      activeCompoundContext.sequence.tracks.find(
        (t) => t.id === (selectedTrack?.id ?? selectedCompoundSpec.hostTrackId),
      ) ?? activeCompoundContext.sequence.tracks.find((t) => t.kind === "video");
    if (!targetTrack) return;
    compoundBusyRef.current = true;
    setCompoundBusy(true);
    setCompoundActionError(null);
    try {
      const nextStartMs = findNextNonOverlappingStartMs(
        targetTrack,
        selectedCompoundSpec.durationMs,
      );
      if (studio.duplicateCompoundClipIndependent) {
        const res = await studio.duplicateCompoundClipIndependent(
          selectedCompoundSpec.id,
          targetTrack.id,
          nextStartMs,
          {
            sourceClipId: selectedClip?.id,
            usageLabel: "独立写し",
            episodeLabel: fallbackEpisodeLabel,
          },
        );
        if (!isMountedRef.current || activeSelectionKeyRef.current !== reqKey) return;
        if (res) {
          timelineEditingStoreActions.setSelectedClips([
            { trackId: targetTrack.id, clipId: res.clipId },
          ]);
          studio.selectClip(targetTrack.id, res.clipId);
        } else {
          setCompoundActionError(
            latestStudioErrorRef.current ??
              "独立した写しの作成に失敗しました。時間をおいて再度お試しください。",
          );
        }
        return;
      }
      const res = compoundSequenceStoreActions.duplicateCompoundIndependent(
        selectedCompoundSpec.id,
        {
          sourceClipId: selectedClip?.id,
          targetTrackId: targetTrack.id,
          startMs: nextStartMs,
          usageLabel: "独立写し",
          episodeLabel: fallbackEpisodeLabel,
        },
      );
      if (!isMountedRef.current || activeSelectionKeyRef.current !== reqKey) return;
      if (res.clip) {
        timelineEditingStoreActions.setSelectedClips([
          { trackId: targetTrack.id, clipId: res.clip.id },
        ]);
        studio.selectClip(targetTrack.id, res.clip.id);
      } else {
        setCompoundActionError(
          "独立した写しの作成に失敗しました。時間をおいて再度お試しください。",
        );
      }
    } catch {
      if (isMountedRef.current && activeSelectionKeyRef.current === reqKey) {
        setCompoundActionError(
          "独立した写しの作成に失敗しました。時間をおいて再度お試しください。",
        );
      }
    } finally {
      compoundBusyRef.current = false;
      if (isMountedRef.current) setCompoundBusy(false);
    }
  };

  const handleInspectorUnlinkInstance = async () => {
    if (compoundBusyRef.current || !selectedTrack || !selectedClip) return;
    const reqKey = activeSelectionKeyRef.current;
    compoundBusyRef.current = true;
    setCompoundBusy(true);
    setCompoundActionError(null);
    try {
      if (studio.unlinkCompoundClipInstance) {
        await studio.unlinkCompoundClipInstance(selectedTrack.id, selectedClip.id);
        return;
      }
      compoundSequenceStoreActions.unlinkCompoundInstance(selectedTrack.id, selectedClip.id);
    } catch {
      if (isMountedRef.current && activeSelectionKeyRef.current === reqKey) {
        setCompoundActionError("連動解除に失敗しました。時間をおいて再度お試しください。");
      }
    } finally {
      compoundBusyRef.current = false;
      if (isMountedRef.current) setCompoundBusy(false);
    }
  };

  const handleApplySpeedRamp = async (nextConfig: SpeedRampConfig) => {
    if (!selectedClip || !selectedTrack || !activeSpeedRamp) return;
    const applied = await applyClipSpeedRampToTimeline(
      studio,
      selectedTrack.id,
      selectedClip,
      nextConfig,
      activeSpeedRamp.baseSourceDurationMs,
    );
    onSpeedRampApply?.(selectedClip.id, applied.config, applied.retimedDurationMs);
  };

  return (
    <aside
      aria-label="タイムラインインスペクタ"
      className={`flex ${widthClass} shrink-0 flex-col overflow-hidden border-l border-[var(--border-default)] bg-[var(--bg-panel)]`}
    >
      {/* Compact 1-line Audio Mix Summary & Export Header (expands on demand instead of squeezing all tabs) */}
      <div
        data-testid="inspector-header-bar"
        className="shrink-0 border-b border-[var(--border-default)] bg-[var(--bg-surface)]"
      >
        <div className="flex min-h-[28px] flex-wrap items-center justify-between gap-x-2 gap-y-1 px-2 py-1">
          <button
            type="button"
            data-testid="inspector-audio-mix-toggle"
            aria-expanded={audioMixOpen}
            title={`オーディオミックスプリセットを開閉（現在: ${audioMixPresetLabel(timeline?.activeMixPreset ?? "full_mix")}）`}
            onClick={() => setAudioMixOpen((open) => !open)}
            className="flex min-w-0 items-center gap-1 rounded-[2px] px-1 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <Volume2 className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
            <span className="shrink-0 text-[var(--text-muted)]">音声:</span>
            <span
              data-testid="inspector-audio-mix-summary"
              className="whitespace-nowrap font-semibold text-[var(--text-primary)]"
            >
              {audioMixPresetLabel(timeline?.activeMixPreset ?? "full_mix")}
            </span>
            {audioMixOpen ? (
              <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
            ) : (
              <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
            )}
          </button>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              data-testid="inspector-cel-sheet-btn"
              onClick={() => setCelSheetOpen(true)}
              title="セル・タイムシートを開く"
              className="flex h-[20px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
            >
              <Layers className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
              <span>セルシート</span>
            </button>
            <button
              type="button"
              onClick={() => studio.setExportModalOpen(true)}
              className="flex h-[20px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] bg-[var(--accent-focus)] px-2 text-[10px] font-semibold text-[var(--accent-on-solid)] hover:ring-1 hover:ring-[var(--tone-blue-border)]"
            >
              <Download className="h-3 w-3 shrink-0" />
              <span>MP4 書き出し</span>
            </button>
          </div>
        </div>

        {audioMixOpen && (
          <div
            data-testid="inspector-audio-mix-presets"
            className="border-t border-[var(--border-subtle)] bg-[var(--bg-panel)]/60 px-2 py-1.5"
          >
            <fieldset
              aria-label="オーディオミックスプリセット"
              className="m-0 flex gap-1 border-0 p-0"
            >
              {MIX_PRESETS.map((preset) => {
                const active = (timeline?.activeMixPreset ?? "full_mix") === preset;
                return (
                  <button
                    key={preset}
                    type="button"
                    aria-pressed={active}
                    onClick={() => void studio.setAudioMixPreset(preset)}
                    className={`rounded-[3px] border px-1.5 py-1 text-[10px] font-medium whitespace-nowrap transition-colors ${
                      preset === "full_mix" ? "flex-[1.55]" : "flex-1"
                    } ${
                      active
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {audioMixPresetLabel(preset)}
                  </button>
                );
              })}
            </fieldset>
          </div>
        )}
      </div>

      {/* I/O Range Quick Info Bar (when In or Out point is active) */}
      {(inOutMetrics.hasIn || inOutMetrics.hasOut) && (
        <div
          data-testid="inspector-inout-range"
          className="flex shrink-0 items-center justify-between gap-1.5 border-b border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] px-2.5 py-1.5 text-[10px]"
        >
          <div className="flex min-w-0 items-center gap-1.5 tabular-nums">
            <span className="rounded-[2px] border border-[var(--tone-cyan-border)] bg-[var(--bg-surface)] px-1 py-0.5 text-[10px] font-semibold text-[var(--tone-cyan-fg)]">
              I/O レンジ
            </span>
            <button
              type="button"
              disabled={editingSession.inOutRange.inMs === null}
              onClick={() => {
                if (editingSession.inOutRange.inMs !== null) {
                  studio.setPlayheadMs(editingSession.inOutRange.inMs);
                }
              }}
              className="text-[var(--text-primary)] hover:underline disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              IN{" "}
              {editingSession.inOutRange.inMs !== null
                ? formatRulerLabel(editingSession.inOutRange.inMs)
                : "--:--"}
            </button>
            <span className="text-[var(--tone-cyan-fg)]">–</span>
            <button
              type="button"
              disabled={editingSession.inOutRange.outMs === null}
              onClick={() => {
                if (editingSession.inOutRange.outMs !== null) {
                  studio.setPlayheadMs(editingSession.inOutRange.outMs);
                }
              }}
              className="text-[var(--text-primary)] hover:underline disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              OUT{" "}
              {editingSession.inOutRange.outMs !== null
                ? formatRulerLabel(editingSession.inOutRange.outMs)
                : "--:--"}
            </button>
            {inOutMetrics.isComplete && (
              <span className="text-[10px] font-semibold text-[var(--tone-cyan-fg)]">
                ({(inOutMetrics.durationMs / 1000).toFixed(1)}s)
              </span>
            )}
          </div>
          <button
            type="button"
            aria-label="イン/アウトレンジを解除"
            title="解除 (Alt+X)"
            onClick={() => timelineEditingStoreActions.clearInOutRange()}
            className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] text-[var(--tone-cyan-fg)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Unified Japanese 6-Tab Pro Inspector Navigation (fits compact/laptop/desktop cleanly without clipping) */}
      <div
        role="tablist"
        data-testid="timeline-inspector-tablist"
        aria-label="インスペクタセクション"
        className="flex h-[30px] shrink-0 items-stretch overflow-x-auto border-b border-[var(--border-default)] bg-[var(--bg-surface)] text-[10px] [scrollbar-width:none]"
      >
        <button
          type="button"
          role="tab"
          data-testid="inspector-tab-clip"
          data-tab="clip"
          aria-selected={activeTab === "clip"}
          title="クリップ変形・クロップ・色調補正・BGM ダッキング"
          onClick={() => setActiveTab("clip")}
          className={`flex min-w-fit flex-1 shrink-0 items-center justify-center gap-0.5 whitespace-nowrap px-1 font-medium ${
            activeTab === "clip"
              ? "border-b-2 border-[var(--accent-focus)] text-[var(--text-primary)]"
              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          }`}
        >
          <SlidersHorizontal className="h-2.5 w-2.5 shrink-0" />
          <span>クリップ</span>
        </button>

        <button
          type="button"
          role="tab"
          data-testid="inspector-tab-pro"
          data-tab="pro"
          aria-selected={activeTab === "pro"}
          title="演出・トランジション・調整クリップ・スピードランプ"
          onClick={() => setActiveTab("pro")}
          className={`flex min-w-fit flex-1 shrink-0 items-center justify-center gap-0.5 whitespace-nowrap px-1 font-medium ${
            activeTab === "pro"
              ? "border-b-2 border-[var(--accent-focus)] text-[var(--text-primary)]"
              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Layers className="h-2.5 w-2.5 shrink-0 text-[var(--tone-purple-icon)]" />
          <span>演出</span>
        </button>

        <button
          type="button"
          role="tab"
          data-testid="inspector-tab-color"
          data-tab="color"
          aria-selected={activeTab === "color"}
          title="カラーホイール (Lift / Gamma / Gain)・PowerGrades・色調コピー＆ペースト"
          onClick={() => setActiveTab("color")}
          className={`flex min-w-fit flex-1 shrink-0 items-center justify-center gap-0.5 whitespace-nowrap px-1 font-medium ${
            activeTab === "color"
              ? "border-b-2 border-[var(--accent-focus)] text-[var(--text-primary)]"
              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Disc className="h-2.5 w-2.5 shrink-0 text-[var(--accent-focus)]" />
          <span>色調</span>
        </button>

        <button
          type="button"
          role="tab"
          data-testid="inspector-tab-subtitle"
          data-tab="subtitle"
          aria-selected={activeTab === "subtitle"}
          title={`字幕・テロップ・タイトルテンプレート${subtitleCount > 0 ? ` (${subtitleCount} 件)` : ""}`}
          onClick={() => setActiveTab("subtitle")}
          className={`flex min-w-fit flex-1 shrink-0 items-center justify-center gap-0.5 whitespace-nowrap px-1 font-medium ${
            activeTab === "subtitle"
              ? "border-b-2 border-[var(--accent-focus)] text-[var(--text-primary)]"
              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          }`}
        >
          <MessageSquareText className="h-2.5 w-2.5 shrink-0 text-[var(--tone-amber-fg)]" />
          <span>字幕{subtitleCount > 0 ? `(${subtitleCount})` : ""}</span>
        </button>

        <button
          type="button"
          role="tab"
          data-testid="inspector-tab-keyframe"
          data-tab="keyframe"
          aria-selected={activeTab === "keyframe"}
          title={`キーフレーム（動き・アニメーション）${selectedClip?.keyframes.length ? ` (${selectedClip.keyframes.length} 点)` : ""}`}
          onClick={() => setActiveTab("keyframe")}
          className={`flex min-w-fit flex-1 shrink-0 items-center justify-center gap-0.5 whitespace-nowrap px-1 font-medium ${
            activeTab === "keyframe"
              ? "border-b-2 border-[var(--accent-focus)] text-[var(--text-primary)]"
              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Diamond className="h-2.5 w-2.5 shrink-0 text-[var(--tone-amber-fg)]" />
          <span>
            動き{selectedClip?.keyframes.length ? `(${selectedClip.keyframes.length})` : ""}
          </span>
        </button>

        <button
          type="button"
          role="tab"
          data-testid="inspector-tab-effects"
          data-tab="effects"
          aria-selected={activeTab === "effects"}
          title={`ビデオエフェクト（効果）・トラッキング・手ブレ補正${selectedClip?.effects.length ? ` (${selectedClip.effects.length} 段)` : ""}`}
          onClick={() => setActiveTab("effects")}
          className={`flex min-w-fit flex-1 shrink-0 items-center justify-center gap-0.5 whitespace-nowrap px-1 font-medium ${
            activeTab === "effects"
              ? "border-b-2 border-[var(--accent-focus)] text-[var(--text-primary)]"
              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Sparkles className="h-2.5 w-2.5 shrink-0 text-[var(--tone-purple-icon)]" />
          <span>効果{selectedClip?.effects.length ? `(${selectedClip.effects.length})` : ""}</span>
        </button>
      </div>

      {/* Scrollable Active Tab Body */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {activeTab === "pro" && (
          <ProEditsInspectorTab studio={studio} selectedClip={selectedClip} />
        )}

        {activeTab === "color" && (
          <ColorWheelsPanel
            studio={studio}
            selectedClip={selectedClip}
            clipboard={colorClipboard}
            onCopyClipboard={setColorClipboard}
          />
        )}

        {activeTab === "subtitle" && (
          <SubtitleInspectorTab studio={studio} initialView={initialSubtitleView} />
        )}

        {activeTab === "keyframe" && (
          <KeyframeInspectorTab
            studio={studio}
            selectedClip={selectedClip}
            requestedProperty={requestedKeyframeProperty}
            onRequestedPropertyHandled={() => setRequestedKeyframeProperty(null)}
          />
        )}

        {activeTab === "effects" && (
          <EffectsInspectorTab
            studio={studio}
            selectedClip={selectedClip}
            onOpenBlurKeyframeGraph={() => {
              setRequestedKeyframeProperty("blur_radius");
              setActiveTab("keyframe");
            }}
          />
        )}

        {activeTab === "clip" && (
          <>
            {/* Multi-Clip Batch Operations & Color Paste Guidance */}
            {multiSelectedEntries.length > 1 && (
              <div
                data-testid="inspector-multi-select-panel"
                className="space-y-2 border-b border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] px-2.5 py-2 text-[10px]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--tone-cyan-fg)] tabular-nums">
                    複数選択中: {multiSelectedEntries.length} クリップ
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      timelineEditingStoreActions.clearClipSelection();
                      studio.clearClipSelection();
                    }}
                    className="text-[10px] text-[var(--tone-cyan-fg)] hover:underline"
                  >
                    選択解除
                  </button>
                </div>

                <div className="flex flex-wrap gap-1">
                  {multiSelectedEntries.map(({ ref, clip }) => {
                    const isPrimary = studio.selectedClipId === clip.id;
                    return (
                      <button
                        key={`${ref.trackId}-${ref.clipId}`}
                        type="button"
                        onClick={() => studio.selectClip(ref.trackId, ref.clipId)}
                        className={`flex max-w-[132px] items-center gap-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] ${
                          isPrimary
                            ? "border-[var(--tone-cyan-border)] bg-[var(--bg-surface)] font-semibold text-[var(--tone-cyan-fg)]"
                            : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--tone-cyan-border)]"
                        }`}
                      >
                        {clip.muted && (
                          <VolumeX
                            aria-label="消音中"
                            className="h-2.5 w-2.5 shrink-0 text-[var(--btn-danger-fg)]"
                          />
                        )}
                        <span className="truncate">{clip.name}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    disabled={batchBusy}
                    data-testid="inspector-batch-delete-btn"
                    onClick={() => void handleBatchDeleteSelected()}
                    className="flex h-6 items-center justify-center gap-1 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 text-[10px] font-medium text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>一括削除 ({multiSelectedEntries.length})</span>
                  </button>
                  <button
                    type="button"
                    disabled={batchBusy}
                    data-testid="inspector-batch-ripple-delete-btn"
                    onClick={() => void handleBatchRippleDeleteSelected()}
                    className="flex h-6 items-center justify-center gap-1 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 text-[10px] font-medium text-[var(--tone-amber-fg)] hover:bg-[var(--tone-amber-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <ArrowLeftToLine className="h-3 w-3" />
                    <span>一括リップル削除</span>
                  </button>
                </div>

                {batchError && (
                  <div
                    role="alert"
                    data-testid="inspector-batch-error"
                    className="flex items-start gap-1.5 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)]"
                  >
                    <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                    <span className="leading-relaxed">{batchError}</span>
                  </div>
                )}

                <div
                  data-testid="inspector-batch-color-guide"
                  className="rounded-[3px] border border-[var(--tone-cyan-border)] bg-[var(--bg-surface)] p-1.5 text-[10px] leading-relaxed text-[var(--text-secondary)]"
                >
                  {colorClipboard ? (
                    <div className="space-y-1">
                      <div className="font-medium text-[var(--text-primary)]">
                        色調ペースト待機中: {colorClipboard.sourceClipName}
                      </div>
                      <p className="text-[var(--text-muted)]">
                        上のチップで対象クリップを切り替えながらペーストすると複数クリップの色味を統一できます。
                      </p>
                      <button
                        type="button"
                        disabled={!selectedClip}
                        onClick={() =>
                          void studio.updateSelectedClipAdjustment(
                            applyColorGradeClipboard(colorClipboard),
                          )
                        }
                        className="flex h-5 items-center gap-1 rounded-[2px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] px-1.5 text-[10px] font-medium text-[var(--tone-cyan-fg)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                      >
                        <ClipboardPaste className="h-2.5 w-2.5" />
                        <span>現在の選択クリップへ色調ペースト</span>
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-2">
                      <span>
                        複数クリップの色調を揃えるには「色調」タブ（カラーホイール）でコピーして各クリップへペーストします。
                      </span>
                      <button
                        type="button"
                        onClick={() => setActiveTab("color")}
                        className="shrink-0 rounded-[2px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-cyan-fg)] hover:bg-[var(--bg-hover)]"
                      >
                        色調へ
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Selected Clip Banner + Quick Actions */}
            <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-[11px]">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 text-[10px] text-[var(--text-muted)]">
                  <span>
                    {currentCompound ? `複合内 (${currentCompound.name})` : "選択クリップ"}
                  </span>
                  {selectedTrack && (
                    <span className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 text-[10px] text-[var(--text-secondary)]">
                      {selectedTrack.id.toUpperCase()}
                    </span>
                  )}
                </div>
                <div
                  data-testid="inspector-selected-clip-name"
                  className="truncate font-medium text-[var(--text-primary)]"
                >
                  {selectedClip ? selectedClip.name : "クリップ未選択"}
                </div>
                {selectedClip && (
                  <div className="text-[10px] text-[var(--text-muted)] tabular-nums">
                    {isSelectedVideoClip && isSelectedFrameBased ? (
                      <>
                        開始 {selectedClipStartFrame}コマ ({selectedClip.startMs}ms) ·{" "}
                        {selectedClipDurationFrames}コマ ({selectedClip.durationMs}ms)
                      </>
                    ) : (
                      <>
                        開始 {formatRulerLabel(selectedClip.startMs)} · 尺{" "}
                        {(selectedClip.durationMs / 1000).toFixed(1)}s
                      </>
                    )}
                  </div>
                )}
              </div>
              {selectedClip && !currentCompound && (
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => void studio.splitClipAtPlayhead()}
                    title="現在位置で分割 (B)"
                    aria-label="選択クリップを現在位置で分割"
                    className="flex h-6 w-6 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
                  >
                    <Scissors className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void studio.removeSelectedTimelineClip()}
                    title="クリップを削除 (Delete)"
                    aria-label="選択クリップを削除"
                    className="flex h-6 w-6 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--btn-danger-border)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)]"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              )}
            </div>

            {/* Parent Compound Clip Summary, Usage Impact & Linked/Independent Actions */}
            {selectedCompoundSpec && !currentCompound && (
              <div
                data-testid="inspector-compound-summary"
                className="space-y-2 border-b border-[var(--tone-purple-border)] bg-[var(--bg-surface)] px-2.5 py-2 text-[10px]"
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="font-semibold text-[var(--text-primary)]">
                    複合クリップ（内包 {selectedCompoundSpec.containedClips.length} クリップ）
                  </span>
                  <button
                    type="button"
                    data-testid="inspector-open-compound-btn"
                    onClick={() => {
                      compoundSequenceStoreActions.openCompoundClip(selectedCompoundSpec.id);
                      timelineEditingStoreActions.clearClipSelection();
                      studio.clearClipSelection();
                      studio.setPlayheadMs(0);
                    }}
                    className="flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] px-2 text-[10px] font-medium text-[var(--tone-purple-fg)] hover:bg-[var(--tone-purple-bg-hover)]"
                  >
                    <FolderOpen className="h-3 w-3 text-[var(--tone-purple-fg)]" />
                    <span>中身を開く</span>
                  </button>
                </div>

                {activeCompoundUsageSummary && (
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-1">
                      <span
                        data-testid="inspector-compound-usage-badge"
                        data-compound-shared={
                          activeCompoundUsageSummary.isShared ? "true" : "false"
                        }
                        className={`inline-flex items-center gap-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
                          activeCompoundUsageSummary.isShared
                            ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)]"
                            : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                        }`}
                      >
                        <Link2 className="h-2.5 w-2.5" />
                        <span>
                          {activeCompoundUsageSummary.isShared
                            ? `共有参照（${activeCompoundUsageSummary.usageCount}か所で使用中）`
                            : "独立場面（1か所のみ）"}
                        </span>
                      </span>
                      {activeCompoundUsageSummary.affectedEpisodes.length > 0 && (
                        <span
                          data-testid="inspector-compound-affected-episodes"
                          className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]"
                        >
                          影響先: {activeCompoundUsageSummary.affectedEpisodes.join("・")}
                        </span>
                      )}
                    </div>

                    <div
                      data-testid="inspector-compound-impact-list"
                      className="space-y-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] text-[var(--text-secondary)]"
                    >
                      <div className="font-semibold text-[var(--text-primary)]">
                        {activeCompoundUsageSummary.isShared
                          ? "中身を直すと更新が届く箇所（事前確認）"
                          : "この独立場面の使用箇所"}
                      </div>
                      {activeCompoundUsageSummary.usages.map((usage) => (
                        <div
                          key={`${usage.trackId}:${usage.clipId}`}
                          className="flex items-center justify-between gap-2 tabular-nums"
                        >
                          <span className="truncate">
                            {[usage.episodeLabel, usage.usageLabel ?? usage.clipName]
                              .filter(Boolean)
                              .join(" · ")}
                          </span>
                          <span className="shrink-0 text-[var(--text-muted)]">
                            {formatRulerLabel(usage.startMs)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="flex flex-col gap-1 pt-0.5">
                  <button
                    type="button"
                    disabled={compoundBusy}
                    data-testid="inspector-place-linked-compound-btn"
                    onClick={() => void handleInspectorPlaceLinked()}
                    className="flex h-[24px] w-full items-center justify-center gap-1 rounded-[2px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] px-2 text-[10px] font-medium text-[var(--tone-cyan-fg)] hover:bg-[var(--tone-cyan-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <Link2 className="h-3 w-3 text-[var(--tone-cyan-fg)]" />
                    <span>同じ場面を共有配置（連動）</span>
                  </button>
                  <button
                    type="button"
                    disabled={compoundBusy}
                    data-testid="inspector-duplicate-independent-compound-btn"
                    onClick={() => void handleInspectorDuplicateIndependent()}
                    className="flex h-[24px] w-full items-center justify-center gap-1 rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2 text-[10px] font-medium text-[var(--tone-emerald-fg)] hover:bg-[var(--tone-emerald-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <CopyPlus className="h-3 w-3 text-[var(--tone-emerald-fg)]" />
                    <span>独立した写しを作成（個別編集用）</span>
                  </button>
                  {activeCompoundUsageSummary?.isShared && (
                    <button
                      type="button"
                      disabled={compoundBusy}
                      data-testid="inspector-unlink-compound-btn"
                      onClick={() => void handleInspectorUnlinkInstance()}
                      className="flex h-[24px] w-full items-center justify-center gap-1 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 text-[10px] font-medium text-[var(--tone-amber-fg)] hover:bg-[var(--tone-amber-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      <Unlink className="h-3 w-3 text-[var(--tone-amber-fg)]" />
                      <span>この箇所だけ連動解除（独立化）</span>
                    </button>
                  )}
                </div>

                {compoundActionError && (
                  <div
                    role="alert"
                    data-testid="inspector-compound-action-error"
                    className="flex items-start gap-1.5 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)]"
                  >
                    <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                    <span className="leading-relaxed">{compoundActionError}</span>
                  </div>
                )}

                <p className="text-[10px] leading-relaxed text-[var(--text-secondary)]">
                  共有配置は元の編集が全箇所へ同時反映されます。予告用など個別に変える場合は「独立した写し」を使います。
                </p>
              </div>
            )}

            {/* Nested Clip Individual Source Swap Panel (inside compound clip) */}
            {currentCompound && selectedClip && selectedTrack && (
              <div
                data-testid="inspector-nested-clip-panel"
                className="space-y-1.5 border-b border-[var(--tone-purple-border)] bg-[var(--bg-surface)] px-2.5 py-2 text-[10px]"
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="font-semibold text-[var(--text-primary)]">
                    複合内クリップの素材差し替え
                  </span>
                  <span className="rounded-[2px] border border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] px-1 py-0.5 text-[10px] font-medium text-[var(--tone-purple-fg)]">
                    1段ネスト
                  </span>
                </div>
                {activeCompoundUsageSummary && (
                  <div
                    data-testid="inspector-nested-impact-notice"
                    className={`rounded-[2px] border px-2 py-1 text-[10px] ${
                      activeCompoundUsageSummary.isShared
                        ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)]"
                        : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                    }`}
                  >
                    {activeCompoundUsageSummary.isShared
                      ? `この編集は共有参照中の ${activeCompoundUsageSummary.usageCount} か所${
                          activeCompoundUsageSummary.affectedEpisodes.length > 0
                            ? `（${activeCompoundUsageSummary.affectedEpisodes.join("・")}）`
                            : ""
                        }へ同時反映されます。独立複製には影響しません。`
                      : "この場面は独立場面（1か所のみ）のため、他の共有場面には影響しません。"}
                  </div>
                )}
                {compoundCycleError && (
                  <div
                    role="alert"
                    data-testid="inspector-compound-cycle-error"
                    className="flex items-start gap-1.5 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1.5 text-[10px] text-[var(--btn-danger-fg)]"
                  >
                    <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-[var(--btn-danger-fg)]" />
                    <span className="leading-relaxed">{compoundCycleError}</span>
                  </div>
                )}
                <div className="space-y-1">
                  <label
                    htmlFor="nested-clip-source-path-input"
                    className="block text-[10px] text-[var(--text-muted)]"
                  >
                    素材パス
                  </label>
                  <div className="flex items-center gap-1">
                    <input
                      id="nested-clip-source-path-input"
                      data-testid="nested-clip-source-path-input"
                      type="text"
                      value={nestedSourceDraft}
                      onFocus={(e) => {
                        const inputEl = e.currentTarget;
                        nestedEscapeUnregRef.current?.();
                        nestedEscapeUnregRef.current = registerModalEscapeHandler(() => {
                          nestedEscapeUnregRef.current?.();
                          nestedEscapeUnregRef.current = null;
                          setNestedSourceDraft(prevNestedSyncRef.current.sourcePath);
                          setNestedNameDraft(prevNestedSyncRef.current.name);
                          setCompoundCycleError(null);
                          inputEl.blur();
                        });
                      }}
                      onBlur={() => {
                        nestedEscapeUnregRef.current?.();
                        nestedEscapeUnregRef.current = null;
                      }}
                      onChange={(e) => {
                        setNestedSourceDraft(e.target.value);
                        if (compoundCycleError) setCompoundCycleError(null);
                      }}
                      onKeyDown={(e) => {
                        if (isImeComposingStudioKey(e)) return;
                        if (e.key === "Enter") {
                          if (e.repeat) return;
                          e.preventDefault();
                          void handleApplyNestedSourceSwap();
                        } else if (e.key === "Escape") {
                          if (e.repeat) return;
                          e.preventDefault();
                          e.stopPropagation();
                          setNestedSourceDraft(selectedClip.sourcePath ?? "");
                          setNestedNameDraft(selectedClip.name ?? "");
                          setCompoundCycleError(null);
                        }
                      }}
                      className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--tone-purple-border)]"
                    />
                    <button
                      type="button"
                      data-testid="nested-clip-source-apply-btn"
                      onClick={() => void handleApplyNestedSourceSwap()}
                      className="flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] px-2 text-[10px] font-medium text-[var(--tone-purple-fg)] hover:bg-[var(--tone-purple-bg-hover)]"
                    >
                      <RefreshCw className="h-2.5 w-2.5 text-[var(--tone-purple-fg)]" />
                      <span>差し替え</span>
                    </button>
                  </div>
                </div>
                {(studio.project?.mediaPool.length ?? 0) > 0 && (
                  <div className="space-y-1 pt-0.5">
                    <div className="text-[10px] text-[var(--text-muted)]">
                      素材プールから差し替え
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {studio.project?.mediaPool.slice(0, 6).map((asset) => {
                        const active = selectedClip.sourcePath === asset.path;
                        return (
                          <button
                            key={asset.id}
                            type="button"
                            data-testid={`nested-clip-swap-asset-${asset.id}`}
                            disabled={active}
                            onClick={() => void handleApplyNestedSourceSwap(asset.path, asset.name)}
                            className={`max-w-[130px] truncate rounded-[2px] border px-1.5 py-0.5 text-[10px] disabled:cursor-not-allowed disabled:opacity-100 ${
                              active
                                ? "border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] font-medium text-[var(--tone-purple-fg)]"
                                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--tone-purple-border)] hover:text-[var(--text-primary)]"
                            }`}
                          >
                            {asset.name}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Clip Scene Setting References (Characters / Location / Costume / Version / Override) */}
            {selectedClip?.sceneSettingRefs &&
              (selectedClip.sceneSettingRefs.characterIds.length > 0 ||
                selectedClip.sceneSettingRefs.locationId ||
                selectedClip.sceneSettingRefs.costumeId ||
                selectedClip.sceneSettingRefs.settingVersion ||
                selectedClip.sceneSettingRefs.costumeOverride) && (
                <div
                  data-testid="inspector-clip-scene-settings"
                  className="space-y-1 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-[10px]"
                >
                  <div className="text-[10px] font-semibold text-[var(--text-secondary)]">
                    カット設定参照（保持）
                  </div>
                  <div className="flex flex-wrap gap-1 text-[10px]">
                    {selectedClip.sceneSettingRefs.characterIds.map((cid) => (
                      <span
                        key={cid}
                        className="rounded-[2px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] px-1.5 py-0.5 text-[var(--tone-cyan-fg)]"
                      >
                        人物: {cid}
                      </span>
                    ))}
                    {selectedClip.sceneSettingRefs.locationId && (
                      <span className="rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-0.5 text-[var(--tone-emerald-fg)]">
                        場所: {selectedClip.sceneSettingRefs.locationId}
                      </span>
                    )}
                    {selectedClip.sceneSettingRefs.costumeId && (
                      <span className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[var(--tone-amber-fg)]">
                        衣装: {selectedClip.sceneSettingRefs.costumeId}
                      </span>
                    )}
                    {selectedClip.sceneSettingRefs.settingVersion && (
                      <span
                        data-testid="inspector-setting-version-badge"
                        className="rounded-[2px] border border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] px-1.5 py-0.5 text-[var(--tone-purple-fg)]"
                      >
                        採用版: {selectedClip.sceneSettingRefs.settingVersion}
                      </span>
                    )}
                    {selectedClip.sceneSettingRefs.costumeOverride && (
                      <span
                        data-testid="inspector-costume-override-badge"
                        className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 text-[var(--btn-danger-fg)]"
                      >
                        衣装例外: {selectedClip.sceneSettingRefs.costumeOverride}
                      </span>
                    )}
                  </div>
                </div>
              )}

            {/* Frame-Precision Video Clip Placement & Duration Controls (Video tracks only; audio stays time-based) */}
            {isSelectedVideoClip && selectedClip && selectedTrack && (
              <div
                data-testid="inspector-clip-frame-precision-section"
                className="space-y-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-2 text-[10px]"
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="font-semibold text-[var(--text-secondary)]">
                    コマ位置・表示コマ数
                  </span>
                  <div className="flex items-center gap-1 tabular-nums">
                    <span
                      data-testid="inspector-clip-timing-mode-badge"
                      className={`rounded-[2px] border px-1 py-0.5 text-[10px] font-medium ${
                        isSelectedFrameBased
                          ? "border-[var(--accent-focus)]/60 bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-muted)]"
                      }`}
                    >
                      {isSelectedFrameBased ? "コマ指定" : "時刻指定"}
                    </span>
                    <span className="text-[10px] text-[var(--text-muted)]">{timelineFps}fps</span>
                  </div>
                </div>

                {/* Start Frame Control (-1 / numeric input / +1 / Snap to playhead) */}
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <label
                    htmlFor="inspector-clip-start-frame-input"
                    className="shrink-0 text-[10px] text-[var(--text-secondary)]"
                  >
                    開始コマ
                  </label>
                  <div className="flex flex-wrap items-center gap-1 tabular-nums">
                    <button
                      type="button"
                      data-testid="inspector-clip-move-prev-frame"
                      aria-label="開始コマを1コマ前へ移動"
                      disabled={selectedClipStartFrame <= 0}
                      onClick={() => void handleSetVideoClipStartFrame(selectedClipStartFrame - 1)}
                      className="flex h-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      -1
                    </button>
                    <input
                      id="inspector-clip-start-frame-input"
                      data-testid="inspector-clip-start-frame-input"
                      aria-label="開始コマ"
                      type="text"
                      inputMode="numeric"
                      value={startFrameDraft}
                      onFocus={(e) => {
                        const inputEl = e.currentTarget;
                        startFrameFocusedRef.current = true;
                        startFrameEscUnregRef.current?.();
                        startFrameEscUnregRef.current = registerModalEscapeHandler(() => {
                          startFrameEscUnregRef.current?.();
                          startFrameEscUnregRef.current = null;
                          cancelStartFrameDraft();
                          inputEl.blur();
                        });
                      }}
                      onChange={(e) => {
                        startFrameFocusedRef.current = true;
                        setStartFrameDraft(e.target.value);
                      }}
                      onBlur={(e) => {
                        startFrameEscUnregRef.current?.();
                        startFrameEscUnregRef.current = null;
                        if (!startFrameFocusedRef.current) return;
                        startFrameFocusedRef.current = false;
                        commitStartFrameDraft(e.currentTarget.value);
                      }}
                      onKeyDown={(e) => {
                        if (isImeComposingStudioKey(e)) return;
                        if (e.key === "Enter") {
                          if (e.repeat) return;
                          e.preventDefault();
                          startFrameFocusedRef.current = false;
                          commitStartFrameDraft(e.currentTarget.value);
                          e.currentTarget.blur();
                        } else if (e.key === "Escape") {
                          if (e.repeat) return;
                          e.preventDefault();
                          e.stopPropagation();
                          cancelStartFrameDraft();
                          e.currentTarget.blur();
                        }
                      }}
                      className="h-[22px] w-[58px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-right font-timecode text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                    />
                    <button
                      type="button"
                      data-testid="inspector-clip-move-next-frame"
                      aria-label="開始コマを1コマ後ろへ移動"
                      onClick={() => void handleSetVideoClipStartFrame(selectedClipStartFrame + 1)}
                      className="flex h-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                    >
                      +1
                    </button>
                    <button
                      type="button"
                      data-testid="inspector-clip-snap-playhead-frame"
                      title={`現在位置（${playheadFrame}コマ）へ開始コマを合わせる`}
                      onClick={() => void handleSetVideoClipStartFrame(playheadFrame)}
                      className="flex h-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
                    >
                      現在({playheadFrame})
                    </button>
                  </div>
                </div>

                {/* Duration Frames Control (-1 / numeric input / +1) */}
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <label
                    htmlFor="inspector-clip-duration-frames-input"
                    className="shrink-0 text-[10px] text-[var(--text-secondary)]"
                  >
                    表示コマ数
                  </label>
                  <div className="flex flex-wrap items-center gap-1 tabular-nums">
                    <button
                      type="button"
                      data-testid="inspector-clip-duration-dec"
                      aria-label="表示コマ数を1コマ短くする"
                      disabled={selectedClipDurationFrames <= 1}
                      onClick={() =>
                        void handleSetVideoClipDurationFrames(selectedClipDurationFrames - 1)
                      }
                      className="flex h-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      -1
                    </button>
                    <input
                      id="inspector-clip-duration-frames-input"
                      data-testid="inspector-clip-duration-frames-input"
                      aria-label="表示コマ数"
                      type="text"
                      inputMode="numeric"
                      value={durationFramesDraft}
                      onFocus={(e) => {
                        const inputEl = e.currentTarget;
                        durationFramesFocusedRef.current = true;
                        durationFramesEscUnregRef.current?.();
                        durationFramesEscUnregRef.current = registerModalEscapeHandler(() => {
                          durationFramesEscUnregRef.current?.();
                          durationFramesEscUnregRef.current = null;
                          cancelDurationFramesDraft();
                          inputEl.blur();
                        });
                      }}
                      onChange={(e) => {
                        durationFramesFocusedRef.current = true;
                        setDurationFramesDraft(e.target.value);
                      }}
                      onBlur={(e) => {
                        durationFramesEscUnregRef.current?.();
                        durationFramesEscUnregRef.current = null;
                        if (!durationFramesFocusedRef.current) return;
                        durationFramesFocusedRef.current = false;
                        commitDurationFramesDraft(e.currentTarget.value);
                      }}
                      onKeyDown={(e) => {
                        if (isImeComposingStudioKey(e)) return;
                        if (e.key === "Enter") {
                          if (e.repeat) return;
                          e.preventDefault();
                          durationFramesFocusedRef.current = false;
                          commitDurationFramesDraft(e.currentTarget.value);
                          e.currentTarget.blur();
                        } else if (e.key === "Escape") {
                          if (e.repeat) return;
                          e.preventDefault();
                          e.stopPropagation();
                          cancelDurationFramesDraft();
                          e.currentTarget.blur();
                        }
                      }}
                      className="h-[22px] w-[58px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-right font-timecode text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                    />
                    <button
                      type="button"
                      data-testid="inspector-clip-duration-inc"
                      aria-label="表示コマ数を1コマ長くする"
                      onClick={() =>
                        void handleSetVideoClipDurationFrames(selectedClipDurationFrames + 1)
                      }
                      className="flex h-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                    >
                      +1
                    </button>
                  </div>
                </div>

                {frameEditError && (
                  <div
                    role="alert"
                    data-testid="inspector-clip-frame-error"
                    className="flex items-start gap-1.5 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-1 text-[10px] text-[var(--btn-danger-fg)]"
                  >
                    <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                    <span className="leading-relaxed">{frameEditError}</span>
                  </div>
                )}

                {/* Quick 1 / 2 / 3 Frame Presets */}
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <span className="text-[10px] text-[var(--text-muted)]">クイック尺</span>
                  <div className="flex flex-wrap items-center gap-1">
                    {([1, 2, 3] as const).map((presetFrames) => {
                      const active =
                        isSelectedFrameBased && selectedClipDurationFrames === presetFrames;
                      return (
                        <button
                          key={presetFrames}
                          type="button"
                          data-testid={`inspector-clip-duration-${presetFrames}f`}
                          aria-pressed={active}
                          onClick={() => void handleSetVideoClipDurationFrames(presetFrames)}
                          className={`h-[20px] rounded-[2px] border px-2 text-[10px] font-medium tabular-nums transition-colors ${
                            active
                              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                              : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          {presetFrames}コマ
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Exact Half-Open Frame Range Summary */}
                <div
                  data-testid="inspector-clip-frame-range-summary"
                  className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1 font-timecode text-[10px] text-[var(--text-secondary)] tabular-nums"
                >
                  表示: {selectedClipStartFrame}
                  {selectedClipDurationFrames > 1
                    ? `〜${selectedClipStartFrame + selectedClipDurationFrames - 1}`
                    : ""}
                  コマ（{selectedClipStartFrame + selectedClipDurationFrames}コマ目で非表示）
                </div>
              </div>
            )}

            {/* Selected Clip Audio Mute Toggle (Audio-Only Mute, Keeps Video Picture) */}
            {selectedClip && selectedTrack && (
              <div
                data-testid="inspector-clip-audio-mute-section"
                className={`space-y-1.5 border-b border-[var(--border-subtle)] px-2.5 py-2 text-[10px] ${
                  selectedClip.muted ? "bg-[var(--btn-danger-bg)]" : "bg-[var(--bg-panel)]"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--text-secondary)]">クリップ音声</span>
                  <span
                    data-testid="inspector-clip-mute-status"
                    data-clip-muted={selectedClip.muted ? "true" : "false"}
                    className={`inline-flex items-center gap-1 rounded-[2px] px-1.5 py-0.5 text-[10px] font-semibold ${
                      selectedClip.muted
                        ? "border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                        : "border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                    }`}
                  >
                    {selectedClip.muted ? (
                      <>
                        <VolumeX className="h-2.5 w-2.5" />
                        <span>音声のみ消音中</span>
                      </>
                    ) : (
                      <>
                        <Volume2 className="h-2.5 w-2.5 text-[var(--status-ok)]" />
                        <span>音声あり</span>
                      </>
                    )}
                  </span>
                </div>

                <button
                  type="button"
                  disabled={!studio.setClipMuted}
                  data-testid="inspector-clip-mute-toggle"
                  aria-pressed={Boolean(selectedClip.muted)}
                  aria-label={
                    selectedClip.muted
                      ? "クリップの消音を解除して音を戻す"
                      : "クリップの音を消す（映像は維持）"
                  }
                  onClick={() =>
                    void studio.setClipMuted?.(
                      selectedTrack.id,
                      selectedClip.id,
                      !selectedClip.muted,
                    )
                  }
                  className={`flex h-[26px] w-full items-center justify-center gap-1.5 rounded-[3px] border px-2 text-[10px] font-semibold transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                    selectedClip.muted
                      ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)]"
                      : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  {selectedClip.muted ? (
                    <>
                      <Volume2 className="h-3.5 w-3.5" />
                      <span>消音を解除して音を戻す</span>
                    </>
                  ) : (
                    <>
                      <VolumeX className="h-3.5 w-3.5 text-[var(--btn-danger-fg)]" />
                      <span>クリップの音を消す（映像は維持）</span>
                    </>
                  )}
                </button>

                <p className="text-[10px] leading-snug text-[var(--text-secondary)]">
                  {selectedClip.muted
                    ? "映像はそのまま映り、このクリップの音だけが無音になっています。"
                    : "映像を残したまま、このクリップの音だけを消音できます。"}
                </p>
              </div>
            )}

            {/* DaVinci Clip Attributes Paste, Color Tags & Ripple Close Gaps (Default Collapsed) */}
            <details
              data-testid="inspector-clip-attrs-tags-details"
              open={attrsTagsOpen}
              onToggle={(e) => setAttrsTagsOpen(e.currentTarget.open)}
              className="group border-b border-[var(--border-subtle)]"
            >
              <summary
                data-testid="inspector-clip-attrs-tags-summary"
                className="flex h-[26px] cursor-pointer list-none items-center justify-between gap-1.5 bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] select-none [&::-webkit-details-marker]:hidden"
              >
                <span className="flex min-w-0 items-center gap-1">
                  {attrsTagsOpen ? (
                    <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span className="truncate whitespace-nowrap">
                    属性コピー・色タグ・ギャップ詰め
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-1">
                  {selectedClip &&
                    projectClipAttrsTags.clipTags[selectedClip.id] &&
                    projectClipAttrsTags.clipTags[selectedClip.id] !== "none" && (
                      <span
                        data-testid="inspector-clip-attrs-tags-summary-dot"
                        className="inline-block h-2 w-2 rounded-full border border-[var(--border-default)]"
                        style={{
                          backgroundColor: getClipColorTagMeta(
                            projectClipAttrsTags.clipTags[selectedClip.id],
                          ).swatchHex,
                        }}
                      />
                    )}
                  {projectClipAttrsTags.copiedAttributes && (
                    <span className="rounded-[2px] bg-[var(--accent-tint)] px-1 text-[10px] font-medium text-[var(--tone-blue-fg)]">
                      コピー済
                    </span>
                  )}
                </span>
              </summary>
              <ClipAttributesTagsPanel
                studio={studio}
                selectedTrack={selectedTrack}
                selectedClip={selectedClip}
              />
            </details>

            {/* Transform & Crop & Transition */}
            <div className="border-b border-[var(--border-subtle)]">
              <button
                type="button"
                onClick={() => setTransformOpen((o) => !o)}
                className="flex h-[26px] w-full items-center gap-1 bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                {transformOpen ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
                <span>変形・クロップ・トランジション</span>
              </button>

              {transformOpen && (
                <div className="space-y-1 px-2.5 py-2">
                  <PrecisionSlider
                    label="ズーム"
                    value={transform.zoom ?? 1}
                    min={0.2}
                    max={3}
                    step={0.02}
                    defaultValue={1}
                    precision={2}
                    unit="x"
                    disabled={!selectedClip}
                    onChange={(zoom) => updateTransform({ zoom })}
                  />
                  <PrecisionSlider
                    label="パン X"
                    value={transform.panX ?? 0}
                    min={-1}
                    max={1}
                    step={0.02}
                    bipolar
                    precision={2}
                    disabled={!selectedClip}
                    onChange={(panX) => updateTransform({ panX })}
                  />
                  <PrecisionSlider
                    label="パン Y"
                    value={transform.panY ?? 0}
                    min={-1}
                    max={1}
                    step={0.02}
                    bipolar
                    precision={2}
                    disabled={!selectedClip}
                    onChange={(panY) => updateTransform({ panY })}
                  />
                  <PrecisionSlider
                    label="回転"
                    value={transform.rotationDeg ?? 0}
                    min={-180}
                    max={180}
                    step={1}
                    bipolar
                    precision={0}
                    unit="°"
                    disabled={!selectedClip}
                    onChange={(rotationDeg) => updateTransform({ rotationDeg })}
                  />
                  <PrecisionSlider
                    label="不透明度"
                    value={Math.round((transform.opacity ?? 1) * 100)}
                    min={0}
                    max={100}
                    step={1}
                    defaultValue={100}
                    precision={0}
                    unit="%"
                    disabled={!selectedClip}
                    onChange={(pct) => updateTransform({ opacity: pct / 100 })}
                  />

                  <ParentAnchorSection
                    studio={studio}
                    selectedTrack={selectedTrack}
                    selectedClip={selectedClip}
                    disabled={Boolean(currentCompound)}
                  />

                  <div className="flex items-center gap-2 pt-1">
                    <span className="shrink-0 text-[11px] text-[var(--text-secondary)]">
                      合成モード
                    </span>
                    <select
                      aria-label="クリップ合成モード"
                      data-testid="inspector-clip-blend-mode-select"
                      disabled={!selectedClip || selectedTrack?.kind !== "video"}
                      value={selectedClip?.blendMode ?? "normal"}
                      onChange={(e) => {
                        if (!selectedClip || selectedTrack?.kind !== "video") return;
                        void studio.setClipBlendMode?.(
                          selectedClip.id,
                          e.target.value as TimelineBlendModeDto,
                        );
                      }}
                      className="h-[24px] min-w-0 flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[11px] text-[var(--text-primary)] outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      {TIMELINE_BLEND_MODE_OPTIONS.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <PrecisionSlider
                      label="切り抜き幅"
                      value={Math.round((transform.cropWidth ?? 1) * 100)}
                      min={20}
                      max={100}
                      step={1}
                      defaultValue={100}
                      precision={0}
                      unit="%"
                      disabled={!selectedClip}
                      onChange={(pct) => updateTransform({ cropWidth: pct / 100 })}
                    />
                    <PrecisionSlider
                      label="切り抜き高"
                      value={Math.round((transform.cropHeight ?? 1) * 100)}
                      min={20}
                      max={100}
                      step={1}
                      defaultValue={100}
                      precision={0}
                      unit="%"
                      disabled={!selectedClip}
                      onChange={(pct) => updateTransform({ cropHeight: pct / 100 })}
                    />
                  </div>

                  <div className="flex items-center gap-2 pt-1.5">
                    <span className="shrink-0 text-[11px] text-[var(--text-secondary)]">
                      トランジション
                    </span>
                    <select
                      aria-label="クリップトランジション"
                      disabled={!selectedClip}
                      value={effectiveTransitionStyleValue}
                      onChange={(e) => {
                        if (!selectedClip) return;
                        const val = e.target.value as "" | TransitionStyleId;
                        if (!val) {
                          proEditsStoreActions.setStyledTransition(selectedClip.id, null);
                          void studio.setSelectedClipTransition(null);
                          return;
                        }
                        const meta = findTransitionStyleMeta(val);
                        const durationMs =
                          selectedStyledTransition?.durationMs ??
                          selectedClip.transitionIn?.durationMs ??
                          meta.defaultDurationMs;
                        proEditsStoreActions.setStyledTransition(selectedClip.id, {
                          clipId: selectedClip.id,
                          style: val,
                          durationMs,
                          intensity: selectedStyledTransition?.intensity ?? 1.0,
                          colorHex: meta.supportsColor ? (meta.defaultColorHex ?? "#ffffff") : null,
                          angleDeg: meta.supportsAngle ? (meta.defaultAngleDeg ?? 35) : null,
                        });
                        void studio.setSelectedClipTransition({
                          kind: mapTransitionStyleToLegacyKind(val),
                          durationMs,
                        });
                      }}
                      className="h-[24px] min-w-0 flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[11px] text-[var(--text-primary)] outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      <option value="">なし</option>
                      {TRANSITION_STYLE_CATALOG.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}
            </div>

            {/* Speed Ramp / Retime (Per-Clip Persisted) */}
            <div
              data-testid="clip-speed-ramp-section"
              className="border-b border-[var(--border-subtle)]"
            >
              <button
                type="button"
                data-testid="clip-speed-ramp-toggle"
                aria-expanded={speedRampOpen}
                onClick={() => setSpeedRampOpen((o) => !o)}
                className="flex h-[26px] w-full items-center justify-between bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <span className="flex min-w-0 items-center gap-1">
                  {speedRampOpen ? (
                    <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <Gauge className="h-3 w-3 shrink-0 text-[var(--tone-amber-fg)]" />
                  <span className="truncate">スピードランプ / リタイム</span>
                  {hasActiveSpeedRamp && (
                    <span
                      aria-hidden="true"
                      data-testid="clip-speed-ramp-active-dot"
                      className="ml-0.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-ok)]"
                    />
                  )}
                </span>
                <span
                  data-testid="clip-speed-ramp-status-badge"
                  className="shrink-0 font-timecode text-[10px] font-normal text-[var(--text-muted)] tabular-nums"
                >
                  {speedRampStatusBadge}
                </span>
              </button>

              {speedRampOpen &&
                (!selectedClip || !selectedTrack || !activeSpeedRamp ? (
                  <p
                    data-testid="clip-speed-ramp-empty"
                    className="px-2.5 py-2.5 text-center text-[10px] text-[var(--text-muted)]"
                  >
                    スピードランプを設定するクリップをタイムラインから選択してください。
                  </p>
                ) : (
                  <div className="space-y-1.5 px-2 py-2">
                    <div className="flex items-center justify-between gap-2 px-0.5 text-[10px] text-[var(--text-muted)]">
                      <span className="truncate">対象クリップ: {selectedClip.name}</span>
                      <span
                        data-testid="clip-speed-ramp-clip-status"
                        className="shrink-0 text-[10px] text-[var(--text-secondary)]"
                      >
                        {activeSpeedRamp.applied
                          ? `リタイム適用済 (${formatSpeedMultiplier(activeSpeedRamp.lastEffectiveSpeed)})`
                          : isSpeedRampConfigActive(activeSpeedRamp.config)
                            ? "未適用（編集内容を保持中）"
                            : "クリップ個別保存"}
                      </span>
                    </div>
                    <SpeedRampPanel
                      key={selectedClip.id}
                      clipId={selectedClip.id}
                      sourceDurationMs={activeSpeedRamp.baseSourceDurationMs}
                      playheadOffsetMs={clipPlayheadOffsetMs}
                      config={activeSpeedRamp.config}
                      canUndo={speedRampHistory.canUndo}
                      canRedo={speedRampHistory.canRedo}
                      hasClipboard={speedRampClipboard !== null}
                      isSameClipboardSource={speedRampClipboard?.sourceClipId === selectedClip.id}
                      opsStatusMessage={speedRampOpsStatus}
                      onUndo={() => {
                        if (clipSpeedRampActions.undo(selectedClip.id)) {
                          setSpeedRampOpsStatus("速度カーブを元に戻しました。");
                        }
                      }}
                      onRedo={() => {
                        if (clipSpeedRampActions.redo(selectedClip.id)) {
                          setSpeedRampOpsStatus("速度カーブをやり直しました。");
                        }
                      }}
                      onCopyConfig={() => {
                        clipSpeedRampActions.copyClipConfig(
                          selectedClip.id,
                          activeSpeedRamp.baseSourceDurationMs,
                        );
                        setSpeedRampOpsStatus("このクリップの速度カーブをコピーしました。");
                      }}
                      onPasteConfig={() => {
                        const res = clipSpeedRampActions.pasteClipConfig(
                          selectedClip.id,
                          activeSpeedRamp.baseSourceDurationMs,
                        );
                        setSpeedRampOpsStatus(res.message);
                      }}
                      onChange={(nextConfig) => {
                        clipSpeedRampActions.setClipConfig(
                          selectedClip.id,
                          nextConfig,
                          activeSpeedRamp.baseSourceDurationMs,
                        );
                      }}
                      onApply={(_clipId, nextConfig) => {
                        void handleApplySpeedRamp(nextConfig);
                      }}
                      onSeekOffsetMs={(sourceTimeMs) => {
                        const targetPlayheadMs = computeTimelinePlayheadForSourceOffset(
                          selectedClip,
                          activeSpeedRamp,
                          sourceTimeMs,
                        );
                        studio.setPlayheadMs(targetPlayheadMs);
                      }}
                    />
                  </div>
                ))}
            </div>

            {/* Clip Color Grading */}
            <div className="border-b border-[var(--border-subtle)]">
              <button
                type="button"
                onClick={() => setGradeOpen((o) => !o)}
                className="flex h-[26px] w-full items-center gap-1 bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                {gradeOpen ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
                <span>クリップ色調補正</span>
              </button>

              {gradeOpen && (
                <div className="space-y-1 px-2.5 py-2">
                  <PrecisionSlider
                    label="露出 (EV)"
                    value={clipAdj.exposure ?? 0}
                    min={-3}
                    max={3}
                    step={0.05}
                    bipolar
                    precision={2}
                    disabled={!selectedClip}
                    onChange={(exposure) => updateClipGrade({ exposure })}
                  />
                  <PrecisionSlider
                    label="コントラスト"
                    value={clipAdj.contrast ?? 0}
                    min={-1}
                    max={1}
                    step={0.02}
                    bipolar
                    precision={2}
                    disabled={!selectedClip}
                    onChange={(contrast) => updateClipGrade({ contrast })}
                  />
                  <PrecisionSlider
                    label="シャドウ"
                    value={clipAdj.shadows ?? 0}
                    min={-1}
                    max={1}
                    step={0.02}
                    bipolar
                    precision={2}
                    disabled={!selectedClip}
                    onChange={(shadows) => updateClipGrade({ shadows })}
                  />
                  <PrecisionSlider
                    label="彩度"
                    value={clipAdj.saturation ?? 0}
                    min={-1}
                    max={1}
                    step={0.02}
                    bipolar
                    precision={2}
                    disabled={!selectedClip}
                    onChange={(saturation) => updateClipGrade({ saturation })}
                  />
                  <PrecisionSlider
                    label="色温度"
                    value={clipAdj.temperature ?? 0}
                    min={-1}
                    max={1}
                    step={0.02}
                    bipolar
                    precision={2}
                    disabled={!selectedClip}
                    onChange={(temperature) => updateClipGrade({ temperature })}
                  />
                </div>
              )}
            </div>

            {/* Transparent PNG Image Sequence (Issue #489) */}
            <ImageSequencePanel studio={studio} selectedClip={selectedClip} />

            {/* Audio Ducking Settings */}
            <div>
              <button
                type="button"
                onClick={() => setDuckingOpen((o) => !o)}
                className="flex h-[26px] w-full items-center justify-between bg-[var(--bg-surface)] px-2.5 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <span className="flex items-center gap-1">
                  {duckingOpen ? (
                    <ChevronDown className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5" />
                  )}
                  <span>BGM 自動ダッキング</span>
                </span>
                <span className="text-[10px] font-normal text-[var(--text-muted)] tabular-nums">
                  {timeline?.activeMixPreset === "music_only"
                    ? "音楽のみ解除"
                    : duckingRule.enabled
                      ? `${duckingRule.attenuationDb ?? -12}dB`
                      : "OFF"}
                </span>
              </button>

              {duckingOpen && (
                <div className="space-y-1.5 px-2.5 py-2">
                  <label className="flex items-center justify-between text-[11px]">
                    <span className="text-[var(--text-secondary)]">A2 現場音で A1 BGM を減衰</span>
                    <input
                      type="checkbox"
                      checked={duckingRule.enabled}
                      onChange={(e) =>
                        void studio.upsertDuckingRule({
                          ...duckingRule,
                          triggerTrackId: ambientTrackId,
                          targetTrackId: bgmTrackId,
                          enabled: e.target.checked,
                        })
                      }
                      className="accent-[var(--accent-focus)]"
                    />
                  </label>

                  <PrecisionSlider
                    label="減衰量"
                    value={duckingRule.attenuationDb ?? -12}
                    min={-24}
                    max={-1}
                    step={1}
                    defaultValue={-12}
                    precision={0}
                    unit="dB"
                    disabled={!duckingRule.enabled}
                    onChange={(attenuationDb) =>
                      void studio.upsertDuckingRule({
                        ...duckingRule,
                        triggerTrackId: ambientTrackId,
                        targetTrackId: bgmTrackId,
                        attenuationDb,
                      })
                    }
                  />
                </div>
              )}
            </div>
          </>
        )}
      </div>
      <CelTimesheetStudioModal
        open={celSheetOpen}
        onClose={() => setCelSheetOpen(false)}
        projectId={studio.project?.id ?? studio.timeline?.projectId ?? null}
      />
    </aside>
  );
}
