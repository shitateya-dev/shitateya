import { Redo2, RotateCcw, Sparkles, Undo2 } from "lucide-react";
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
}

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

function haveColorCurvesChanged(a: ColorCurvesSpec, b: ColorCurvesSpec): boolean {
  return (
    a.enabled !== b.enabled ||
    a.presetId !== b.presetId ||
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
  onApplyPreset,
  onResetCurve,
  onResetAll,
  canUndo = false,
  canRedo = false,
  onUndo,
  onRedo,
}: ColorCurvesPanelProps) {
  const uid = useId().replace(/:/g, "");
  const [activeKind, setActiveKind] = useState<ColorCurveKind>(initialCurveKind);
  const [selectedPointIndex, setSelectedPointIndex] = useState<number | null>(null);
  const [draftSpec, setDraftSpec] = useState<ColorCurvesSpec | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragStateRef = useRef<ActiveCurveDrag | null>(null);
  const abortCleanupRef = useRef<(() => void) | null>(null);
  const specRef = useRef(spec);
  specRef.current = spec;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const effectiveSpec = draftSpec ?? spec;
  const activeChannel =
    COLOR_CURVE_CHANNELS.find((ch) => ch.kind === activeKind) ?? COLOR_CURVE_CHANNELS[0];
  const activePoints = effectiveSpec[activeKind];
  const activeCurveFlat = isCurveFlat(activePoints);
  const isDefault = isColorCurvesDefault(effectiveSpec);
  const periodic = activeChannel.isPeriodicHue;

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
      onChangeRef.current(drag.latestSpec);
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
    onChange({
      ...spec,
      enabled,
    });
  };

  const handleResetActiveCurve = () => {
    setSelectedPointIndex(null);
    if (onResetCurve) {
      onResetCurve(activeKind);
      return;
    }
    onChange({
      ...spec,
      presetId: null,
      [activeKind]: Object.freeze([]),
    });
  };

  const handleResetAllClick = () => {
    setSelectedPointIndex(null);
    onResetAll();
  };

  const handlePresetClick = (presetId: ColorCurvesPresetId) => {
    setSelectedPointIndex(null);
    if (onApplyPreset) {
      onApplyPreset(presetId);
      return;
    }
    onChange(buildColorCurvesPresetSpec(presetId));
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
    onChange({
      ...spec,
      enabled: true,
      presetId: null,
      [targetKind]: nextPoints,
    });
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
    onChange({
      ...specRef.current,
      presetId: null,
      [activeKind]: nextPoints,
    });
  };

  const hueGradientId = `color-curves-hue-grad-${uid}`;
  const lumGradientId = `color-curves-lum-grad-${uid}`;

  return (
    <div
      data-testid="color-curves-panel"
      className={`space-y-2 text-[10px] text-[var(--text-primary)]`}
    >
      {/* Top Bar: Enable Toggle + Reset Active Curve / Reset All */}
      <div className="flex items-center justify-between gap-1">
        <label
          className={`flex shrink-0 items-center gap-1 select-none ${disabled ? "cursor-not-allowed" : "cursor-pointer"}`}
        >
          <input
            type="checkbox"
            data-testid="color-curves-enabled-toggle"
            checked={spec.enabled}
            disabled={disabled}
            onChange={(e) => handleToggleEnabled(e.target.checked)}
            className="h-3.5 w-3.5 rounded-[2px] accent-[var(--accent-focus)]"
          />
          <span className="whitespace-nowrap text-[10px] font-medium text-[var(--text-primary)]">
            {spec.enabled ? "有効" : "無効"}
          </span>
        </label>

        <div className="flex shrink-0 items-center gap-1">
          {onUndo && (
            <button
              type="button"
              data-testid="color-curves-undo-btn"
              aria-label="トーンカーブ操作を元に戻す"
              disabled={disabled || !canUndo}
              onClick={onUndo}
              title="トーンカーブ操作を元に戻す"
              className="flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
            >
              <Undo2 className="h-2.5 w-2.5" />
            </button>
          )}
          {onRedo && (
            <button
              type="button"
              data-testid="color-curves-redo-btn"
              aria-label="トーンカーブ操作をやり直す"
              disabled={disabled || !canRedo}
              onClick={onRedo}
              title="トーンカーブ操作をやり直す"
              className="flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
            >
              <Redo2 className="h-2.5 w-2.5" />
            </button>
          )}
          <button
            type="button"
            data-testid="color-curves-reset-curve-btn"
            disabled={disabled || (activeCurveFlat && activePoints.length === 0)}
            onClick={handleResetActiveCurve}
            title={`「${activeChannel.label}」カーブをフラットに戻す`}
            className="h-[20px] shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
          >
            このカーブを戻す
          </button>
          <button
            type="button"
            data-testid="color-curves-reset-all-btn"
            disabled={disabled || isDefault}
            onClick={handleResetAllClick}
            title="4つの色相・彩度・輝度カーブをすべて初期状態に戻す"
            className="flex h-[20px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
          >
            <RotateCcw className="h-2.5 w-2.5 shrink-0" />
            <span>すべて戻す</span>
          </button>
        </div>
      </div>

      {nodeBypassed && spec.enabled && (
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
          const isModified = !isCurveFlat(spec[channel.kind]);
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
              className={`flex h-[22px] items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] ${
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
              className="flex h-[22px] items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]"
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
            const active = spec.enabled && spec.presetId === preset.id;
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
                className={`flex min-h-[28px] flex-col items-stretch justify-center gap-1 rounded-[2px] border px-1.5 py-1 text-left transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] ${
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
    </div>
  );
}
