import { Pause, Play, RotateCcw } from "lucide-react";
import {
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  BEZIER_EASE_IN_OUT,
  buildBezierCurveSvgPath,
  type CubicBezierCurve,
  clampCubicBezier,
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

type HandleId = "p1" | "p2";

const SVG_WIDTH = 240;
const SVG_HEIGHT = 176;

export function BezierCurveEditor({
  curve,
  onChange,
  durationMs,
  disabled = false,
  defaultCurve = BEZIER_EASE_IN_OUT,
}: BezierCurveEditorProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const draggingHandleRef = useRef<HandleId | null>(null);
  const [activeHandle, setActiveHandle] = useState<HandleId | null>(null);
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const [previewPhase, setPreviewPhase] = useState(0.5);

  const layout = useMemo(() => createBezierSvgLayout(curve, SVG_WIDTH, SVG_HEIGHT), [curve]);
  const curvePath = useMemo(() => buildBezierCurveSvgPath(curve, layout, 64), [curve, layout]);
  const activePresetId = useMemo(() => detectNamedBezierId(curve), [curve]);

  const effectiveDurationMs = Math.max(250, Math.min(2400, durationMs ?? 700));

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
  const p1Svg = curvePointToSvg(curve.x1, curve.y1, layout);
  const p2Svg = curvePointToSvg(curve.x2, curve.y2, layout);
  const p3Svg = curvePointToSvg(1, 1, layout);

  const previewY = evaluateCubicBezier(curve, previewPhase);
  const previewDotSvg = curvePointToSvg(previewPhase, previewY, layout);
  const trackDotPercent = Math.max(0, Math.min(100, previewY * 100));
  const curveSummaryLabel = useMemo(() => formatHumanReadableBezierSummary(curve), [curve]);

  const pointerToCurveCoords = (clientX: number, clientY: number): { x: number; y: number } => {
    const svg = svgRef.current;
    if (!svg) return { x: 0.5, y: 0.5 };
    const rect = svg.getBoundingClientRect();
    const svgX = ((clientX - rect.left) / Math.max(1, rect.width)) * layout.width;
    const svgY = ((clientY - rect.top) / Math.max(1, rect.height)) * layout.height;
    return svgPointToCurve(svgX, svgY, layout);
  };

  const updateHandleCoords = (handle: HandleId, x: number, y: number) => {
    if (disabled) return;
    const next: CubicBezierCurve =
      handle === "p1" ? { ...curve, x1: x, y1: y } : { ...curve, x2: x, y2: y };
    onChange(clampCubicBezier(next, 2));
  };

  const handleControlPointerDown = (e: ReactPointerEvent<SVGCircleElement>, handle: HandleId) => {
    if (disabled || e.button !== 0) return;
    e.stopPropagation();
    draggingHandleRef.current = handle;
    setActiveHandle(handle);
    svgRef.current?.setPointerCapture(e.pointerId);
  };

  const handleSvgPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const handle = draggingHandleRef.current;
    if (!handle || disabled) return;
    const coords = pointerToCurveCoords(e.clientX, e.clientY);
    updateHandleCoords(handle, coords.x, coords.y);
  };

  const handleSvgPointerUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (draggingHandleRef.current !== null) {
      draggingHandleRef.current = null;
      setActiveHandle(null);
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    }
  };

  const handleNumericFieldChange = (field: keyof CubicBezierCurve, raw: string) => {
    if (disabled) return;
    const parsed = Number.parseFloat(raw);
    if (!Number.isFinite(parsed)) return;
    onChange(clampCubicBezier({ ...curve, [field]: parsed }, 3));
  };

  const handlePresetSelect = (presetId: NamedBezierCurveId) => {
    if (disabled) return;
    onChange(getNamedBezierCurve(presetId));
  };

  const handleHandleKeyDown = (handle: HandleId, e: React.KeyboardEvent<SVGCircleElement>) => {
    if (disabled) return;
    const step = e.shiftKey ? 0.1 : 0.02;
    const curX = handle === "p1" ? curve.x1 : curve.x2;
    const curY = handle === "p1" ? curve.y1 : curve.y2;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      updateHandleCoords(handle, curX - step, curY);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      updateHandleCoords(handle, curX + step, curY);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      updateHandleCoords(handle, curX, curY + step);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      updateHandleCoords(handle, curX, curY - step);
    }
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
            onClick={() => onChange(clampCubicBezier(defaultCurve, 2))}
            className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <RotateCcw className="h-2.5 w-2.5" />
          </button>
        </div>
      </div>

      {/* Interactive SVG Cubic Bezier Graph */}
      <div className="relative overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)]">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          role="img"
          aria-label={`3次ベジェ曲線エディタ ${curveSummaryLabel}`}
          onPointerMove={handleSvgPointerMove}
          onPointerUp={handleSvgPointerUp}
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
            x={unitLeft - 4}
            y={unitTop + 3}
            textAnchor="end"
            fill="var(--text-secondary)"
            fontSize="8"
          >
            1.0
          </text>
          <text
            x={unitLeft - 4}
            y={unitBottom + 3}
            textAnchor="end"
            fill="var(--text-secondary)"
            fontSize="8"
          >
            0.0
          </text>

          {/* Linear Identity Diagonal */}
          <line
            x1={p0Svg.svgX}
            y1={p0Svg.svgY}
            x2={p3Svg.svgX}
            y2={p3Svg.svgY}
            stroke="#343841"
            strokeWidth="1"
            strokeDasharray="3 3"
          />

          {/* Tangent Handle Arms (P0 -> P1 and P3 -> P2) */}
          <line
            x1={p0Svg.svgX}
            y1={p0Svg.svgY}
            x2={p1Svg.svgX}
            y2={p1Svg.svgY}
            stroke="#63a8eb"
            strokeOpacity="0.65"
            strokeWidth="1.25"
          />
          <line
            x1={p3Svg.svgX}
            y1={p3Svg.svgY}
            x2={p2Svg.svgX}
            y2={p2Svg.svgY}
            stroke="#e0a84f"
            strokeOpacity="0.65"
            strokeWidth="1.25"
          />

          {/* Evaluated Cubic Bezier Curve */}
          <path
            data-testid="bezier-curve-path"
            d={curvePath}
            fill="none"
            stroke="#e6e8ec"
            strokeWidth="2"
          />

          {/* Fixed Endpoints P0=(0,0) and P3=(1,1) */}
          <circle cx={p0Svg.svgX} cy={p0Svg.svgY} r={3} fill="#9aa0ad" />
          <circle cx={p3Svg.svgX} cy={p3Svg.svgY} r={3} fill="#9aa0ad" />

          {/* Live Motion Preview Dot on Curve */}
          <circle
            data-testid="bezier-preview-dot"
            cx={previewDotSvg.svgX}
            cy={previewDotSvg.svgY}
            r={3.5}
            fill="#3fb97a"
            stroke="#141518"
            strokeWidth="1"
          />

          {/* Draggable Control Point P1 */}
          <circle
            role="slider"
            tabIndex={disabled ? -1 : 0}
            data-bezier-handle="p1"
            aria-label={`制御点 P1 (X: ${curve.x1.toFixed(2)}, Y: ${curve.y1.toFixed(2)})`}
            aria-valuemin={MIN_BEZIER_X}
            aria-valuemax={MAX_BEZIER_X}
            aria-valuenow={curve.x1}
            cx={p1Svg.svgX}
            cy={p1Svg.svgY}
            r={activeHandle === "p1" ? 6 : 5}
            fill={activeHandle === "p1" ? "#4b8df8" : "#16181c"}
            stroke="#4b8df8"
            strokeWidth="2"
            onPointerDown={(e) => handleControlPointerDown(e, "p1")}
            onKeyDown={(e) => handleHandleKeyDown("p1", e)}
            className={disabled ? "cursor-not-allowed" : "cursor-grab outline-none"}
          >
            <title>{`P1 (${curve.x1.toFixed(2)}, ${curve.y1.toFixed(2)}) ドラッグで調整`}</title>
          </circle>

          {/* Draggable Control Point P2 */}
          <circle
            role="slider"
            tabIndex={disabled ? -1 : 0}
            data-bezier-handle="p2"
            aria-label={`制御点 P2 (X: ${curve.x2.toFixed(2)}, Y: ${curve.y2.toFixed(2)})`}
            aria-valuemin={MIN_BEZIER_X}
            aria-valuemax={MAX_BEZIER_X}
            aria-valuenow={curve.x2}
            cx={p2Svg.svgX}
            cy={p2Svg.svgY}
            r={activeHandle === "p2" ? 6 : 5}
            fill={activeHandle === "p2" ? "#e0a84f" : "#16181c"}
            stroke="#e0a84f"
            strokeWidth="2"
            onPointerDown={(e) => handleControlPointerDown(e, "p2")}
            onKeyDown={(e) => handleHandleKeyDown("p2", e)}
            className={disabled ? "cursor-not-allowed" : "cursor-grab outline-none"}
          >
            <title>{`P2 (${curve.x2.toFixed(2)}, ${curve.y2.toFixed(2)}) ドラッグで調整`}</title>
          </circle>
        </svg>
      </div>

      {/* Motion Preview Track Bar */}
      <div className="space-y-1">
        <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)] tabular-nums">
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
              value={Number(curve[item.key].toFixed(2))}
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
