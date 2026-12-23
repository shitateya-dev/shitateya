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
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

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
  const [ioDrawerOpen, setIoDrawerOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [opsStatus, setOpsStatus] = useState<{ ok: boolean; message: string } | null>(null);
  const [localPast, setLocalPast] = useState<(readonly TimelineMarker[])[]>([]);
  const [localFuture, setLocalFuture] = useState<(readonly TimelineMarker[])[]>([]);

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
    return () => {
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

  const handleQuickAdd = () => {
    if (disabled) return;
    const added = actions.addMarkerAtPlayhead({ color: activeAddColor });
    setSelectedMarkerId(added.id);
  };

  const handlePanelKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (disabled || event.metaKey || event.ctrlKey || event.altKey) {
      return;
    }
    if (isEditableEventTarget(event.target)) {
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

  const handleCopyChapters = () => {
    if (disabled || youtubeChapters.text.length === 0) return;
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(youtubeChapters.text);
    }
    setCopiedChapters(true);
    if (copyResetTimerRef.current !== null) {
      clearTimeout(copyResetTimerRef.current);
    }
    copyResetTimerRef.current = setTimeout(() => {
      setCopiedChapters(false);
    }, 1800);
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
    const csv = exportMarkersToCsv(markers);
    setImportText(csv);
    setIoDrawerOpen(true);
    setOpsStatus({ ok: true, message: `CSV データ（${markers.length} 件）を生成しました。` });
  };

  const handleCopyCsv = () => {
    const csv = exportMarkersToCsv(markers);
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(csv).catch(() => {});
    }
    setImportText(csv);
    setOpsStatus({
      ok: true,
      message: `CSV（${markers.length} 件）をクリップボードへコピーしました。`,
    });
  };

  return (
    <section
      data-testid="markers-beat-panel"
      aria-label="タイムラインマーカー・ビートグリッド・YouTube チャプターパネル"
      tabIndex={-1}
      onKeyDown={handlePanelKeyDown}
      className={`space-y-2.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5 text-[11px] text-[var(--text-primary)] outline-none ${
        disabled ? "pointer-events-none opacity-60" : ""
      }`}
    >
      {/* Top Studio Header */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2">
        <div className="flex items-center gap-1.5">
          <Bookmark className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
          <span className="font-semibold tracking-tight text-[var(--text-primary)]">
            マーカー / ビート同期
          </span>
          <span
            data-testid="markers-count-badge"
            className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[9px] tabular-nums text-[var(--text-secondary)]"
          >
            {markers.length} 件
          </span>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={disabled || !canUndo}
            data-testid="marker-undo-btn"
            title="直前のマーカー操作を元に戻す"
            aria-label="マーカー操作を元に戻す"
            onClick={handleUndo}
            className="flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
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
            className="flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
          >
            <Redo2 className="h-3 w-3" />
          </button>
          <span
            data-testid="markers-playhead-readout"
            className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[var(--text-secondary)]"
          >
            {formatMarkerTimecode(playheadMs)}
          </span>
          <button
            type="button"
            disabled={disabled || prevMarker === null}
            data-testid="marker-jump-prev"
            title={prevMarker ? `前のマーカーへ移動: ${prevMarker.name}` : "前のマーカーなし"}
            onClick={() => actions.jumpToPrevMarker()}
            className="flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={disabled || nextMarker === null}
            data-testid="marker-jump-next"
            title={nextMarker ? `次のマーカーへ移動: ${nextMarker.name}` : "次のマーカーなし"}
            onClick={() => actions.jumpToNextMarker()}
            className="flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Quick Add Marker Bar (8 DaVinci Resolve Colors + Shortcut M) */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2">
        <div className="flex items-center justify-between gap-2">
          <fieldset
            data-testid="marker-add-color-picker"
            className="m-0 flex items-center gap-1 border-0 p-0"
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
                  onClick={() => setActiveAddColor(colorMeta.id)}
                  className={`flex h-4 w-4 items-center justify-center rounded-full border transition-transform ${
                    selected
                      ? "scale-110 border-white ring-1 ring-white/50"
                      : "border-black/40 opacity-80 hover:opacity-100"
                  }`}
                  style={{ backgroundColor: colorMeta.hex }}
                />
              );
            })}
          </fieldset>

          <button
            type="button"
            disabled={disabled}
            data-testid="marker-quick-add"
            onClick={handleQuickAdd}
            className="flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--accent-focus)]/25"
          >
            <Plus className="h-3 w-3" />
            <span>マーカー追加</span>
            <kbd className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 font-mono text-[9px] text-[var(--text-secondary)]">
              M
            </kbd>
          </button>
        </div>

        {/* Search & Filter Row */}
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <label className="relative flex min-w-[130px] flex-1 items-center">
            <Search className="pointer-events-none absolute left-1.5 h-3 w-3 text-[var(--text-muted)]" />
            <input
              type="text"
              value={filterQuery}
              onChange={(event) => setFilterQuery(event.target.value)}
              data-testid="marker-filter-query"
              placeholder="名前・メモで検索..."
              className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-6 pr-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
          </label>

          <button
            type="button"
            data-testid="marker-filter-chapters-only"
            aria-pressed={chaptersOnly}
            onClick={() => setChaptersOnly((prev) => !prev)}
            className={`h-[22px] rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors ${
              chaptersOnly
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            チャプターのみ
          </button>
        </div>

        <div data-testid="marker-filter-colors" className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setFilterColors([])}
            className={`h-[18px] rounded-[2px] border px-1.5 text-[9px] ${
              filterColors.length === 0
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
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
                aria-pressed={active}
                data-marker-filter-color={colorMeta.id}
                title={`${colorMeta.label} で絞り込み`}
                onClick={() => handleToggleFilterColor(colorMeta.id)}
                className={`h-3.5 w-3.5 rounded-[2px] border transition-opacity ${
                  active
                    ? "border-white opacity-100 ring-1 ring-white/40"
                    : "border-black/40 opacity-50 hover:opacity-90"
                }`}
                style={{ backgroundColor: colorMeta.hex }}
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
                    : "border-[var(--border-subtle)] bg-[var(--bg-panel)]/70 hover:bg-[var(--bg-hover)]/60"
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
                    data-marker-seek={marker.id}
                    onClick={() => {
                      actions.seekToMarker(marker.id);
                      setSelectedMarkerId(marker.id);
                    }}
                    className="shrink-0 font-mono text-[10px] tabular-nums text-[var(--accent-focus)] hover:underline"
                  >
                    {formatMarkerTimecode(marker.timeMs)}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedMarkerId((prev) => (prev === marker.id ? null : marker.id))
                    }
                    className="min-w-0 flex-1 truncate text-left text-[10px] font-medium text-[var(--text-primary)]"
                  >
                    {marker.name || "(無題マーカー)"}
                  </button>
                  {marker.isChapter && (
                    <span className="shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 font-mono text-[8px] font-semibold text-[var(--status-ok)]">
                      CH
                    </span>
                  )}
                  <button
                    type="button"
                    data-marker-remove={marker.id}
                    aria-label={`${marker.name || "マーカー"}を削除`}
                    onClick={() => {
                      actions.removeMarker(marker.id);
                      if (selectedMarkerId === marker.id) {
                        setSelectedMarkerId(null);
                      }
                    }}
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-active)] hover:text-[var(--status-danger)]"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>

                {marker.note && !isSelected && (
                  <p className="truncate px-3 pb-1 text-[9px] text-[var(--text-secondary)]">
                    {marker.note}
                  </p>
                )}

                {isSelected && (
                  <div
                    data-testid="marker-inline-editor"
                    className="space-y-1.5 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 p-2"
                  >
                    <div className="flex items-center gap-1">
                      {MARKER_COLORS.map((swatch) => (
                        <button
                          key={swatch.id}
                          type="button"
                          aria-label={`色を${swatch.label}に変更`}
                          aria-pressed={marker.color === swatch.id}
                          onClick={() => actions.updateMarker(marker.id, { color: swatch.id })}
                          className={`h-3.5 w-3.5 rounded-full border ${
                            marker.color === swatch.id
                              ? "border-white ring-1 ring-white/50"
                              : "border-black/40 opacity-75 hover:opacity-100"
                          }`}
                          style={{ backgroundColor: swatch.hex }}
                        />
                      ))}
                    </div>

                    <div className="grid grid-cols-2 gap-1.5">
                      <label className="space-y-0.5">
                        <span className="text-[9px] text-[var(--text-muted)]">マーカー名</span>
                        <input
                          type="text"
                          value={marker.name}
                          data-testid="marker-edit-name"
                          onChange={(event) =>
                            actions.updateMarker(marker.id, { name: event.target.value })
                          }
                          className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                        />
                      </label>
                      <label className="space-y-0.5">
                        <span className="text-[9px] text-[var(--text-muted)]">位置 (ms)</span>
                        <input
                          type="number"
                          min={0}
                          max={totalDurationMs > 0 ? totalDurationMs : undefined}
                          value={marker.timeMs}
                          data-testid="marker-edit-time"
                          onChange={(event) =>
                            actions.updateMarker(marker.id, {
                              timeMs: Number(event.target.value),
                            })
                          }
                          className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 font-mono text-[10px] tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                        />
                      </label>
                    </div>

                    <label className="block space-y-0.5">
                      <span className="text-[9px] text-[var(--text-muted)]">メモ</span>
                      <input
                        type="text"
                        value={marker.note}
                        data-testid="marker-edit-note"
                        placeholder="カット指示・修正メモなど..."
                        onChange={(event) =>
                          actions.updateMarker(marker.id, { note: event.target.value })
                        }
                        className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                      />
                    </label>

                    <label className="flex cursor-pointer items-center gap-1.5 text-[10px] text-[var(--text-secondary)]">
                      <input
                        type="checkbox"
                        checked={marker.isChapter}
                        data-testid="marker-edit-chapter"
                        onChange={(event) =>
                          actions.updateMarker(marker.id, { isChapter: event.target.checked })
                        }
                        className="h-3 w-3 accent-[var(--accent-focus)]"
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
          <div className="flex items-center gap-1">
            <span className="text-[9px] font-medium text-[var(--text-secondary)]">一括操作</span>
            <button
              type="button"
              data-testid="marker-batch-scope-toggle"
              aria-pressed={batchScope === "all"}
              onClick={() => setBatchScope((prev) => (prev === "filtered" ? "all" : "filtered"))}
              className="h-[18px] whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[9px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              対象:{" "}
              {batchScope === "filtered"
                ? `表示中(${filteredMarkers.length})`
                : `全件(${markers.length})`}
            </button>
          </div>
          <button
            type="button"
            data-testid="marker-batch-io-toggle"
            aria-expanded={ioDrawerOpen}
            onClick={() => setIoDrawerOpen((prev) => !prev)}
            className="flex h-[20px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[9px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
          >
            <Upload className="h-2.5 w-2.5" />
            <span>取込 / CSV</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            disabled={disabled || markers.length === 0}
            data-testid="marker-shift-minus-btn"
            onClick={() => handleBatchShift(-500)}
            className="h-[20px] whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 font-mono text-[9px] tabular-nums text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
          >
            -500ms
          </button>
          <button
            type="button"
            disabled={disabled || markers.length === 0}
            data-testid="marker-shift-plus-btn"
            onClick={() => handleBatchShift(500)}
            className="h-[20px] whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 font-mono text-[9px] tabular-nums text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
          >
            +500ms
          </button>
          <input
            type="number"
            data-testid="marker-shift-input"
            aria-label="一括シフト時間 (ms)"
            step={100}
            value={shiftDeltaDraft}
            onChange={(e) => {
              const parsed = Number.parseInt(e.target.value, 10);
              if (Number.isFinite(parsed)) setShiftDeltaDraft(parsed);
            }}
            className="h-[20px] w-16 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 text-right font-mono text-[9px] tabular-nums text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
          />
          <button
            type="button"
            disabled={disabled || markers.length === 0}
            data-testid="marker-shift-apply-btn"
            onClick={() => handleBatchShift(shiftDeltaDraft)}
            className="h-[20px] whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[9px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
          >
            シフト
          </button>
          <button
            type="button"
            disabled={disabled || markers.length === 0}
            data-testid="marker-batch-snap-btn"
            onClick={handleBatchSnap}
            className="flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[9px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
          >
            <Magnet className="h-2.5 w-2.5" />
            拍揃え
          </button>
          <button
            type="button"
            disabled={disabled || filteredMarkers.length === 0}
            data-testid="marker-batch-delete-btn"
            onClick={handleBatchDeleteFiltered}
            className="ml-auto flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 text-[9px] font-medium text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] disabled:opacity-40"
          >
            <Trash2 className="h-2.5 w-2.5" />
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
              aria-label="YouTube チャプターまたは CSV テキスト"
              rows={3}
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              placeholder={"00:00 オープニング\n00:25 本編\nまたは CSV 行を貼り付け"}
              className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[9.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                disabled={disabled}
                data-testid="marker-import-submit-btn"
                onClick={handleBatchImport}
                className="flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
              >
                <Upload className="h-2.5 w-2.5" />
                一括取込
              </button>
              <button
                type="button"
                disabled={disabled || markers.length === 0}
                data-testid="marker-export-csv-btn"
                onClick={handleShowCsvExport}
                className="flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
              >
                <Download className="h-2.5 w-2.5" />
                CSV生成
              </button>
              <button
                type="button"
                disabled={disabled || markers.length === 0}
                data-testid="marker-copy-csv-btn"
                onClick={handleCopyCsv}
                className="flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
              >
                <Copy className="h-2.5 w-2.5" />
                CSVコピー
              </button>
            </div>
          </div>
        )}

        {opsStatus && (
          <p
            data-testid="markers-ops-status"
            aria-live="polite"
            className={`text-[9px] leading-snug ${
              opsStatus.ok ? "text-[var(--status-ok)]" : "text-[var(--status-danger)]"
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
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Music className="h-3.5 w-3.5 text-[var(--status-ok)]" />
            <span className="font-semibold text-[var(--text-primary)]">BPM ビートグリッド</span>
          </div>
          <button
            type="button"
            data-testid="beat-grid-enable-toggle"
            aria-pressed={liveBeatConfig.enabled}
            onClick={() => actions.toggleBeatGrid()}
            className={`h-[20px] rounded-[2px] border px-2 text-[9px] font-semibold transition-colors ${
              liveBeatConfig.enabled
                ? "border-[var(--status-ok)] bg-[var(--status-ok)]/15 text-[var(--status-ok)]"
                : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            {liveBeatConfig.enabled ? "ON" : "OFF"}
          </button>
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          <label className="space-y-0.5">
            <span className="text-[9px] text-[var(--text-muted)]">
              BPM ({MIN_BPM}-{MAX_BPM})
            </span>
            <input
              type="number"
              min={MIN_BPM}
              max={MAX_BPM}
              step={0.5}
              value={liveBeatConfig.bpm}
              data-testid="beat-bpm-input"
              onChange={(event) => actions.setBpm(Number(event.target.value))}
              className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 font-mono text-[10px] tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
          </label>

          <label className="space-y-0.5">
            <span className="text-[9px] text-[var(--text-muted)]">開始オフセット (ms)</span>
            <input
              type="number"
              step={10}
              value={liveBeatConfig.offsetMs}
              data-testid="beat-offset-input"
              onChange={(event) => actions.setOffsetMs(Number(event.target.value))}
              className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 font-mono text-[10px] tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
          </label>

          <div className="flex flex-col justify-end">
            <button
              type="button"
              data-testid="beat-tap-tempo"
              onClick={handleTapTempo}
              className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] active:scale-[0.98]"
            >
              タップ計測{tapTimestamps.length > 0 ? ` (${tapTimestamps.length})` : ""}
            </button>
          </div>
        </div>

        {/* Time Signature & Snap Controls */}
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <fieldset
            data-testid="beat-time-signature-group"
            className="m-0 flex items-center gap-1 border-0 p-0"
            aria-label="拍子"
          >
            {TIME_SIGNATURE_OPTIONS.map((option) => {
              const active = liveBeatConfig.timeSignatureNumerator === option.numerator;
              return (
                <button
                  key={option.numerator}
                  type="button"
                  data-time-signature={option.label}
                  aria-pressed={active}
                  onClick={() => actions.setTimeSignature(option.numerator)}
                  className={`h-[20px] rounded-[2px] border px-1.5 font-mono text-[9px] font-semibold transition-colors ${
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

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              data-testid="beat-snap-toggle"
              aria-pressed={liveBeatConfig.snapToBeat}
              onClick={() => actions.toggleSnapToBeat()}
              className={`flex h-[20px] items-center gap-1 rounded-[2px] border px-1.5 text-[9px] font-medium transition-colors ${
                liveBeatConfig.snapToBeat
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-muted)]"
              }`}
            >
              <Magnet className="h-2.5 w-2.5" />
              <span>拍スナップ</span>
            </button>
            <button
              type="button"
              data-testid="beat-downbeats-only-toggle"
              aria-pressed={Boolean(liveBeatConfig.snapToDownbeatsOnly)}
              title="ON にすると小節の頭（1拍目）のみ表示・スナップします"
              onClick={() => actions.toggleSnapToDownbeatsOnly()}
              className={`h-[20px] rounded-[2px] border px-1.5 text-[9px] font-medium transition-colors ${
                liveBeatConfig.snapToDownbeatsOnly
                  ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-canvas)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
            >
              {liveBeatConfig.snapToDownbeatsOnly ? "小節の頭のみ" : "すべての表拍"}
            </button>
            <label className="flex items-center gap-1 text-[9px] text-[var(--text-muted)]">
              <span>幅</span>
              <input
                type="number"
                min={MIN_SNAP_THRESHOLD_MS}
                max={MAX_SNAP_THRESHOLD_MS}
                step={10}
                value={liveBeatConfig.snapThresholdMs}
                data-testid="beat-snap-threshold"
                onChange={(event) => actions.setSnapThresholdMs(Number(event.target.value))}
                className="h-[20px] w-[48px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 font-mono text-[9px] tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
              <span>ms</span>
            </label>
          </div>
        </div>

        {/* Live Telemetry & Snap Target */}
        <div
          data-testid="beat-grid-telemetry"
          className="flex items-center justify-between rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1 font-mono text-[9px] tabular-nums text-[var(--text-secondary)]"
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
            className="text-[var(--accent-focus)] hover:underline disabled:text-[var(--text-muted)] disabled:no-underline"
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
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <ListVideo className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
            <span className="font-semibold text-[var(--text-primary)]">YouTube チャプター</span>
            <span
              data-testid="youtube-chapters-status"
              className={`rounded-[2px] border px-1 py-0.5 text-[9px] font-medium ${
                youtubeChapters.isValid
                  ? "border-[var(--status-ok)]/50 bg-[var(--status-ok)]/15 text-[var(--status-ok)]"
                  : "border-[var(--status-warn)]/50 bg-[var(--status-warn)]/15 text-[var(--status-warn)]"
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
            onClick={handleCopyChapters}
            className="flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
          >
            {copiedChapters ? (
              <>
                <Check className="h-3 w-3 text-[var(--status-ok)]" />
                <span>コピー済み</span>
              </>
            ) : (
              <>
                <Copy className="h-3 w-3" />
                <span>コピー</span>
              </>
            )}
          </button>
        </div>

        {youtubeChapters.warnings.length > 0 && (
          <ul
            data-testid="youtube-chapters-warnings"
            className="space-y-1 rounded-[2px] border border-[var(--status-warn)]/40 bg-[var(--status-warn)]/10 p-1.5 text-[9px] text-[var(--status-warn)]"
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
    </section>
  );
}
