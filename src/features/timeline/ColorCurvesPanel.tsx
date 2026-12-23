import {
  ClipboardCopy,
  ClipboardPaste,
  Download,
  FolderCog,
  Redo2,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Star,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  attachActiveDragAbortListeners,
  matchesActivePointerId,
  releasePointerCaptureSafely,
  trySetPointerCapture,
} from "../../app/pointerImeGuards";
import {
  buildColorCurvesPresetSpec,
  buildQuickHueAnchorPoints,
  COLOR_CURVE_CHANNELS,
  COLOR_CURVE_QUICK_ANCHORS,
  COLOR_CURVES_PRESETS,
  type ColorCurveKind,
  type ColorCurvePoint,
  type ColorCurvesPresetId,
  type ColorCurvesSpec,
  createDefaultColorCurvesSpec,
  evaluateColorCurve,
  hueDegToUnit,
  hueUnitToDeg,
  isColorCurvesDefault,
  isCurveFlat,
  isPeriodicHueCurve,
  MAX_HUE_VS_HUE_SHIFT_DEG,
  MAX_HUE_VS_LUM_SHIFT,
  removeColorCurvePoint,
  upsertColorCurvePoint,
  wrapHueUnit,
} from "./colorCurvesEngine";
import {
  ALL_COLOR_CURVE_KINDS,
  areColorCurvesSpecsEqual,
  COLOR_CURVES_PRESET_NAME_MAX,
  COLOR_CURVES_PRESET_NOTE_MAX,
  type ColorCurvesConflictPolicy,
  type ColorCurvesCustomPreset,
  cloneColorCurvesSpec,
  colorCurvesPresetActions,
  diffColorCurveChannels,
  filterAndSortColorCurvesPresets,
  matchColorCurvesPresetId,
  useColorCurvesPresetStore,
} from "./colorCurvesPresetStore";

export interface ColorCurvesPanelProps {
  readonly spec: ColorCurvesSpec;
  readonly disabled?: boolean;
  readonly nodeBypassed?: boolean;
  readonly initialCurveKind?: ColorCurveKind;
  readonly onChange: (next: ColorCurvesSpec) => void;
  readonly onApplyPreset?: (presetId: ColorCurvesPresetId) => void;
  readonly onResetCurve?: (kind: ColorCurveKind) => void;
  readonly onResetAll: () => void;
  readonly canUndo?: boolean;
  readonly canRedo?: boolean;
  readonly onUndo?: () => void;
  readonly onRedo?: () => void;
  /** Optional clip identifier to isolate Undo/Redo fallback and A/B snapshots across clips */
  readonly clipScopeKey?: string;
  /** Optional initial expanded state for the JSON share/exchange drawer */
  readonly defaultExchangeOpen?: boolean;
}

const MAX_UNDO_STEPS = 50;
const DISABLED_CONTROL_CLS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

const SVG_WIDTH = 240;
const SVG_HEIGHT = 148;
const PLOT_LEFT = 10;
const PLOT_RIGHT = 230;
const PLOT_TOP = 12;
const PLOT_BOTTOM = 122;
const PLOT_WIDTH = PLOT_RIGHT - PLOT_LEFT;
const PLOT_HEIGHT = PLOT_BOTTOM - PLOT_TOP;
const PLOT_MID_Y = PLOT_TOP + PLOT_HEIGHT * 0.5;
const BAR_TOP = 128;
const BAR_HEIGHT = 10;
const CURVE_SAMPLES = 96;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function pointToSvgX(x: number): number {
  return PLOT_LEFT + clamp(x, 0, 1) * PLOT_WIDTH;
}

function pointToSvgY(y: number): number {
  return PLOT_MID_Y - clamp(y, -1, 1) * (PLOT_HEIGHT * 0.5);
}

function clientToPlotPoint(
  svg: SVGSVGElement,
  clientX: number,
  clientY: number,
  periodic: boolean,
): ColorCurvePoint {
  const rect = svg.getBoundingClientRect();
  const safeW = rect.width > 1 ? rect.width : SVG_WIDTH;
  const safeH = rect.height > 1 ? rect.height : SVG_HEIGHT;
  const svgX = ((clientX - rect.left) / safeW) * SVG_WIDTH;
  const svgY = ((clientY - rect.top) / safeH) * SVG_HEIGHT;
  const rawX = clamp((svgX - PLOT_LEFT) / PLOT_WIDTH, 0, periodic ? 0.999 : 1);
  const rawY = clamp((PLOT_MID_Y - svgY) / (PLOT_HEIGHT * 0.5), -1, 1);
  return {
    x: Number(rawX.toFixed(4)),
    y: Number(rawY.toFixed(3)),
  };
}

function formatHuePointSwatch(kind: ColorCurveKind, x: number): string {
  if (isPeriodicHueCurve(kind)) {
    const deg = Math.round(hueUnitToDeg(x));
    return `hsl(${deg}, 88%, 56%)`;
  }
  const lum = Math.round(clamp(x, 0, 1) * 230 + 18);
  return `rgb(${lum}, ${lum}, ${lum})`;
}

function formatCurveReadout(kind: ColorCurveKind, point: ColorCurvePoint | null): string {
  if (!point) {
    return "クリックで点追加・ドラッグ移動・ダブルクリック削除";
  }
  if (kind === "hue_vs_hue") {
    const deg = Math.round(hueUnitToDeg(point.x));
    const shift = Math.round(point.y * MAX_HUE_VS_HUE_SHIFT_DEG);
    return `色相 ${deg}° → ${shift >= 0 ? `+${shift}` : `${shift}`}°`;
  }
  if (kind === "hue_vs_sat") {
    const deg = Math.round(hueUnitToDeg(point.x));
    const pct = Math.round((1 + point.y) * 100);
    return `色相 ${deg}° → 彩度 ${pct}%`;
  }
  if (kind === "hue_vs_lum") {
    const deg = Math.round(hueUnitToDeg(point.x));
    const lumPct = Math.round(point.y * MAX_HUE_VS_LUM_SHIFT * 100);
    return `色相 ${deg}° → 輝度 ${lumPct >= 0 ? `+${lumPct}` : `${lumPct}`}%`;
  }
  const lumaPct = Math.round(clamp(point.x, 0, 1) * 100);
  const satPct = Math.round((1 + point.y) * 100);
  return `輝度 ${lumaPct}% → 彩度 ${satPct}%`;
}

