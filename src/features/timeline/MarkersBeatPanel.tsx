import {
  AlertTriangle,
  Bookmark,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ListVideo,
  Magnet,
  Music,
  Plus,
  Redo2,
  Search,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { isTextEntryFocusTarget } from "../../app/modalFocusGuards";
import { normalizeNumericDraftText } from "../../app/pointerImeGuards";
import { isImeComposingStudioKey } from "../../app/studioCanvasPointerGuards";
import { TempoBeatGridStudioPanel } from "./TempoBeatGridStudioPanel";
import {
  addMarker,
  type BeatGridConfig,
  clampBpm,
  clampSnapThresholdMs,
  computeBeatGridTicks,
  computeTapTempoBpm,
  DEFAULT_MARKER_COLOR,
  exportMarkersToCsv,
  filterMarkers,
  findNextMarker,
  findPrevMarker,
  formatMarkerTimecode,
  generateYoutubeChapters,
  getBeatIntervalMs,
  getMarkerColorMeta,
  MARKER_COLORS,
  MAX_BPM,
  MAX_SNAP_THRESHOLD_MS,
  type MarkerColor,
  MIN_BPM,
  MIN_SNAP_THRESHOLD_MS,
  normalizeBeatGridConfig,
  parseMarkersFromText,
  removeMarker,
  removeMarkersByIds,
  type SnapResult,
  shiftMarkersTime,
  snapMarkersToBeatGrid,
  snapTimeToMarkersAndBeats,
  TIME_SIGNATURE_OPTIONS,
  type TimelineMarker,
  type TimelineMarkerDraft,
  type TimelineMarkerPatch,
  type TimeSignatureNumerator,
  updateMarker,
} from "./timelineMarkersBeat";

export interface MarkersBeatPanelProps {
  readonly markers: readonly TimelineMarker[];
  readonly beatConfig: BeatGridConfig;
  readonly playheadMs: number;
  readonly totalDurationMs: number;
  readonly onChangeMarkers: (next: TimelineMarker[]) => void;
  readonly onChangeBeatConfig: (next: BeatGridConfig) => void;
  readonly onSeekMs: (timeMs: number) => void;
  readonly canUndo?: boolean;
  readonly canRedo?: boolean;
  readonly onUndo?: () => void;
  readonly onRedo?: () => void;
  readonly disabled?: boolean;
}

export interface MarkersBeatPanelActions {
  readonly addMarkerAtPlayhead: (
    options?: Partial<
      Pick<TimelineMarkerDraft, "color" | "name" | "note" | "isChapter" | "durationMs">
    >,
  ) => TimelineMarker;
  readonly updateMarker: (markerId: string, patch: TimelineMarkerPatch) => TimelineMarker[];
  readonly removeMarker: (markerId: string) => TimelineMarker[];
  readonly jumpToPrevMarker: () => TimelineMarker | null;
  readonly jumpToNextMarker: () => TimelineMarker | null;
  readonly seekToMarker: (markerId: string) => TimelineMarker | null;
  readonly toggleBeatGrid: () => BeatGridConfig;
  readonly setBpm: (bpm: number) => BeatGridConfig;
  readonly setOffsetMs: (offsetMs: number) => BeatGridConfig;
  readonly setTimeSignature: (numerator: TimeSignatureNumerator) => BeatGridConfig;
  readonly toggleSnapToBeat: () => BeatGridConfig;
  readonly toggleSnapToDownbeatsOnly: () => BeatGridConfig;
  readonly setSnapThresholdMs: (thresholdMs: number) => BeatGridConfig;
  readonly applyTapTempo: (tapTimestampsMs: readonly number[]) => number | null;
  readonly snapPlayhead: () => SnapResult;
}

/**
 * Cohesive studio command dispatcher shared by MarkersBeatPanel interactions and scenario tests.
 */
export function createMarkersBeatPanelActions(params: {
  readonly markers: readonly TimelineMarker[];
  readonly beatConfig: BeatGridConfig;
  readonly playheadMs: number;
  readonly totalDurationMs: number;
  readonly onChangeMarkers: (next: TimelineMarker[]) => void;
  readonly onChangeBeatConfig: (next: BeatGridConfig) => void;
  readonly onSeekMs: (timeMs: number) => void;
}): MarkersBeatPanelActions {
  const {
    markers,
    beatConfig,
    playheadMs,
    totalDurationMs,
    onChangeMarkers,
    onChangeBeatConfig,
    onSeekMs,
  } = params;
  const normalizedBeat = normalizeBeatGridConfig(beatConfig);

  return {
    addMarkerAtPlayhead(options) {
      const { markers: next, added } = addMarker(
        markers,
        {
          timeMs: playheadMs,
          color: options?.color ?? DEFAULT_MARKER_COLOR,
          name: options?.name,
          note: options?.note ?? "",
          isChapter: options?.isChapter ?? false,
          durationMs: options?.durationMs,
        },
        totalDurationMs,
      );
      onChangeMarkers(next);
      return added;
    },
    updateMarker(markerId, patch) {
      const next = updateMarker(markers, markerId, patch, totalDurationMs);
      onChangeMarkers(next);
      return next;
    },
    removeMarker(markerId) {
      const next = removeMarker(markers, markerId);
      onChangeMarkers(next);
      return next;
    },
    jumpToPrevMarker() {
      const target = findPrevMarker(markers, playheadMs);
      if (target) {
        onSeekMs(target.timeMs);
      }
      return target;
    },
    jumpToNextMarker() {
      const target = findNextMarker(markers, playheadMs);
      if (target) {
        onSeekMs(target.timeMs);
      }
      return target;
    },
    seekToMarker(markerId) {
      const target = markers.find((m) => m.id === markerId) ?? null;
      if (target) {
        onSeekMs(target.timeMs);
      }
      return target;
    },
    toggleBeatGrid() {
      const next: BeatGridConfig = {
        ...normalizedBeat,
        enabled: !normalizedBeat.enabled,
      };
      onChangeBeatConfig(next);
      return next;
    },
    setBpm(bpm) {
      const next: BeatGridConfig = {
        ...normalizedBeat,
        bpm: clampBpm(bpm),
      };
      onChangeBeatConfig(next);
      return next;
    },
    setOffsetMs(offsetMs) {
      const next: BeatGridConfig = {
        ...normalizedBeat,
        offsetMs: Number.isFinite(offsetMs) ? Math.round(offsetMs) : 0,
      };
      onChangeBeatConfig(next);
      return next;
    },
    setTimeSignature(numerator) {
      const next: BeatGridConfig = {
        ...normalizedBeat,
        timeSignatureNumerator: numerator,
      };
      onChangeBeatConfig(next);
      return next;
    },
    toggleSnapToBeat() {
      const next: BeatGridConfig = {
        ...normalizedBeat,
        snapToBeat: !normalizedBeat.snapToBeat,
      };
      onChangeBeatConfig(next);
      return next;
    },
    toggleSnapToDownbeatsOnly() {
      const next: BeatGridConfig = {
        ...normalizedBeat,
        snapToDownbeatsOnly: !normalizedBeat.snapToDownbeatsOnly,
      };
      onChangeBeatConfig(next);
      return next;
    },
    setSnapThresholdMs(thresholdMs) {
      const next: BeatGridConfig = {
        ...normalizedBeat,
        snapThresholdMs: clampSnapThresholdMs(thresholdMs),
      };
      onChangeBeatConfig(next);
      return next;
    },
    applyTapTempo(tapTimestampsMs) {
      const computed = computeTapTempoBpm(tapTimestampsMs);
      if (computed !== null) {
        onChangeBeatConfig({
          ...normalizedBeat,
          bpm: computed,
        });
      }
      return computed;
    },
    snapPlayhead() {
      const result = snapTimeToMarkersAndBeats(
        playheadMs,
        markers,
        normalizedBeat,
        totalDurationMs,
      );
      if (result.kind !== "none") {
        onSeekMs(result.snappedMs);
      }
      return result;
    },
  };
}

function isEditableEventTarget(target: EventTarget | null): boolean {
  return isTextEntryFocusTarget(target);
}

const DISABLED_BTN_CLS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const DISABLED_INPUT_CLS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

export function MarkersBeatPanel({
  markers,
  beatConfig,
  playheadMs,
  totalDurationMs,
  onChangeMarkers,
  onChangeBeatConfig,
  onSeekMs,
  canUndo: externalCanUndo,
  canRedo: externalCanRedo,
  onUndo: externalOnUndo,
  onRedo: externalOnRedo,
  disabled = false,
}: MarkersBeatPanelProps) {
  const [activeAddColor, setActiveAddColor] = useState<MarkerColor>(DEFAULT_MARKER_COLOR);
  const [selectedMarkerId, setSelectedMarkerId] = useState<string | null>(null);
  const [filterColors, setFilterColors] = useState<MarkerColor[]>([]);
  const [filterQuery, setFilterQuery] = useState("");
  const [chaptersOnly, setChaptersOnly] = useState(false);
  const [tapTimestamps, setTapTimestamps] = useState<number[]>([]);
  const [copiedChapters, setCopiedChapters] = useState(false);
  const [batchScope, setBatchScope] = useState<"filtered" | "all">("filtered");
  const [shiftDeltaDraft, setShiftDeltaDraft] = useState<number>(500);
  const [shiftDeltaDraftText, setShiftDeltaDraftText] = useState("500");
  const [ioDrawerOpen, setIoDrawerOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [opsStatus, setOpsStatus] = useState<{ ok: boolean; message: string } | null>(null);
  const [localPast, setLocalPast] = useState<(readonly TimelineMarker[])[]>([]);
  const [localFuture, setLocalFuture] = useState<(readonly TimelineMarker[])[]>([]);
  const [markerTimeDraft, setMarkerTimeDraft] = useState("");
  const [bpmDraft, setBpmDraft] = useState("");
  const [offsetDraft, setOffsetDraft] = useState("");
  const [snapThresholdDraft, setSnapThresholdDraft] = useState("");

  const mountedRef = useRef(true);
  const copyBusyRef = useRef(false);
  const skipMarkerTimeBlurRef = useRef(false);
  const skipShiftBlurRef = useRef(false);
  const skipBpmBlurRef = useRef(false);
  const skipOffsetBlurRef = useRef(false);
  const skipSnapBlurRef = useRef(false);
  const shiftInvalidOnBlurRef = useRef(false);
  const chaptersTextRef = useRef("");

  const usesExternalHistory = Boolean(externalOnUndo && externalOnRedo);
  const canUndo = usesExternalHistory ? Boolean(externalCanUndo) : localPast.length > 0;
  const canRedo = usesExternalHistory ? Boolean(externalCanRedo) : localFuture.length > 0;

  const commitMarkersWithHistory = useCallback(
    (next: TimelineMarker[]) => {
      if (!usesExternalHistory) {
        setLocalPast((prev) => [...prev.slice(-49), markers.map((m) => ({ ...m }))]);
        setLocalFuture([]);
      }
      onChangeMarkers(next);
    },
    [usesExternalHistory, markers, onChangeMarkers],
  );

  const handleUndo = () => {
    if (disabled) return;
    if (usesExternalHistory) {
      externalOnUndo?.();
      setOpsStatus({ ok: true, message: "直前のマーカー操作を元に戻しました。" });
      return;
    }
    if (localPast.length === 0) return;
    const previous = localPast[localPast.length - 1];
    setLocalPast((prev) => prev.slice(0, -1));
    setLocalFuture((prev) => [markers.map((m) => ({ ...m })), ...prev].slice(0, 50));
    onChangeMarkers(previous.map((m) => ({ ...m })));
    setOpsStatus({ ok: true, message: "直前のマーカー操作を元に戻しました。" });
  };

  const handleRedo = () => {
    if (disabled) return;
    if (usesExternalHistory) {
      externalOnRedo?.();
      setOpsStatus({ ok: true, message: "取り消したマーカー操作をやり直しました。" });
      return;
    }
    if (localFuture.length === 0) return;
    const next = localFuture[0];
    setLocalFuture((prev) => prev.slice(1));
    setLocalPast((prev) => [...prev.slice(-49), markers.map((m) => ({ ...m }))]);
    onChangeMarkers(next.map((m) => ({ ...m })));
    setOpsStatus({ ok: true, message: "取り消したマーカー操作をやり直しました。" });
  };

  const copyResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      copyBusyRef.current = false;
      if (copyResetTimerRef.current !== null) {
        clearTimeout(copyResetTimerRef.current);
      }
    };
  }, []);

  const liveBeatConfig = useMemo(() => normalizeBeatGridConfig(beatConfig), [beatConfig]);

  const actions = useMemo(
    () =>
      createMarkersBeatPanelActions({
        markers,
        beatConfig: liveBeatConfig,
        playheadMs,
        totalDurationMs,
        onChangeMarkers: commitMarkersWithHistory,
        onChangeBeatConfig,
        onSeekMs,
      }),
    [
      markers,
      liveBeatConfig,
      playheadMs,
      totalDurationMs,
      commitMarkersWithHistory,
      onChangeBeatConfig,
      onSeekMs,
    ],
  );

  const filteredMarkers = useMemo(
    () =>
      filterMarkers(markers, {
        colors: filterColors,
        query: filterQuery,
        chaptersOnly,
      }),
    [markers, filterColors, filterQuery, chaptersOnly],
  );

  const prevMarker = useMemo(() => findPrevMarker(markers, playheadMs), [markers, playheadMs]);
  const nextMarker = useMemo(() => findNextMarker(markers, playheadMs), [markers, playheadMs]);

  const beatTicks = useMemo(
    () => computeBeatGridTicks(liveBeatConfig, totalDurationMs),
    [liveBeatConfig, totalDurationMs],
  );
  const downbeatTickCount = useMemo(
    () => beatTicks.filter((tick) => tick.isDownbeat).length,
    [beatTicks],
  );

  const snapPreview = useMemo(
    () => snapTimeToMarkersAndBeats(playheadMs, markers, liveBeatConfig, totalDurationMs),
    [playheadMs, markers, liveBeatConfig, totalDurationMs],
  );

  const youtubeChapters = useMemo(
    () => generateYoutubeChapters(markers, totalDurationMs),
    [markers, totalDurationMs],
  );

  const beatIntervalMs = Math.round(getBeatIntervalMs(liveBeatConfig.bpm));
  const selectedMarker = useMemo(
    () => markers.find((m) => m.id === selectedMarkerId) ?? null,
    [markers, selectedMarkerId],
  );

  // Sync numeric drafts whenever external props, selection, or disabled state change
  const selectedMarkerTimeMs = selectedMarker?.timeMs ?? null;
  const prevMarkerSyncRef = useRef("");
  useEffect(() => {
    const key = `${selectedMarkerId ?? ""}:${selectedMarkerTimeMs ?? ""}:${disabled}`;
    if (prevMarkerSyncRef.current !== key) {
      prevMarkerSyncRef.current = key;
      setMarkerTimeDraft(selectedMarkerTimeMs === null ? "" : String(selectedMarkerTimeMs));
    }
  }, [selectedMarkerId, selectedMarkerTimeMs, disabled]);

  const prevBpmSyncRef = useRef("");
  useEffect(() => {
    const key = `${liveBeatConfig.bpm}:${disabled}`;
    if (prevBpmSyncRef.current !== key) {
      prevBpmSyncRef.current = key;
      setBpmDraft(String(liveBeatConfig.bpm));
    }
  }, [liveBeatConfig.bpm, disabled]);

  const prevOffsetSyncRef = useRef("");
  useEffect(() => {
    const key = `${liveBeatConfig.offsetMs}:${disabled}`;
    if (prevOffsetSyncRef.current !== key) {
      prevOffsetSyncRef.current = key;
      setOffsetDraft(String(liveBeatConfig.offsetMs));
    }
  }, [liveBeatConfig.offsetMs, disabled]);

  const prevSnapSyncRef = useRef("");
  useEffect(() => {
    const key = `${liveBeatConfig.snapThresholdMs}:${disabled}`;
    if (prevSnapSyncRef.current !== key) {
      prevSnapSyncRef.current = key;
      setSnapThresholdDraft(String(liveBeatConfig.snapThresholdMs));
    }
  }, [liveBeatConfig.snapThresholdMs, disabled]);

  const prevShiftSyncRef = useRef("");
  useEffect(() => {
    const key = `${shiftDeltaDraft}:${disabled}`;
    if (prevShiftSyncRef.current !== key) {
      prevShiftSyncRef.current = key;
      setShiftDeltaDraftText(String(shiftDeltaDraft));
    }
  }, [shiftDeltaDraft, disabled]);

  // Close inline editor when selected marker is deleted or filtered out
  useEffect(() => {
    if (selectedMarkerId && !filteredMarkers.some((m) => m.id === selectedMarkerId)) {
      setSelectedMarkerId(null);
    }
  }, [filteredMarkers, selectedMarkerId]);

  // Clear copied badge whenever chapter output changes
  chaptersTextRef.current = youtubeChapters.text;
  const prevChapterTextRef = useRef(youtubeChapters.text);
  useEffect(() => {
    if (prevChapterTextRef.current !== youtubeChapters.text) {
      prevChapterTextRef.current = youtubeChapters.text;
      setCopiedChapters(false);
    }
  }, [youtubeChapters.text]);

  const parseStrictInteger = (raw: string): number | null => {
    const normalized = normalizeNumericDraftText(raw);
    if (!/^[+-]?\d+$/.test(normalized)) return null;
    const parsed = Number.parseInt(normalized, 10);
    return Number.isFinite(parsed) ? parsed : null;
  };

  const parseStrictDecimal = (raw: string): number | null => {
    const normalized = normalizeNumericDraftText(raw);
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(normalized)) return null;
    const parsed = Number.parseFloat(normalized);
    return Number.isFinite(parsed) ? parsed : null;
  };

  const commitMarkerTimeDraft = (rawValue?: string) => {
    if (!selectedMarker) return;
    const parsed = parseStrictInteger(rawValue ?? markerTimeDraft);
    if (parsed === null) {
      setMarkerTimeDraft(String(selectedMarker.timeMs));
      return;
    }
    const maxMs = totalDurationMs > 0 ? totalDurationMs : Number.MAX_SAFE_INTEGER;
    const clamped = Math.max(0, Math.min(maxMs, parsed));
    setMarkerTimeDraft(String(clamped));
    if (clamped === selectedMarker.timeMs) return;
    actions.updateMarker(selectedMarker.id, { timeMs: clamped });
  };

  const commitShiftDraft = (rawValue?: string): number | null => {
    const parsed = parseStrictInteger(rawValue ?? shiftDeltaDraftText);
    if (parsed === null) {
      setShiftDeltaDraftText(String(shiftDeltaDraft));
      return null;
    }
    setShiftDeltaDraftText(String(parsed));
    if (parsed !== shiftDeltaDraft) {
      setShiftDeltaDraft(parsed);
    }
    return parsed;
  };

  const commitBpmDraft = (rawValue?: string) => {
    const parsed = parseStrictDecimal(rawValue ?? bpmDraft);
    if (parsed === null) {
      setBpmDraft(String(liveBeatConfig.bpm));
      return;
    }
    const clamped = clampBpm(parsed);
    setBpmDraft(String(clamped));
    if (clamped === liveBeatConfig.bpm) return;
    actions.setBpm(clamped);
  };

  const commitOffsetDraft = (rawValue?: string) => {
    const parsed = parseStrictInteger(rawValue ?? offsetDraft);
    if (parsed === null) {
      setOffsetDraft(String(liveBeatConfig.offsetMs));
      return;
    }
    setOffsetDraft(String(parsed));
    if (parsed === liveBeatConfig.offsetMs) return;
    actions.setOffsetMs(parsed);
  };

  const commitSnapThresholdDraft = (rawValue?: string) => {
    const parsed = parseStrictInteger(rawValue ?? snapThresholdDraft);
    if (parsed === null) {
      setSnapThresholdDraft(String(liveBeatConfig.snapThresholdMs));
      return;
    }
    const clamped = clampSnapThresholdMs(parsed);
    setSnapThresholdDraft(String(clamped));
    if (clamped === liveBeatConfig.snapThresholdMs) return;
    actions.setSnapThresholdMs(clamped);
  };

  const makeNumericDraftKeyDown =
    (skipRef: { current: boolean }, onCommit: (rawValue: string) => void, onCancel: () => void) =>
    (event: ReactKeyboardEvent<HTMLInputElement>) => {
      if (isImeComposingStudioKey(event)) return;
      if (event.key === "Enter") {
        if (event.repeat) return;
        event.preventDefault();
        event.stopPropagation();
        skipRef.current = true;
        onCommit(event.currentTarget.value);
        event.currentTarget.blur();
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        skipRef.current = true;
        onCancel();
        event.currentTarget.blur();
      }
    };

  const handlePlainTextKeyDown = (
    event: ReactKeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
  ) => {
    if (isImeComposingStudioKey(event)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      event.currentTarget.blur();
    }
  };

  const handleQuickAdd = () => {
    if (disabled) return;
    const added = actions.addMarkerAtPlayhead({ color: activeAddColor });
    setSelectedMarkerId(added.id);
  };

  const handlePanelKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (disabled || event.metaKey || event.ctrlKey || event.altKey) {
      return;
    }
    if (isImeComposingStudioKey(event)) {
      return;
    }
    if (isEditableEventTarget(event.target)) {
      return;
    }
    if (event.key === "Escape") {
      if (selectedMarkerId !== null) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) setSelectedMarkerId(null);
      } else if (ioDrawerOpen) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) setIoDrawerOpen(false);
      } else if (opsStatus !== null) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) setOpsStatus(null);
      }
      return;
    }
    if (event.repeat) {
      return;
    }
    if (event.key === "m" || event.key === "M") {
      event.preventDefault();
      handleQuickAdd();
    }
  };

  const handleToggleFilterColor = (color: MarkerColor) => {
    setFilterColors((prev) =>
      prev.includes(color) ? prev.filter((item) => item !== color) : [...prev, color],
    );
  };

  const handleTapTempo = () => {
    if (disabled) return;
    const now = Date.now();
    const nextTaps = [...tapTimestamps.slice(-11), now];
    setTapTimestamps(nextTaps);
    actions.applyTapTempo(nextTaps);
  };

  const handleCopyChapters = async () => {
    if (disabled || copyBusyRef.current || youtubeChapters.text.length === 0) return;
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      setCopiedChapters(false);
      setOpsStatus({ ok: false, message: "クリップボードへアクセスできませんでした。" });
      return;
    }
    const targetText = youtubeChapters.text;
    copyBusyRef.current = true;
    try {
      await navigator.clipboard.writeText(targetText);
      if (!mountedRef.current || chaptersTextRef.current !== targetText) return;
      setCopiedChapters(true);
      setOpsStatus({ ok: true, message: "YouTube チャプターをクリップボードへコピーしました。" });
      if (copyResetTimerRef.current !== null) {
        clearTimeout(copyResetTimerRef.current);
      }
      copyResetTimerRef.current = setTimeout(() => {
        if (mountedRef.current) {
          setCopiedChapters(false);
        }
      }, 1800);
    } catch (err) {
      if (!mountedRef.current) return;
      setCopiedChapters(false);
      setOpsStatus({
        ok: false,
        message:
          err instanceof Error
            ? `チャプターのコピーに失敗しました: ${err.message}`
            : "チャプターのコピーに失敗しました。",
      });
    } finally {
      copyBusyRef.current = false;
    }
  };

  const resolveBatchTargetIds = (): ReadonlySet<string> | null =>
    batchScope === "all" ? null : new Set(filteredMarkers.map((m) => m.id));

  const handleBatchShift = (deltaMs: number) => {
    if (disabled) return;
    const res = shiftMarkersTime(markers, resolveBatchTargetIds(), deltaMs, totalDurationMs);
    setOpsStatus({ ok: res.ok, message: res.messageJa });
    if (res.ok) {
      commitMarkersWithHistory(res.markers);
    }
  };

  const handleBatchShiftFromDraft = () => {
    if (disabled) return;
    if (shiftInvalidOnBlurRef.current) {
      shiftInvalidOnBlurRef.current = false;
      setOpsStatus({ ok: false, message: "シフト時間には整数を入力してください。" });
      return;
    }
    const parsed = commitShiftDraft();
    if (parsed === null) {
      setOpsStatus({ ok: false, message: "シフト時間には整数を入力してください。" });
      return;
    }
    handleBatchShift(parsed);
  };

  const handleBatchSnap = () => {
    if (disabled) return;
    const res = snapMarkersToBeatGrid(
      markers,
      resolveBatchTargetIds(),
      liveBeatConfig,
      totalDurationMs,
    );
    setOpsStatus({ ok: res.ok, message: res.messageJa });
    if (res.ok) {
      commitMarkersWithHistory(res.markers);
    }
  };

  const handleBatchDeleteFiltered = () => {
    if (disabled || filteredMarkers.length === 0) return;
    const targetIds = new Set(filteredMarkers.map((m) => m.id));
    const { markers: next, removedCount } = removeMarkersByIds(markers, targetIds);
    if (removedCount === 0) return;
    if (selectedMarkerId && targetIds.has(selectedMarkerId)) {
      setSelectedMarkerId(null);
    }
    commitMarkersWithHistory(next);
    setOpsStatus({
      ok: true,
      message: `表示中のマーカー ${removedCount} 件を削除しました（「戻す」で復元できます）。`,
    });
  };

  const handleBatchImport = () => {
    if (disabled) return;
    const res = parseMarkersFromText(importText, {
      existingMarkers: markers,
      totalDurationMs,
      defaultColor: activeAddColor,
      treatYoutubeAsChapters: true,
    });
    setOpsStatus({ ok: res.ok, message: res.messageJa });
    if (res.addedCount > 0) {
      commitMarkersWithHistory(res.markers);
    }
  };

  const handleShowCsvExport = () => {
    if (disabled) return;
    const csv = exportMarkersToCsv(markers);
    setImportText(csv);
    setIoDrawerOpen(true);
    setOpsStatus({ ok: true, message: `CSV データ（${markers.length} 件）を生成しました。` });
  };

  const handleCopyCsv = async () => {
    if (disabled || copyBusyRef.current) return;
    const csv = exportMarkersToCsv(markers);
    setImportText(csv);
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      setOpsStatus({ ok: false, message: "クリップボードへアクセスできませんでした。" });
      return;
    }
    copyBusyRef.current = true;
    try {
      await navigator.clipboard.writeText(csv);
      if (!mountedRef.current) return;
      setOpsStatus({
        ok: true,
        message: `CSV（${markers.length} 件）をクリップボードへコピーしました。`,
      });
    } catch (err) {
      if (!mountedRef.current) return;
      setOpsStatus({
        ok: false,
        message:
          err instanceof Error
            ? `CSV のコピーに失敗しました: ${err.message}`
            : "CSV のコピーに失敗しました。",
      });
    } finally {
      copyBusyRef.current = false;
    }
  };

  return (
    <section
      data-testid="markers-beat-panel"
      aria-label="タイムラインマーカー・ビートグリッド・YouTube チャプターパネル"
      tabIndex={-1}
      onKeyDown={handlePanelKeyDown}
      className="space-y-2.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5 text-[11px] text-[var(--text-primary)] outline-none"
    >
      {/* Top Studio Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Bookmark className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
          <span className="truncate font-semibold tracking-tight text-[var(--text-primary)]">
            マーカー / ビート同期
          </span>
          <span
            data-testid="markers-count-badge"
            className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[var(--text-secondary)]"
          >
            {markers.length} 件
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            disabled={disabled || !canUndo}
            data-testid="marker-undo-btn"
            title="直前のマーカー操作を元に戻す"
            aria-label="マーカー操作を元に戻す"
            onClick={handleUndo}
            className={`flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLS}`}
          >
            <Undo2 className="h-3 w-3" />
          </button>
          <button
            type="button"
            disabled={disabled || !canRedo}
            data-testid="marker-redo-btn"
            title="取り消したマーカー操作をやり直す"
            aria-label="マーカー操作をやり直す"
            onClick={handleRedo}
            className={`flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLS}`}
          >
            <Redo2 className="h-3 w-3" />
          </button>
          <span
            data-testid="markers-playhead-readout"
            className="whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[var(--text-secondary)]"
          >
            {formatMarkerTimecode(playheadMs)}
          </span>
          <button
            type="button"
            disabled={disabled || prevMarker === null}
            data-testid="marker-jump-prev"
            title={prevMarker ? `前のマーカーへ移動: ${prevMarker.name}` : "前のマーカーなし"}
            onClick={() => actions.jumpToPrevMarker()}
            className={`flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLS}`}
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={disabled || nextMarker === null}
            data-testid="marker-jump-next"
            title={nextMarker ? `次のマーカーへ移動: ${nextMarker.name}` : "次のマーカーなし"}
            onClick={() => actions.jumpToNextMarker()}
            className={`flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLS}`}
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Quick Add Marker Bar (8 DaVinci Resolve Colors + Shortcut M) */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <fieldset
            data-testid="marker-add-color-picker"
            className="m-0 flex flex-wrap items-center gap-1 border-0 p-0"
            aria-label="追加するマーカー色"
          >
            {MARKER_COLORS.map((colorMeta) => {
              const selected = activeAddColor === colorMeta.id;
              return (
                <button
                  key={colorMeta.id}
                  type="button"
                  disabled={disabled}
                  aria-pressed={selected}
                  data-marker-add-color={colorMeta.id}
                  title={`マーカー色: ${colorMeta.label}`}
                  onClick={() => {
                    if (selected) return;
                    setActiveAddColor(colorMeta.id);
                  }}
                  className={`flex h-4 w-4 items-center justify-center rounded-full border transition-transform disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:opacity-100 disabled:ring-0 ${
                    selected
                      ? "scale-110 border-[var(--text-primary)] ring-1 ring-[var(--accent-focus)]"
                      : "border-[var(--border-default)] hover:border-[var(--text-primary)]"
                  }`}
                  style={{
                    backgroundColor: disabled ? "var(--select-bg-disabled)" : colorMeta.hex,
                  }}
                />
              );
            })}
          </fieldset>

          <button
            type="button"
            disabled={disabled}
            data-testid="marker-quick-add"
            onClick={handleQuickAdd}
            className={`flex h-[24px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--tone-blue-bg-hover)] ${DISABLED_BTN_CLS}`}
          >
            <Plus className="h-3 w-3 shrink-0" />
            <span>マーカー追加</span>
            <kbd className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 font-mono text-[10px] text-[var(--text-secondary)]">
              M
            </kbd>
          </button>
        </div>

        {/* Search & Filter Row */}
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <label className="relative flex min-w-[120px] flex-1 items-center">
            <Search className="pointer-events-none absolute left-1.5 h-3 w-3 text-[var(--text-muted)]" />
            <input
              type="text"
              disabled={disabled}
              value={filterQuery}
              onChange={(event) => setFilterQuery(event.target.value)}
              onKeyDown={(event) => {
                if (isImeComposingStudioKey(event)) return;
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  if (event.repeat) return;
                  if (filterQuery) {
                    setFilterQuery("");
                  } else {
                    event.currentTarget.blur();
                  }
                }
              }}
              data-testid="marker-filter-query"
              placeholder="名前・メモで検索..."
              className={`h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-6 pr-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_INPUT_CLS}`}
            />
          </label>

          <button
            type="button"
            disabled={disabled}
            data-testid="marker-filter-chapters-only"
            aria-pressed={chaptersOnly}
            onClick={() => setChaptersOnly((prev) => !prev)}
            className={`h-[22px] whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors ${DISABLED_BTN_CLS} ${
              chaptersOnly
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            チャプターのみ
          </button>
        </div>

        <div data-testid="marker-filter-colors" className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            disabled={disabled}
            aria-pressed={filterColors.length === 0}
            onClick={() => {
              if (filterColors.length === 0) return;
              setFilterColors([]);
            }}
            className={`h-[20px] whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] ${DISABLED_BTN_CLS} ${
              filterColors.length === 0
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            全色
          </button>
          {MARKER_COLORS.map((colorMeta) => {
            const active = filterColors.includes(colorMeta.id);
            return (
              <button
                key={colorMeta.id}
                type="button"
                disabled={disabled}
                aria-pressed={active}
                data-marker-filter-color={colorMeta.id}
                title={`${colorMeta.label} で絞り込み`}
                onClick={() => handleToggleFilterColor(colorMeta.id)}
                className={`h-3.5 w-3.5 rounded-[2px] border transition-transform disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:opacity-100 disabled:ring-0 ${
                  active
                    ? "scale-110 border-[var(--text-primary)] ring-1 ring-[var(--accent-focus)]"
                    : "border-[var(--border-default)] hover:border-[var(--text-primary)]"
                }`}
                style={{
                  backgroundColor: disabled ? "var(--select-bg-disabled)" : colorMeta.hex,
                }}
              />
            );
          })}
        </div>
      </div>

      {/* Marker Index List & Inline Editor */}
      <div
        data-testid="markers-list"
        className="max-h-[210px] space-y-1 overflow-y-auto rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5"
      >
        {filteredMarkers.length === 0 ? (
          <div
            data-testid="markers-empty-state"
            className="py-4 text-center text-[10px] text-[var(--text-muted)]"
          >
            {markers.length === 0
              ? "マーカーがありません。「マーカー追加 (M)」で再生位置に配置できます。"
              : "条件に一致するマーカーがありません。"}
          </div>
        ) : (
          filteredMarkers.map((marker) => {
            const colorMeta = getMarkerColorMeta(marker.color);
            const isSelected = selectedMarker?.id === marker.id;
            return (
              <div
                key={marker.id}
                data-marker-id={marker.id}
                data-marker-color={marker.color}
                className={`rounded-[2px] border transition-colors ${
                  isSelected
                    ? "border-[var(--accent-focus)] bg-[var(--bg-panel)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-panel)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <div className="flex items-center gap-1.5 px-1.5 py-1">
                  <span
                    className="h-3.5 w-1 shrink-0 rounded-[1px]"
                    style={{ backgroundColor: colorMeta.hex }}
                    aria-hidden="true"
                  />
                  <button
                    type="button"
                    disabled={disabled}
                    data-marker-seek={marker.id}
                    onClick={() => {
                      actions.seekToMarker(marker.id);
                      setSelectedMarkerId(marker.id);
                    }}
                    className="shrink-0 font-mono text-[10px] tabular-nums text-[var(--tone-blue-fg)] hover:underline disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] disabled:no-underline"
                  >
                    {formatMarkerTimecode(marker.timeMs)}
                  </button>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() =>
                      setSelectedMarkerId((prev) => (prev === marker.id ? null : marker.id))
                    }
                    className="min-w-0 flex-1 truncate text-left text-[10px] font-medium text-[var(--text-primary)] disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)]"
                  >
                    {marker.name || "(無題マーカー)"}
                  </button>
                  {marker.isChapter && (
                    <span className="shrink-0 rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1 font-mono text-[10px] font-semibold text-[var(--tone-emerald-fg)]">
                      CH
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={disabled}
                    data-marker-remove={marker.id}
                    aria-label={`${marker.name || "マーカー"}を削除`}
                    onClick={() => {
                      actions.removeMarker(marker.id);
                      if (selectedMarkerId === marker.id) {
                        setSelectedMarkerId(null);
                      }
                    }}
                    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] border border-transparent text-[var(--text-muted)] hover:bg-[var(--bg-active)] hover:text-[var(--btn-danger-fg)] ${DISABLED_BTN_CLS}`}
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>

                {marker.note && !isSelected && (
                  <p className="truncate px-3 pb-1 text-[10px] text-[var(--text-secondary)]">
                    {marker.note}
                  </p>
                )}

                {isSelected && (
                  <div
                    data-testid="marker-inline-editor"
                    className="space-y-1.5 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
                  >
                    <div className="flex flex-wrap items-center gap-1">
                      {MARKER_COLORS.map((swatch) => (
                        <button
                          key={swatch.id}
                          type="button"
                          disabled={disabled}
                          aria-label={`色を${swatch.label}に変更`}
                          aria-pressed={marker.color === swatch.id}
                          onClick={() => {
                            if (marker.color === swatch.id) return;
                            actions.updateMarker(marker.id, { color: swatch.id });
                          }}
                          className={`h-3.5 w-3.5 rounded-full border disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:opacity-100 disabled:ring-0 ${
                            marker.color === swatch.id
                              ? "border-[var(--text-primary)] ring-1 ring-[var(--accent-focus)]"
                              : "border-[var(--border-default)] hover:border-[var(--text-primary)]"
                          }`}
                          style={{
                            backgroundColor: disabled ? "var(--select-bg-disabled)" : swatch.hex,
                          }}
                        />
                      ))}
                    </div>

                    <div className="grid grid-cols-1 gap-1.5 min-[300px]:grid-cols-2">
                      <label className="space-y-0.5">
                        <span className="text-[10px] text-[var(--text-secondary)]">マーカー名</span>
                        <input
                          type="text"
                          disabled={disabled}
                          value={marker.name}
                          data-testid="marker-edit-name"
                          onChange={(event) =>
                            actions.updateMarker(marker.id, { name: event.target.value })
                          }
                          onKeyDown={handlePlainTextKeyDown}
                          className={`h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_INPUT_CLS}`}
                        />
                      </label>
                      <label className="space-y-0.5">
                        <span className="text-[10px] text-[var(--text-secondary)]">位置 (ms)</span>
                        <input
                          type="text"
                          inputMode="numeric"
                          disabled={disabled}
                          value={markerTimeDraft}
                          data-testid="marker-edit-time"
                          onChange={(event) => {
                            skipMarkerTimeBlurRef.current = false;
                            setMarkerTimeDraft(event.target.value);
                          }}
                          onBlur={(event) => {
                            if (skipMarkerTimeBlurRef.current) {
                              skipMarkerTimeBlurRef.current = false;
                              return;
                            }
                            commitMarkerTimeDraft(event.currentTarget.value);
                          }}
                          onKeyDown={makeNumericDraftKeyDown(
                            skipMarkerTimeBlurRef,
                            commitMarkerTimeDraft,
                            () => setMarkerTimeDraft(String(marker.timeMs)),
                          )}
                          className={`h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 font-mono text-[10px] tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_INPUT_CLS}`}
                        />
                      </label>
                    </div>

                    <label className="block space-y-0.5">
                      <span className="text-[10px] text-[var(--text-secondary)]">メモ</span>
                      <input
                        type="text"
                        disabled={disabled}
                        value={marker.note}
                        data-testid="marker-edit-note"
                        placeholder="カット指示・修正メモなど..."
                        onChange={(event) =>
                          actions.updateMarker(marker.id, { note: event.target.value })
                        }
                        onKeyDown={handlePlainTextKeyDown}
                        className={`h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_INPUT_CLS}`}
                      />
                    </label>

                    <label className="flex cursor-pointer items-center gap-1.5 text-[10px] text-[var(--text-secondary)]">
                      <input
                        type="checkbox"
                        disabled={disabled}
                        checked={marker.isChapter}
                        data-testid="marker-edit-chapter"
                        onChange={(event) =>
                          actions.updateMarker(marker.id, { isChapter: event.target.checked })
                        }
                        className="h-3 w-3 accent-[var(--accent-focus)] disabled:cursor-not-allowed"
                      />
                      <span>YouTube チャプターとして出力する</span>
                    </label>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Batch Operations: Shift / Snap / Bulk Delete / Import & CSV Export */}
      <div
        data-testid="markers-batch-ops-section"
        className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2"
      >
        <div className="flex flex-wrap items-center justify-between gap-1">
          <div className="flex flex-wrap items-center gap-1">
            <span className="text-[10px] font-medium text-[var(--text-secondary)]">一括操作</span>
            <button
              type="button"
              disabled={disabled}
              data-testid="marker-batch-scope-toggle"
              aria-pressed={batchScope === "all"}
              onClick={() => setBatchScope((prev) => (prev === "filtered" ? "all" : "filtered"))}
              className={`h-[20px] whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLS}`}
            >
              対象:{" "}
              {batchScope === "filtered"
                ? `表示中(${filteredMarkers.length})`
                : `全件(${markers.length})`}
            </button>
          </div>
          <button
            type="button"
            disabled={disabled}
            data-testid="marker-batch-io-toggle"
            aria-expanded={ioDrawerOpen}
            onClick={() => setIoDrawerOpen((prev) => !prev)}
            className={`flex h-[20px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLS}`}
          >
            <Upload className="h-2.5 w-2.5 shrink-0" />
            <span>取込 / CSV</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            disabled={disabled || markers.length === 0}
            data-testid="marker-shift-minus-btn"
            onClick={() => handleBatchShift(-500)}
            className={`h-[22px] whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 font-mono text-[10px] tabular-nums text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLS}`}
          >
            -500ms
          </button>
          <button
            type="button"
            disabled={disabled || markers.length === 0}
            data-testid="marker-shift-plus-btn"
            onClick={() => handleBatchShift(500)}
            className={`h-[22px] whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 font-mono text-[10px] tabular-nums text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLS}`}
          >
            +500ms
          </button>
          <input
            type="text"
            inputMode="numeric"
            disabled={disabled}
            data-testid="marker-shift-input"
            aria-label="一括シフト時間 (ms)"
            value={shiftDeltaDraftText}
            onChange={(e) => {
              skipShiftBlurRef.current = false;
              shiftInvalidOnBlurRef.current = false;
              setShiftDeltaDraftText(e.target.value);
            }}
            onBlur={(e) => {
              if (skipShiftBlurRef.current) {
                skipShiftBlurRef.current = false;
                return;
              }
              const parsed = commitShiftDraft(e.currentTarget.value);
              shiftInvalidOnBlurRef.current = parsed === null;
            }}
            onKeyDown={makeNumericDraftKeyDown(
              skipShiftBlurRef,
              (val) => {
                commitShiftDraft(val);
              },
              () => setShiftDeltaDraftText(String(shiftDeltaDraft)),
            )}
            className={`h-[22px] w-16 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 text-right font-mono text-[10px] tabular-nums text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] ${DISABLED_INPUT_CLS}`}
          />
          <button
            type="button"
            disabled={disabled || markers.length === 0}
            data-testid="marker-shift-apply-btn"
            onClick={handleBatchShiftFromDraft}
            className={`h-[22px] whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--tone-blue-bg-hover)] ${DISABLED_BTN_CLS}`}
          >
            シフト
          </button>
          <button
            type="button"
            disabled={disabled || markers.length === 0}
            data-testid="marker-batch-snap-btn"
            onClick={handleBatchSnap}
            className={`flex h-[22px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLS}`}
          >
            <Magnet className="h-2.5 w-2.5 shrink-0" />
            拍揃え
          </button>
          <button
            type="button"
            disabled={disabled || filteredMarkers.length === 0}
            data-testid="marker-batch-delete-btn"
            onClick={handleBatchDeleteFiltered}
            className={`ml-auto flex h-[22px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 text-[10px] font-medium text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] ${DISABLED_BTN_CLS}`}
          >
            <Trash2 className="h-2.5 w-2.5 shrink-0" />
            表示中削除
          </button>
        </div>

        {ioDrawerOpen && (
          <div
            data-testid="markers-import-export-drawer"
            className="space-y-1.5 border-t border-[var(--border-subtle)] pt-1.5"
          >
            <textarea
              data-testid="marker-import-textarea"
              disabled={disabled}
              aria-label="YouTube チャプターまたは CSV テキスト"
              rows={3}
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              onKeyDown={handlePlainTextKeyDown}
              placeholder={"00:00 オープニング\n00:25 本編\nまたは CSV 行を貼り付け"}
              className={`w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_INPUT_CLS}`}
            />
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                disabled={disabled}
                data-testid="marker-import-submit-btn"
                onClick={handleBatchImport}
                className={`flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--tone-blue-bg-hover)] ${DISABLED_BTN_CLS}`}
              >
                <Upload className="h-2.5 w-2.5 shrink-0" />
                一括取込
              </button>
              <button
                type="button"
                disabled={disabled || markers.length === 0}
                data-testid="marker-export-csv-btn"
                onClick={handleShowCsvExport}
                className={`flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLS}`}
              >
                <Download className="h-2.5 w-2.5 shrink-0" />
                CSV生成
              </button>
              <button
                type="button"
                disabled={disabled || markers.length === 0}
                data-testid="marker-copy-csv-btn"
                onClick={() => void handleCopyCsv()}
                className={`flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLS}`}
              >
                <Copy className="h-2.5 w-2.5 shrink-0" />
                CSVコピー
              </button>
            </div>
          </div>
        )}

        {opsStatus && (
          <p
            role={opsStatus.ok ? "status" : "alert"}
            data-testid="markers-ops-status"
            className={`rounded-[2px] border px-1.5 py-1 text-[10px] leading-snug ${
              opsStatus.ok
                ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                : "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
            }`}
          >
            {opsStatus.message}
          </p>
        )}
      </div>

      {/* BPM Beat-Sync Grid Section */}
      <div
        data-testid="beat-grid-section"
        className="space-y-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Music className="h-3.5 w-3.5 shrink-0 text-[var(--tone-emerald-fg)]" />
            <span className="font-semibold text-[var(--text-primary)]">BPM ビートグリッド</span>
          </div>
          <button
            type="button"
            disabled={disabled}
            data-testid="beat-grid-enable-toggle"
            aria-pressed={liveBeatConfig.enabled}
            onClick={() => actions.toggleBeatGrid()}
            className={`h-[20px] whitespace-nowrap rounded-[2px] border px-2 text-[10px] font-semibold transition-colors ${DISABLED_BTN_CLS} ${
              liveBeatConfig.enabled
                ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            {liveBeatConfig.enabled ? "ON" : "OFF"}
          </button>
        </div>

        <div className="grid grid-cols-1 gap-1.5 min-[320px]:grid-cols-3">
          <label className="space-y-0.5">
            <span className="block text-[10px] text-[var(--text-secondary)]">
              BPM ({MIN_BPM}-{MAX_BPM})
            </span>
            <input
              type="text"
              inputMode="decimal"
              disabled={disabled}
              value={bpmDraft}
              data-testid="beat-bpm-input"
              onChange={(event) => {
                skipBpmBlurRef.current = false;
                setBpmDraft(event.target.value);
              }}
              onBlur={(event) => {
                if (skipBpmBlurRef.current) {
                  skipBpmBlurRef.current = false;
                  return;
                }
                commitBpmDraft(event.currentTarget.value);
              }}
              onKeyDown={makeNumericDraftKeyDown(skipBpmBlurRef, commitBpmDraft, () =>
                setBpmDraft(String(liveBeatConfig.bpm)),
              )}
              className={`h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 font-mono text-[10px] tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_INPUT_CLS}`}
            />
          </label>

          <label className="space-y-0.5">
            <span className="block text-[10px] text-[var(--text-secondary)]">
              開始オフセット (ms)
            </span>
            <input
              type="text"
              inputMode="numeric"
              disabled={disabled}
              value={offsetDraft}
              data-testid="beat-offset-input"
              onChange={(event) => {
                skipOffsetBlurRef.current = false;
                setOffsetDraft(event.target.value);
              }}
              onBlur={(event) => {
                if (skipOffsetBlurRef.current) {
                  skipOffsetBlurRef.current = false;
                  return;
                }
                commitOffsetDraft(event.currentTarget.value);
              }}
              onKeyDown={makeNumericDraftKeyDown(skipOffsetBlurRef, commitOffsetDraft, () =>
                setOffsetDraft(String(liveBeatConfig.offsetMs)),
              )}
              className={`h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 font-mono text-[10px] tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_INPUT_CLS}`}
            />
          </label>

          <div className="flex flex-col justify-end">
            <button
              type="button"
              disabled={disabled}
              data-testid="beat-tap-tempo"
              onClick={handleTapTempo}
              className={`h-[22px] w-full whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLS}`}
            >
              タップ計測{tapTimestamps.length > 0 ? ` (${tapTimestamps.length})` : ""}
            </button>
          </div>
        </div>

        {/* Time Signature & Snap Controls */}
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <fieldset
            data-testid="beat-time-signature-group"
            className="m-0 flex flex-wrap items-center gap-1 border-0 p-0"
            aria-label="拍子"
          >
            {TIME_SIGNATURE_OPTIONS.map((option) => {
              const active = liveBeatConfig.timeSignatureNumerator === option.numerator;
              return (
                <button
                  key={option.numerator}
                  type="button"
                  disabled={disabled}
                  data-time-signature={option.label}
                  aria-pressed={active}
                  onClick={() => {
                    if (active) return;
                    actions.setTimeSignature(option.numerator);
                  }}
                  className={`h-[20px] whitespace-nowrap rounded-[2px] border px-1.5 font-mono text-[10px] font-semibold transition-colors ${DISABLED_BTN_CLS} ${
                    active
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {option.label}
                </button>
              );
            })}
          </fieldset>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={disabled}
              data-testid="beat-snap-toggle"
              aria-pressed={liveBeatConfig.snapToBeat}
              onClick={() => actions.toggleSnapToBeat()}
              className={`flex h-[20px] items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors ${DISABLED_BTN_CLS} ${
                liveBeatConfig.snapToBeat
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
              }`}
            >
              <Magnet className="h-2.5 w-2.5 shrink-0" />
              <span>拍スナップ</span>
            </button>
            <button
              type="button"
              disabled={disabled}
              data-testid="beat-downbeats-only-toggle"
              aria-pressed={Boolean(liveBeatConfig.snapToDownbeatsOnly)}
              title="ON にすると小節の頭（1拍目）のみ表示・スナップします"
              onClick={() => actions.toggleSnapToDownbeatsOnly()}
              className={`h-[20px] whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors ${DISABLED_BTN_CLS} ${
                liveBeatConfig.snapToDownbeatsOnly
                  ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              {liveBeatConfig.snapToDownbeatsOnly ? "小節の頭のみ" : "すべての表拍"}
            </button>
            <label className="flex items-center gap-1 text-[10px] text-[var(--text-secondary)]">
              <span>幅</span>
              <input
                type="text"
                inputMode="numeric"
                disabled={disabled}
                aria-label={`拍スナップ幅 (${MIN_SNAP_THRESHOLD_MS}-${MAX_SNAP_THRESHOLD_MS}ms)`}
                value={snapThresholdDraft}
                data-testid="beat-snap-threshold"
                onChange={(event) => {
                  skipSnapBlurRef.current = false;
                  setSnapThresholdDraft(event.target.value);
                }}
                onBlur={(event) => {
                  if (skipSnapBlurRef.current) {
                    skipSnapBlurRef.current = false;
                    return;
                  }
                  commitSnapThresholdDraft(event.currentTarget.value);
                }}
                onKeyDown={makeNumericDraftKeyDown(skipSnapBlurRef, commitSnapThresholdDraft, () =>
                  setSnapThresholdDraft(String(liveBeatConfig.snapThresholdMs)),
                )}
                className={`h-[20px] w-[48px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 font-mono text-[10px] tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none ${DISABLED_INPUT_CLS}`}
              />
              <span>ms</span>
            </label>
          </div>
        </div>

        {/* Live Telemetry & Snap Target */}
        <div
          data-testid="beat-grid-telemetry"
          className="flex flex-wrap items-center justify-between gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1 font-mono text-[10px] tabular-nums text-[var(--text-secondary)]"
        >
          <span>
            {liveBeatConfig.bpm} BPM · {beatIntervalMs}ms/拍 ·{" "}
            {liveBeatConfig.enabled
              ? liveBeatConfig.snapToDownbeatsOnly
                ? `小節の頭 ${downbeatTickCount} 点`
                : `${beatTicks.length} 拍 (${downbeatTickCount} 小節)`
              : "グリッド停止中"}
          </span>
          <button
            type="button"
            disabled={disabled || snapPreview.kind === "none"}
            data-testid="beat-snap-playhead-now"
            onClick={() => actions.snapPlayhead()}
            className="text-[var(--tone-blue-fg)] hover:underline disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] disabled:no-underline"
          >
            {snapPreview.kind === "none"
              ? "スナップ圏外"
              : `吸着: ${snapPreview.label ?? formatMarkerTimecode(snapPreview.snappedMs)}`}
          </button>
        </div>
      </div>

      {/* YouTube Chapters Generator & Validation Preview */}
      <div
        data-testid="youtube-chapters-section"
        className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <ListVideo className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
            <span className="font-semibold text-[var(--text-primary)]">YouTube チャプター</span>
            <span
              data-testid="youtube-chapters-status"
              className={`whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${
                youtubeChapters.isValid
                  ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                  : "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
              }`}
            >
              {youtubeChapters.isValid
                ? `準拠 (${youtubeChapters.chapters.length}件)`
                : `要確認 (${youtubeChapters.warnings.length})`}
            </span>
          </div>

          <button
            type="button"
            disabled={disabled || youtubeChapters.text.length === 0}
            data-testid="youtube-chapters-copy"
            onClick={() => void handleCopyChapters()}
            className={`flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] ${DISABLED_BTN_CLS}`}
          >
            {copiedChapters ? (
              <>
                <Check className="h-3 w-3 shrink-0 text-[var(--tone-emerald-fg)]" />
                <span>コピー済み</span>
              </>
            ) : (
              <>
                <Copy className="h-3 w-3 shrink-0" />
                <span>コピー</span>
              </>
            )}
          </button>
        </div>

        {youtubeChapters.warnings.length > 0 && (
          <ul
            role="status"
            data-testid="youtube-chapters-warnings"
            className="space-y-1 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] p-1.5 text-[10px] text-[var(--tone-amber-fg)]"
          >
            {youtubeChapters.warnings.map((warning) => (
              <li key={warning} className="flex items-start gap-1">
                <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                <span>{warning}</span>
              </li>
            ))}
          </ul>
        )}

        <pre
          data-testid="youtube-chapters-preview"
          className="max-h-[110px] overflow-y-auto whitespace-pre-wrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 font-mono text-[10px] tabular-nums text-[var(--text-secondary)]"
        >
          {youtubeChapters.text || "チャプター対象のマーカーを設定すると目次が生成されます。"}
        </pre>
      </div>

      <TempoBeatGridStudioPanel disabled={disabled} />
    </section>
  );
}
