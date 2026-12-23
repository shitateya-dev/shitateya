import {
  ClipboardCopy,
  ClipboardPaste,
  Download,
  FolderCog,
  Redo2,
  RotateCcw,
  Save,
  Search,
  Star,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import {
  type PointerEvent as ReactPointerEvent,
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
import type { HistogramBuckets } from "../../app/studioTypes";
import { photoProActions, usePhotoProState } from "../photo/photoProStore";
import {
  applyToneCurvePreset,
  buildToneCurveSvgPath,
  type CurveControlPoint,
  createDefaultToneCurve,
  isLinearCurvePoints,
  moveToneCurvePoint,
  removeToneCurvePoint,
  TONE_CURVE_CHANNELS,
  TONE_CURVE_PRESETS,
  type ToneCurveChannel,
  type ToneCurvePresetId,
  type ToneCurveState,
  upsertToneCurvePoint,
} from "./toneCurveMath";
import {
  cloneToneCurveState,
  diffToneCurveChannels,
  filterAndSortToneCurvePresets,
  TONE_CURVE_PRESET_NAME_MAX,
  TONE_CURVE_PRESET_NOTE_MAX,
  type ToneCurveConflictPolicy,
  type ToneCurvePreset,
  toneCurvePresetActions,
  useToneCurvePresetStore,
} from "./toneCurvePresetStore";

export interface ToneCurveEditorProps {
  curve?: ToneCurveState;
  onChange?: (next: ToneCurveState) => void;
  histogram?: HistogramBuckets | null;
  /** Optional layer identifier to isolate Undo/Redo and A/B snapshots across layers */
  layerScopeKey?: string;
  /** Optional initial expanded state for the JSON share/exchange drawer */
  defaultExchangeOpen?: boolean;
}

const MAX_CURVE_UNDO_STEPS = 50;
const DISABLED_CONTROL_CLS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const ACTIVE_CHANNEL_TEXT_CLS: Record<ToneCurveChannel, string> = {
  rgb: "text-[var(--text-primary)]",
  r: "text-[var(--btn-danger-fg)]",
  g: "text-[var(--tone-emerald-fg)]",
  b: "text-[var(--tone-blue-fg)]",
};

const ACTIVE_CHANNEL_DOT_CLS: Record<ToneCurveChannel, string> = {
  rgb: "bg-[var(--text-primary)]",
  r: "bg-[var(--status-danger)]",
  g: "bg-[var(--status-ok)]",
  b: "bg-[var(--accent-focus)]",
};

export function areCurvePointsEqual(
  a: readonly CurveControlPoint[],
  b: readonly CurveControlPoint[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].x !== b[i].x || a[i].y !== b[i].y) return false;
  }
  return true;
}

export function areCurveStatesEqual(a: ToneCurveState, b: ToneCurveState): boolean {
  return (
    areCurvePointsEqual(a.rgb, b.rgb) &&
    areCurvePointsEqual(a.r, b.r) &&
    areCurvePointsEqual(a.g, b.g) &&
    areCurvePointsEqual(a.b, b.b)
  );
}

export interface ToneCurveDragControllerOptions {
  onDraft: (points: CurveControlPoint[] | null, selectedIndex: number | null) => void;
  onCommit: (channel: ToneCurveChannel, points: CurveControlPoint[]) => void;
  onRelease?: (pointerId: number, captured: boolean) => void;
}

interface ToneCurveDragSession {
  pointerId: number;
  channel: ToneCurveChannel;
  startPoints: CurveControlPoint[];
  basePoints: CurveControlPoint[];
  currentPoints: CurveControlPoint[];
  index: number;
  captured: boolean;
  cleanupAbort: () => void;
}

export function createToneCurveDragController(options: ToneCurveDragControllerOptions) {
  let session: ToneCurveDragSession | null = null;

  const isDragging = () => session !== null;

  const cancel = (pointerId?: number): boolean => {
    const active = session;
    if (!active) return false;
    if (pointerId !== undefined && !matchesActivePointerId(active.pointerId, pointerId)) {
      return false;
    }
    session = null;
    active.cleanupAbort();
    options.onRelease?.(active.pointerId, active.captured);
    options.onDraft(null, null);
    return true;
  };

  const start = (
    pointerId: number,
    channel: ToneCurveChannel,
    startPoints: readonly CurveControlPoint[],
    target: CurveControlPoint,
    addOrSnap: boolean,
    existingIndex: number,
    captured = false,
  ): boolean => {
    if (session) {
      cancel();
    }
    const frozenStart = startPoints.map((pt) => ({ ...pt }));
    let basePoints: CurveControlPoint[];
    let index: number;
    if (addOrSnap) {
      const result = upsertToneCurvePoint(frozenStart, target);
      basePoints = result.points.map((pt) => ({ ...pt }));
      index = result.index;
    } else {
      if (existingIndex < 0 || existingIndex >= frozenStart.length) return false;
      basePoints = frozenStart.map((pt) => ({ ...pt }));
      index = existingIndex;
    }

    const cleanupAbort = attachActiveDragAbortListeners({
      onCancel: () => {
        cancel(pointerId);
      },
    });

    session = {
      pointerId,
      channel,
      startPoints: frozenStart,
      basePoints,
      currentPoints: basePoints.map((pt) => ({ ...pt })),
      index,
      captured,
      cleanupAbort,
    };
    options.onDraft(session.currentPoints, index);
    return true;
  };

  const setCaptured = (pointerId: number, captured: boolean): void => {
    if (session && matchesActivePointerId(session.pointerId, pointerId)) {
      session.captured = captured;
    }
  };

  const move = (pointerId: number, target: CurveControlPoint): boolean => {
    const active = session;
    if (!active || !matchesActivePointerId(active.pointerId, pointerId)) return false;
    const moved = moveToneCurvePoint(active.basePoints, active.index, target);
    if (areCurvePointsEqual(moved, active.currentPoints)) return false;
    active.currentPoints = moved;
    options.onDraft(moved, active.index);
    return true;
  };

  const end = (pointerId: number): boolean => {
    const active = session;
    if (!active || !matchesActivePointerId(active.pointerId, pointerId)) return false;
    session = null;
    active.cleanupAbort();
    options.onRelease?.(active.pointerId, active.captured);
    options.onDraft(null, active.index);
    if (!areCurvePointsEqual(active.currentPoints, active.startPoints)) {
      options.onCommit(active.channel, active.currentPoints);
      return true;
    }
    return false;
  };

  const dispose = (): void => {
    if (session) cancel();
  };

  return {
    isDragging,
    start,
    setCaptured,
    move,
    end,
    cancel,
    dispose,
  };
}

