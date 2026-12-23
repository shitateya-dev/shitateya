import {
  BookmarkPlus,
  Copy,
  Download,
  FileJson,
  Pause,
  Play,
  Redo2,
  RotateCcw,
  Search,
  Star,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import {
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type ActiveDragWindowTargetLike,
  createStudioDragSessionController,
  type ImeKeyEventLike,
  isImeComposingStudioKey,
  type PointerCaptureTargetLike,
} from "../../app/studioCanvasPointerGuards";
import {
  BEZIER_CURVE_HISTORY_MAX,
  type BezierCurveCustomPreset,
  type BezierCurveHistoryState,
  type BezierCurveImportConflictPolicy,
  computeBezierCurveDiff,
  createBezierCurveHistory,
  createBezierCurvePreset,
  filterBezierCurvePresets,
  formatBezierCurvePackJson,
  formatBezierCurvePlanCsv,
  formatBezierCurvePlanMarkdown,
  importBezierCurvePackJson,
  loadBezierCurvePresets,
  pushBezierCurveHistory,
  redoBezierCurveHistory,
  removeBezierCurvePreset,
  saveBezierCurvePresets,
  toggleBezierCurveFavorite,
  undoBezierCurveHistory,
} from "./bezierCurvePresetStore";
import {
  areCubicBezierCurvesEqual,
  BEZIER_EASE_IN_OUT,
  type BezierSvgLayout,
  buildBezierCurveSvgPath,
  type CubicBezierCurve,
  clampCubicBezier,
  cloneCubicBezier,
  createBezierSvgLayout,
  curvePointToSvg,
  detectNamedBezierId,
  evaluateCubicBezier,
  formatHumanReadableBezierSummary,
  getNamedBezierCurve,
  MAX_BEZIER_X,
  MAX_BEZIER_Y,
  MIN_BEZIER_X,
  MIN_BEZIER_Y,
  NAMED_BEZIER_CURVES,
  type NamedBezierCurveId,
  svgPointToCurve,
} from "./bezierMath";

export interface BezierCurveEditorProps {
  curve: CubicBezierCurve;
  onChange: (next: CubicBezierCurve) => void;
  durationMs?: number | null;
  disabled?: boolean;
  defaultCurve?: CubicBezierCurve;
}

export type BezierHandleId = "p1" | "p2";

interface BezierDragOrigin {
  readonly handle: BezierHandleId;
  readonly curve: CubicBezierCurve;
  readonly layout: BezierSvgLayout;
}

export interface BezierHandleDragController {
  begin: (params: {
    readonly pointerId: number;
    readonly button?: number;
    readonly handle: BezierHandleId;
    readonly originCurve: CubicBezierCurve;
    readonly layout: BezierSvgLayout;
    readonly target?: PointerCaptureTargetLike | null;
  }) => boolean;
  updateHandle: (pointerId: number, x: number, y: number) => boolean;
  commit: (pointerId: number) => boolean;
  cancel: (expectedPointerId?: number) => boolean;
  dispose: () => void;
  isActive: () => boolean;
  getActiveHandle: () => BezierHandleId | null;
  getOriginCurve: () => CubicBezierCurve | null;
}

function clampHandleCoord(value: number, min: number, max: number, precision: number): number {
  const safe = Number.isFinite(value) ? value : min;
  return Number(Math.max(min, Math.min(max, safe)).toFixed(precision));
}

function updateBezierHandlePoint(
  baseCurve: CubicBezierCurve,
  handle: BezierHandleId,
  x: number,
  y: number,
  precision = 3,
): CubicBezierCurve {
  const clampedX = clampHandleCoord(x, MIN_BEZIER_X, MAX_BEZIER_X, precision);
  const clampedY = clampHandleCoord(y, MIN_BEZIER_Y, MAX_BEZIER_Y, precision);
  // 未操作側の制御点は丸めずそのまま保持し、小数 3 桁値の誤変質・誤確定を防ぐ
  return handle === "p1"
    ? { ...baseCurve, x1: clampedX, y1: clampedY }
    : { ...baseCurve, x2: clampedX, y2: clampedY };
}

export function createBezierHandleDragController(options: {
  readonly windowTarget?: ActiveDragWindowTargetLike | null;
  readonly registerModalEscape?: (onEscape: () => void) => () => void;
  readonly onDraftChange?: (draft: CubicBezierCurve | null, handle: BezierHandleId | null) => void;
  readonly onCommit: (next: CubicBezierCurve) => void;
  readonly onCancel?: (origin: CubicBezierCurve) => void;
  readonly resolveCoordsFromEvent?: (
    event: PointerEvent,
    layout: BezierSvgLayout,
  ) => { x: number; y: number } | null;
}): BezierHandleDragController {
  const session = createStudioDragSessionController<BezierDragOrigin, CubicBezierCurve>({
    windowTarget: options.windowTarget,
    registerModalEscape: options.registerModalEscape,
    hasChanged: (origin, draft) => !areCubicBezierCurvesEqual(origin.curve, draft),
    onWindowPointerMove: options.resolveCoordsFromEvent
      ? (event, active) => {
          const coords = options.resolveCoordsFromEvent?.(event, active.origin.layout);
          if (!coords) return;
          const next = updateBezierHandlePoint(
            active.origin.curve,
            active.origin.handle,
            coords.x,
            coords.y,
            3,
          );
          session.update(event.pointerId, next);
          options.onDraftChange?.(next, active.origin.handle);
        }
      : undefined,
    onCommit: (draft) => {
      options.onDraftChange?.(null, null);
      options.onCommit(draft);
    },
    onCancel: (origin) => {
      options.onDraftChange?.(null, null);
      options.onCancel?.(origin.curve);
    },
    onRestore: () => {
      options.onDraftChange?.(null, null);
    },
  });

  return {
    begin({ pointerId, button, handle, originCurve, layout, target = null }) {
      const originClone = cloneCubicBezier(originCurve);
      const started = session.begin({
        pointerId,
        button,
        origin: { handle, curve: originClone, layout },
        initialDraft: cloneCubicBezier(originClone),
        target,
      });
      if (started) {
        options.onDraftChange?.(originClone, handle);
      }
      return started;
    },

    updateHandle(pointerId, x, y) {
      const active = session.getActive();
      if (!active || active.pointerId !== pointerId) return false;
      const next = updateBezierHandlePoint(active.origin.curve, active.origin.handle, x, y, 3);
      const updated = session.update(pointerId, next);
      if (updated) {
        options.onDraftChange?.(next, active.origin.handle);
      }
      return updated;
    },

    commit(pointerId) {
      return session.commit(pointerId).committed;
    },

    cancel(expectedPointerId) {
      return session.cancel(expectedPointerId);
    },

    dispose() {
      session.dispose();
    },

    isActive() {
      return session.isActive();
    },

    getActiveHandle() {
      return session.getActive()?.origin.handle ?? null;
    },

    getOriginCurve() {
      const active = session.getActive();
      return active ? cloneCubicBezier(active.origin.curve) : null;
    },
  };
}

export function computeNextBezierHandleFromKey(params: {
  readonly curve: CubicBezierCurve;
  readonly handle: BezierHandleId;
  readonly event: ImeKeyEventLike & { readonly shiftKey?: boolean };
  readonly disabled: boolean;
  readonly dragging: boolean;
}): CubicBezierCurve | null {
  if (params.disabled || params.dragging || isImeComposingStudioKey(params.event)) {
    return null;
  }
  const step = params.event.shiftKey ? 0.1 : 0.02;
  const curX = params.handle === "p1" ? params.curve.x1 : params.curve.x2;
  const curY = params.handle === "p1" ? params.curve.y1 : params.curve.y2;
  let nextX = curX;
  let nextY = curY;

  switch (params.event.key) {
    case "ArrowLeft":
      nextX = curX - step;
      break;
    case "ArrowRight":
      nextX = curX + step;
      break;
    case "ArrowUp":
      nextY = curY + step;
      break;
    case "ArrowDown":
      nextY = curY - step;
      break;
    default:
      return null;
  }

  const next = updateBezierHandlePoint(params.curve, params.handle, nextX, nextY, 3);
  return areCubicBezierCurvesEqual(params.curve, next) ? null : next;
}

const SVG_WIDTH = 240;
const SVG_HEIGHT = 176;
const EDITOR_PAD_LEFT = 24;

type BezierShareFormat = "markdown" | "csv" | "json";

function createEditorSvgLayout(curve: CubicBezierCurve): BezierSvgLayout {
  const base = createBezierSvgLayout(curve, SVG_WIDTH, SVG_HEIGHT);
  return { ...base, padLeft: EDITOR_PAD_LEFT };
}

function triggerTextDownload(content: string, filename: string, mimeType: string): void {
  if (typeof document === "undefined" || typeof URL === "undefined") return;
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function BezierCurveEditor({
  curve,
  onChange,
  durationMs,
  disabled = false,
  defaultCurve = BEZIER_EASE_IN_OUT,
}: BezierCurveEditorProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const dragControllerRef = useRef<BezierHandleDragController | null>(null);
  const lastMoveEventRef = useRef<PointerEvent | null>(null);
  const importFileRef = useRef<HTMLInputElement | null>(null);
  const pendingHistoryUndoRedoRef = useRef<boolean>(false);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;

  const [draftCurve, setDraftCurve] = useState<CubicBezierCurve | null>(null);
  const [activeHandle, setActiveHandle] = useState<BezierHandleId | null>(null);
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const [previewPhase, setPreviewPhase] = useState(0.5);

  const [history, setHistory] = useState<BezierCurveHistoryState>(() =>
    createBezierCurveHistory(curve),
  );
  const [snapshotA, setSnapshotA] = useState<CubicBezierCurve | null>(null);
  const [snapshotB, setSnapshotB] = useState<CubicBezierCurve | null>(null);

  const [presetsDrawerOpen, setPresetsDrawerOpen] = useState(false);
  const [customPresets, setCustomPresets] = useState<BezierCurveCustomPreset[]>(
    () => loadBezierCurvePresets().presets,
  );
  const [storageNotice, setStorageNotice] = useState<string | null>(() => {
    const loaded = loadBezierCurvePresets();
    if (loaded.storageCorrupt) {
      return "保存データが破損していたため、初期状態で読み込みました。";
    }
    if (loaded.recoveredCorruptCount > 0) {
      return `破損・範囲外の独自カーブ ${loaded.recoveredCorruptCount} 件を除外して復旧しました。`;
    }
    return null;
  });
  const [presetQuery, setPresetQuery] = useState("");
  const [newPresetName, setNewPresetName] = useState("");
  const [newPresetMemo, setNewPresetMemo] = useState("");
  const [presetError, setPresetError] = useState<string | null>(null);

  const [shareDrawerOpen, setShareDrawerOpen] = useState(false);
  const [shareFormat, setShareFormat] = useState<BezierShareFormat>("markdown");
  const [conflictPolicy, setConflictPolicy] = useState<BezierCurveImportConflictPolicy>("skip");
  const [importText, setImportText] = useState("");
  const [shareNotice, setShareNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(
    null,
  );

  const displayCurve = draftCurve ?? curve;
  const layout = useMemo(() => createEditorSvgLayout(displayCurve), [displayCurve]);
  const curvePath = useMemo(
    () => buildBezierCurveSvgPath(displayCurve, layout, 64),
    [displayCurve, layout],
  );
  const activePresetId = useMemo(() => detectNamedBezierId(displayCurve), [displayCurve]);
  const filteredCustomPresets = useMemo(
    () => filterBezierCurvePresets(customPresets, presetQuery),
    [customPresets, presetQuery],
  );
  const abDiff = useMemo(
    () => computeBezierCurveDiff(snapshotA, snapshotB),
    [snapshotA, snapshotB],
  );
  const sharePreview = useMemo(() => {
    if (shareFormat === "markdown") {
      return formatBezierCurvePlanMarkdown(displayCurve, customPresets);
    }
    if (shareFormat === "csv") {
      return formatBezierCurvePlanCsv(displayCurve, customPresets);
    }
    const packed = formatBezierCurvePackJson(customPresets);
    return packed.ok ? packed.json : (packed.error ?? "");
  }, [shareFormat, displayCurve, customPresets]);

  const effectiveDurationMs = Math.max(250, Math.min(2400, durationMs ?? 700));

  const pointerToCurveCoords = (
    clientX: number,
    clientY: number,
    activeLayout: BezierSvgLayout,
  ): { x: number; y: number } => {
    const svg = svgRef.current;
    if (!svg) return { x: 0.5, y: 0.5 };
    const rect = svg.getBoundingClientRect();
    const svgX = ((clientX - rect.left) / Math.max(1, rect.width)) * activeLayout.width;
    const svgY = ((clientY - rect.top) / Math.max(1, rect.height)) * activeLayout.height;
    return svgPointToCurve(svgX, svgY, activeLayout);
  };

  if (!dragControllerRef.current) {
    dragControllerRef.current = createBezierHandleDragController({
      resolveCoordsFromEvent: (event, activeLayout) => {
        if (disabledRef.current || event === lastMoveEventRef.current) return null;
        return pointerToCurveCoords(event.clientX, event.clientY, activeLayout);
      },
      onDraftChange: (nextDraft, handle) => {
        setDraftCurve(nextDraft);
        setActiveHandle(handle);
      },
      onCommit: (next) => {
        if (disabledRef.current) return;
        onChangeRef.current(next);
      },
    });
  }

  useEffect(() => {
    return () => {
      dragControllerRef.current?.dispose();
    };
  }, []);

  useEffect(() => {
    if (disabled) {
      dragControllerRef.current?.cancel();
    }
  }, [disabled]);

  // 外部から別の曲線へ差し替わった場合のみ進行中ドラッグを安全に解除して新曲線を採用する
  useEffect(() => {
    const origin = dragControllerRef.current?.getOriginCurve();
    if (origin && !areCubicBezierCurvesEqual(origin, curve)) {
      dragControllerRef.current?.cancel();
    }
    if (pendingHistoryUndoRedoRef.current) {
      pendingHistoryUndoRedoRef.current = false;
      return;
    }
    setHistory((prev) => pushBezierCurveHistory(prev, curve));
  }, [curve]);

  useEffect(() => {
    if (!previewPlaying || typeof window === "undefined") {
      return;
    }
    let rafId = 0;
    let startTime = performance.now();
    const pauseGapMs = 260;
    const cycleMs = effectiveDurationMs + pauseGapMs;

    const tick = (now: number) => {
      const elapsed = (now - startTime) % cycleMs;
      if (elapsed <= effectiveDurationMs) {
        setPreviewPhase(elapsed / effectiveDurationMs);
      } else {
        setPreviewPhase(1);
      }
      rafId = window.requestAnimationFrame(tick);
    };

    startTime = performance.now();
    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [previewPlaying, effectiveDurationMs]);

  const p0Svg = curvePointToSvg(0, 0, layout);
  const p1Svg = curvePointToSvg(displayCurve.x1, displayCurve.y1, layout);
  const p2Svg = curvePointToSvg(displayCurve.x2, displayCurve.y2, layout);
  const p3Svg = curvePointToSvg(1, 1, layout);

  const previewY = evaluateCubicBezier(displayCurve, previewPhase);
  const previewDotSvg = curvePointToSvg(previewPhase, previewY, layout);
  const trackDotPercent = Math.max(0, Math.min(100, previewY * 100));
  const curveSummaryLabel = useMemo(
    () => formatHumanReadableBezierSummary(displayCurve),
    [displayCurve],
  );

  const emitIfChanged = (next: CubicBezierCurve) => {
    if (disabled || areCubicBezierCurvesEqual(curve, next)) return;
    setHistory((prev) => pushBezierCurveHistory(prev, next));
    onChange(next);
  };

  const canUndo = history.index > 0;
  const canRedo = history.index < history.entries.length - 1;

  const handleUndo = () => {
    if (disabled || !canUndo) return;
    if (dragControllerRef.current?.isActive()) {
      dragControllerRef.current.cancel();
    }
    const nextHistory = undoBezierCurveHistory(history);
    const entry = nextHistory.entries[nextHistory.index];
    if (!entry) return;
    pendingHistoryUndoRedoRef.current = true;
    setHistory(nextHistory);
    onChange(cloneCubicBezier(entry));
  };

  const handleRedo = () => {
    if (disabled || !canRedo) return;
    if (dragControllerRef.current?.isActive()) {
      dragControllerRef.current.cancel();
    }
    const nextHistory = redoBezierCurveHistory(history);
    const entry = nextHistory.entries[nextHistory.index];
    if (!entry) return;
    pendingHistoryUndoRedoRef.current = true;
    setHistory(nextHistory);
    onChange(cloneCubicBezier(entry));
  };

  const handleSaveCustomPreset = () => {
    if (disabled) return;
    const result = createBezierCurvePreset(
      {
        label: newPresetName,
        memo: newPresetMemo,
        curve: displayCurve,
      },
      customPresets,
    );
    if (!result.ok) {
      setPresetError(result.error);
      return;
    }
    setCustomPresets(result.nextPresets);
    saveBezierCurvePresets(result.nextPresets);
    setNewPresetName("");
    setNewPresetMemo("");
    setPresetError(null);
  };

  const handleToggleFavorite = (presetId: string) => {
    if (disabled) return;
    const next = toggleBezierCurveFavorite(customPresets, presetId);
    setCustomPresets(next);
    saveBezierCurvePresets(next);
  };

  const handleDeleteCustomPreset = (presetId: string) => {
    if (disabled) return;
    const next = removeBezierCurvePreset(customPresets, presetId);
    setCustomPresets(next);
    saveBezierCurvePresets(next);
  };

  const handleCopySharePreview = async () => {
    if (disabled) return;
    if (shareFormat === "json" && customPresets.length === 0) {
      setShareNotice({
        kind: "error",
        text: "保存済みの独自カーブが0件のためJSONコピーはできません。",
      });
      return;
    }
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(sharePreview);
      }
      setShareNotice({ kind: "ok", text: "プレビュー内容をコピーしました。" });
    } catch {
      setShareNotice({
        kind: "error",
        text: "クリップボードへのコピーに失敗しました。",
      });
    }
  };

  const handleDownloadSharePreview = () => {
    if (disabled) return;
    if (shareFormat === "markdown") {
      const md = formatBezierCurvePlanMarkdown(displayCurve, customPresets);
      triggerTextDownload(md, "easing-curve-spec.md", "text/markdown;charset=utf-8");
      setShareNotice({ kind: "ok", text: "緩急仕様表（Markdown）を書き出しました。" });
      return;
    }
    if (shareFormat === "csv") {
      const csv = formatBezierCurvePlanCsv(displayCurve, customPresets);
      triggerTextDownload(csv, "easing-curve-spec.csv", "text/csv;charset=utf-8");
      setShareNotice({ kind: "ok", text: "緩急仕様表（CSV）を書き出しました。" });
      return;
    }
    const packed = formatBezierCurvePackJson(customPresets);
    if (!packed.ok) {
      setShareNotice({
        kind: "error",
        text: packed.error ?? "保存済みの独自カーブが0件のためJSON書き出しはできません。",
      });
      return;
    }
    triggerTextDownload(packed.json, "easing-curve-pack.json", "application/json;charset=utf-8");
    setShareNotice({ kind: "ok", text: "独自カーブパック（JSON）を書き出しました。" });
  };

  const handleImportJson = () => {
    if (disabled) return;
    const result = importBezierCurvePackJson(importText, customPresets, conflictPolicy);
    if (!result.ok) {
      setShareNotice({ kind: "error", text: result.error ?? "JSON取り込みに失敗しました。" });
      return;
    }
    setCustomPresets(result.nextPresets);
    saveBezierCurvePresets(result.nextPresets);
    const { added, overwritten, renamed, skipped, rejected } = result.summary;
    setShareNotice({
      kind: "ok",
      text: `取込完了: 追加${added} / 上書${overwritten} / 別名${renamed} / 省略${skipped} / 除外${rejected}`,
    });
    setImportText("");
  };

  const handleImportFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setImportText(reader.result);
        setShareNotice({ kind: "ok", text: `「${file.name}」を読み込みました。` });
      }
    };
    reader.onerror = () => {
      setShareNotice({ kind: "error", text: "ファイルの読み込みに失敗しました。" });
    };
    reader.readAsText(file, "utf-8");
    event.target.value = "";
  };

  const handleControlPointerDown = (
    e: ReactPointerEvent<SVGCircleElement>,
    handle: BezierHandleId,
  ) => {
    if (disabled || e.button !== 0) return;
    e.stopPropagation();
    const started = dragControllerRef.current?.begin({
      pointerId: e.pointerId,
      button: e.button,
      handle,
      originCurve: curve,
      layout: createEditorSvgLayout(curve),
      target: svgRef.current,
    });
    if (started) {
      lastMoveEventRef.current = null;
    }
  };

  const handleSvgPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const controller = dragControllerRef.current;
    if (!controller?.isActive() || disabled) return;
    lastMoveEventRef.current = e.nativeEvent;
    const originLayout = createEditorSvgLayout(controller.getOriginCurve() ?? curve);
    const coords = pointerToCurveCoords(e.clientX, e.clientY, originLayout);
    controller.updateHandle(e.pointerId, coords.x, coords.y);
  };

  const handleSvgPointerUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    dragControllerRef.current?.commit(e.pointerId);
  };

  const handleSvgPointerCancel = (e: ReactPointerEvent<SVGSVGElement>) => {
    dragControllerRef.current?.cancel(e.pointerId);
  };

  const handleSvgLostPointerCapture = (e: ReactPointerEvent<SVGSVGElement>) => {
    dragControllerRef.current?.cancel(e.pointerId);
  };

  const handleNumericFieldChange = (field: keyof CubicBezierCurve, raw: string) => {
    if (disabled) return;
    if (dragControllerRef.current?.isActive()) {
      dragControllerRef.current.cancel();
    }
    const parsed = Number.parseFloat(raw);
    if (!Number.isFinite(parsed)) return;
    emitIfChanged(clampCubicBezier({ ...curve, [field]: parsed }, 3));
  };

  const handlePresetSelect = (presetId: NamedBezierCurveId) => {
    if (disabled) return;
    if (dragControllerRef.current?.isActive()) {
      dragControllerRef.current.cancel();
    }
    emitIfChanged(getNamedBezierCurve(presetId));
  };

  const handleResetCurve = () => {
    if (disabled) return;
    if (dragControllerRef.current?.isActive()) {
      dragControllerRef.current.cancel();
    }
    emitIfChanged(clampCubicBezier(defaultCurve, 3));
  };

  const handleHandleKeyDown = (handle: BezierHandleId, e: ReactKeyboardEvent<SVGCircleElement>) => {
    const next = computeNextBezierHandleFromKey({
      curve,
      handle,
      event: e,
      disabled,
      dragging: dragControllerRef.current?.isActive() ?? false,
    });
    if (!next) return;
    e.preventDefault();
    onChange(next);
  };

  const unitTop = p3Svg.svgY;
  const unitBottom = p0Svg.svgY;
  const unitLeft = p0Svg.svgX;
  const unitRight = p3Svg.svgX;
  const unitWidth = unitRight - unitLeft;
  const unitHeight = unitBottom - unitTop;

  return (
    <div data-testid="bezier-curve-editor" className="space-y-2">
      {/* Header Row: Human-Readable Easing Summary + Preview Toggle + Reset */}
      <div className="flex items-center justify-between gap-1.5">
        <span
          data-testid="bezier-human-summary"
          title={curveSummaryLabel}
          className="truncate text-[10px] text-[var(--text-secondary)] tabular-nums"
        >
          {curveSummaryLabel}
        </span>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            aria-label={previewPlaying ? "カーブプレビューを一時停止" : "カーブプレビューを再生"}
            aria-pressed={previewPlaying}
            onClick={() => setPreviewPlaying((v) => !v)}
            className={`flex h-[20px] items-center gap-1 rounded-[2px] border px-1.5 text-[10px] font-medium ${
              previewPlaying
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            {previewPlaying ? <Pause className="h-2.5 w-2.5" /> : <Play className="h-2.5 w-2.5" />}
            <span>{previewPlaying ? "停止" : "試動"}</span>
          </button>
          <button
            type="button"
            disabled={disabled}
            aria-label="ベジェ曲線を初期化"
            onClick={handleResetCurve}
            className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <RotateCcw className="h-2.5 w-2.5" />
          </button>
        </div>
      </div>

      {/* Compact Operations Toolbar: History / A-B Compare / Drawers */}
      <div
        data-testid="bezier-ops-toolbar"
        className="flex flex-wrap items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1"
      >
        <button
          type="button"
          data-testid="bezier-undo-btn"
          disabled={disabled || !canUndo}
          onClick={handleUndo}
          title="1つ前のカーブに戻す"
          className="inline-flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          <Undo2 className="h-2.5 w-2.5" />
          <span>戻す</span>
        </button>
        <button
          type="button"
          data-testid="bezier-redo-btn"
          disabled={disabled || !canRedo}
          onClick={handleRedo}
          title="戻したカーブをやり直す"
          className="inline-flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          <Redo2 className="h-2.5 w-2.5" />
          <span>進む</span>
        </button>
        <span
          data-testid="bezier-history-count"
          className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0.5 text-[10px] text-[var(--text-secondary)] tabular-nums"
        >
          履歴 {history.index + 1}/{BEZIER_CURVE_HISTORY_MAX}
        </span>

        <button
          type="button"
          data-testid="bezier-record-a-btn"
          disabled={disabled}
          onClick={() => setSnapshotA(cloneCubicBezier(displayCurve))}
          className="inline-flex h-[20px] items-center whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-100"
        >
          案A記録
        </button>
        {snapshotA && (
          <button
            type="button"
            data-testid="bezier-apply-a-btn"
            disabled={disabled}
            onClick={() => emitIfChanged(cloneCubicBezier(snapshotA))}
            className="inline-flex h-[20px] items-center whitespace-nowrap rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 text-[10px] font-medium text-[var(--tone-blue-fg)] hover:bg-[var(--tone-blue-bg-hover)] disabled:cursor-not-allowed disabled:opacity-100"
          >
            案A
          </button>
        )}
        <button
          type="button"
          data-testid="bezier-record-b-btn"
          disabled={disabled}
          onClick={() => setSnapshotB(cloneCubicBezier(displayCurve))}
          className="inline-flex h-[20px] items-center whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-100"
        >
          案B記録
        </button>
        {snapshotB && (
          <button
            type="button"
            data-testid="bezier-apply-b-btn"
            disabled={disabled}
            onClick={() => emitIfChanged(cloneCubicBezier(snapshotB))}
            className="inline-flex h-[20px] items-center whitespace-nowrap rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 text-[10px] font-medium text-[var(--tone-emerald-fg)] hover:bg-[var(--tone-emerald-bg-hover)] disabled:cursor-not-allowed disabled:opacity-100"
          >
            案B
          </button>
        )}
        {snapshotA && snapshotB && (
          <span
            data-testid="bezier-ab-diff"
            className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1 py-0.5 text-[10px] font-medium text-[var(--tone-amber-fg)] tabular-nums"
          >
            差分 {abDiff.count}座標
          </span>
        )}

        <button
          type="button"
          data-testid="bezier-presets-toggle"
          aria-expanded={presetsDrawerOpen}
          disabled={disabled}
          onClick={() => setPresetsDrawerOpen((v) => !v)}
          className={`inline-flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium disabled:cursor-not-allowed disabled:opacity-100 ${
            presetsDrawerOpen
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Star className="h-2.5 w-2.5" />
          <span>独自 ({customPresets.length})</span>
        </button>
        <button
          type="button"
          data-testid="bezier-share-toggle"
          aria-expanded={shareDrawerOpen}
          disabled={disabled}
          onClick={() => setShareDrawerOpen((v) => !v)}
          className={`inline-flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium disabled:cursor-not-allowed disabled:opacity-100 ${
            shareDrawerOpen
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <FileJson className="h-2.5 w-2.5" />
          <span>共有</span>
        </button>
      </div>

      {storageNotice && (
        <div
          role="status"
          data-testid="bezier-storage-notice"
          className="flex items-center justify-between gap-1 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1 text-[10px] text-[var(--tone-amber-fg)]"
        >
          <span className="min-w-0">{storageNotice}</span>
          <button
            type="button"
            onClick={() => setStorageNotice(null)}
            className="shrink-0 underline"
          >
            閉じる
          </button>
        </div>
      )}

      {/* Collapsible Custom Curves Drawer */}
      {presetsDrawerOpen && (
        <div
          data-testid="bezier-presets-drawer"
          className="space-y-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2"
        >
          <label className="flex min-w-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5">
            <Search className="h-3 w-3 shrink-0 text-[var(--text-secondary)]" />
            <input
              type="search"
              aria-label="独自カーブを検索"
              data-testid="bezier-presets-search"
              value={presetQuery}
              onChange={(e) => setPresetQuery(e.target.value)}
              placeholder="名前・メモ・特徴で検索"
              className="min-w-0 flex-1 bg-transparent text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none"
            />
          </label>

          <div className="space-y-1">
            <input
              type="text"
              disabled={disabled}
              aria-label="独自カーブ名"
              data-testid="bezier-preset-name-input"
              value={newPresetName}
              onChange={(e) => {
                setNewPresetName(e.target.value);
                if (presetError) setPresetError(null);
              }}
              placeholder="カーブ名（例: キビキビ停止）"
              className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
            />
            <div className="flex items-center gap-1">
              <input
                type="text"
                disabled={disabled}
                aria-label="独自カーブメモ"
                data-testid="bezier-preset-memo-input"
                value={newPresetMemo}
                onChange={(e) => setNewPresetMemo(e.target.value)}
                onKeyDown={(e) => {
                  if (isImeComposingStudioKey(e)) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (!disabled) handleSaveCustomPreset();
                  }
                }}
                placeholder="用途メモ（任意）"
                className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
              />
              <button
                type="button"
                disabled={disabled}
                data-testid="bezier-preset-save-btn"
                onClick={handleSaveCustomPreset}
                className="inline-flex h-[22px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-100"
              >
                <BookmarkPlus className="h-2.5 w-2.5 text-[var(--accent-focus)]" />
                <span>保存</span>
              </button>
            </div>
          </div>

          {presetError && (
            <div
              role="alert"
              data-testid="bezier-preset-error"
              className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 py-0.5 text-[10px] text-[var(--btn-danger-fg)]"
            >
              {presetError}
            </div>
          )}

          {filteredCustomPresets.length === 0 ? (
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-[10px] text-[var(--text-secondary)]">
              {customPresets.length === 0
                ? "保存済みの独自カーブはありません。"
                : "検索条件に一致する独自カーブがありません。"}
            </div>
          ) : (
            <div className="max-h-[140px] space-y-1 overflow-y-auto">
              {filteredCustomPresets.map((item) => (
                <div
                  key={item.id}
                  data-testid={`bezier-preset-card-${item.id}`}
                  className="flex items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1"
                >
                  <button
                    type="button"
                    disabled={disabled}
                    data-testid={`bezier-preset-fav-${item.id}`}
                    aria-pressed={item.favorite}
                    aria-label={
                      item.favorite ? `${item.label} の固定解除` : `${item.label} を先頭固定`
                    }
                    onClick={() => handleToggleFavorite(item.id)}
                    className={`shrink-0 rounded-[2px] p-0.5 hover:bg-[var(--bg-hover)] disabled:opacity-100 ${
                      item.favorite ? "text-[var(--tone-amber-fg)]" : "text-[var(--text-secondary)]"
                    }`}
                  >
                    <Star className="h-2.5 w-2.5" fill={item.favorite ? "currentColor" : "none"} />
                  </button>
                  <button
                    type="button"
                    disabled={disabled}
                    data-testid={`bezier-preset-apply-${item.id}`}
                    onClick={() => emitIfChanged(cloneCubicBezier(item.curve))}
                    className="min-w-0 flex-1 text-left hover:opacity-90 disabled:opacity-100"
                  >
                    <div className="truncate text-[10px] font-medium text-[var(--text-primary)]">
                      {item.label}
                    </div>
                    <div className="truncate text-[10px] text-[var(--text-secondary)] tabular-nums">
                      ({item.curve.x1.toFixed(2)}, {item.curve.y1.toFixed(2)},{" "}
                      {item.curve.x2.toFixed(2)}, {item.curve.y2.toFixed(2)})
                      {item.memo ? ` · ${item.memo}` : ""}
                    </div>
                  </button>
                  <button
                    type="button"
                    disabled={disabled}
                    data-testid={`bezier-preset-delete-${item.id}`}
                    aria-label={`${item.label} を削除`}
                    onClick={() => handleDeleteCustomPreset(item.id)}
                    className="shrink-0 rounded-[2px] p-0.5 text-[var(--text-secondary)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)] disabled:opacity-100"
                  >
                    <Trash2 className="h-2.5 w-2.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Collapsible 3-Format Spec Share & Safe JSON Import Drawer */}
      {shareDrawerOpen && (
        <div
          data-testid="bezier-share-drawer"
          className="space-y-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-1">
            <div className="flex items-center gap-1">
              {(
                [
                  { id: "markdown", label: "Markdown" },
                  { id: "csv", label: "CSV" },
                  { id: "json", label: "JSON" },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  disabled={disabled}
                  data-testid={`bezier-share-tab-${tab.id}`}
                  aria-pressed={shareFormat === tab.id}
                  onClick={() => {
                    setShareFormat(tab.id);
                    setShareNotice(null);
                  }}
                  className={`h-[20px] rounded-[2px] border px-1.5 text-[10px] font-medium disabled:opacity-100 ${
                    shareFormat === tab.id
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={disabled}
                data-testid="bezier-share-copy-btn"
                onClick={() => void handleCopySharePreview()}
                className="inline-flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-100"
              >
                <Copy className="h-2.5 w-2.5" />
                <span>コピー</span>
              </button>
              <button
                type="button"
                disabled={disabled}
                data-testid="bezier-share-export-btn"
                onClick={handleDownloadSharePreview}
                className="inline-flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-100"
              >
                <Download className="h-2.5 w-2.5 text-[var(--accent-focus)]" />
                <span>書出</span>
              </button>
            </div>
          </div>

          <textarea
            readOnly
            aria-label="緩急仕様・共有プレビュー"
            data-testid="bezier-share-preview"
            rows={4}
            value={sharePreview}
            className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1 font-mono text-[10px] text-[var(--text-primary)] outline-none"
          />

          <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <label className="flex items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                <span>重複時の扱い:</span>
                <select
                  data-testid="bezier-conflict-policy"
                  value={conflictPolicy}
                  onChange={(e) =>
                    setConflictPolicy(e.target.value as BezierCurveImportConflictPolicy)
                  }
                  className="h-[20px] rounded-[2px] border px-1 text-[10px]"
                >
                  <option value="skip">スキップ</option>
                  <option value="overwrite">上書き</option>
                  <option value="rename">別名保存</option>
                </select>
              </label>
              <div className="flex items-center gap-1">
                <input
                  ref={importFileRef}
                  type="file"
                  accept=".json,application/json"
                  onChange={handleImportFileChange}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="bezier-import-file-btn"
                  onClick={() => importFileRef.current?.click()}
                  className="inline-flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-100"
                >
                  <Upload className="h-2.5 w-2.5" />
                  <span>選択</span>
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="bezier-import-run-btn"
                  onClick={handleImportJson}
                  className="inline-flex h-[20px] items-center rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-100"
                >
                  取り込み
                </button>
              </div>
            </div>
            <textarea
              aria-label="取り込むJSONカーブパック"
              data-testid="bezier-import-input"
              rows={2}
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              placeholder="JSONカーブパックを貼り付け"
              className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent-focus)]"
            />
          </div>

          {shareNotice && (
            <div
              role={shareNotice.kind === "error" ? "alert" : "status"}
              data-testid="bezier-share-notice"
              className={`rounded-[2px] border px-2 py-0.5 text-[10px] ${
                shareNotice.kind === "error"
                  ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                  : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
              }`}
            >
              {shareNotice.text}
            </div>
          )}
        </div>
      )}

      {/* Interactive SVG Cubic Bezier Graph */}
      <div className="relative overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)]">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          role="img"
          aria-label={`3次ベジェ曲線エディタ ${curveSummaryLabel}`}
          onPointerMove={handleSvgPointerMove}
          onPointerUp={handleSvgPointerUp}
          onPointerCancel={handleSvgPointerCancel}
          onLostPointerCapture={handleSvgLostPointerCapture}
          className="block h-[176px] w-full touch-none select-none"
        >
          {/* Overshoot / Anticipation outer bands */}
          <rect
            x={unitLeft}
            y={layout.padTop}
            width={unitWidth}
            height={Math.max(0, unitTop - layout.padTop)}
            fill="var(--bg-subbar)"
          />
          <rect
            x={unitLeft}
            y={unitBottom}
            width={unitWidth}
            height={Math.max(0, layout.height - layout.padBottom - unitBottom)}
            fill="var(--bg-subbar)"
          />

          {/* Unit [0,1] x [0,1] Primary Coordinate Box */}
          <rect
            x={unitLeft}
            y={unitTop}
            width={unitWidth}
            height={unitHeight}
            fill="var(--bg-panel)"
            stroke="var(--border-default)"
            strokeWidth="1"
          />

          {/* Quarter Grid Lines inside [0,1]x[0,1] */}
          {[0.25, 0.5, 0.75].map((tick) => {
            const gx = unitLeft + tick * unitWidth;
            const gy = unitBottom - tick * unitHeight;
            return (
              <g key={tick} stroke="var(--border-subtle)" strokeWidth="1">
                <line x1={gx} y1={unitTop} x2={gx} y2={unitBottom} />
                <line x1={unitLeft} y1={gy} x2={unitRight} y2={gy} />
              </g>
            );
          })}

          {/* Axis labels */}
          <text
            data-testid="bezier-axis-label-top"
            x={unitLeft - 4}
            y={unitTop + 3}
            textAnchor="end"
            style={{ fill: "var(--text-secondary)" }}
            fontSize="10"
          >
            1.0
          </text>
          <text
            data-testid="bezier-axis-label-bottom"
            x={unitLeft - 4}
            y={unitBottom + 3}
            textAnchor="end"
            style={{ fill: "var(--text-secondary)" }}
            fontSize="10"
          >
            0.0
          </text>

          {/* Linear Identity Diagonal */}
          <line
            x1={p0Svg.svgX}
            y1={p0Svg.svgY}
            x2={p3Svg.svgX}
            y2={p3Svg.svgY}
            style={{ stroke: "var(--border-default)" }}
            strokeWidth="1"
            strokeDasharray="3 3"
          />

          {/* Tangent Handle Arms (P0 -> P1 and P3 -> P2) */}
          <line
            x1={p0Svg.svgX}
            y1={p0Svg.svgY}
            x2={p1Svg.svgX}
            y2={p1Svg.svgY}
            style={{ stroke: "var(--bezier-p1-fg)" }}
            strokeOpacity="0.72"
            strokeWidth="1.25"
          />
          <line
            x1={p3Svg.svgX}
            y1={p3Svg.svgY}
            x2={p2Svg.svgX}
            y2={p2Svg.svgY}
            style={{ stroke: "var(--bezier-p2-fg)" }}
            strokeOpacity="0.72"
            strokeWidth="1.25"
          />

          {/* Evaluated Cubic Bezier Curve */}
          <path
            data-testid="bezier-curve-path"
            d={curvePath}
            fill="none"
            style={{ stroke: "var(--text-primary)" }}
            strokeWidth="2.2"
          />

          {/* Fixed Endpoints P0=(0,0) and P3=(1,1) */}
          <circle cx={p0Svg.svgX} cy={p0Svg.svgY} r={3} style={{ fill: "var(--text-secondary)" }} />
          <circle cx={p3Svg.svgX} cy={p3Svg.svgY} r={3} style={{ fill: "var(--text-secondary)" }} />

          {/* Live Motion Preview Dot on Curve */}
          <circle
            data-testid="bezier-preview-dot"
            cx={previewDotSvg.svgX}
            cy={previewDotSvg.svgY}
            r={3.5}
            style={{ fill: "var(--status-ok)", stroke: "var(--bg-canvas)" }}
            strokeWidth="1"
          />

          {/* Draggable Control Point P1 */}
          <circle
            role="slider"
            tabIndex={disabled ? -1 : 0}
            data-bezier-handle="p1"
            aria-label={`制御点 P1 (X: ${displayCurve.x1.toFixed(2)}, Y: ${displayCurve.y1.toFixed(2)})`}
            aria-valuemin={MIN_BEZIER_X}
            aria-valuemax={MAX_BEZIER_X}
            aria-valuenow={displayCurve.x1}
            cx={p1Svg.svgX}
            cy={p1Svg.svgY}
            r={activeHandle === "p1" ? 6 : 5}
            style={{
              fill: activeHandle === "p1" ? "var(--bezier-p1-fg)" : "var(--bg-panel)",
              stroke: "var(--bezier-p1-fg)",
            }}
            strokeWidth="2"
            onPointerDown={(e) => handleControlPointerDown(e, "p1")}
            onKeyDown={(e) => handleHandleKeyDown("p1", e)}
            className={disabled ? "cursor-not-allowed" : "cursor-grab outline-none"}
          >
            <title>{`P1 (${displayCurve.x1.toFixed(2)}, ${displayCurve.y1.toFixed(2)}) ドラッグで調整`}</title>
          </circle>

          {/* Draggable Control Point P2 */}
          <circle
            role="slider"
            tabIndex={disabled ? -1 : 0}
            data-bezier-handle="p2"
            aria-label={`制御点 P2 (X: ${displayCurve.x2.toFixed(2)}, Y: ${displayCurve.y2.toFixed(2)})`}
            aria-valuemin={MIN_BEZIER_X}
            aria-valuemax={MAX_BEZIER_X}
            aria-valuenow={displayCurve.x2}
            cx={p2Svg.svgX}
            cy={p2Svg.svgY}
            r={activeHandle === "p2" ? 6 : 5}
            style={{
              fill: activeHandle === "p2" ? "var(--bezier-p2-fg)" : "var(--bg-panel)",
              stroke: "var(--bezier-p2-fg)",
            }}
            strokeWidth="2"
            onPointerDown={(e) => handleControlPointerDown(e, "p2")}
            onKeyDown={(e) => handleHandleKeyDown("p2", e)}
            className={disabled ? "cursor-not-allowed" : "cursor-grab outline-none"}
          >
            <title>{`P2 (${displayCurve.x2.toFixed(2)}, ${displayCurve.y2.toFixed(2)}) ドラッグで調整`}</title>
          </circle>
        </svg>
      </div>

      {/* Motion Preview Track Bar */}
      <div className="space-y-1">
        <div className="flex items-center justify-between text-[10px] text-[var(--text-secondary)] tabular-nums">
          <span>進捗プレビュー</span>
          <span>
            時間 {Math.round(previewPhase * 100)}% → 変化 {Math.round(previewY * 100)}%
          </span>
        </div>
        <div className="relative h-3 overflow-hidden rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
          <div className="absolute inset-y-0 left-1/2 w-[1px] bg-[var(--border-subtle)]" />
          <div
            data-testid="bezier-motion-track-dot"
            className="absolute top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--status-ok)]"
            style={{ left: `${trackDotPercent}%` }}
          />
        </div>
      </div>

      {/* Direct Numeric Coordinate Inputs (X1, Y1, X2, Y2) */}
      <div data-testid="bezier-coord-grid" className="grid grid-cols-2 gap-1.5">
        {(
          [
            {
              key: "x1",
              label: "X1",
              min: MIN_BEZIER_X,
              max: MAX_BEZIER_X,
              color: "text-[var(--bezier-p1-fg)]",
            },
            {
              key: "y1",
              label: "Y1",
              min: MIN_BEZIER_Y,
              max: MAX_BEZIER_Y,
              color: "text-[var(--bezier-p1-fg)]",
            },
            {
              key: "x2",
              label: "X2",
              min: MIN_BEZIER_X,
              max: MAX_BEZIER_X,
              color: "text-[var(--bezier-p2-fg)]",
            },
            {
              key: "y2",
              label: "Y2",
              min: MIN_BEZIER_Y,
              max: MAX_BEZIER_Y,
              color: "text-[var(--bezier-p2-fg)]",
            },
          ] as const
        ).map((item) => (
          <label
            key={item.key}
            className="flex min-w-0 items-center justify-between gap-2 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[11px]"
          >
            <span className={`shrink-0 font-semibold ${item.color}`}>{item.label}</span>
            <input
              type="number"
              aria-label={`ベジェ ${item.label}`}
              disabled={disabled}
              min={item.min}
              max={item.max}
              step={0.05}
              value={Number(displayCurve[item.key].toFixed(2))}
              onChange={(e) => handleNumericFieldChange(item.key, e.target.value)}
              className="min-w-[68px] flex-1 bg-transparent text-right text-[11px] font-medium text-[var(--text-primary)] tabular-nums outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            />
          </label>
        ))}
      </div>

      {/* 6 Standard Easing Curves 1-Click Switcher */}
      <fieldset aria-label="定番イージング曲線" className="m-0 grid grid-cols-3 gap-1 border-0 p-0">
        {NAMED_BEZIER_CURVES.map((option) => {
          const active = activePresetId === option.id;
          return (
            <button
              key={option.id}
              type="button"
              disabled={disabled}
              data-bezier-preset={option.id}
              aria-pressed={active}
              title={option.description}
              onClick={() => handlePresetSelect(option.id)}
              className={`h-[22px] truncate rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                active
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              {option.label}
            </button>
          );
        })}
      </fieldset>
    </div>
  );
}
