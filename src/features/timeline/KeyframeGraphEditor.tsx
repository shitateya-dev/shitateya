import { Activity, Diamond, Plus, RotateCcw } from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  KeyframePropertyDto,
  KeyframeSpecDto,
  TimelineClipDto_Serialize,
} from "../../generated/bindings";
import {
  buildKeyframeCurveGeometry,
  buildMiniPresetCurvePath,
  CROP_SUB_PROPERTIES,
  clampBezierHandles,
  clampKeyframePropertyValue,
  clampKeyframeTimeMs,
  computeGraphTicks,
  createKeyframeGraphViewport,
  detectSegmentPresetId,
  evaluateKeyframeSeries,
  formatBezierHandlesCss,
  getKeyframePropertyColor,
  getKeyframePropertyMeta,
  graphPointToSvg,
  isHoldEasing,
  isSegmentHold,
  KEYFRAME_GRAPH_CHANNELS,
  type KeyframeBezierHandles,
  type KeyframeCurveNode,
  MAX_HANDLE_X,
  MAX_HANDLE_Y,
  MIN_HANDLE_X,
  MIN_HANDLE_Y,
  normalizeKeyframesForProperty,
  resolveGraphChannelForProperty,
  resolveSegmentHandles,
  SPLINE_CURVE_PRESETS,
  type SplinePresetId,
  segmentControlHandlesToSvg,
  svgPointToGraph,
  svgPointToSegmentHandle,
} from "./keyframeCurveMath";

export interface KeyframeGraphEditorProps {
  clip: TimelineClipDto_Serialize;
  property: KeyframePropertyDto;
  playheadLocalMs: number;
  fallbackValue: number;
  selectedKeyframeId: string | null;
  customHandlesById: Readonly<Record<string, KeyframeBezierHandles>>;
  onSelectProperty: (property: KeyframePropertyDto) => void;
  onSelectKeyframe: (keyframeId: string | null) => void;
  onSeekLocalMs: (localMs: number) => void;
  onUpdateKeyframe: (keyframe: KeyframeSpecDto) => void;
  onUpdateSegmentHandles: (keyframeId: string, handles: KeyframeBezierHandles) => void;
  onApplySplinePreset: (keyframeId: string, presetId: SplinePresetId) => void;
  onQuickAddAtPlayhead: () => void;
}

type DragTarget =
  | { kind: "node"; keyframeId: string }
  | { kind: "handle"; handleKind: "out" | "in"; startNodeId: string };

const SVG_WIDTH = 320;
const SVG_HEIGHT = 176;

function resolveChannelReadoutColorVar(channelId: string): string {
  switch (channelId) {
    case "zoom":
      return "var(--tone-blue-fg)";
    case "pan_x":
    case "opacity":
      return "var(--tone-amber-fg)";
    case "pan_y":
      return "var(--tone-emerald-fg)";
    case "rotation":
      return "var(--tone-purple-fg)";
    case "crop":
      return "var(--badge-bonus-fg)";
    case "blur_radius":
      return "var(--tone-cyan-fg)";
    default:
      return "var(--tone-blue-fg)";
  }
}