const SVG_SIZE = 256;

function buildHistogramBackdropPath(
  histogram: HistogramBuckets | null | undefined,
  channel: ToneCurveChannel,
): string | null {
  if (!histogram) return null;
  const bins =
    channel === "r"
      ? histogram.r
      : channel === "g"
        ? histogram.g
        : channel === "b"
          ? histogram.b
          : histogram.luma;
  const maxVal = Math.max(1, histogram.maxCount);
  const parts: string[] = [`M 0 ${SVG_SIZE}`];
  for (let i = 0; i < 256; i += 2) {
    const norm = Math.min(1, bins[i] / maxVal);
    const y = (SVG_SIZE - norm * (SVG_SIZE - 8)).toFixed(1);
    parts.push(`L ${i} ${y}`);
  }
  parts.push(`L ${SVG_SIZE} ${SVG_SIZE} Z`);
  return parts.join(" ");
}

export function ToneCurveEditor({
  curve: controlledCurve,
  onChange: controlledOnChange,
  histogram,
  layerScopeKey,
  defaultExchangeOpen = false,
}: ToneCurveEditorProps) {
  const proState = usePhotoProState();
  const curve = controlledCurve ?? proState.toneCurve;
  const commitCurveRaw = controlledOnChange ?? photoProActions.setToneCurve;

  const [activeChannel, setActiveChannel] = useState<ToneCurveChannel>("rgb");
  const [selectedPointIndex, setSelectedPointIndex] = useState<number | null>(null);
  const [draftPoints, setDraftPoints] = useState<CurveControlPoint[] | null>(null);

  // Per-layer Undo/Redo and A/B snapshot state
  const [undoPast, setUndoPast] = useState<readonly ToneCurveState[]>([]);
  const [undoFuture, setUndoFuture] = useState<readonly ToneCurveState[]>([]);
  const [slotA, setSlotA] = useState<ToneCurveState | null>(null);
  const [slotB, setSlotB] = useState<ToneCurveState | null>(null);
  const [activeSlot, setActiveSlot] = useState<"A" | "B" | null>(null);

  // Custom preset store & UI state
  const presetStore = useToneCurvePresetStore();
  const [presetNameDraft, setPresetNameDraft] = useState("");
  const [presetNoteDraft, setPresetNoteDraft] = useState("");
  const [presetFavDraft, setPresetFavDraft] = useState(false);
  const [presetSearchQuery, setPresetSearchQuery] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [presetFeedback, setPresetFeedback] = useState<{
    readonly kind: "ok" | "error";
    readonly text: string;
  } | null>(null);

  // JSON share drawer state
  const [exchangeOpen, setExchangeOpen] = useState(defaultExchangeOpen);
  const [exportJsonText, setExportJsonText] = useState("");
  const [importJsonText, setImportJsonText] = useState("");
  const [importPolicy, setImportPolicy] = useState<ToneCurveConflictPolicy>("skip");
  const [exchangeFeedback, setExchangeFeedback] = useState<{
    readonly kind: "ok" | "error";
    readonly text: string;
  } | null>(null);

  const svgRef = useRef<SVGSVGElement>(null);
  const windowFallbackCleanupRef = useRef<(() => void) | null>(null);
  const latestCurveRef = useRef(curve);
  latestCurveRef.current = curve;
  const lastEmittedRef = useRef<ToneCurveState | null>(null);
  const prevLayerScopeRef = useRef<string | undefined>(layerScopeKey);

  const commitCurve = useCallback(
    (next: ToneCurveState) => {
      const current = latestCurveRef.current;
      if (areCurveStatesEqual(next, current)) return;
      const clonedPrev = cloneToneCurveState(current);
      const clonedNext = cloneToneCurveState(next);
      lastEmittedRef.current = clonedNext;
      setUndoPast((prev) => [...prev, clonedPrev].slice(-MAX_CURVE_UNDO_STEPS));
      setUndoFuture([]);
      commitCurveRaw(clonedNext);
    },
    [commitCurveRaw],
  );

  const latestCommitRef = useRef(commitCurve);
  latestCommitRef.current = commitCurve;

  const cleanupWindowFallback = useCallback(() => {
    if (windowFallbackCleanupRef.current) {
      const fn = windowFallbackCleanupRef.current;
      windowFallbackCleanupRef.current = null;
      fn();
    }
  }, []);

  const dragControllerRef = useRef<ReturnType<typeof createToneCurveDragController> | null>(null);
  if (!dragControllerRef.current) {
    dragControllerRef.current = createToneCurveDragController({
      onDraft: (pts, selIdx) => {
        setDraftPoints(pts);
        if (selIdx !== undefined) {
          setSelectedPointIndex(selIdx);
        }
      },
      onCommit: (channel, pts) => {
        const current = latestCurveRef.current;
        if (areCurvePointsEqual(pts, current[channel])) return;
        latestCommitRef.current({
          ...current,
          [channel]: pts,
        });
      },
      onRelease: (pointerId, captured) => {
        cleanupWindowFallback();
        if (captured) {
          releasePointerCaptureSafely(svgRef.current, pointerId);
        }
      },
    });
  }

  useEffect(() => {
    return () => {
      cleanupWindowFallback();
      dragControllerRef.current?.dispose();
    };
  }, [cleanupWindowFallback]);

  // Cancel active drag and reset per-layer Undo/Redo & A/B snapshots ONLY on external curve switches
  const prevCurveRef = useRef(curve);
  useEffect(() => {
    const scopeChanged = prevLayerScopeRef.current !== layerScopeKey;
    prevLayerScopeRef.current = layerScopeKey;

    if (prevCurveRef.current !== curve) {
      prevCurveRef.current = curve;
      if (dragControllerRef.current?.isDragging()) {
        dragControllerRef.current.cancel();
      }
    }

    if (scopeChanged) {
      setUndoPast([]);
      setUndoFuture([]);
      setSlotA(null);
      setSlotB(null);
      setActiveSlot(null);
      lastEmittedRef.current = cloneToneCurveState(curve);
      return;
    }

    if (lastEmittedRef.current !== null && !areCurveStatesEqual(curve, lastEmittedRef.current)) {
      setUndoPast([]);
      setUndoFuture([]);
      setSlotA(null);
      setSlotB(null);
      setActiveSlot(null);
    }
    lastEmittedRef.current = cloneToneCurveState(curve);
  }, [curve, layerScopeKey]);

  const handleUndo = () => {
    if (undoPast.length === 0) return;
    dragControllerRef.current?.cancel();
    const target = undoPast[undoPast.length - 1];
    const currentClone = cloneToneCurveState(curve);
    setUndoPast((prev) => prev.slice(0, -1));
    setUndoFuture((prev) => [...prev, currentClone].slice(-MAX_CURVE_UNDO_STEPS));
    const restored = cloneToneCurveState(target);
    lastEmittedRef.current = restored;
    commitCurveRaw(restored);
    setSelectedPointIndex(null);
    setPresetFeedback({ kind: "ok", text: "直前の曲線調整を取り消しました。" });
  };

  const handleRedo = () => {
    if (undoFuture.length === 0) return;
    dragControllerRef.current?.cancel();
    const target = undoFuture[undoFuture.length - 1];
    const currentClone = cloneToneCurveState(curve);
    setUndoFuture((prev) => prev.slice(0, -1));
    setUndoPast((prev) => [...prev, currentClone].slice(-MAX_CURVE_UNDO_STEPS));
    const restored = cloneToneCurveState(target);
    lastEmittedRef.current = restored;
    commitCurveRaw(restored);
    setSelectedPointIndex(null);
    setPresetFeedback({ kind: "ok", text: "取り消した曲線調整をやり直しました。" });
  };

  const handleCopyCurve = () => {
    toneCurvePresetActions.copyCurve(curve);
    setPresetFeedback({ kind: "ok", text: "現在の 4ch 曲線をコピーしました。" });
  };

  const handlePasteCurve = () => {
    dragControllerRef.current?.cancel();
    const pasted = toneCurvePresetActions.pasteCurve();
    if (!pasted) {
      setPresetFeedback({ kind: "error", text: "コピー済みの曲線設定がありません。" });
      return;
    }
    commitCurve(pasted);
    setSelectedPointIndex(null);
    setPresetFeedback({ kind: "ok", text: "コピー済みの 4ch 曲線を貼り付けました。" });
  };

  const handleSaveSlotA = () => {
    setSlotA(cloneToneCurveState(curve));
    setActiveSlot("A");
    setPresetFeedback({ kind: "ok", text: "現在の曲線を案Aに控えました。" });
  };

  const handleSaveSlotB = () => {
    setSlotB(cloneToneCurveState(curve));
    setActiveSlot("B");
    setPresetFeedback({ kind: "ok", text: "現在の曲線を案Bに控えました。" });
  };

  const handleToggleAB = () => {
    if (!slotA) return;
    dragControllerRef.current?.cancel();
    if (!slotB) {
      setSlotB(cloneToneCurveState(curve));
      setActiveSlot("A");
      commitCurve(cloneToneCurveState(slotA));
      setSelectedPointIndex(null);
      setPresetFeedback({ kind: "ok", text: "案Aへ切り替えました（調整後を案Bに控え済み）。" });
      return;
    }
    if (activeSlot === "A") {
      setActiveSlot("B");
      commitCurve(cloneToneCurveState(slotB));
      setPresetFeedback({ kind: "ok", text: "案Bへ切り替えました。" });
    } else {
      setActiveSlot("A");
      commitCurve(cloneToneCurveState(slotA));
      setPresetFeedback({ kind: "ok", text: "案Aへ切り替えました。" });
    }
    setSelectedPointIndex(null);
  };

  const handleSaveCustomPreset = () => {
    const res = toneCurvePresetActions.savePreset({
      name: presetNameDraft,
      note: presetNoteDraft,
      curve,
      favorite: presetFavDraft,
    });
    if (!res.ok || !res.preset) {
      setPresetFeedback({ kind: "error", text: res.error ?? "カーブを保存できませんでした。" });
      return;
    }
    setPresetNameDraft("");
    setPresetNoteDraft("");
    setPresetFavDraft(false);
    setPresetFeedback({ kind: "ok", text: `「${res.preset.name}」を保存しました。` });
  };

  const handleApplyCustomPreset = (preset: ToneCurvePreset) => {
    dragControllerRef.current?.cancel();
    commitCurve(cloneToneCurveState(preset.curve));
    setSelectedPointIndex(null);
    setPresetFeedback({ kind: "ok", text: `「${preset.name}」を適用しました。` });
  };

  const handleExportJson = () => {
    const res = toneCurvePresetActions.exportToJson();
    if (!res.ok) {
      setExportJsonText("");
      setExchangeFeedback({ kind: "error", text: res.error ?? "書き出しできませんでした。" });
      return;
    }
    setExportJsonText(res.json);
    setExchangeFeedback({
      kind: "ok",
      text: `自作曲線 ${res.count}件の共有データを書き出しました。`,
    });
  };

  const handleCopyExportJson = async () => {
    if (!exportJsonText) return;
    try {
      await navigator.clipboard?.writeText(exportJsonText);
      setExchangeFeedback({ kind: "ok", text: "共有データをクリップボードへ複製しました。" });
    } catch {
      setExchangeFeedback({
        kind: "error",
        text: "クリップボードへ複製できませんでした。下の欄から選択してコピーしてください。",
      });
    }
  };

  const handleImportJson = () => {
    const res = toneCurvePresetActions.importFromJson(importJsonText, importPolicy);
    if (!res.ok) {
      setExchangeFeedback({ kind: "error", text: res.error ?? res.summary });
      return;
    }
    setExchangeFeedback({ kind: "ok", text: res.summary });
  };

  const filteredPresets = useMemo(
    () =>
      filterAndSortToneCurvePresets(
        presetStore.presets,
        presetStore.favoriteIds,
        presetSearchQuery,
        favoritesOnly,
      ),
    [presetStore.presets, presetStore.favoriteIds, presetSearchQuery, favoritesOnly],
  );
  const favoriteIdSet = useMemo(() => new Set(presetStore.favoriteIds), [presetStore.favoriteIds]);
  const hasClipboard = presetStore.clipboard !== null;
  const abDiffCount = useMemo(() => {
    if (!slotA) return null;
    return diffToneCurveChannels(slotA, slotB ?? curve).length;
  }, [slotA, slotB, curve]);

  const committedActivePoints = curve[activeChannel];
  const activePoints = draftPoints ?? committedActivePoints;
  const channelMeta =
    TONE_CURVE_CHANNELS.find((ch) => ch.id === activeChannel) ?? TONE_CURVE_CHANNELS[0];

  const activePath = useMemo(
    () => buildToneCurveSvgPath(activePoints, SVG_SIZE, SVG_SIZE),
    [activePoints],
  );
  const channelPaths = useMemo(
    () => ({
      rgb: buildToneCurveSvgPath(curve.rgb, SVG_SIZE, SVG_SIZE),
      r: buildToneCurveSvgPath(curve.r, SVG_SIZE, SVG_SIZE),
      g: buildToneCurveSvgPath(curve.g, SVG_SIZE, SVG_SIZE),
      b: buildToneCurveSvgPath(curve.b, SVG_SIZE, SVG_SIZE),
    }),
    [curve],
  );
  const backdropPath = useMemo(
    () => buildHistogramBackdropPath(histogram, activeChannel),
    [histogram, activeChannel],
  );

  const pointerToCurvePoint = (clientX: number, clientY: number): CurveControlPoint => {
    const svg = svgRef.current;
    if (!svg) return { x: 128, y: 128 };
    const rect = svg.getBoundingClientRect();
    const pad = 8;
    const total = SVG_SIZE + pad * 2;
    const svgX = ((clientX - rect.left) / Math.max(1, rect.width)) * total - pad;
    const svgY = ((clientY - rect.top) / Math.max(1, rect.height)) * total - pad;
    return {
      x: Math.max(0, Math.min(255, Math.round(svgX))),
      y: Math.max(0, Math.min(255, Math.round(255 - svgY))),
    };
  };

  const attachWindowFallback = (pointerId: number, captured: boolean) => {
    cleanupWindowFallback();
    if (typeof window === "undefined") return;
    const ctrl = dragControllerRef.current;
    if (!ctrl) return;
    const onWinMove = (ev: PointerEvent) => {
      if (!matchesActivePointerId(pointerId, ev.pointerId)) return;
      ctrl.move(ev.pointerId, pointerToCurvePoint(ev.clientX, ev.clientY));
    };
    const onWinUp = (ev: PointerEvent) => {
      if (!matchesActivePointerId(pointerId, ev.pointerId)) return;
      ctrl.end(ev.pointerId);
    };
    const onWinCancel = (ev: PointerEvent) => {
      if (!matchesActivePointerId(pointerId, ev.pointerId)) return;
      ctrl.cancel(ev.pointerId);
    };
    if (!captured) {
      window.addEventListener("pointermove", onWinMove);
    }
    window.addEventListener("pointerup", onWinUp);
    window.addEventListener("pointercancel", onWinCancel);
    windowFallbackCleanupRef.current = () => {
      if (!captured) {
        window.removeEventListener("pointermove", onWinMove);
      }
      window.removeEventListener("pointerup", onWinUp);
      window.removeEventListener("pointercancel", onWinCancel);
    };
  };

  const updateChannelPoints = (nextPoints: CurveControlPoint[]) => {
    if (areCurvePointsEqual(nextPoints, curve[activeChannel])) return;
    commitCurve({
      ...curve,
      [activeChannel]: nextPoints,
    });
  };

  const handleSvgPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (e.button !== 0 || dragControllerRef.current?.isDragging()) return;
    // Ignore if initiated directly on an existing control point handle
    if ((e.target as Element | null)?.getAttribute("data-curve-point") !== null) {
      return;
    }
    const ctrl = dragControllerRef.current;
    if (!ctrl) return;
    const target = pointerToCurvePoint(e.clientX, e.clientY);
    if (!ctrl.start(e.pointerId, activeChannel, committedActivePoints, target, true, 0, false)) {
      return;
    }
    const captured = trySetPointerCapture(e.currentTarget, e.pointerId);
    ctrl.setCaptured(e.pointerId, captured);
    attachWindowFallback(e.pointerId, captured);
  };

  const handlePointPointerDown = (e: ReactPointerEvent<SVGCircleElement>, index: number) => {
    if (e.button !== 0 || dragControllerRef.current?.isDragging()) return;
    e.stopPropagation();
    const ctrl = dragControllerRef.current;
    if (!ctrl) return;
    const pt = committedActivePoints[index];
    if (!pt) return;
    if (!ctrl.start(e.pointerId, activeChannel, committedActivePoints, pt, false, index, false)) {
      return;
    }
    const captured = trySetPointerCapture(svgRef.current, e.pointerId);
    ctrl.setCaptured(e.pointerId, captured);
    attachWindowFallback(e.pointerId, captured);
  };

  const handleSvgPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (!dragControllerRef.current?.isDragging()) return;
    const target = pointerToCurvePoint(e.clientX, e.clientY);
    dragControllerRef.current.move(e.pointerId, target);
  };

  const handleSvgPointerUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    dragControllerRef.current?.end(e.pointerId);
  };

  const handleSvgPointerCancel = (e: ReactPointerEvent<SVGSVGElement>) => {
    dragControllerRef.current?.cancel(e.pointerId);
  };

  const handlePointDoubleClick = (index: number) => {
    dragControllerRef.current?.cancel();
    if (index <= 0 || index >= committedActivePoints.length - 1) return;
    const nextPoints = removeToneCurvePoint(committedActivePoints, index);
    updateChannelPoints(nextPoints);
    setSelectedPointIndex(null);
  };

  const handlePresetClick = (presetId: ToneCurvePresetId) => {
    dragControllerRef.current?.cancel();
    const nextCurve = applyToneCurvePreset(curve, activeChannel, presetId);
    if (!areCurveStatesEqual(nextCurve, curve)) {
      commitCurve(nextCurve);
    }
    setSelectedPointIndex(null);
  };

  const handleResetAll = () => {
    dragControllerRef.current?.cancel();
    const nextCurve = createDefaultToneCurve();
    if (!areCurveStatesEqual(nextCurve, curve)) {
      commitCurve(nextCurve);
    }
    setSelectedPointIndex(null);
  };

  const selectedPt =
    selectedPointIndex !== null && selectedPointIndex < activePoints.length
      ? activePoints[selectedPointIndex]
      : null;

  const isAnyModified =
    !isLinearCurvePoints(curve.rgb) ||
    !isLinearCurvePoints(curve.r) ||
    !isLinearCurvePoints(curve.g) ||
    !isLinearCurvePoints(curve.b);

  return (
    <div data-testid="tone-curve-editor" className="space-y-2 px-2.5 py-2">
      {/* Channel Selector Tabs + Reset All */}
      <div className="flex items-center justify-between gap-1">
        <div
          role="tablist"
          aria-label="トーンカーブチャンネル"
          className="flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5"
        >
          {TONE_CURVE_CHANNELS.map((ch) => {
            const active = activeChannel === ch.id;
            const modified = !isLinearCurvePoints(curve[ch.id]);
            return (
              <button
                key={ch.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-curve-channel={ch.id}
                onClick={() => {
                  dragControllerRef.current?.cancel();
                  setActiveChannel(ch.id);
                  setSelectedPointIndex(null);
                }}
                className={`relative flex h-[22px] min-w-[32px] items-center justify-center rounded-[2px] border px-1.5 text-[10px] font-semibold transition-colors ${
                  active
                    ? `border-[var(--accent-focus)] bg-[var(--accent-tint)] ${ACTIVE_CHANNEL_TEXT_CLS[ch.id]}`
                    : "border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <span>{ch.label}</span>
                {modified && (
                  <span
                    aria-hidden="true"
                    className={`ml-0.5 inline-block h-1.5 w-1.5 rounded-full ${ACTIVE_CHANNEL_DOT_CLS[ch.id]}`}
                  />
                )}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          disabled={!isAnyModified}
          onClick={handleResetAll}
          title="全チャンネルのトーンカーブを初期化"
          className={`flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
        >
          <RotateCcw className="h-2.5 w-2.5" />
          <span>全初期化</span>
        </button>
      </div>

      {/* Quick Ops Bar: Copy / Paste / Undo / Redo / A-B Compare */}
      <div
        data-testid="tone-curve-quick-ops-bar"
        className="flex flex-wrap items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1"
      >
        <button
          type="button"
          data-testid="tone-curve-copy-btn"
          onClick={handleCopyCurve}
          className="flex flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <ClipboardCopy className="h-3 w-3 shrink-0" />
          <span>コピー</span>
        </button>
        <button
          type="button"
          disabled={!hasClipboard}
          data-testid="tone-curve-paste-btn"
          onClick={handlePasteCurve}
          className={`flex flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${DISABLED_CONTROL_CLS} ${
            hasClipboard
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
          }`}
        >
          <ClipboardPaste className="h-3 w-3 shrink-0" />
          <span>貼付</span>
        </button>
        <button
          type="button"
          disabled={undoPast.length === 0}
          data-testid="tone-curve-undo-btn"
          onClick={handleUndo}
          className={`flex items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
        >
          <Undo2 className="h-3 w-3 shrink-0" />
          <span>戻す</span>
        </button>
        <button
          type="button"
          disabled={undoFuture.length === 0}
          data-testid="tone-curve-redo-btn"
          onClick={handleRedo}
          className={`flex items-center justify-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
        >
          <Redo2 className="h-3 w-3 shrink-0" />
          <span>やり直す</span>
        </button>

        <div className="flex w-full flex-wrap items-center gap-1 border-t border-[var(--border-subtle)] pt-1">
          <button
            type="button"
            data-testid="tone-curve-save-a-btn"
            aria-pressed={activeSlot === "A"}
            onClick={handleSaveSlotA}
            className={`whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${
              activeSlot === "A"
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            案A保存{slotA ? "・済" : ""}
          </button>
          <button
            type="button"
            data-testid="tone-curve-save-b-btn"
            aria-pressed={activeSlot === "B"}
            onClick={handleSaveSlotB}
            className={`whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${
              activeSlot === "B"
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            案B保存{slotB ? "・済" : ""}
          </button>
          <button
            type="button"
            disabled={!slotA}
            data-testid="tone-curve-ab-toggle"
            aria-pressed={activeSlot === "B"}
            onClick={handleToggleAB}
            className={`flex-1 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-center text-[10px] font-medium ${DISABLED_CONTROL_CLS} ${
              slotA
                ? "border-[var(--accent-focus)] bg-[var(--bg-active)] text-[var(--text-primary)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
            }`}
          >
            {slotA
              ? activeSlot === "A"
                ? "比較切替（案A）"
                : activeSlot === "B"
                  ? "比較切替（案B）"
                  : "A/B切替"
              : "A/B（未保存）"}
          </button>
          {abDiffCount !== null && (
            <span
              data-testid="tone-curve-ab-diff-badge"
              className="whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]"
            >
              {abDiffCount === 0 ? "同一" : `差分 ${abDiffCount}ch`}
            </span>
          )}
        </div>
      </div>

      {/* Interactive 256x256 SVG Tone Curve Canvas */}
      <div className="relative overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[#16181c]">
        <svg
          ref={svgRef}
          viewBox={`-8 -8 ${SVG_SIZE + 16} ${SVG_SIZE + 16}`}
          role="img"
          aria-label={`トーンカーブ (${channelMeta.label} チャンネル)`}
          onPointerDown={handleSvgPointerDown}
          onPointerMove={handleSvgPointerMove}
          onPointerUp={handleSvgPointerUp}
          onPointerCancel={handleSvgPointerCancel}
          onLostPointerCapture={handleSvgPointerCancel}
          className="block h-[164px] w-full cursor-crosshair touch-none select-none"
        >
          {/* Outer 0..256 Frame */}
          <rect
            x={0}
            y={0}
            width={SVG_SIZE}
            height={SVG_SIZE}
            fill="none"
            stroke="#262a32"
            strokeWidth="1"
          />
          {/* 4x4 Quarter Grid */}
          {[64, 128, 192].map((pos) => (
            <g key={pos} stroke="#262a32" strokeWidth="1">
              <line x1={pos} y1={0} x2={pos} y2={SVG_SIZE} />
              <line x1={0} y1={pos} x2={SVG_SIZE} y2={pos} />
            </g>
          ))}

          {/* Diagonal Identity Reference */}
          <line
            x1={0}
            y1={SVG_SIZE}
            x2={SVG_SIZE}
            y2={0}
            stroke="#343841"
            strokeWidth="1"
            strokeDasharray="3 3"
          />

          {/* Subtle Histogram Backdrop */}
          {backdropPath && <path d={backdropPath} fill="rgba(154, 160, 173, 0.14)" />}

          {/* Inactive Modified Channel Preview Lines */}
          {TONE_CURVE_CHANNELS.filter(
            (ch) => ch.id !== activeChannel && !isLinearCurvePoints(curve[ch.id]),
          ).map((ch) => (
            <path
              key={ch.id}
              d={channelPaths[ch.id]}
              fill="none"
              stroke={ch.strokeHex}
              strokeOpacity="0.32"
              strokeWidth="1.25"
            />
          ))}

          {/* Active Spline Curve */}
          <path
            data-testid="tone-curve-active-path"
            d={activePath}
            fill="none"
            stroke={channelMeta.strokeHex}
            strokeWidth="2"
          />

          {/* Interactive Control Points */}
          {activePoints.map((pt, index) => {
            const cx = pt.x;
            const cy = 255 - pt.y;
            const isSelected = selectedPointIndex === index;
            const isEndpoint = index === 0 || index === activePoints.length - 1;
            return (
              <circle
                // biome-ignore lint/suspicious/noArrayIndexKey: 制御点は x 昇順を保つため、横ドラッグ中のフォーカス・ポインター維持にスロット順キーが必要
                key={`${activeChannel}-${index}`}
                role="slider"
                tabIndex={0}
                aria-label={`トーンカーブ制御点 入力${pt.x} 出力${pt.y}`}
                aria-valuemin={0}
                aria-valuemax={255}
                aria-valuenow={pt.y}
                data-curve-point={index}
                cx={cx}
                cy={cy}
                r={isSelected ? 5.5 : 4.5}
                fill={isSelected ? "#4b8df8" : "#16181c"}
                stroke={channelMeta.strokeHex}
                strokeWidth="1.8"
                onPointerDown={(e) => handlePointPointerDown(e, index)}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  handlePointDoubleClick(index);
                }}
                onKeyDown={(e) => {
                  if (isImeComposingKeyEvent(e)) return;
                  if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                    e.preventDefault();
                    const delta = e.key === "ArrowUp" ? 4 : -4;
                    const moved = moveToneCurvePoint(committedActivePoints, index, {
                      x: pt.x,
                      y: pt.y + delta,
                    });
                    updateChannelPoints(moved);
                  } else if ((e.key === "Delete" || e.key === "Backspace") && !isEndpoint) {
                    e.preventDefault();
                    handlePointDoubleClick(index);
                  }
                }}
                className={
                  isEndpoint ? "cursor-ns-resize outline-none" : "cursor-grab outline-none"
                }
              >
                <title>
                  {`入力:${pt.x} 出力:${pt.y}${isEndpoint ? "（端点・上下ドラッグ可）" : "（ドラッグ移動 / ダブルクリック削除）"}`}
                </title>
              </circle>
            );
          })}
        </svg>
      </div>

      {/* Selected Control Point Coordinates & Hint */}
      <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)] tabular-nums">
        <span>
          {selectedPt
            ? `入力: ${selectedPt.x}  出力: ${selectedPt.y}`
            : `制御点: ${activePoints.length} 点（クリック追加 / ダブルクリック削除）`}
        </span>
      </div>

      {/* Quick Curve Presets */}
      <div className="flex flex-wrap items-center gap-1">
        {TONE_CURVE_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            title={preset.description}
            onClick={() => handlePresetClick(preset.id)}
            className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            {preset.label}
          </button>
        ))}
      </div>

      {/* Custom 4ch Curve Presets & JSON Share */}
      <div
        data-testid="tone-curve-custom-presets-section"
        className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1 whitespace-nowrap text-[10px] font-medium text-[var(--text-secondary)]">
            <FolderCog className="h-3 w-3 shrink-0" />
            <span>自作曲線（{presetStore.presets.length}）</span>
          </span>
          <button
            type="button"
            data-testid="tone-curve-exchange-toggle"
            aria-expanded={exchangeOpen}
            onClick={() => setExchangeOpen((prev) => !prev)}
            className={`whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${
              exchangeOpen
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            共有・入出力
          </button>
        </div>

        <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1.5">
          <div className="flex min-w-0 items-center gap-1">
            <input
              type="text"
              maxLength={TONE_CURVE_PRESET_NAME_MAX}
              value={presetNameDraft}
              data-testid="tone-curve-preset-name-input"
              placeholder="曲線名（例: シネマ暖色）"
              aria-label="自作曲線の名前"
              onChange={(e) => setPresetNameDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) handleSaveCustomPreset();
              }}
              className="min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)]"
            />
            <button
              type="button"
              data-testid="tone-curve-preset-draft-fav-toggle"
              aria-pressed={presetFavDraft}
              aria-label="保存時にお気に入り固定"
              onClick={() => setPresetFavDraft((prev) => !prev)}
              className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-[2px] border ${
                presetFavDraft
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--status-warn)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Star className="h-3 w-3" />
            </button>
          </div>
          <div className="flex min-w-0 items-center gap-1">
            <input
              type="text"
              maxLength={TONE_CURVE_PRESET_NOTE_MAX}
              value={presetNoteDraft}
              data-testid="tone-curve-preset-note-input"
              placeholder="用途メモ（人物バナー・夕景等）"
              aria-label="用途メモ"
              onChange={(e) => setPresetNoteDraft(e.target.value)}
              className="min-w-0 flex-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)]"
            />
            <button
              type="button"
              data-testid="tone-curve-preset-save-btn"
              onClick={handleSaveCustomPreset}
              className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2 py-1 text-[10px] font-medium text-[var(--accent-on-solid)]"
            >
              <Save className="h-3 w-3 shrink-0" />
              <span>保存</span>
            </button>
          </div>
        </div>

        {presetFeedback && (
          <p
            data-testid="tone-curve-preset-feedback"
            role={presetFeedback.kind === "error" ? "alert" : "status"}
            className={`m-0 rounded-[2px] border px-1.5 py-1 text-[10px] leading-snug ${
              presetFeedback.kind === "error"
                ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
            }`}
          >
            {presetFeedback.text}
          </p>
        )}

        <div className="flex min-w-0 items-center gap-1">
          <div className="relative min-w-0 flex-1">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-1.5 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]"
            />
            <input
              type="search"
              value={presetSearchQuery}
              data-testid="tone-curve-preset-search-input"
              placeholder="曲線名・メモで検索"
              aria-label="自作曲線を検索"
              onChange={(e) => setPresetSearchQuery(e.target.value)}
              className="w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] py-1 pr-1.5 pl-6 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)]"
            />
          </div>
          <button
            type="button"
            data-testid="tone-curve-preset-fav-filter"
            aria-pressed={favoritesOnly}
            onClick={() => setFavoritesOnly((prev) => !prev)}
            className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium ${
              favoritesOnly
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Star className="h-3 w-3 shrink-0" />
            <span>お気に入り</span>
          </button>
        </div>

        {filteredPresets.length === 0 ? (
          <p
            data-testid="tone-curve-custom-presets-empty"
            className="m-0 rounded-[2px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-2 text-center text-[10px] text-[var(--text-muted)]"
          >
            {presetStore.presets.length === 0
              ? "まだ自作曲線がありません。現在の 4ch 曲線を名前付きで保存できます。"
              : "条件に一致する自作曲線はありません。"}
          </p>
        ) : (
          <ul
            data-testid="tone-curve-custom-presets-list"
            className="m-0 flex max-h-44 list-none flex-col gap-1 overflow-y-auto p-0"
          >
            {filteredPresets.map((preset) => {
              const isFav = favoriteIdSet.has(preset.id);
              const modChannels = TONE_CURVE_CHANNELS.filter(
                (ch) => !isLinearCurvePoints(preset.curve[ch.id]),
              );
              return (
                <li
                  key={preset.id}
                  data-testid="tone-curve-custom-preset-item"
                  className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5"
                >
                  <div className="flex min-w-0 items-center justify-between gap-1.5">
                    <span className="min-w-0 flex-1 truncate text-[10px] font-medium text-[var(--text-primary)]">
                      {preset.name}
                    </span>
                    <div className="flex shrink-0 items-center gap-0.5">
                      {modChannels.map((ch) => (
                        <span
                          key={ch.id}
                          className={`whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1 py-0.5 text-[10px] font-medium ${ACTIVE_CHANNEL_TEXT_CLS[ch.id]}`}
                        >
                          {ch.label}
                        </span>
                      ))}
                    </div>
                  </div>
                  {preset.note && (
                    <p className="m-0 break-words text-[10px] leading-snug text-[var(--text-muted)]">
                      {preset.note}
                    </p>
                  )}
                  <div className="flex items-center justify-end gap-1">
                    <button
                      type="button"
                      data-testid="tone-curve-custom-preset-fav-btn"
                      aria-pressed={isFav}
                      aria-label={`${preset.name}をお気に入り切替`}
                      onClick={() => toneCurvePresetActions.toggleFavorite(preset.id)}
                      className={`flex h-5 w-5 items-center justify-center rounded-[2px] border ${
                        isFav
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--status-warn)]"
                          : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      <Star className="h-2.5 w-2.5" />
                    </button>
                    <button
                      type="button"
                      data-testid="tone-curve-custom-preset-apply-btn"
                      onClick={() => handleApplyCustomPreset(preset)}
                      className="whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-active)]"
                    >
                      適用
                    </button>
                    <button
                      type="button"
                      data-testid="tone-curve-custom-preset-delete-btn"
                      aria-label={`${preset.name}を削除`}
                      onClick={() => {
                        toneCurvePresetActions.deletePreset(preset.id);
                        setPresetFeedback({
                          kind: "ok",
                          text: `「${preset.name}」を削除しました。`,
                        });
                      }}
                      className="flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:border-[var(--btn-danger-border)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)]"
                    >
                      <Trash2 className="h-2.5 w-2.5" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {exchangeOpen && (
          <div
            data-testid="tone-curve-exchange-drawer"
            className="space-y-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span className="whitespace-nowrap text-[10px] font-medium text-[var(--text-secondary)]">
                曲線レシピの共有データ（JSON）
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  data-testid="tone-curve-export-json-btn"
                  onClick={handleExportJson}
                  className="flex items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Download className="h-3 w-3 shrink-0" />
                  <span>書き出し</span>
                </button>
                <button
                  type="button"
                  disabled={!exportJsonText}
                  data-testid="tone-curve-copy-json-btn"
                  onClick={handleCopyExportJson}
                  className={`whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
                >
                  複製
                </button>
              </div>
            </div>

            {exportJsonText && (
              <textarea
                readOnly
                rows={4}
                value={exportJsonText}
                data-testid="tone-curve-export-json-textarea"
                aria-label="書き出した曲線データ"
                className="font-timecode w-full resize-y rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5 text-[10px] leading-snug text-[var(--text-primary)] outline-none"
              />
            )}

            <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <label
                  htmlFor="tone-curve-import-policy-select"
                  className="whitespace-nowrap text-[10px] text-[var(--text-secondary)]"
                >
                  重複時の扱い
                </label>
                <select
                  id="tone-curve-import-policy-select"
                  value={importPolicy}
                  data-testid="tone-curve-import-policy-select"
                  onChange={(e) => setImportPolicy(e.target.value as ToneCurveConflictPolicy)}
                  className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
                >
                  <option value="skip">スキップ</option>
                  <option value="overwrite">上書き</option>
                  <option value="rename">別名追加</option>
                </select>
              </div>
              <textarea
                rows={3}
                value={importJsonText}
                data-testid="tone-curve-import-json-textarea"
                placeholder="受け取った JSON 曲線データを貼り付け"
                aria-label="取り込む曲線データ"
                onChange={(e) => setImportJsonText(e.target.value)}
                className="font-timecode w-full resize-y rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5 text-[10px] leading-snug text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)]"
              />
              <button
                type="button"
                data-testid="tone-curve-import-json-btn"
                onClick={handleImportJson}
                className="flex w-full items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-active)]"
              >
                <Upload className="h-3 w-3 shrink-0" />
                <span>曲線を取り込む</span>
              </button>
            </div>

            {exchangeFeedback && (
              <p
                data-testid="tone-curve-exchange-feedback"
                role={exchangeFeedback.kind === "error" ? "alert" : "status"}
                className={`m-0 rounded-[2px] border px-1.5 py-1 text-[10px] leading-snug ${
                  exchangeFeedback.kind === "error"
                    ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                    : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                }`}
              >
                {exchangeFeedback.text}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