function findNearestPointIndex(
  points: readonly ColorCurvePoint[],
  targetX: number,
  periodic: boolean,
): number {
  let bestIdx = -1;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < points.length; i += 1) {
    const raw = Math.abs(points[i].x - targetX);
    const dist = periodic ? Math.min(raw, 1 - raw) : raw;
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function haveCurvePointsChanged(
  a: readonly ColorCurvePoint[],
  b: readonly ColorCurvePoint[],
): boolean {
  if (a.length !== b.length) return true;
  for (let i = 0; i < a.length; i += 1) {
    if (Math.abs(a[i].x - b[i].x) > 1e-5 || Math.abs(a[i].y - b[i].y) > 1e-5) {
      return true;
    }
  }
  return false;
}

export function haveColorCurvesChanged(a: ColorCurvesSpec, b: ColorCurvesSpec): boolean {
  return (
    haveCurvePointsChanged(a.hue_vs_hue, b.hue_vs_hue) ||
    haveCurvePointsChanged(a.hue_vs_sat, b.hue_vs_sat) ||
    haveCurvePointsChanged(a.hue_vs_lum, b.hue_vs_lum) ||
    haveCurvePointsChanged(a.lum_vs_sat, b.lum_vs_sat)
  );
}

interface ActiveCurveDrag {
  pointerId: number;
  kind: ColorCurveKind;
  index: number;
  startSpec: ColorCurvesSpec;
  latestSpec: ColorCurvesSpec;
}

export function ColorCurvesPanel({
  spec,
  disabled = false,
  nodeBypassed = false,
  initialCurveKind = "hue_vs_hue",
  onChange,
  onApplyPreset: _onApplyPreset,
  onResetCurve,
  onResetAll,
  canUndo = false,
  canRedo = false,
  onUndo,
  onRedo,
  clipScopeKey,
  defaultExchangeOpen = false,
}: ColorCurvesPanelProps) {
  const uid = useId().replace(/:/g, "");
  const [activeKind, setActiveKind] = useState<ColorCurveKind>(initialCurveKind);
  const [selectedPointIndex, setSelectedPointIndex] = useState<number | null>(null);
  const [draftSpec, setDraftSpec] = useState<ColorCurvesSpec | null>(null);

  // Per-clip Undo/Redo fallback (used only when parent does not provide onUndo/onRedo) & A/B compare
  const [localPast, setLocalPast] = useState<readonly ColorCurvesSpec[]>([]);
  const [localFuture, setLocalFuture] = useState<readonly ColorCurvesSpec[]>([]);
  const [slotA, setSlotA] = useState<ColorCurvesSpec | null>(null);
  const [slotB, setSlotB] = useState<ColorCurvesSpec | null>(null);
  const [activeSlot, setActiveSlot] = useState<"A" | "B" | null>(null);

  // Custom looks store & UI state
  const presetStore = useColorCurvesPresetStore();
  const [nameDraft, setNameDraft] = useState("");
  const [noteDraft, setNoteDraft] = useState("");
  const [favDraft, setFavDraft] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [feedback, setFeedback] = useState<{
    readonly kind: "ok" | "error";
    readonly text: string;
  } | null>(null);

  // JSON share drawer state
  const [exchangeOpen, setExchangeOpen] = useState(defaultExchangeOpen);
  const [exportJsonText, setExportJsonText] = useState("");
  const [importJsonText, setImportJsonText] = useState("");
  const [importPolicy, setImportPolicy] = useState<ColorCurvesConflictPolicy>("skip");
  const [exchangeFeedback, setExchangeFeedback] = useState<{
    readonly kind: "ok" | "error";
    readonly text: string;
  } | null>(null);

  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragStateRef = useRef<ActiveCurveDrag | null>(null);
  const abortCleanupRef = useRef<(() => void) | null>(null);
  const specRef = useRef(spec);
  specRef.current = spec;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const lastEmittedRef = useRef<ColorCurvesSpec | null>(null);
  const prevClipScopeRef = useRef<string | undefined>(clipScopeKey);

  const hasParentUndo = Boolean(onUndo);
  const hasParentRedo = Boolean(onRedo);
  const effectiveCanUndo = hasParentUndo ? canUndo : localPast.length > 0;
  const effectiveCanRedo = hasParentRedo ? canRedo : localFuture.length > 0;

  const commitSpec = (next: ColorCurvesSpec) => {
    const current = specRef.current;
    const clonedNext = cloneColorCurvesSpec(next);
    if (!areColorCurvesSpecsEqual(clonedNext, current)) {
      if (!hasParentUndo) {
        setLocalPast((prev) => [...prev, cloneColorCurvesSpec(current)].slice(-MAX_UNDO_STEPS));
        setLocalFuture([]);
      }
      lastEmittedRef.current = clonedNext;
    }
    onChangeRef.current(clonedNext);
  };
  const commitSpecRef = useRef(commitSpec);
  commitSpecRef.current = commitSpec;

  // Reset local Undo/Redo fallback & A/B snapshots ONLY on external clip changes
  useEffect(() => {
    const scopeChanged = prevClipScopeRef.current !== clipScopeKey;
    prevClipScopeRef.current = clipScopeKey;

    if (scopeChanged) {
      setLocalPast([]);
      setLocalFuture([]);
      setSlotA(null);
      setSlotB(null);
      setActiveSlot(null);
      lastEmittedRef.current = cloneColorCurvesSpec(spec);
      return;
    }

    if (
      lastEmittedRef.current !== null &&
      !areColorCurvesSpecsEqual(spec, lastEmittedRef.current)
    ) {
      setLocalPast([]);
      setLocalFuture([]);
      setSlotA(null);
      setSlotB(null);
      setActiveSlot(null);
    }
    lastEmittedRef.current = cloneColorCurvesSpec(spec);
  }, [spec, clipScopeKey]);

  const effectiveSpec = draftSpec ?? spec;
  const activeChannel =
    COLOR_CURVE_CHANNELS.find((ch) => ch.kind === activeKind) ?? COLOR_CURVE_CHANNELS[0];
  const activePoints = effectiveSpec[activeKind];
  const activeCurveFlat = isCurveFlat(activePoints);
  const isDefault = isColorCurvesDefault(effectiveSpec);
  const periodic = activeChannel.isPeriodicHue;
  const matchedPresetId = useMemo(() => matchColorCurvesPresetId(effectiveSpec), [effectiveSpec]);

  const clearAbortListeners = () => {
    const cleanup = abortCleanupRef.current;
    abortCleanupRef.current = null;
    cleanup?.();
  };

  const cancelActiveDrag = () => {
    const drag = dragStateRef.current;
    if (!drag) return;
    dragStateRef.current = null;
    clearAbortListeners();
    setDraftSpec(null);
    setSelectedPointIndex(null);
    releasePointerCaptureSafely(svgRef.current, drag.pointerId);
  };
  const cancelActiveDragRef = useRef(cancelActiveDrag);
  cancelActiveDragRef.current = cancelActiveDrag;

  const finishActiveDrag = (pointerId: number) => {
    const drag = dragStateRef.current;
    if (!drag || !matchesActivePointerId(drag.pointerId, pointerId)) return;
    dragStateRef.current = null;
    clearAbortListeners();
    setDraftSpec(null);
    releasePointerCaptureSafely(svgRef.current, drag.pointerId);
    if (haveColorCurvesChanged(drag.startSpec, drag.latestSpec)) {
      commitSpecRef.current(drag.latestSpec);
    }
  };
  const finishActiveDragRef = useRef(finishActiveDrag);
  finishActiveDragRef.current = finishActiveDrag;

  useEffect(() => () => cancelActiveDragRef.current(), []);

  const selectedPoint =
    selectedPointIndex !== null &&
    selectedPointIndex >= 0 &&
    selectedPointIndex < activePoints.length
      ? activePoints[selectedPointIndex]
      : null;

  const { curvePathD, areaPathD } = useMemo(() => {
    const cmds: string[] = [];
    for (let i = 0; i <= CURVE_SAMPLES; i += 1) {
      const x = i / CURVE_SAMPLES;
      const y = evaluateColorCurve(activeKind, activePoints, x);
      const sx = pointToSvgX(x);
      const sy = pointToSvgY(y);
      cmds.push(`${i === 0 ? "M" : "L"}${sx.toFixed(1)},${sy.toFixed(1)}`);
    }
    const lineD = cmds.join(" ");
    const fillD = `${lineD} L${PLOT_RIGHT.toFixed(1)},${PLOT_MID_Y.toFixed(1)} L${PLOT_LEFT.toFixed(1)},${PLOT_MID_Y.toFixed(1)} Z`;
    return { curvePathD: lineD, areaPathD: fillD };
  }, [activeKind, activePoints]);

  // ドラッグ中はローカル下書きのみ更新し、Undo 履歴・親副作用（バイパス解除/同期）の乱発を防ぐ
  useEffect(() => {
    const handleWindowPointerMove = (event: PointerEvent) => {
      const drag = dragStateRef.current;
      const svg = svgRef.current;
      if (!drag || !svg || !matchesActivePointerId(drag.pointerId, event.pointerId)) return;
      const currentPoints = drag.latestSpec[drag.kind];
      if (drag.index < 0 || drag.index >= currentPoints.length) return;
      const isPeriodic = isPeriodicHueCurve(drag.kind);
      const nextPt = clientToPlotPoint(svg, event.clientX, event.clientY, isPeriodic);
      const nextPoints = upsertColorCurvePoint(drag.kind, currentPoints, nextPt, drag.index);
      const nextIdx = findNearestPointIndex(nextPoints, nextPt.x, isPeriodic);
      const nextSpec: ColorCurvesSpec = {
        ...drag.latestSpec,
        enabled: true,
        presetId: null,
        [drag.kind]: nextPoints,
      };
      dragStateRef.current = {
        ...drag,
        index: nextIdx,
        latestSpec: nextSpec,
      };
      setSelectedPointIndex(nextIdx);
      setDraftSpec(nextSpec);
    };

    const handleWindowPointerUp = (event: PointerEvent) => {
      finishActiveDragRef.current(event.pointerId);
    };

    const handleWindowPointerCancel = (event: PointerEvent) => {
      const drag = dragStateRef.current;
      if (!drag || !matchesActivePointerId(drag.pointerId, event.pointerId)) return;
      cancelActiveDragRef.current();
    };

    window.addEventListener("pointermove", handleWindowPointerMove);
    window.addEventListener("pointerup", handleWindowPointerUp);
    window.addEventListener("pointercancel", handleWindowPointerCancel);
    return () => {
      window.removeEventListener("pointermove", handleWindowPointerMove);
      window.removeEventListener("pointerup", handleWindowPointerUp);
      window.removeEventListener("pointercancel", handleWindowPointerCancel);
    };
  }, []);

  const handleToggleEnabled = (enabled: boolean) => {
    commitSpec({
      ...spec,
      enabled,
    });
  };

  const handleUndoClick = () => {
    if (disabled) return;
    if (onUndo) {
      onUndo();
      return;
    }
    if (localPast.length === 0) return;
    const target = localPast[localPast.length - 1];
    const currentClone = cloneColorCurvesSpec(spec);
    setLocalPast((prev) => prev.slice(0, -1));
    setLocalFuture((prev) => [...prev, currentClone].slice(-MAX_UNDO_STEPS));
    const restored = cloneColorCurvesSpec(target);
    lastEmittedRef.current = restored;
    onChange(restored);
    setSelectedPointIndex(null);
    setFeedback({ kind: "ok", text: "直前のカーブ変更を取り消しました。" });
  };

  const handleRedoClick = () => {
    if (disabled) return;
    if (onRedo) {
      onRedo();
      return;
    }
    if (localFuture.length === 0) return;
    const target = localFuture[localFuture.length - 1];
    const currentClone = cloneColorCurvesSpec(spec);
    setLocalFuture((prev) => prev.slice(0, -1));
    setLocalPast((prev) => [...prev, currentClone].slice(-MAX_UNDO_STEPS));
    const restored = cloneColorCurvesSpec(target);
    lastEmittedRef.current = restored;
    onChange(restored);
    setSelectedPointIndex(null);
    setFeedback({ kind: "ok", text: "取り消したカーブ変更をやり直しました。" });
  };

  const handleResetActiveCurve = () => {
    setSelectedPointIndex(null);
    if (onResetCurve) {
      lastEmittedRef.current = cloneColorCurvesSpec({
        ...spec,
        presetId: null,
        [activeKind]: [],
      });
      onResetCurve(activeKind);
      return;
    }
    commitSpec({
      ...spec,
      presetId: null,
      [activeKind]: Object.freeze([]),
    });
  };

  const handleResetAllClick = () => {
    setSelectedPointIndex(null);
    if (!hasParentUndo && !isDefault) {
      setLocalPast((prev) => [...prev, cloneColorCurvesSpec(spec)].slice(-MAX_UNDO_STEPS));
      setLocalFuture([]);
    }
    lastEmittedRef.current = cloneColorCurvesSpec(createDefaultColorCurvesSpec());
    onResetAll();
  };

  const handlePresetClick = (presetId: ColorCurvesPresetId) => {
    setSelectedPointIndex(null);
    const next = buildColorCurvesPresetSpec(presetId);
    commitSpec(next);
    const label = COLOR_CURVES_PRESETS.find((p) => p.id === presetId)?.label ?? "";
    setFeedback({ kind: "ok", text: `「${label}」を適用しました。` });
  };

  const handleQuickHueAnchorClick = (hueDeg: number) => {
    if (disabled) return;
    const targetKind: ColorCurveKind = isPeriodicHueCurve(activeKind) ? activeKind : "hue_vs_sat";
    if (targetKind !== activeKind) {
      setActiveKind(targetKind);
    }
    const nextPoints = buildQuickHueAnchorPoints(spec[targetKind], hueDeg);
    const centerIdx = findNearestPointIndex(nextPoints, hueDegToUnit(hueDeg), true);
    setSelectedPointIndex(centerIdx >= 0 ? centerIdx : null);
    commitSpec({
      ...spec,
      enabled: true,
      presetId: null,
      [targetKind]: nextPoints,
    });
  };

  const handleCopy = () => {
    if (disabled) return;
    colorCurvesPresetActions.copySpec(spec);
    setFeedback({ kind: "ok", text: "現在の4系統カーブ設定をコピーしました。" });
  };

  const handlePaste = () => {
    if (disabled) return;
    const pasted = colorCurvesPresetActions.pasteSpec();
    if (!pasted) {
      setFeedback({ kind: "error", text: "コピー済みのカーブ設定がありません。" });
      return;
    }
    commitSpec({
      ...pasted,
      presetId: matchColorCurvesPresetId(pasted),
    });
    setSelectedPointIndex(null);
    setFeedback({ kind: "ok", text: "コピー済みの4系統カーブ設定を貼り付けました。" });
  };

  const handleSaveSlotA = () => {
    if (disabled) return;
    setSlotA(cloneColorCurvesSpec(spec));
    setActiveSlot("A");
    setFeedback({ kind: "ok", text: "現在のカーブを案Aに控えました。" });
  };

  const handleSaveSlotB = () => {
    if (disabled) return;
    setSlotB(cloneColorCurvesSpec(spec));
    setActiveSlot("B");
    setFeedback({ kind: "ok", text: "現在のカーブを案Bに控えました。" });
  };

  const handleToggleAB = () => {
    if (disabled || !slotA) return;
    if (!slotB) {
      setSlotB(cloneColorCurvesSpec(spec));
      setActiveSlot("A");
      commitSpec(slotA);
      setSelectedPointIndex(null);
      setFeedback({ kind: "ok", text: "案Aへ切り替えました（調整後を案Bに控え済み）。" });
      return;
    }
    if (activeSlot === "A") {
      setActiveSlot("B");
      commitSpec(slotB);
      setFeedback({ kind: "ok", text: "案Bへ切り替えました。" });
    } else {
      setActiveSlot("A");
      commitSpec(slotA);
      setFeedback({ kind: "ok", text: "案Aへ切り替えました。" });
    }
    setSelectedPointIndex(null);
  };

  const handleSaveCustomPreset = () => {
    if (disabled) return;
    const res = colorCurvesPresetActions.savePreset({
      name: nameDraft,
      note: noteDraft,
      spec,
      favorite: favDraft,
    });
    if (!res.ok || !res.preset) {
      setFeedback({ kind: "error", text: res.error ?? "ルックを保存できませんでした。" });
      return;
    }
    setNameDraft("");
    setNoteDraft("");
    setFavDraft(false);
    setFeedback({ kind: "ok", text: `「${res.preset.name}」を保存しました。` });
  };

  const handleApplyCustomPreset = (preset: ColorCurvesCustomPreset) => {
    if (disabled) return;
    const cloned = cloneColorCurvesSpec(preset.spec);
    commitSpec({
      ...cloned,
      presetId: matchColorCurvesPresetId(cloned),
    });
    setSelectedPointIndex(null);
    setFeedback({ kind: "ok", text: `「${preset.name}」を適用しました。` });
  };

  const handleExportJson = () => {
    const res = colorCurvesPresetActions.exportToJson();
    if (!res.ok) {
      setExportJsonText("");
      setExchangeFeedback({ kind: "error", text: res.error ?? "書き出しできませんでした。" });
      return;
    }
    setExportJsonText(res.json);
    setExchangeFeedback({
      kind: "ok",
      text: `自作ルック ${res.count}件の共有データを書き出しました。`,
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
    const res = colorCurvesPresetActions.importFromJson(importJsonText, importPolicy);
    if (!res.ok) {
      setExchangeFeedback({ kind: "error", text: res.error ?? res.summary });
      return;
    }
    setExchangeFeedback({ kind: "ok", text: res.summary });
  };

  const handleCanvasPointerDown = (event: React.PointerEvent<SVGSVGElement>) => {
    if (disabled || event.button !== 0 || dragStateRef.current) return;
    const svg = svgRef.current;
    if (!svg) return;
    const startSpec = specRef.current;
    const pt = clientToPlotPoint(svg, event.clientX, event.clientY, periodic);
    const nextPoints = upsertColorCurvePoint(activeKind, startSpec[activeKind], pt);
    const insertedIdx = findNearestPointIndex(nextPoints, pt.x, periodic);
    const nextSpec: ColorCurvesSpec = {
      ...startSpec,
      enabled: true,
      presetId: null,
      [activeKind]: nextPoints,
    };
    dragStateRef.current = {
      pointerId: event.pointerId,
      kind: activeKind,
      index: insertedIdx,
      startSpec,
      latestSpec: nextSpec,
    };
    trySetPointerCapture(svg, event.pointerId);
    abortCleanupRef.current = attachActiveDragAbortListeners({
      onCancel: () => cancelActiveDragRef.current(),
    });
    setSelectedPointIndex(insertedIdx);
    setDraftSpec(nextSpec);
  };

  const handlePointPointerDown = (event: React.PointerEvent<SVGCircleElement>, index: number) => {
    if (disabled || event.button !== 0 || dragStateRef.current) return;
    event.stopPropagation();
    const startSpec = specRef.current;
    dragStateRef.current = {
      pointerId: event.pointerId,
      kind: activeKind,
      index,
      startSpec,
      latestSpec: startSpec,
    };
    trySetPointerCapture(svgRef.current, event.pointerId);
    abortCleanupRef.current = attachActiveDragAbortListeners({
      onCancel: () => cancelActiveDragRef.current(),
    });
    setSelectedPointIndex(index);
    setDraftSpec(startSpec);
  };

  const handlePointDoubleClick = (event: React.MouseEvent<SVGCircleElement>, index: number) => {
    if (disabled) return;
    event.stopPropagation();
    cancelActiveDrag();
    const nextPoints = removeColorCurvePoint(activeKind, specRef.current[activeKind], index);
    setSelectedPointIndex(null);
    commitSpec({
      ...specRef.current,
      presetId: null,
      [activeKind]: nextPoints,
    });
  };

  const filteredPresets = useMemo(
    () =>
      filterAndSortColorCurvesPresets(
        presetStore.presets,
        presetStore.favoriteIds,
        searchQuery,
        favoritesOnly,
      ),
    [presetStore.presets, presetStore.favoriteIds, searchQuery, favoritesOnly],
  );
  const favoriteIdSet = useMemo(() => new Set(presetStore.favoriteIds), [presetStore.favoriteIds]);
  const hasClipboard = presetStore.clipboard !== null;
  const abDiffCount = useMemo(() => {
    if (!slotA) return null;
    return diffColorCurveChannels(slotA, slotB ?? spec).length;
  }, [slotA, slotB, spec]);

  const hueGradientId = `color-curves-hue-grad-${uid}`;
  const lumGradientId = `color-curves-lum-grad-${uid}`;

  return (
    <div
      data-testid="color-curves-panel"
      className="space-y-2 text-[10px] text-[var(--text-primary)]"
    >
      {/* Top Bar: Enable Toggle + Reset Active Curve / Reset All */}
      <div className="flex items-center justify-between gap-1">
        <label
          className={`flex shrink-0 items-center gap-1 select-none ${disabled ? "cursor-not-allowed" : "cursor-pointer"}`}
        >
          <input
            type="checkbox"
            data-testid="color-curves-enabled-toggle"
            checked={effectiveSpec.enabled}
            disabled={disabled}
            onChange={(e) => handleToggleEnabled(e.target.checked)}
            className="h-3.5 w-3.5 rounded-[2px] accent-[var(--accent-focus)]"
          />
          <span className="whitespace-nowrap text-[10px] font-medium text-[var(--text-primary)]">
            {effectiveSpec.enabled ? "有効" : "無効"}
          </span>
        </label>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            data-testid="color-curves-undo-btn"
            aria-label="トーンカーブ操作を元に戻す"
            disabled={disabled || !effectiveCanUndo}
            onClick={handleUndoClick}
            title="カーブ操作を元に戻す"
            className={`flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
          >
            <Undo2 className="h-2.5 w-2.5" />
          </button>
          <button
            type="button"
            data-testid="color-curves-redo-btn"
            aria-label="トーンカーブ操作をやり直す"
            disabled={disabled || !effectiveCanRedo}
            onClick={handleRedoClick}
            title="カーブ操作をやり直す"
            className={`flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
          >
            <Redo2 className="h-2.5 w-2.5" />
          </button>
          <button
            type="button"
            data-testid="color-curves-reset-curve-btn"
            disabled={disabled || (activeCurveFlat && activePoints.length === 0)}
            onClick={handleResetActiveCurve}
            title={`「${activeChannel.label}」カーブをフラットに戻す`}
            className={`h-[20px] shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
          >
            このカーブを戻す
          </button>
          <button
            type="button"
            data-testid="color-curves-reset-all-btn"
            disabled={disabled || isDefault}
            onClick={handleResetAllClick}
            title="4つの色相・彩度・輝度カーブをすべて初期状態に戻す"
            className={`flex h-[20px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
          >
            <RotateCcw className="h-2.5 w-2.5 shrink-0" />
            <span>すべて戻す</span>
          </button>
        </div>
      </div>

      {/* Quick Ops Bar: Copy / Paste / A-B Compare */}
      <div
        data-testid="color-curves-quick-ops-bar"
        className="flex flex-wrap items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1"
      >
        <button
          type="button"
          disabled={disabled}
          data-testid="color-curves-copy-btn"
          onClick={handleCopy}
          className={`flex flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLS}`}
        >
          <ClipboardCopy className="h-3 w-3 shrink-0" />
          <span>コピー</span>
        </button>
        <button
          type="button"
          disabled={disabled || !hasClipboard}
          data-testid="color-curves-paste-btn"
          onClick={handlePaste}
          className={`flex flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${DISABLED_CONTROL_CLS} ${
            hasClipboard && !disabled
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
          }`}
        >
          <ClipboardPaste className="h-3 w-3 shrink-0" />
          <span>貼付</span>
        </button>
        <div className="flex w-full flex-wrap items-center gap-1 border-t border-[var(--border-subtle)] pt-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="color-curves-save-a-btn"
            aria-pressed={activeSlot === "A"}
            onClick={handleSaveSlotA}
            className={`whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${DISABLED_CONTROL_CLS} ${
              activeSlot === "A"
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            案A保存{slotA ? "・済" : ""}
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="color-curves-save-b-btn"
            aria-pressed={activeSlot === "B"}
            onClick={handleSaveSlotB}
            className={`whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${DISABLED_CONTROL_CLS} ${
              activeSlot === "B"
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            案B保存{slotB ? "・済" : ""}
          </button>
          <button
            type="button"
            disabled={disabled || !slotA}
            data-testid="color-curves-ab-toggle"
            aria-pressed={activeSlot === "B"}
            onClick={handleToggleAB}
            className={`flex-1 whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-center text-[10px] font-medium ${DISABLED_CONTROL_CLS} ${
              slotA && !disabled
                ? "border-[var(--accent-focus)] bg-[var(--bg-active)] text-[var(--text-primary)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
            }`}
          >
            {slotA
              ? activeSlot === "A"
                ? "案A中"
                : activeSlot === "B"
                  ? "案B中"
                  : "A/B切替"
              : "A/B（未保存）"}
          </button>
          {abDiffCount !== null && (
            <span
              data-testid="color-curves-ab-diff-badge"
              className="whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]"
            >
              {abDiffCount === 0 ? "同一" : `差分 ${abDiffCount}系統`}
            </span>
          )}
        </div>
      </div>

      {nodeBypassed && effectiveSpec.enabled && (
        <div
          data-testid="color-curves-node-bypass-notice"
          className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1 text-[10px] text-[var(--tone-amber-fg)]"
        >
          カラーノード「特定色キー」がバイパス中のため出力が停止しています
        </div>
      )}

      {/* 4 DaVinci Curve Mode Tabs (2x2 grid for zero clipping/wrapping at 720p & 1080p) */}
      <div
        role="tablist"
        aria-label="色相・彩度・輝度カーブ種別"
        data-testid="color-curves-mode-tabs"
        className="grid grid-cols-2 gap-1"
      >
        {COLOR_CURVE_CHANNELS.map((channel) => {
          const isSelected = activeKind === channel.kind;
          const isModified = !isCurveFlat(effectiveSpec[channel.kind]);
          return (
            <button
              key={channel.kind}
              type="button"
              role="tab"
              aria-selected={isSelected}
              data-testid={`color-curves-tab-${channel.kind}`}
              disabled={disabled}
              onClick={() => {
                setActiveKind(channel.kind);
                setSelectedPointIndex(null);
              }}
              title={channel.description}
              className={`flex h-[22px] items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors ${DISABLED_CONTROL_CLS} ${
                isSelected
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <span>{channel.label}</span>
              {isModified && (
                <span
                  aria-hidden="true"
                  data-testid={`color-curves-tab-dot-${channel.kind}`}
                  className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ backgroundColor: channel.accentColor }}
                />
              )}
            </button>
          );
        })}
      </div>

      {/* Interactive SVG Spline Editor */}
      <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
          data-testid="color-curves-svg"
          data-curve-kind={activeKind}
          role="application"
          aria-label={`${activeChannel.label} インタラクティブカーブ`}
          onPointerDown={handleCanvasPointerDown}
          onPointerCancel={(event) => {
            const drag = dragStateRef.current;
            if (!drag || !matchesActivePointerId(drag.pointerId, event.pointerId)) return;
            cancelActiveDrag();
          }}
          onLostPointerCapture={(event) => {
            const drag = dragStateRef.current;
            if (!drag || !matchesActivePointerId(drag.pointerId, event.pointerId)) return;
            cancelActiveDrag();
          }}
          className={`block h-auto w-full select-none touch-none ${
            disabled ? "cursor-not-allowed" : "cursor-crosshair"
          }`}
        >
          <defs>
            <linearGradient id={hueGradientId} x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#ff2d2d" />
              <stop offset="16.67%" stopColor="#f5e027" />
              <stop offset="33.33%" stopColor="#22d352" />
              <stop offset="50%" stopColor="#14d4e0" />
              <stop offset="66.67%" stopColor="#3b82f6" />
              <stop offset="83.33%" stopColor="#d946ef" />
              <stop offset="100%" stopColor="#ff2d2d" />
            </linearGradient>
            <linearGradient id={lumGradientId} x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#0b0c10" />
              <stop offset="50%" stopColor="#7f8594" />
              <stop offset="100%" stopColor="#f4f6fa" />
            </linearGradient>
          </defs>

          {/* Plot Background */}
          <rect
            x={PLOT_LEFT}
            y={PLOT_TOP}
            width={PLOT_WIDTH}
            height={PLOT_HEIGHT}
            rx={2}
            fill="#14171e"
            stroke="#272c38"
            strokeWidth={1}
          />

          {/* Vertical Grid Guides */}
          {(periodic ? [1 / 6, 2 / 6, 3 / 6, 4 / 6, 5 / 6] : [0.25, 0.5, 0.75]).map((gx) => {
            const xPos = pointToSvgX(gx);
            return (
              <line
                key={gx}
                x1={xPos}
                y1={PLOT_TOP}
                x2={xPos}
                y2={PLOT_BOTTOM}
                stroke="#222733"
                strokeWidth={0.8}
              />
            );
          })}

          {/* Horizontal Grid Guides (+50%, 0%, -50%) */}
          <line
            x1={PLOT_LEFT}
            y1={pointToSvgY(0.5)}
            x2={PLOT_RIGHT}
            y2={pointToSvgY(0.5)}
            stroke="#202530"
            strokeWidth={0.75}
            strokeDasharray="2 2"
          />
          <line
            x1={PLOT_LEFT}
            y1={PLOT_MID_Y}
            x2={PLOT_RIGHT}
            y2={PLOT_MID_Y}
            stroke="#3d4558"
            strokeWidth={1}
            strokeDasharray="3 2"
          />
          <line
            x1={PLOT_LEFT}
            y1={pointToSvgY(-0.5)}
            x2={PLOT_RIGHT}
            y2={pointToSvgY(-0.5)}
            stroke="#202530"
            strokeWidth={0.75}
            strokeDasharray="2 2"
          />

          {/* Shaded Deviation Area */}
          {!activeCurveFlat && (
            <path d={areaPathD} fill={activeChannel.accentColor} fillOpacity={0.18} />
          )}

          {/* Smooth Spline Curve */}
          <path
            d={curvePathD}
            data-testid="color-curves-path"
            fill="none"
            stroke={activeCurveFlat ? "#6b7385" : activeChannel.accentColor}
            strokeWidth={1.8}
            strokeLinecap="round"
            strokeLinejoin="round"
          />

          {/* Hue Spectrum or Luminance Reference Gradient Bar */}
          <rect
            x={PLOT_LEFT}
            y={BAR_TOP}
            width={PLOT_WIDTH}
            height={BAR_HEIGHT}
            rx={1.5}
            fill={periodic ? `url(#${hueGradientId})` : `url(#${lumGradientId})`}
            stroke="#2b3140"
            strokeWidth={0.75}
          />

          {/* Interactive Draggable Control Points */}
          {activePoints.map((pt, idx) => {
            const cx = pointToSvgX(periodic ? wrapHueUnit(pt.x) : pt.x);
            const cy = pointToSvgY(pt.y);
            const isSelected = selectedPointIndex === idx;
            return (
              <g key={`pt-${pt.x.toFixed(4)}`}>
                {isSelected && (
                  <circle
                    cx={cx}
                    cy={cy}
                    r={7.5}
                    fill="none"
                    stroke="#60a5fa"
                    strokeWidth={1.2}
                    strokeOpacity={0.9}
                    pointerEvents="none"
                  />
                )}
                <circle
                  cx={cx}
                  cy={cy}
                  r={4.6}
                  role="slider"
                  tabIndex={disabled ? -1 : 0}
                  aria-label={formatCurveReadout(activeKind, pt)}
                  aria-valuemin={-100}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(pt.y * 100)}
                  data-testid={`color-curve-point-${idx}`}
                  data-point-x={pt.x.toFixed(4)}
                  data-point-y={pt.y.toFixed(3)}
                  fill={formatHuePointSwatch(activeKind, pt.x)}
                  stroke={isSelected ? "#ffffff" : "#e2e8f0"}
                  strokeWidth={isSelected ? 1.8 : 1.3}
                  onPointerDown={(e) => handlePointPointerDown(e, idx)}
                  onDoubleClick={(e) => handlePointDoubleClick(e, idx)}
                  className={disabled ? "cursor-not-allowed" : "cursor-grab active:cursor-grabbing"}
                />
              </g>
            );
          })}
        </svg>

        <div
          data-testid="color-curves-readout"
          className="truncate px-1 text-center font-mono text-[10px] text-[var(--text-muted)] tabular-nums"
        >
          {formatCurveReadout(activeKind, selectedPoint)}
        </div>
      </div>

      {/* 6 DaVinci Quick Color Anchor Dots */}
      <div className="space-y-1">
        <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)]">
          <span>クイック色相アンカー（3点固定）</span>
          <span className="font-mono text-[10px]">±25°</span>
        </div>
        <div data-testid="color-curves-quick-anchors" className="grid grid-cols-3 gap-1">
          {COLOR_CURVE_QUICK_ANCHORS.map((anchor) => (
            <button
              key={anchor.id}
              type="button"
              data-testid={`color-curves-anchor-${anchor.id}`}
              disabled={disabled}
              onClick={() => handleQuickHueAnchorClick(anchor.hueDeg)}
              title={`${anchor.label} (${anchor.hueDeg}°) の前後 ±25° を固定する3点アンカーを追加`}
              className={`flex h-[22px] items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLS}`}
            >
              <span
                aria-hidden="true"
                className="inline-block h-2.5 w-2.5 shrink-0 rounded-full border border-white/30"
                style={{ backgroundColor: anchor.swatchColor }}
              />
              <span>{anchor.label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* 5 Curated Cinema Presets */}
      <div className="space-y-1">
        <div className="flex items-center gap-1 text-[10px] text-[var(--text-muted)]">
          <Sparkles className="h-2.5 w-2.5 shrink-0 text-[var(--accent-focus)]" />
          <span>シネマカーブプリセット</span>
        </div>
        <div data-testid="color-curves-presets" className="grid grid-cols-2 gap-1">
          {COLOR_CURVES_PRESETS.map((preset, idx) => {
            const active = matchedPresetId === preset.id;
            const spanFull =
              idx === COLOR_CURVES_PRESETS.length - 1 && COLOR_CURVES_PRESETS.length % 2 === 1;
            return (
              <button
                key={preset.id}
                type="button"
                data-testid={`color-curves-preset-${preset.id}`}
                aria-pressed={active}
                disabled={disabled}
                onClick={() => handlePresetClick(preset.id)}
                title={preset.description}
                className={`flex min-h-[28px] flex-col items-stretch justify-center gap-1 rounded-[2px] border px-1.5 py-1 text-left transition-colors ${DISABLED_CONTROL_CLS} ${
                  spanFull ? "col-span-2" : ""
                } ${
                  active
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <span
                  aria-hidden="true"
                  className="block h-[3px] w-full rounded-[1px]"
                  style={{
                    background: `linear-gradient(to right, ${preset.swatchColors[0]} 0%, ${preset.swatchColors[1]} 52%, ${preset.swatchColors[2]} 100%)`,
                  }}
                />
                <span className="block whitespace-nowrap text-center text-[10px] font-medium leading-tight">
                  {preset.label}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Custom 4-Curve Looks & JSON Share */}
      <div
        data-testid="color-curves-custom-presets-section"
        className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1 whitespace-nowrap text-[10px] font-medium text-[var(--text-secondary)]">
            <FolderCog className="h-3 w-3 shrink-0" />
            <span>自作ルック（{presetStore.presets.length}）</span>
          </span>
          <button
            type="button"
            disabled={disabled}
            data-testid="color-curves-exchange-toggle"
            aria-expanded={exchangeOpen}
            onClick={() => setExchangeOpen((prev) => !prev)}
            className={`whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${DISABLED_CONTROL_CLS} ${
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
              disabled={disabled}
              maxLength={COLOR_CURVES_PRESET_NAME_MAX}
              value={nameDraft}
              data-testid="color-curves-preset-name-input"
              placeholder="ルック名（例: 夕景ティール強調）"
              aria-label="自作ルックの名前"
              onChange={(e) => setNameDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) handleSaveCustomPreset();
              }}
              className={`min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLS}`}
            />
            <button
              type="button"
              disabled={disabled}
              data-testid="color-curves-preset-draft-fav-toggle"
              aria-pressed={favDraft}
              aria-label="保存時にお気に入り固定"
              onClick={() => setFavDraft((prev) => !prev)}
              className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-[2px] border ${DISABLED_CONTROL_CLS} ${
                favDraft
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
              disabled={disabled}
              maxLength={COLOR_CURVES_PRESET_NOTE_MAX}
              value={noteDraft}
              data-testid="color-curves-preset-note-input"
              placeholder="用途メモ（番組本編・夕景カットなど）"
              aria-label="用途メモ"
              onChange={(e) => setNoteDraft(e.target.value)}
              className={`min-w-0 flex-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLS}`}
            />
            <button
              type="button"
              disabled={disabled}
              data-testid="color-curves-preset-save-btn"
              onClick={handleSaveCustomPreset}
              className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2 py-1 text-[10px] font-medium text-[var(--accent-on-solid)] ${DISABLED_CONTROL_CLS}`}
            >
              <Save className="h-3 w-3 shrink-0" />
              <span>保存</span>
            </button>
          </div>
        </div>

        {feedback && (
          <p
            data-testid="color-curves-preset-feedback"
            role={feedback.kind === "error" ? "alert" : "status"}
            className={`m-0 rounded-[2px] border px-1.5 py-1 text-[10px] leading-snug ${
              feedback.kind === "error"
                ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
            }`}
          >
            {feedback.text}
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
              disabled={disabled}
              value={searchQuery}
              data-testid="color-curves-preset-search-input"
              placeholder="ルック名・メモで検索"
              aria-label="自作ルックを検索"
              onChange={(e) => setSearchQuery(e.target.value)}
              className={`w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] py-1 pr-1.5 pl-6 text-[10px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLS}`}
            />
          </div>
          <button
            type="button"
            disabled={disabled}
            data-testid="color-curves-preset-fav-filter"
            aria-pressed={favoritesOnly}
            onClick={() => setFavoritesOnly((prev) => !prev)}
            className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium ${DISABLED_CONTROL_CLS} ${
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
            data-testid="color-curves-custom-presets-empty"
            className="m-0 rounded-[2px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-2 text-center text-[10px] text-[var(--text-muted)]"
          >
            {presetStore.presets.length === 0
              ? "まだ自作ルックがありません。現在の4系統カーブを名前付きで保存できます。"
              : "条件に一致する自作ルックはありません。"}
          </p>
        ) : (
          <ul
            data-testid="color-curves-custom-presets-list"
            className="m-0 flex max-h-44 list-none flex-col gap-1 overflow-y-auto p-0"
          >
            {filteredPresets.map((preset) => {
              const isFav = favoriteIdSet.has(preset.id);
              const activeCurves = ALL_COLOR_CURVE_KINDS.filter(
                (kind) => !isCurveFlat(preset.spec[kind]),
              ).length;
              return (
                <li
                  key={preset.id}
                  data-testid="color-curves-custom-preset-item"
                  className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5"
                >
                  <div className="flex min-w-0 items-center justify-between gap-1.5">
                    <span className="min-w-0 flex-1 truncate text-[10px] font-medium text-[var(--text-primary)]">
                      {preset.name}
                    </span>
                    <span className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1 py-0.5 text-[10px] tabular-nums text-[var(--text-secondary)]">
                      {activeCurves}系統
                    </span>
                  </div>
                  {preset.note && (
                    <p className="m-0 break-words text-[10px] leading-snug text-[var(--text-muted)]">
                      {preset.note}
                    </p>
                  )}
                  <div className="flex items-center justify-end gap-1">
                    <button
                      type="button"
                      disabled={disabled}
                      data-testid="color-curves-custom-preset-fav-btn"
                      aria-pressed={isFav}
                      aria-label={`${preset.name}をお気に入り切替`}
                      onClick={() => colorCurvesPresetActions.toggleFavorite(preset.id)}
                      className={`flex h-5 w-5 items-center justify-center rounded-[2px] border ${DISABLED_CONTROL_CLS} ${
                        isFav
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--status-warn)]"
                          : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      <Star className="h-2.5 w-2.5" />
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      data-testid="color-curves-custom-preset-apply-btn"
                      onClick={() => handleApplyCustomPreset(preset)}
                      className={`whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-active)] ${DISABLED_CONTROL_CLS}`}
                    >
                      適用
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      data-testid="color-curves-custom-preset-delete-btn"
                      aria-label={`${preset.name}を削除`}
                      onClick={() => {
                        colorCurvesPresetActions.deletePreset(preset.id);
                        setFeedback({
                          kind: "ok",
                          text: `「${preset.name}」を削除しました。`,
                        });
                      }}
                      className={`flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:border-[var(--btn-danger-border)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)] ${DISABLED_CONTROL_CLS}`}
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
            data-testid="color-curves-exchange-drawer"
            className="space-y-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span className="whitespace-nowrap text-[10px] font-medium text-[var(--text-secondary)]">
                カーブルック共有データ（JSON）
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={disabled}
                  data-testid="color-curves-export-json-btn"
                  onClick={handleExportJson}
                  className={`flex items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLS}`}
                >
                  <Download className="h-3 w-3 shrink-0" />
                  <span>書き出し</span>
                </button>
                <button
                  type="button"
                  disabled={disabled || !exportJsonText}
                  data-testid="color-curves-copy-json-btn"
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
                data-testid="color-curves-export-json-textarea"
                aria-label="書き出した共有データ"
                className="font-timecode w-full resize-y rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5 text-[10px] leading-snug text-[var(--text-primary)] outline-none"
              />
            )}

            <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <label
                  htmlFor="color-curves-import-policy-select"
                  className="whitespace-nowrap text-[10px] text-[var(--text-secondary)]"
                >
                  重複時の扱い
                </label>
                <select
                  id="color-curves-import-policy-select"
                  disabled={disabled}
                  value={importPolicy}
                  data-testid="color-curves-import-policy-select"
                  onChange={(e) => setImportPolicy(e.target.value as ColorCurvesConflictPolicy)}
                  className={`rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLS}`}
                >
                  <option value="skip">スキップ</option>
                  <option value="overwrite">上書き</option>
                  <option value="rename">別名追加</option>
                </select>
              </div>
              <textarea
                rows={3}
                disabled={disabled}
                value={importJsonText}
                data-testid="color-curves-import-json-textarea"
                placeholder="受け取った共有データを貼り付け"
                aria-label="取り込む共有データ"
                onChange={(e) => setImportJsonText(e.target.value)}
                className={`font-timecode w-full resize-y rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5 text-[10px] leading-snug text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLS}`}
              />
              <button
                type="button"
                disabled={disabled}
                data-testid="color-curves-import-json-btn"
                onClick={handleImportJson}
                className={`flex w-full items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-active)] ${DISABLED_CONTROL_CLS}`}
              >
                <Upload className="h-3 w-3 shrink-0" />
                <span>ルックを取り込む</span>
              </button>
            </div>

            {exchangeFeedback && (
              <p
                data-testid="color-curves-exchange-feedback"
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