export function KeyframeGraphEditor({
  clip,
  property,
  playheadLocalMs,
  fallbackValue,
  selectedKeyframeId,
  customHandlesById,
  onSelectProperty,
  onSelectKeyframe,
  onSeekLocalMs,
  onUpdateKeyframe,
  onUpdateSegmentHandles,
  onApplySplinePreset,
  onQuickAddAtPlayhead,
}: KeyframeGraphEditorProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const dragRef = useRef<DragTarget | null>(null);
  const [activeDrag, setActiveDrag] = useState<DragTarget | null>(null);
  const [draftNodePos, setDraftNodePos] = useState<{
    id: string;
    timeMs: number;
    value: number;
  } | null>(null);

  const propMeta = getKeyframePropertyMeta(property);
  const activeChannel = resolveGraphChannelForProperty(property);
  const accentColor = getKeyframePropertyColor(property);
  const readoutColorVar = resolveChannelReadoutColorVar(activeChannel.id);
  const precision = propMeta.step >= 1 ? 0 : 2;

  const baseNodes = useMemo(
    () => normalizeKeyframesForProperty(clip.keyframes, property, customHandlesById),
    [clip.keyframes, property, customHandlesById],
  );

  // Merge live drag preview so diamonds and spline curves move smoothly while dragging
  const nodes: KeyframeCurveNode[] = useMemo(() => {
    if (!draftNodePos) return baseNodes;
    return baseNodes
      .map((node) =>
        node.id === draftNodePos.id
          ? { ...node, timeMs: draftNodePos.timeMs, value: draftNodePos.value }
          : node,
      )
      .sort((a, b) => a.timeMs - b.timeMs || a.id.localeCompare(b.id));
  }, [baseNodes, draftNodePos]);

  const viewport = useMemo(
    () =>
      createKeyframeGraphViewport(
        nodes,
        property,
        clip.durationMs,
        fallbackValue,
        SVG_WIDTH,
        SVG_HEIGHT,
      ),
    [nodes, property, clip.durationMs, fallbackValue],
  );

  const curveGeometry = useMemo(
    () => buildKeyframeCurveGeometry(nodes, viewport, 32),
    [nodes, viewport],
  );

  const ticks = useMemo(() => computeGraphTicks(viewport, property, 4, 4), [viewport, property]);

  const evaluatedNow = useMemo(
    () => evaluateKeyframeSeries(nodes, playheadLocalMs, fallbackValue),
    [nodes, playheadLocalMs, fallbackValue],
  );

  const playheadSvg = useMemo(
    () => graphPointToSvg(playheadLocalMs, evaluatedNow.value, viewport),
    [playheadLocalMs, evaluatedNow.value, viewport],
  );

  // Determine active segment for Bezier handles & preset application:
  // Uses the selected keyframe's outgoing segment (or incoming segment if last keyframe is selected).
  const activeSegment = useMemo(() => {
    if (nodes.length < 2) return null;
    const selectedIdx = selectedKeyframeId
      ? nodes.findIndex((node) => node.id === selectedKeyframeId)
      : 0;
    const effectiveIdx = Math.max(selectedIdx, 0);
    const segIdx = Math.min(effectiveIdx, nodes.length - 2);
    const k0 = nodes[segIdx];
    const k1 = nodes[segIdx + 1];
    const isHold = isSegmentHold(k0, k1);
    const handles = resolveSegmentHandles(k0, k1);
    const svg = segmentControlHandlesToSvg(k0, k1, handles, viewport);
    const presetId = detectSegmentPresetId(k0, k1);
    return { segIdx, k0, k1, handles, svg, presetId, isHold };
  }, [nodes, selectedKeyframeId, viewport]);

  const channelCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const channel of KEYFRAME_GRAPH_CHANNELS) {
      counts.set(
        channel.id,
        clip.keyframes.filter((kf) => channel.properties.includes(kf.property)).length,
      );
    }
    return counts;
  }, [clip.keyframes]);

  const pointerToSvgCoords = (clientX: number, clientY: number): { svgX: number; svgY: number } => {
    const svg = svgRef.current;
    if (!svg) return { svgX: viewport.padLeft, svgY: viewport.padTop };
    const rect = svg.getBoundingClientRect();
    return {
      svgX: ((clientX - rect.left) / Math.max(1, rect.width)) * viewport.width,
      svgY: ((clientY - rect.top) / Math.max(1, rect.height)) * viewport.height,
    };
  };

  const commitNodeUpdate = (node: KeyframeCurveNode, nextTimeMs: number, nextValue: number) => {
    onUpdateKeyframe({
      id: node.id,
      property: node.property,
      timeMs: clampKeyframeTimeMs(nextTimeMs, clip.durationMs),
      value: clampKeyframePropertyValue(node.property, nextValue),
      easing: node.easing,
    });
  };

  const handleNodePointerDown = (
    e: ReactPointerEvent<SVGPolygonElement>,
    node: KeyframeCurveNode,
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    onSelectKeyframe(node.id);
    const target: DragTarget = { kind: "node", keyframeId: node.id };
    dragRef.current = target;
    setActiveDrag(target);
    setDraftNodePos({ id: node.id, timeMs: node.timeMs, value: node.value });
    svgRef.current?.setPointerCapture(e.pointerId);
  };

  const handleBezierPointerDown = (
    e: ReactPointerEvent<SVGCircleElement>,
    handleKind: "out" | "in",
  ) => {
    if (e.button !== 0 || !activeSegment) return;
    e.stopPropagation();
    const target: DragTarget = {
      kind: "handle",
      handleKind,
      startNodeId: activeSegment.k0.id,
    };
    dragRef.current = target;
    setActiveDrag(target);
    svgRef.current?.setPointerCapture(e.pointerId);
  };

  const handleSvgPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (e.button !== 0 || dragRef.current !== null) return;
    const { svgX, svgY } = pointerToSvgCoords(e.clientX, e.clientY);
    const { timeMs } = svgPointToGraph(svgX, svgY, viewport, property);
    onSeekLocalMs(timeMs);
  };

  const handleSvgPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const { svgX, svgY } = pointerToSvgCoords(e.clientX, e.clientY);

    if (drag.kind === "node") {
      const next = svgPointToGraph(svgX, svgY, viewport, property);
      setDraftNodePos({ id: drag.keyframeId, timeMs: next.timeMs, value: next.value });
      return;
    }

    if (drag.kind === "handle" && activeSegment && activeSegment.k0.id === drag.startNodeId) {
      const nextHandles = svgPointToSegmentHandle(
        svgX,
        svgY,
        activeSegment.k0,
        activeSegment.k1,
        drag.handleKind,
        activeSegment.handles,
        viewport,
      );
      onUpdateSegmentHandles(activeSegment.k0.id, nextHandles);
    }
  };

  const handleSvgPointerUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    setActiveDrag(null);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }

    if (drag.kind === "node" && draftNodePos) {
      const original = baseNodes.find((n) => n.id === draftNodePos.id);
      setDraftNodePos(null);
      if (original) {
        commitNodeUpdate(original, draftNodePos.timeMs, draftNodePos.value);
      }
    }
  };

  const handleNodeKeyDown = (e: ReactKeyboardEvent<SVGPolygonElement>, node: KeyframeCurveNode) => {
    const timeStep = e.shiftKey ? 250 : 50;
    const valStep = e.shiftKey ? propMeta.step * 5 : propMeta.step;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      commitNodeUpdate(node, node.timeMs - timeStep, node.value);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      commitNodeUpdate(node, node.timeMs + timeStep, node.value);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      commitNodeUpdate(node, node.timeMs, node.value + valStep);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      commitNodeUpdate(node, node.timeMs, node.value - valStep);
    }
  };

  const handleBezierKeyDown = (
    e: ReactKeyboardEvent<SVGCircleElement>,
    handleKind: "out" | "in",
  ) => {
    if (!activeSegment) return;
    const step = e.shiftKey ? 0.1 : 0.03;
    const [x1, y1, x2, y2] = activeSegment.handles;
    let next: KeyframeBezierHandles | null = null;

    if (handleKind === "out") {
      if (e.key === "ArrowLeft") next = [x1 - step, y1, x2, y2];
      else if (e.key === "ArrowRight") next = [x1 + step, y1, x2, y2];
      else if (e.key === "ArrowUp") next = [x1, y1 + step, x2, y2];
      else if (e.key === "ArrowDown") next = [x1, y1 - step, x2, y2];
    } else {
      if (e.key === "ArrowLeft") next = [x1, y1, x2 - step, y2];
      else if (e.key === "ArrowRight") next = [x1, y1, x2 + step, y2];
      else if (e.key === "ArrowUp") next = [x1, y1, x2, y2 + step];
      else if (e.key === "ArrowDown") next = [x1, y1, x2, y2 - step];
    }

    if (next) {
      e.preventDefault();
      onUpdateSegmentHandles(activeSegment.k0.id, clampBezierHandles(next, 2));
    }
  };

  const handleNumericHandleInput = (index: 0 | 1 | 2 | 3, raw: string) => {
    if (!activeSegment) return;
    const parsed = Number.parseFloat(raw);
    if (!Number.isFinite(parsed)) return;
    const next: [number, number, number, number] = [...activeSegment.handles];
    next[index] = parsed;
    onUpdateSegmentHandles(activeSegment.k0.id, clampBezierHandles(next, 2));
  };

  const plotLeft = viewport.padLeft;
  const plotRight = viewport.width - viewport.padRight;
  const plotTop = viewport.padTop;
  const plotBottom = viewport.height - viewport.padBottom;
  const flatY = graphPointToSvg(0, fallbackValue, viewport).svgY;

  return (
    <section
      data-testid="keyframe-graph-editor"
      aria-label="スプラインキーフレームグラフエディタ"
      className="space-y-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2"
    >
      {/* Header: Title + Live Value Readout */}
      <div className="flex items-center justify-between gap-1.5 text-[10px]">
        <span className="flex items-center gap-1 font-semibold text-[var(--text-primary)]">
          <Activity className="h-3 w-3" style={{ color: readoutColorVar }} />
          スプライングラフ
        </span>
        <div className="flex items-center gap-1.5 tabular-nums text-[var(--text-secondary)]">
          <span style={{ color: readoutColorVar }} className="font-semibold">
            {evaluatedNow.value.toFixed(precision)}
            {propMeta.unit}
          </span>
          <span>@ {(playheadLocalMs / 1000).toFixed(2)}s</span>
        </div>
      </div>

      {/* Property Channel Switcher (Zoom / Pos X / Pos Y / Rotation / Opacity / Crop) */}
      <fieldset
        aria-label="グラフ表示プロパティ"
        className="m-0 grid grid-cols-3 gap-1 border-0 p-0"
      >
        {KEYFRAME_GRAPH_CHANNELS.map((channel) => {
          const active = activeChannel.id === channel.id;
          const count = channelCounts.get(channel.id) ?? 0;
          return (
            <button
              key={channel.id}
              type="button"
              data-graph-channel={channel.id}
              aria-pressed={active}
              onClick={() => {
                if (!active) {
                  onSelectProperty(channel.defaultProperty);
                }
              }}
              className={`flex h-[22px] items-center justify-between gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors ${
                active
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <span className="flex min-w-0 items-center gap-1 truncate whitespace-nowrap">
                <span
                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ backgroundColor: channel.color }}
                />
                <span className="truncate whitespace-nowrap">{channel.label}</span>
              </span>
              {count > 0 && (
                <span className="rounded-[2px] bg-[var(--bg-canvas)] px-1 text-[9px] tabular-nums text-[var(--text-muted)]">
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </fieldset>

      {/* Crop Sub-property selector when Crop channel is active */}
      {activeChannel.id === "crop" && (
        <div
          data-testid="keyframe-crop-subchannels"
          className="grid grid-cols-4 gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-1"
        >
          {CROP_SUB_PROPERTIES.map((sub) => {
            const active = property === sub.id;
            return (
              <button
                key={sub.id}
                type="button"
                aria-pressed={active}
                onClick={() => onSelectProperty(sub.id)}
                className={`h-[18px] whitespace-nowrap rounded-[2px] text-[9px] font-medium ${
                  active
                    ? "bg-[#ef6c8e]/25 text-[var(--text-primary)]"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
              >
                切り抜き{sub.shortLabel}
              </button>
            );
          })}
        </div>
      )}

      {/* Interactive SVG Spline Curve Canvas */}
      <div className="relative overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[#121418]">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${viewport.width} ${viewport.height}`}
          role="img"
          aria-label={`${propMeta.label} キーフレームスプライングラフ (${nodes.length} 点)`}
          onPointerDown={handleSvgPointerDown}
          onPointerMove={handleSvgPointerMove}
          onPointerUp={handleSvgPointerUp}
          className="block h-[176px] w-full touch-none select-none"
        >
          {/* Plot background */}
          <rect
            x={plotLeft}
            y={plotTop}
            width={plotRight - plotLeft}
            height={plotBottom - plotTop}
            fill="#15181e"
            stroke="#2a2f3a"
            strokeWidth="1"
          />

          {/* Horizontal value grid lines + labels */}
          {ticks.valueTicks.map((tick) => (
            <g key={`v_${tick.svgY.toFixed(1)}`}>
              <line
                x1={plotLeft}
                y1={tick.svgY}
                x2={plotRight}
                y2={tick.svgY}
                stroke="#222731"
                strokeWidth="1"
              />
              <text x={plotLeft - 4} y={tick.svgY + 3} textAnchor="end" fill="#767e8e" fontSize="8">
                {tick.label}
              </text>
            </g>
          ))}

          {/* Vertical time grid lines + labels */}
          {ticks.timeTicks.map((tick) => (
            <g key={`t_${tick.timeMs}`}>
              <line
                x1={tick.svgX}
                y1={plotTop}
                x2={tick.svgX}
                y2={plotBottom}
                stroke="#222731"
                strokeWidth="1"
              />
              <text
                x={tick.svgX}
                y={viewport.height - 6}
                textAnchor="middle"
                fill="#767e8e"
                fontSize="8"
              >
                {tick.label}
              </text>
            </g>
          ))}

          {/* Flat baseline when no keyframes exist */}
          {nodes.length === 0 && (
            <line
              x1={plotLeft}
              y1={flatY}
              x2={plotRight}
              y2={flatY}
              stroke={accentColor}
              strokeOpacity="0.45"
              strokeWidth="1.25"
              strokeDasharray="4 3"
            />
          )}

          {/* Hold-before / hold-after dashed lines */}
          {curveGeometry.leadInPath && (
            <path
              d={curveGeometry.leadInPath}
              fill="none"
              stroke={accentColor}
              strokeOpacity="0.4"
              strokeWidth="1.25"
              strokeDasharray="3 3"
            />
          )}
          {curveGeometry.leadOutPath && (
            <path
              d={curveGeometry.leadOutPath}
              fill="none"
              stroke={accentColor}
              strokeOpacity="0.4"
              strokeWidth="1.25"
              strokeDasharray="3 3"
            />
          )}

          {/* Subtle gradient fill beneath active spline */}
          {curveGeometry.areaPath && (
            <path d={curveGeometry.areaPath} fill={accentColor} fillOpacity="0.1" stroke="none" />
          )}

          {/* Main cubic-bezier spline path */}
          {curveGeometry.activePath && (
            <path
              data-testid="keyframe-graph-curve"
              d={curveGeometry.activePath}
              fill="none"
              stroke={accentColor}
              strokeWidth="2"
            />
          )}

          {/* Active segment Bezier tangent arms & draggable handles (hidden on Hold step segments) */}
          {activeSegment && !activeSegment.isHold && (
            <g data-testid="keyframe-bezier-handles">
              <line
                x1={activeSegment.svg.p0.svgX}
                y1={activeSegment.svg.p0.svgY}
                x2={activeSegment.svg.cp1.svgX}
                y2={activeSegment.svg.cp1.svgY}
                stroke="#63a8eb"
                strokeOpacity="0.8"
                strokeWidth="1.2"
              />
              <line
                x1={activeSegment.svg.p3.svgX}
                y1={activeSegment.svg.p3.svgY}
                x2={activeSegment.svg.cp2.svgX}
                y2={activeSegment.svg.cp2.svgY}
                stroke="#f0c05a"
                strokeOpacity="0.8"
                strokeWidth="1.2"
              />

              <circle
                role="slider"
                tabIndex={0}
                data-graph-handle="out"
                aria-label={`開始ベジェハンドル P1 (x1=${activeSegment.handles[0].toFixed(2)}, y1=${activeSegment.handles[1].toFixed(2)})`}
                aria-valuemin={MIN_HANDLE_X}
                aria-valuemax={MAX_HANDLE_X}
                aria-valuenow={activeSegment.handles[0]}
                cx={activeSegment.svg.cp1.svgX}
                cy={activeSegment.svg.cp1.svgY}
                r={activeDrag?.kind === "handle" && activeDrag.handleKind === "out" ? 5.5 : 4.5}
                fill={
                  activeDrag?.kind === "handle" && activeDrag.handleKind === "out"
                    ? "#63a8eb"
                    : "#15181e"
                }
                stroke="#63a8eb"
                strokeWidth="1.75"
                onPointerDown={(e) => handleBezierPointerDown(e, "out")}
                onKeyDown={(e) => handleBezierKeyDown(e, "out")}
                className="cursor-grab outline-none"
              >
                <title>{`P1 (${activeSegment.handles[0].toFixed(2)}, ${activeSegment.handles[1].toFixed(2)}) ドラッグで開始側カーブを調整`}</title>
              </circle>

              <circle
                role="slider"
                tabIndex={0}
                data-graph-handle="in"
                aria-label={`終了ベジェハンドル P2 (x2=${activeSegment.handles[2].toFixed(2)}, y2=${activeSegment.handles[3].toFixed(2)})`}
                aria-valuemin={MIN_HANDLE_X}
                aria-valuemax={MAX_HANDLE_X}
                aria-valuenow={activeSegment.handles[2]}
                cx={activeSegment.svg.cp2.svgX}
                cy={activeSegment.svg.cp2.svgY}
                r={activeDrag?.kind === "handle" && activeDrag.handleKind === "in" ? 5.5 : 4.5}
                fill={
                  activeDrag?.kind === "handle" && activeDrag.handleKind === "in"
                    ? "#f0c05a"
                    : "#15181e"
                }
                stroke="#f0c05a"
                strokeWidth="1.75"
                onPointerDown={(e) => handleBezierPointerDown(e, "in")}
                onKeyDown={(e) => handleBezierKeyDown(e, "in")}
                className="cursor-grab outline-none"
              >
                <title>{`P2 (${activeSegment.handles[2].toFixed(2)}, ${activeSegment.handles[3].toFixed(2)}) ドラッグで終了側カーブを調整`}</title>
              </circle>
            </g>
          )}

          {/* Hold segment corner indicator when active segment uses Hold interpolation */}
          {activeSegment?.isHold && (
            <g data-testid="keyframe-hold-segment-indicator">
              <circle
                cx={activeSegment.svg.p3.svgX}
                cy={activeSegment.svg.p0.svgY}
                r={3}
                fill="#15181e"
                stroke={accentColor}
                strokeWidth="1.5"
              />
            </g>
          )}

          {/* Current Playhead Vertical Line + Evaluated Dot */}
          <g data-testid="keyframe-graph-playhead">
            <line
              x1={playheadSvg.svgX}
              y1={plotTop}
              x2={playheadSvg.svgX}
              y2={plotBottom}
              stroke="#ff5a52"
              strokeWidth="1.25"
            />
            <polygon
              points={`${playheadSvg.svgX - 4},${plotTop} ${playheadSvg.svgX + 4},${plotTop} ${playheadSvg.svgX},${plotTop + 5}`}
              fill="#ff5a52"
            />
            <circle
              cx={playheadSvg.svgX}
              cy={playheadSvg.svgY}
              r={3}
              fill="#ff5a52"
              stroke="#121418"
              strokeWidth="1"
            />
          </g>

          {/* Draggable Keyframe Diamonds */}
          {nodes.map((node) => {
            const pt = graphPointToSvg(node.timeMs, node.value, viewport);
            const isSelected =
              node.id === selectedKeyframeId ||
              (selectedKeyframeId === null && activeSegment?.k0.id === node.id);
            const isHoldNode = isHoldEasing(node.easing);
            const size = isSelected ? 6 : 5;
            const points = isHoldNode
              ? [
                  `${pt.svgX.toFixed(1)},${(pt.svgY - size).toFixed(1)}`,
                  `${(pt.svgX + size).toFixed(1)},${(pt.svgY - size).toFixed(1)}`,
                  `${(pt.svgX + size).toFixed(1)},${(pt.svgY + size).toFixed(1)}`,
                  `${pt.svgX.toFixed(1)},${(pt.svgY + size).toFixed(1)}`,
                  `${(pt.svgX - size).toFixed(1)},${pt.svgY.toFixed(1)}`,
                ].join(" ")
              : [
                  `${pt.svgX.toFixed(1)},${(pt.svgY - size).toFixed(1)}`,
                  `${(pt.svgX + size).toFixed(1)},${pt.svgY.toFixed(1)}`,
                  `${pt.svgX.toFixed(1)},${(pt.svgY + size).toFixed(1)}`,
                  `${(pt.svgX - size).toFixed(1)},${pt.svgY.toFixed(1)}`,
                ].join(" ");
            return (
              <g key={node.id}>
                {isSelected && (
                  <circle
                    cx={pt.svgX}
                    cy={pt.svgY}
                    r={9}
                    fill="none"
                    stroke="#f0c05a"
                    strokeOpacity="0.45"
                    strokeWidth="1"
                  />
                )}
                <polygon
                  role="slider"
                  tabIndex={0}
                  data-keyframe-diamond={node.id}
                  data-keyframe-hold={isHoldNode ? "true" : undefined}
                  aria-label={`キーフレーム ${node.id} (${node.timeMs}ms, 値 ${node.value.toFixed(precision)}${propMeta.unit}${isHoldNode ? ", 停止補間" : ""})`}
                  aria-valuemin={0}
                  aria-valuemax={clip.durationMs}
                  aria-valuenow={node.timeMs}
                  points={points}
                  fill={isSelected ? "#f0c05a" : "#15181e"}
                  stroke={isSelected ? "#ffffff" : "#f0c05a"}
                  strokeWidth="1.5"
                  onPointerDown={(e) => handleNodePointerDown(e, node)}
                  onKeyDown={(e) => handleNodeKeyDown(e, node)}
                  className="cursor-move outline-none"
                >
                  <title>{`${propMeta.label}: ${node.value.toFixed(precision)}${propMeta.unit} @ ${node.timeMs}ms（ドラッグで時刻・値を調整）`}</title>
                </polygon>
              </g>
            );
          })}
        </svg>

        {nodes.length < 2 && (
          <div
            data-testid="keyframe-graph-hint-bar"
            className="flex items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-2 py-1 text-[9px] text-[var(--text-secondary)]"
          >
            <span className="flex items-center gap-1">
              <Diamond className="h-2.5 w-2.5 text-[var(--status-warn)]" />
              {nodes.length === 0
                ? `${propMeta.label}に2点以上打つとスプライン曲線を編集できます`
                : "もう1点追加するとベジェハンドルで緩急を調整できます"}
            </span>
            <button
              type="button"
              onClick={onQuickAddAtPlayhead}
              className="flex shrink-0 items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[9px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <Plus className="h-2.5 w-2.5 text-[var(--accent-focus)]" />
              <span>現在位置に打つ</span>
            </button>
          </div>
        )}
      </div>

      {/* Spline Preset One-Click Bar (Pure Japanese) */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-1 text-[10px]">
          <span className="whitespace-nowrap text-[var(--text-secondary)]">緩急プリセット</span>
          {activeSegment ? (
            <span
              data-testid="keyframe-easing-summary"
              title={
                activeSegment.isHold
                  ? "段階切替（次の変化点まで値を固定）"
                  : formatBezierHandlesCss(activeSegment.handles)
              }
              className="truncate text-[10px] font-medium text-[var(--text-primary)]"
            >
              {activeSegment.isHold
                ? "段階切替（停止補間）"
                : (SPLINE_CURVE_PRESETS.find((p) => p.id === activeSegment.presetId)?.label ??
                  "カスタム緩急")}
            </span>
          ) : (
            <span className="whitespace-nowrap text-[9px] text-[var(--text-muted)]">
              2点以上で有効
            </span>
          )}
        </div>

        <fieldset
          aria-label="スプラインカーブプリセット"
          className="m-0 grid grid-cols-2 gap-1 border-0 p-0"
        >
          {SPLINE_CURVE_PRESETS.map((preset) => {
            const isActive = activeSegment?.presetId === preset.id;
            const isHoldPreset = isHoldEasing(preset.easing);
            const miniPath = buildMiniPresetCurvePath(preset.handles, 20, isHoldPreset);
            return (
              <button
                key={preset.id}
                type="button"
                disabled={!activeSegment}
                data-spline-preset={preset.id}
                aria-pressed={isActive}
                title={`${preset.label}: ${preset.description}`}
                onClick={() => {
                  if (activeSegment) {
                    onApplySplinePreset(activeSegment.k0.id, preset.id);
                  }
                }}
                className={`flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors disabled:opacity-40 ${
                  isHoldPreset ? "col-span-2 justify-center" : ""
                } ${
                  isActive
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <svg
                  viewBox="0 0 20 20"
                  aria-hidden="true"
                  className="h-3.5 w-3.5 shrink-0 overflow-visible"
                >
                  <path
                    d={miniPath}
                    fill="none"
                    stroke={isActive ? accentColor : "currentColor"}
                    strokeWidth="1.6"
                    strokeLinecap="round"
                  />
                </svg>
                <span className="truncate whitespace-nowrap">{preset.label}</span>
              </button>
            );
          })}
        </fieldset>

        {/* Direct Bezier Numeric Coordinates (X1, Y1, X2, Y2) or Hold status bar */}
        {activeSegment &&
          (activeSegment.isHold ? (
            <div
              data-testid="keyframe-hold-status"
              className="flex items-center justify-between gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-1 text-[10px] text-[var(--text-secondary)]"
            >
              <span className="truncate whitespace-nowrap">
                次の変化点まで値を固定（到達コマで切替）
              </span>
              <button
                type="button"
                aria-label="アクティブ区間のカーブを滑らかS字に戻す"
                title="滑らかS字に戻す"
                onClick={() => onApplySplinePreset(activeSegment.k0.id, "smooth_s")}
                className="flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <RotateCcw className="h-3 w-3" />
              </button>
            </div>
          ) : (
            <div className="flex items-start gap-1.5">
              <div
                data-testid="keyframe-bezier-inputs-grid"
                className="grid min-w-0 flex-1 grid-cols-2 gap-1"
              >
                {(
                  [
                    {
                      idx: 0,
                      label: "X1",
                      min: MIN_HANDLE_X,
                      max: MAX_HANDLE_X,
                      tone: "text-[var(--tone-blue-fg)]",
                    },
                    {
                      idx: 1,
                      label: "Y1",
                      min: MIN_HANDLE_Y,
                      max: MAX_HANDLE_Y,
                      tone: "text-[var(--tone-blue-fg)]",
                    },
                    {
                      idx: 2,
                      label: "X2",
                      min: MIN_HANDLE_X,
                      max: MAX_HANDLE_X,
                      tone: "text-[var(--tone-amber-fg)]",
                    },
                    {
                      idx: 3,
                      label: "Y2",
                      min: MIN_HANDLE_Y,
                      max: MAX_HANDLE_Y,
                      tone: "text-[var(--tone-amber-fg)]",
                    },
                  ] as const
                ).map((field) => (
                  <label
                    key={field.label}
                    className="flex min-w-0 items-center justify-between gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px]"
                  >
                    <span className={`shrink-0 font-semibold ${field.tone}`}>{field.label}</span>
                    <input
                      type="number"
                      data-testid={`keyframe-handle-input-${field.label.toLowerCase()}`}
                      aria-label={`スプライン制御点 ${field.label}`}
                      min={field.min}
                      max={field.max}
                      step={0.05}
                      value={Number(activeSegment.handles[field.idx].toFixed(2))}
                      onChange={(e) => handleNumericHandleInput(field.idx, e.target.value)}
                      className="min-w-0 flex-1 bg-transparent text-right font-mono text-[10.5px] text-[var(--text-primary)] tabular-nums outline-none"
                    />
                  </label>
                ))}
              </div>
              <button
                type="button"
                aria-label="アクティブ区間のカーブを滑らかS字に戻す"
                title="滑らかS字に初期化"
                onClick={() => onApplySplinePreset(activeSegment.k0.id, "smooth_s")}
                className="flex h-[24px] w-[24px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <RotateCcw className="h-3 w-3" />
              </button>
            </div>
          ))}
      </div>
    </section>
  );
}
