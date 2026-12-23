import { RotateCcw } from "lucide-react";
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

export interface ToneCurveEditorProps {
  curve?: ToneCurveState;
  onChange?: (next: ToneCurveState) => void;
  histogram?: HistogramBuckets | null;
}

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
}: ToneCurveEditorProps) {
  const proState = usePhotoProState();
  const curve = controlledCurve ?? proState.toneCurve;
  const commitCurve = controlledOnChange ?? photoProActions.setToneCurve;

  const [activeChannel, setActiveChannel] = useState<ToneCurveChannel>("rgb");
  const [selectedPointIndex, setSelectedPointIndex] = useState<number | null>(null);
  const [draftPoints, setDraftPoints] = useState<CurveControlPoint[] | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const windowFallbackCleanupRef = useRef<(() => void) | null>(null);
  const latestCurveRef = useRef(curve);
  latestCurveRef.current = curve;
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

  // Cancel active drag cleanly if curve changes externally (controlled or uncontrolled)
  const prevCurveRef = useRef(curve);
  useEffect(() => {
    if (prevCurveRef.current !== curve) {
      prevCurveRef.current = curve;
      if (dragControllerRef.current?.isDragging()) {
        dragControllerRef.current.cancel();
      }
    }
  }, [curve]);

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
                className={`relative flex h-[20px] min-w-[30px] items-center justify-center rounded-[2px] px-1.5 text-[10px] font-semibold transition-colors ${
                  active
                    ? "bg-[var(--bg-active)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <span style={{ color: active ? ch.strokeHex : undefined }}>{ch.label}</span>
                {modified && (
                  <span
                    aria-hidden="true"
                    className="ml-0.5 inline-block h-1 w-1 rounded-full"
                    style={{ backgroundColor: ch.strokeHex }}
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
          className="flex h-[20px] items-center gap-1 rounded-[2px] px-1.5 text-[10px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-35"
        >
          <RotateCcw className="h-2.5 w-2.5" />
          <span>全初期化</span>
        </button>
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
    </div>
  );
}
