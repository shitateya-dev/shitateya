import { Plus, Power, Sparkles, Trash2, Wand2, Waves } from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { PrecisionSlider } from "../../app/PrecisionSlider";
import {
  attachActiveDragAbortListeners,
  isImeComposingKeyEvent,
  matchesActivePointerId,
  releasePointerCaptureSafely,
  trySetPointerCapture,
} from "../../app/pointerImeGuards";
import {
  AUDIO_AUTOMATION_CURVE_PRESETS,
  AUTOMATION_DB_GRID_TICKS,
  type AudioAutomationCurvePresetId,
  type AudioAutomationPoint,
  type AudioSpeechRange,
  type AutoDuckingCurveOptions,
  buildAudioAutomationPreset,
  buildFallbackSpeechSampleRanges,
  clampAutomationGainDb,
  clampAutomationTimeMs,
  DEFAULT_AUTO_DUCKING_OPTIONS,
  generateAutoDuckingCurve,
  MAX_AUTOMATION_GAIN_DB,
  MIN_AUTOMATION_GAIN_DB,
  moveAutomationPoint,
  normalizeAutoDuckingOptions,
  normalizeAutomationPoints,
  removeAutomationPoint,
  resolveAutomationDurationMs,
  upsertAutomationPoint,
} from "./audioAutomationEngine";
import { type AutomationLane, clampFinite } from "./audioDspTypes";
import { buildAutomationSvgPath, formatSignedDb } from "./audioEqMath";

export type EnvelopeLaneMode = "volume" | "pan";

export interface AudioAutomationEnvelopePanelProps {
  durationMs: number;
  volumeEnabled: boolean;
  volumePoints: readonly AudioAutomationPoint[];
  onVolumeChange: (
    nextPoints: AudioAutomationPoint[],
    enabled: boolean,
    meta?: { immediate?: boolean },
  ) => void;
  panLane?: AutomationLane;
  onPanLaneChange?: (nextLane: AutomationLane) => void;
  speechRanges?: readonly AudioSpeechRange[];
  duckingOptions?: AutoDuckingCurveOptions;
  onDuckingOptionsChange?: (next: Required<AutoDuckingCurveOptions>) => void;
  disabled?: boolean;
  className?: string;
}

export const ENVELOPE_SVG_WIDTH = 560;
export const ENVELOPE_SVG_HEIGHT = 156;
export const ENVELOPE_PAD_LEFT = 36;
export const ENVELOPE_PAD_RIGHT = 14;
export const ENVELOPE_PAD_TOP = 12;
export const ENVELOPE_PAD_BOTTOM = 24;

function areAutomationPointsEqual(
  a: readonly AudioAutomationPoint[],
  b: readonly AudioAutomationPoint[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (
      a[i].id !== b[i].id ||
      a[i].timeMs !== b[i].timeMs ||
      Math.abs(a[i].gainDb - b[i].gainDb) > 1e-6
    ) {
      return false;
    }
  }
  return true;
}

function arePanLanesEqual(a: AutomationLane, b: AutomationLane): boolean {
  if (a.enabled !== b.enabled || a.points.length !== b.points.length) return false;
  for (let i = 0; i < a.points.length; i += 1) {
    if (
      a.points[i].timeMs !== b.points[i].timeMs ||
      Math.abs(a.points[i].value - b.points[i].value) > 1e-6
    ) {
      return false;
    }
  }
  return true;
}

const PAN_SVG_MIN = -1;
const PAN_SVG_MAX = 1;

export function automationTimeToSvgX(timeMs: number, durationMs: number): number {
  const safeDuration = resolveAutomationDurationMs(durationMs, 1);
  const innerW = ENVELOPE_SVG_WIDTH - ENVELOPE_PAD_LEFT - ENVELOPE_PAD_RIGHT;
  return ENVELOPE_PAD_LEFT + clampFinite(timeMs / safeDuration, 0, 1, 0) * innerW;
}

export function automationGainDbToSvgY(gainDb: number): number {
  const innerH = ENVELOPE_SVG_HEIGHT - ENVELOPE_PAD_TOP - ENVELOPE_PAD_BOTTOM;
  const clamped = clampAutomationGainDb(gainDb, 0);
  const span = MAX_AUTOMATION_GAIN_DB - MIN_AUTOMATION_GAIN_DB;
  return ENVELOPE_PAD_TOP + ((MAX_AUTOMATION_GAIN_DB - clamped) / span) * innerH;
}

export function computeAutomationPointFromPointer(
  clientX: number,
  clientY: number,
  rect: Pick<DOMRect, "left" | "top" | "width" | "height">,
  durationMs: number,
): { timeMs: number; gainDb: number } {
  const safeDuration = resolveAutomationDurationMs(durationMs, 1);
  const svgX = ((clientX - rect.left) / Math.max(1, rect.width)) * ENVELOPE_SVG_WIDTH;
  const svgY = ((clientY - rect.top) / Math.max(1, rect.height)) * ENVELOPE_SVG_HEIGHT;

  const innerW = ENVELOPE_SVG_WIDTH - ENVELOPE_PAD_LEFT - ENVELOPE_PAD_RIGHT;
  const innerH = ENVELOPE_SVG_HEIGHT - ENVELOPE_PAD_TOP - ENVELOPE_PAD_BOTTOM;

  const normX = clampFinite((svgX - ENVELOPE_PAD_LEFT) / innerW, 0, 1, 0);
  const normY = clampFinite((svgY - ENVELOPE_PAD_TOP) / innerH, 0, 1, 0.2);

  const rawTimeMs = normX * safeDuration;
  const rawGainDb =
    MAX_AUTOMATION_GAIN_DB - normY * (MAX_AUTOMATION_GAIN_DB - MIN_AUTOMATION_GAIN_DB);

  return {
    timeMs: clampAutomationTimeMs(rawTimeMs, safeDuration),
    gainDb: Number(clampAutomationGainDb(rawGainDb, 0).toFixed(1)),
  };
}

function buildVolumeEnvelopeSvgPaths(
  points: readonly AudioAutomationPoint[],
  durationMs: number,
): { strokePath: string; fillPath: string } {
  const safeDuration = resolveAutomationDurationMs(durationMs, 1);
  const normalized =
    points.length > 0
      ? normalizeAutomationPoints(points, safeDuration)
      : [
          { id: "fallback-0", timeMs: 0, gainDb: 0 },
          { id: "fallback-1", timeMs: safeDuration, gainDb: 0 },
        ];

  const coords = normalized.map((pt) => ({
    x: automationTimeToSvgX(pt.timeMs, safeDuration),
    y: automationGainDbToSvgY(pt.gainDb),
  }));

  const first = coords[0];
  const last = coords[coords.length - 1];
  const leftEdgeX = automationTimeToSvgX(0, safeDuration);
  const rightEdgeX = automationTimeToSvgX(safeDuration, safeDuration);
  const bottomY = automationGainDbToSvgY(MIN_AUTOMATION_GAIN_DB);

  const strokeSegments: string[] = [];
  if (first.x > leftEdgeX + 0.5) {
    strokeSegments.push(`M ${leftEdgeX.toFixed(2)} ${first.y.toFixed(2)}`);
    strokeSegments.push(`L ${first.x.toFixed(2)} ${first.y.toFixed(2)}`);
  } else {
    strokeSegments.push(`M ${first.x.toFixed(2)} ${first.y.toFixed(2)}`);
  }
  for (let i = 1; i < coords.length; i += 1) {
    strokeSegments.push(`L ${coords[i].x.toFixed(2)} ${coords[i].y.toFixed(2)}`);
  }
  if (last.x < rightEdgeX - 0.5) {
    strokeSegments.push(`L ${rightEdgeX.toFixed(2)} ${last.y.toFixed(2)}`);
  }

  const strokePath = strokeSegments.join(" ");
  const fillPath = `${strokePath} L ${rightEdgeX.toFixed(2)} ${bottomY.toFixed(2)} L ${leftEdgeX.toFixed(2)} ${bottomY.toFixed(2)} Z`;
  return { strokePath, fillPath };
}

function buildPanPresetPoints(shape: "flat" | "sweep", durationMs: number) {
  const total = resolveAutomationDurationMs(durationMs);
  if (shape === "sweep") {
    return [
      { timeMs: 0, value: -0.75 },
      { timeMs: Math.round(total * 0.5), value: 0 },
      { timeMs: total, value: 0.75 },
    ];
  }
  return [
    { timeMs: 0, value: 0 },
    { timeMs: total, value: 0 },
  ];
}

export function AudioAutomationEnvelopePanel({
  durationMs,
  volumeEnabled,
  volumePoints,
  onVolumeChange,
  panLane,
  onPanLaneChange,
  speechRanges = [],
  duckingOptions: controlledDuckingOptions,
  onDuckingOptionsChange,
  disabled = false,
  className = "",
}: AudioAutomationEnvelopePanelProps) {
  const safeDurationMs = resolveAutomationDurationMs(durationMs);
  const [laneMode, setLaneMode] = useState<EnvelopeLaneMode>("volume");
  const [selectedPointId, setSelectedPointId] = useState<string | null>(null);
  const [internalDuckingOptions, setInternalDuckingOptions] = useState<
    Required<AutoDuckingCurveOptions>
  >(() => normalizeAutoDuckingOptions(controlledDuckingOptions ?? DEFAULT_AUTO_DUCKING_OPTIONS));
  const [lastDuckingNotice, setLastDuckingNotice] = useState<string | null>(null);
  const [draftVolumePoints, setDraftVolumePoints] = useState<AudioAutomationPoint[] | null>(null);

  const svgRef = useRef<SVGSVGElement>(null);
  const dragSessionRef = useRef<{
    pointId: string;
    pointerId: number;
    originPoints: AudioAutomationPoint[];
    draftPoints: AudioAutomationPoint[];
    target: SVGSVGElement;
  } | null>(null);
  const abortCleanupRef = useRef<(() => void) | null>(null);
  const latestOnVolumeChangeRef = useRef(onVolumeChange);
  latestOnVolumeChangeRef.current = onVolumeChange;

  const clearAbortListeners = useCallback(() => {
    const cleanup = abortCleanupRef.current;
    abortCleanupRef.current = null;
    cleanup?.();
  }, []);

  const cancelActivePointDrag = useCallback(() => {
    const active = dragSessionRef.current;
    if (!active) return;
    dragSessionRef.current = null;
    clearAbortListeners();
    releasePointerCaptureSafely(active.target, active.pointerId);
    setDraftVolumePoints(null);
  }, [clearAbortListeners]);

  useEffect(() => {
    if (disabled || laneMode !== "volume") {
      cancelActivePointDrag();
    }
  }, [cancelActivePointDrag, disabled, laneMode]);

  useEffect(() => () => cancelActivePointDrag(), [cancelActivePointDrag]);

  const resolvedDuckingOptions = useMemo(
    () =>
      controlledDuckingOptions
        ? normalizeAutoDuckingOptions(controlledDuckingOptions)
        : internalDuckingOptions,
    [controlledDuckingOptions, internalDuckingOptions],
  );

  const committedVolumePoints = useMemo(
    () =>
      volumePoints.length > 0
        ? normalizeAutomationPoints(volumePoints, safeDurationMs)
        : buildAudioAutomationPreset("flat_reset", safeDurationMs),
    [safeDurationMs, volumePoints],
  );
  const normalizedVolumePoints = draftVolumePoints ?? committedVolumePoints;

  const selectedPoint = useMemo(() => {
    if (normalizedVolumePoints.length === 0) return null;
    if (selectedPointId) {
      const found = normalizedVolumePoints.find((pt) => pt.id === selectedPointId);
      if (found) return found;
    }
    return normalizedVolumePoints[0];
  }, [normalizedVolumePoints, selectedPointId]);

  const selectedPointIndex = useMemo(() => {
    if (!selectedPoint) return -1;
    return normalizedVolumePoints.findIndex((pt) => pt.id === selectedPoint.id);
  }, [normalizedVolumePoints, selectedPoint]);

  const hasRealSpeechRanges = speechRanges.length > 0;
  const displaySpeechRanges = useMemo(
    () => (hasRealSpeechRanges ? speechRanges : buildFallbackSpeechSampleRanges(safeDurationMs)),
    [hasRealSpeechRanges, safeDurationMs, speechRanges],
  );

  const volumePaths = useMemo(
    () => buildVolumeEnvelopeSvgPaths(normalizedVolumePoints, safeDurationMs),
    [normalizedVolumePoints, safeDurationMs],
  );

  const effectivePanLane: AutomationLane = panLane ?? {
    enabled: false,
    points: buildPanPresetPoints("flat", safeDurationMs),
  };

  const panSvgPath = useMemo(
    () =>
      buildAutomationSvgPath(
        effectivePanLane,
        safeDurationMs,
        PAN_SVG_MIN,
        PAN_SVG_MAX,
        ENVELOPE_SVG_WIDTH,
        ENVELOPE_SVG_HEIGHT,
        ENVELOPE_PAD_LEFT,
        ENVELOPE_PAD_TOP,
      ),
    [effectivePanLane, safeDurationMs],
  );

  const timeTicks = useMemo(() => {
    const count = 4;
    const out: Array<{ timeMs: number; label: string; x: number }> = [];
    for (let i = 0; i <= count; i += 1) {
      const timeMs = Math.round((safeDurationMs * i) / count);
      out.push({
        timeMs,
        label: `${(timeMs / 1_000).toFixed(1)}秒`,
        x: automationTimeToSvgX(timeMs, safeDurationMs),
      });
    }
    return out;
  }, [safeDurationMs]);

  const zeroDbY = automationGainDbToSvgY(0);

  const commitDuckingOptions = (patch: Partial<AutoDuckingCurveOptions>) => {
    const next = normalizeAutoDuckingOptions({
      ...resolvedDuckingOptions,
      ...patch,
    });
    if (
      next.duckDepthDb === resolvedDuckingOptions.duckDepthDb &&
      next.attackMs === resolvedDuckingOptions.attackMs &&
      next.releaseMs === resolvedDuckingOptions.releaseMs &&
      next.holdMs === resolvedDuckingOptions.holdMs
    ) {
      return;
    }
    if (!controlledDuckingOptions) {
      setInternalDuckingOptions(next);
    }
    onDuckingOptionsChange?.(next);
  };

  const handleSvgPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (disabled || laneMode !== "volume" || e.button !== 0 || !svgRef.current) return;
    if (dragSessionRef.current) return;
    if ((e.target as Element | null)?.getAttribute("data-automation-handle") === "true") {
      return;
    }
    if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
    const rect = svgRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const coords = computeAutomationPointFromPointer(e.clientX, e.clientY, rect, safeDurationMs);
    const nextPoints = upsertAutomationPoint(committedVolumePoints, coords, safeDurationMs);
    if (areAutomationPointsEqual(committedVolumePoints, nextPoints) && volumeEnabled) {
      return;
    }
    const created = nextPoints.find((pt) => pt.timeMs === coords.timeMs) ?? nextPoints[0];
    if (created) {
      setSelectedPointId(created.id);
    }
    onVolumeChange(nextPoints, true, { immediate: true });
  };

  const handlePointPointerDown = (e: ReactPointerEvent<SVGGElement>, pointId: string) => {
    if (disabled || laneMode !== "volume" || e.button !== 0 || !svgRef.current) return;
    if (dragSessionRef.current) return;
    e.stopPropagation();
    setSelectedPointId(pointId);
    const svgEl = svgRef.current;
    const pointerId = e.pointerId;
    const originPoints = committedVolumePoints.map((pt) => ({ ...pt }));
    dragSessionRef.current = {
      pointId,
      pointerId,
      originPoints,
      draftPoints: originPoints,
      target: svgEl,
    };
    const captured = trySetPointerCapture(svgEl, pointerId);
    const cleanupAbort = attachActiveDragAbortListeners({
      onCancel: () => cancelActivePointDrag(),
    });
    if (typeof window !== "undefined") {
      const onWinMove = (ev: PointerEvent) => {
        const active = dragSessionRef.current;
        if (!active || !matchesActivePointerId(active.pointerId, ev.pointerId)) return;
        if (!Number.isFinite(ev.clientX) || !Number.isFinite(ev.clientY)) return;
        const rect = active.target.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const coords = computeAutomationPointFromPointer(
          ev.clientX,
          ev.clientY,
          rect,
          safeDurationMs,
        );
        const nextPoints = moveAutomationPoint(
          active.originPoints,
          active.pointId,
          coords,
          safeDurationMs,
        );
        active.draftPoints = nextPoints;
        setDraftVolumePoints(nextPoints);
      };
      const onWinUp = (ev: PointerEvent) => {
        const active = dragSessionRef.current;
        if (!active || !matchesActivePointerId(active.pointerId, ev.pointerId)) return;
        dragSessionRef.current = null;
        clearAbortListeners();
        releasePointerCaptureSafely(active.target, active.pointerId);
        setDraftVolumePoints(null);
        if (!areAutomationPointsEqual(active.originPoints, active.draftPoints)) {
          latestOnVolumeChangeRef.current(active.draftPoints, true, { immediate: true });
        }
      };
      const onWinCancel = (ev: PointerEvent) => {
        const active = dragSessionRef.current;
        if (!active || !matchesActivePointerId(active.pointerId, ev.pointerId)) return;
        cancelActivePointDrag();
      };
      if (!captured) {
        window.addEventListener("pointermove", onWinMove);
      }
      window.addEventListener("pointerup", onWinUp);
      window.addEventListener("pointercancel", onWinCancel);
      abortCleanupRef.current = () => {
        if (!captured) {
          window.removeEventListener("pointermove", onWinMove);
        }
        window.removeEventListener("pointerup", onWinUp);
        window.removeEventListener("pointercancel", onWinCancel);
        cleanupAbort();
      };
    } else {
      abortCleanupRef.current = cleanupAbort;
    }
  };

  const handleSvgPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const active = dragSessionRef.current;
    if (!active || !matchesActivePointerId(active.pointerId, e.pointerId)) return;
    if (disabled || laneMode !== "volume" || !svgRef.current) {
      cancelActivePointDrag();
      return;
    }
    if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
    const rect = svgRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const coords = computeAutomationPointFromPointer(e.clientX, e.clientY, rect, safeDurationMs);
    const nextPoints = moveAutomationPoint(
      active.originPoints,
      active.pointId,
      coords,
      safeDurationMs,
    );
    active.draftPoints = nextPoints;
    setDraftVolumePoints(nextPoints);
  };

  const handleSvgPointerUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    const active = dragSessionRef.current;
    if (!active || !matchesActivePointerId(active.pointerId, e.pointerId)) return;
    dragSessionRef.current = null;
    clearAbortListeners();
    releasePointerCaptureSafely(active.target, active.pointerId);
    setDraftVolumePoints(null);
    if (!areAutomationPointsEqual(active.originPoints, active.draftPoints)) {
      latestOnVolumeChangeRef.current(active.draftPoints, true, { immediate: true });
    }
  };

  const handleSvgPointerCancel = (e: ReactPointerEvent<SVGSVGElement>) => {
    const active = dragSessionRef.current;
    if (!active || !matchesActivePointerId(active.pointerId, e.pointerId)) return;
    cancelActivePointDrag();
  };

  const handleNumericInputKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (isImeComposingKeyEvent(e)) return;
    if (e.key === "Escape" || e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.blur();
    }
  };

  const handleAddMidpoint = () => {
    if (disabled) return;
    const targetTimeMs = selectedPoint
      ? clampAutomationTimeMs(
          Math.min(safeDurationMs, selectedPoint.timeMs + Math.round(safeDurationMs * 0.12)),
          safeDurationMs,
        )
      : Math.round(safeDurationMs * 0.5);
    const nextPoints = upsertAutomationPoint(
      normalizedVolumePoints,
      { timeMs: targetTimeMs, gainDb: 0 },
      safeDurationMs,
    );
    const added = nextPoints.find((pt) => pt.timeMs === targetTimeMs) ?? nextPoints[0];
    if (added) {
      setSelectedPointId(added.id);
    }
    onVolumeChange(nextPoints, true, { immediate: true });
  };

  const handleUpdateSelectedPoint = (patch: { timeMs?: number; gainDb?: number }) => {
    if (disabled || !selectedPoint) return;
    const nextPoints = moveAutomationPoint(
      committedVolumePoints,
      selectedPoint.id,
      patch,
      safeDurationMs,
    );
    if (areAutomationPointsEqual(committedVolumePoints, nextPoints) && volumeEnabled) return;
    onVolumeChange(nextPoints, true, { immediate: true });
  };

  const handleDeleteSelectedPoint = () => {
    if (disabled || !selectedPoint || committedVolumePoints.length <= 1) return;
    const nextPoints = removeAutomationPoint(committedVolumePoints, selectedPoint.id);
    setSelectedPointId(nextPoints[0]?.id ?? null);
    onVolumeChange(nextPoints, volumeEnabled, { immediate: true });
  };

  const handleApplyPreset = (presetId: AudioAutomationCurvePresetId) => {
    if (disabled) return;
    const nextPoints = buildAudioAutomationPreset(presetId, safeDurationMs, speechRanges);
    const nextEnabled = presetId !== "flat_reset";
    if (
      nextEnabled === volumeEnabled &&
      areAutomationPointsEqual(committedVolumePoints, nextPoints)
    ) {
      return;
    }
    setSelectedPointId(nextPoints[0]?.id ?? null);
    setLastDuckingNotice(
      presetId === "talk_ducking"
        ? hasRealSpeechRanges
          ? `声区間 ${speechRanges.length} 件から自動ダッキングを生成しました`
          : "声クリップ未配置のためサンプル声区間から生成しました"
        : null,
    );
    onVolumeChange(nextPoints, nextEnabled, { immediate: true });
  };

  const handleGenerateAutoDucking = () => {
    if (disabled) return;
    const ranges = hasRealSpeechRanges
      ? speechRanges
      : buildFallbackSpeechSampleRanges(safeDurationMs);
    const nextPoints = generateAutoDuckingCurve(ranges, safeDurationMs, resolvedDuckingOptions);
    setSelectedPointId(nextPoints[1]?.id ?? nextPoints[0]?.id ?? null);
    setLastDuckingNotice(
      hasRealSpeechRanges
        ? `タイムラインの声区間 (${speechRanges.length}件) から自動ダッキング生成済み`
        : "声クリップ未配置のためサンプル声区間から生成しました",
    );
    onVolumeChange(nextPoints, true, { immediate: true });
  };

  const activeLaneEnabled = laneMode === "volume" ? volumeEnabled : effectivePanLane.enabled;

  return (
    <section
      aria-label="音量オートメーション＆自動ダッキング"
      data-testid="audio-automation-envelope-panel"
      data-automation-lane={laneMode}
      data-volume-automation-enabled={volumeEnabled ? "true" : "false"}
      data-point-count={normalizedVolumePoints.length}
      className={`shrink-0 overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] ${className}`}
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Waves className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
          <span className="text-[10px] font-semibold tracking-[0.03em] text-[var(--text-primary)]">
            音量オートメーション＆自動ダッキング
          </span>
          <span className="hidden rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-1.5 py-[1px] text-[10px] text-[var(--text-muted)] sm:inline">
            オートメーション曲線
          </span>

          <div
            role="tablist"
            aria-label="オートメーション種別"
            className="ml-0.5 flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={laneMode === "volume"}
              onClick={() => setLaneMode("volume")}
              className={`whitespace-nowrap rounded-[2px] px-1.5 py-0 text-[10px] font-semibold ${
                laneMode === "volume"
                  ? "bg-[var(--bg-active)] text-[var(--text-primary)]"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
            >
              音量 (dB)
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={laneMode === "pan"}
              onClick={() => setLaneMode("pan")}
              className={`whitespace-nowrap rounded-[2px] px-1.5 py-0 text-[10px] font-semibold ${
                laneMode === "pan"
                  ? "bg-[var(--bg-active)] text-[var(--text-primary)]"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
            >
              パン (L/R)
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <span
            data-testid="automation-point-count"
            className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-1.5 py-[1px] font-timecode text-[10px] text-[var(--text-secondary)]"
          >
            キーフレーム {normalizedVolumePoints.length} 点
          </span>
          <button
            type="button"
            data-testid="automation-lane-toggle"
            aria-label={`${laneMode === "volume" ? "音量" : "パン"}オートメーション有効切替`}
            aria-pressed={activeLaneEnabled}
            disabled={disabled}
            onClick={() => {
              if (laneMode === "volume") {
                onVolumeChange(normalizedVolumePoints, !volumeEnabled, { immediate: true });
              } else {
                onPanLaneChange?.({
                  ...effectivePanLane,
                  enabled: !effectivePanLane.enabled,
                });
              }
            }}
            className={`flex h-[18px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-semibold ${
              activeLaneEnabled
                ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
            } disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100`}
          >
            <Power className="h-2.5 w-2.5" />
            <span>{activeLaneEnabled ? "有効" : "無効"}</span>
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="space-y-2 p-2">
        {/* Interactive SVG Curve Canvas */}
        <div className="overflow-hidden rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-1">
          <div className="mb-1 flex flex-wrap items-center justify-between gap-1 px-1 text-[10px] text-[var(--text-muted)]">
            <span>
              {laneMode === "volume"
                ? "グラフをクリックで点を追加・ドラッグで時刻と音量(dB)を調整"
                : "左右パン (L/R) の時間変化カーブ"}
            </span>
            {laneMode === "volume" && selectedPoint && (
              <span
                data-testid="automation-selected-readout"
                className="font-timecode text-[10px] text-[var(--text-secondary)]"
              >
                選択点 #{selectedPointIndex + 1}: {(selectedPoint.timeMs / 1_000).toFixed(2)}秒 /{" "}
                <strong className="text-[var(--status-ok)]">
                  {formatSignedDb(selectedPoint.gainDb, 1)}
                </strong>
              </span>
            )}
          </div>

          <svg
            ref={svgRef}
            data-testid="fairlight-automation-svg"
            viewBox={`0 0 ${ENVELOPE_SVG_WIDTH} ${ENVELOPE_SVG_HEIGHT}`}
            role="img"
            aria-label={`${laneMode === "volume" ? "音量" : "パン"}オートメーションカーブエディタ`}
            onPointerDown={handleSvgPointerDown}
            onPointerMove={handleSvgPointerMove}
            onPointerUp={handleSvgPointerUp}
            onPointerCancel={handleSvgPointerCancel}
            onLostPointerCapture={handleSvgPointerCancel}
            style={{ aspectRatio: `${ENVELOPE_SVG_WIDTH} / ${ENVELOPE_SVG_HEIGHT}` }}
            className={`block h-auto max-h-[170px] w-full rounded-[2px] select-none ${
              laneMode === "volume" && !disabled ? "cursor-crosshair" : "cursor-default"
            }`}
          >
            {/* Always-dark instrument face for crisp outer ticks in Dark & Light themes */}
            <rect
              x={0}
              y={0}
              width={ENVELOPE_SVG_WIDTH}
              height={ENVELOPE_SVG_HEIGHT}
              fill="var(--meter-well-bg)"
            />

            {/* Plot background */}
            <rect
              x={ENVELOPE_PAD_LEFT}
              y={ENVELOPE_PAD_TOP}
              width={ENVELOPE_SVG_WIDTH - ENVELOPE_PAD_LEFT - ENVELOPE_PAD_RIGHT}
              height={ENVELOPE_SVG_HEIGHT - ENVELOPE_PAD_TOP - ENVELOPE_PAD_BOTTOM}
              fill="#13161b"
              stroke="#2d3340"
              strokeWidth="1"
            />

            {laneMode === "volume" ? (
              <>
                {/* Speech regions overlay */}
                {displaySpeechRanges.map((range, idx) => {
                  const x1 = automationTimeToSvgX(range.startMs, safeDurationMs);
                  const x2 = automationTimeToSvgX(range.endMs, safeDurationMs);
                  const width = Math.max(2, x2 - x1);
                  return (
                    <rect
                      key={`speech-${range.startMs}-${range.endMs}`}
                      data-speech-range-index={idx}
                      x={x1}
                      y={ENVELOPE_PAD_TOP + 1}
                      width={width}
                      height={ENVELOPE_SVG_HEIGHT - ENVELOPE_PAD_TOP - ENVELOPE_PAD_BOTTOM - 2}
                      fill={
                        hasRealSpeechRanges
                          ? "rgba(75, 141, 248, 0.14)"
                          : "rgba(75, 141, 248, 0.07)"
                      }
                    />
                  );
                })}

                {/* Horizontal dB grid (-48 .. +12 dB) */}
                {AUTOMATION_DB_GRID_TICKS.map((dbTick) => {
                  const y = automationGainDbToSvgY(dbTick);
                  const isZero = dbTick === 0;
                  return (
                    <g key={`db-${dbTick}`}>
                      <line
                        x1={ENVELOPE_PAD_LEFT}
                        y1={y}
                        x2={ENVELOPE_SVG_WIDTH - ENVELOPE_PAD_RIGHT}
                        y2={y}
                        stroke={isZero ? "#4a5364" : "#22262e"}
                        strokeWidth={isZero ? "1.1" : "0.75"}
                        strokeDasharray={isZero ? "4 3" : undefined}
                      />
                      <text
                        x={ENVELOPE_PAD_LEFT - 4}
                        y={y + 3.5}
                        textAnchor="end"
                        fontSize="10"
                        fill={isZero ? "#e2e8f0" : "#b0bacb"}
                        fontFamily="ui-monospace, SFMono-Regular, monospace"
                      >
                        {dbTick > 0 ? `+${dbTick}` : `${dbTick}`}
                      </text>
                    </g>
                  );
                })}

                {/* Vertical time ticks */}
                {timeTicks.map((tick) => (
                  <g key={`time-${tick.timeMs}`}>
                    <line
                      x1={tick.x}
                      y1={ENVELOPE_PAD_TOP}
                      x2={tick.x}
                      y2={ENVELOPE_SVG_HEIGHT - ENVELOPE_PAD_BOTTOM}
                      stroke="#20242c"
                      strokeWidth="0.75"
                    />
                    <text
                      x={tick.x}
                      y={ENVELOPE_SVG_HEIGHT - 7}
                      textAnchor="middle"
                      fontSize="10"
                      fill="#cbd5e1"
                      fontFamily="ui-monospace, SFMono-Regular, monospace"
                    >
                      {tick.label}
                    </text>
                  </g>
                ))}

                {/* Filled envelope area */}
                <path
                  d={volumePaths.fillPath}
                  fill={
                    volumeEnabled && !disabled
                      ? "rgba(63, 185, 122, 0.16)"
                      : "rgba(99, 105, 119, 0.08)"
                  }
                />

                {/* Envelope curve line */}
                <path
                  data-testid="fairlight-automation-path"
                  d={volumePaths.strokePath}
                  fill="none"
                  stroke={volumeEnabled && !disabled ? "#3fb97a" : "#636977"}
                  strokeWidth="2"
                  strokeLinejoin="round"
                />

                {/* Draggable keyframe nodes */}
                {normalizedVolumePoints.map((pt) => {
                  const cx = automationTimeToSvgX(pt.timeMs, safeDurationMs);
                  const cy = automationGainDbToSvgY(pt.gainDb);
                  const isSelected = selectedPoint?.id === pt.id;
                  return (
                    <g
                      key={pt.id}
                      data-automation-point-id={pt.id}
                      data-selected={isSelected ? "true" : "false"}
                      onPointerDown={(e) => handlePointPointerDown(e, pt.id)}
                      className={disabled ? "cursor-default" : "cursor-grab active:cursor-grabbing"}
                    >
                      {isSelected && (
                        <circle
                          cx={cx}
                          cy={cy}
                          r="7"
                          fill="rgba(63, 185, 122, 0.24)"
                          stroke="#3fb97a"
                          strokeWidth="1"
                        />
                      )}
                      <circle
                        data-automation-handle="true"
                        cx={cx}
                        cy={cy}
                        r={isSelected ? "4.5" : "3.6"}
                        fill={isSelected ? "#ffffff" : "#3fb97a"}
                        stroke="#101216"
                        strokeWidth="1.2"
                      />
                    </g>
                  );
                })}
              </>
            ) : (
              <>
                <line
                  x1={ENVELOPE_PAD_LEFT}
                  y1={zeroDbY}
                  x2={ENVELOPE_SVG_WIDTH - ENVELOPE_PAD_RIGHT}
                  y2={zeroDbY}
                  stroke="#343841"
                  strokeWidth="1"
                  strokeDasharray="3 3"
                />
                <path
                  data-testid="fairlight-automation-path"
                  d={panSvgPath}
                  fill="none"
                  stroke={effectivePanLane.enabled && !disabled ? "#3a9cb5" : "#636977"}
                  strokeWidth="2"
                />
              </>
            )}
          </svg>
        </div>

        {laneMode === "volume" ? (
          <>
            {/* Selected Keyframe Editor & 4 Studio Curve Presets */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-2 py-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[10px] font-semibold text-[var(--text-secondary)]">
                  選択点編集
                </span>

                <label className="flex items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                  <span>時刻 (秒)</span>
                  <input
                    type="number"
                    data-testid="automation-point-time-input"
                    aria-label="選択点の時刻 (秒)"
                    min={0}
                    max={Number((safeDurationMs / 1_000).toFixed(2))}
                    step={0.1}
                    disabled={disabled || !selectedPoint}
                    value={selectedPoint ? Number((selectedPoint.timeMs / 1_000).toFixed(2)) : 0}
                    onKeyDown={handleNumericInputKeyDown}
                    onChange={(e) => {
                      const sec = Number.parseFloat(e.target.value);
                      if (!Number.isFinite(sec)) return;
                      handleUpdateSelectedPoint({ timeMs: Math.round(sec * 1_000) });
                    }}
                    className="h-[20px] w-[62px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-subbar)] px-1.5 text-right font-timecode text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  />
                </label>

                <label className="flex items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                  <span>音量 (dB)</span>
                  <input
                    type="number"
                    data-testid="automation-point-gain-input"
                    aria-label="選択点の音量 (dB)"
                    min={MIN_AUTOMATION_GAIN_DB}
                    max={MAX_AUTOMATION_GAIN_DB}
                    step={0.5}
                    disabled={disabled || !selectedPoint}
                    value={selectedPoint ? Number(selectedPoint.gainDb.toFixed(1)) : 0}
                    onKeyDown={handleNumericInputKeyDown}
                    onChange={(e) => {
                      const db = Number.parseFloat(e.target.value);
                      if (!Number.isFinite(db)) return;
                      handleUpdateSelectedPoint({ gainDb: db });
                    }}
                    className="h-[20px] w-[62px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-subbar)] px-1.5 text-right font-timecode text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  />
                </label>
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  data-testid="automation-point-add-btn"
                  disabled={disabled}
                  onClick={handleAddMidpoint}
                  className="flex h-[20px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <Plus className="h-2.5 w-2.5" />
                  <span>点を追加</span>
                </button>
                <button
                  type="button"
                  data-testid="automation-point-delete-btn"
                  disabled={disabled || !selectedPoint || normalizedVolumePoints.length <= 1}
                  onClick={handleDeleteSelectedPoint}
                  className="flex h-[20px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:border-[var(--btn-danger-border)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <Trash2 className="h-2.5 w-2.5" />
                  <span>選択点を削除</span>
                </button>
              </div>
            </div>

            {/* 4 Studio Curve Presets */}
            <div className="flex flex-wrap items-center gap-1">
              <span className="mr-0.5 flex items-center gap-1 text-[10px] font-semibold text-[var(--text-secondary)]">
                <Sparkles className="h-2.5 w-2.5 text-[var(--accent-focus)]" />
                <span>カーブプリセット</span>
              </span>
              {AUDIO_AUTOMATION_CURVE_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  data-testid={`automation-preset-${preset.id}`}
                  title={preset.description}
                  disabled={disabled}
                  onClick={() => handleApplyPreset(preset.id)}
                  className="h-[20px] whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent-focus)]/70 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  {preset.label}
                </button>
              ))}
            </div>

            {/* Speech Auto-Ducking Generator */}
            <div
              data-testid="audio-auto-ducking-section"
              className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <div className="flex items-center gap-1.5">
                  <Wand2 className="h-3 w-3 shrink-0 text-[var(--status-ok)]" />
                  <span className="text-[10px] font-semibold text-[var(--text-primary)]">
                    声区間からの自動BGMダッキング
                  </span>
                  <span
                    data-testid="audio-auto-ducking-source-badge"
                    className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-1.5 py-[1px] text-[10px] text-[var(--text-muted)]"
                  >
                    {hasRealSpeechRanges
                      ? `声区間 ${speechRanges.length} 件検出`
                      : "サンプル声区間を使用"}
                  </span>
                </div>

                <button
                  type="button"
                  data-testid="audio-auto-ducking-generate-btn"
                  disabled={disabled}
                  onClick={handleGenerateAutoDucking}
                  className="flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-transparent bg-[var(--status-ok)] px-2 text-[10px] font-semibold text-[var(--status-ok-on-solid)] transition-colors hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <Wand2 className="h-3 w-3" />
                  <span>声区間から自動ダッキング生成</span>
                </button>
              </div>

              <div className="grid grid-cols-2 gap-x-3 gap-y-1 sm:grid-cols-4">
                <PrecisionSlider
                  label="下げ幅 (dB)"
                  value={resolvedDuckingOptions.duckDepthDb}
                  min={-36}
                  max={0}
                  step={0.5}
                  defaultValue={DEFAULT_AUTO_DUCKING_OPTIONS.duckDepthDb}
                  unit=" dB"
                  precision={1}
                  disabled={disabled}
                  onChange={(next) => commitDuckingOptions({ duckDepthDb: next })}
                />
                <PrecisionSlider
                  label="立ち上がり (ms)"
                  value={resolvedDuckingOptions.attackMs}
                  min={10}
                  max={1_000}
                  step={10}
                  defaultValue={DEFAULT_AUTO_DUCKING_OPTIONS.attackMs}
                  unit=" ms"
                  precision={0}
                  disabled={disabled}
                  onChange={(next) => commitDuckingOptions({ attackMs: next })}
                />
                <PrecisionSlider
                  label="戻り (ms)"
                  value={resolvedDuckingOptions.releaseMs}
                  min={50}
                  max={2_000}
                  step={10}
                  defaultValue={DEFAULT_AUTO_DUCKING_OPTIONS.releaseMs}
                  unit=" ms"
                  precision={0}
                  disabled={disabled}
                  onChange={(next) => commitDuckingOptions({ releaseMs: next })}
                />
                <PrecisionSlider
                  label="保持 (ms)"
                  value={resolvedDuckingOptions.holdMs}
                  min={0}
                  max={1_500}
                  step={10}
                  defaultValue={DEFAULT_AUTO_DUCKING_OPTIONS.holdMs}
                  unit=" ms"
                  precision={0}
                  disabled={disabled}
                  onChange={(next) => commitDuckingOptions({ holdMs: next })}
                />
              </div>

              {lastDuckingNotice && (
                <div
                  data-testid="audio-auto-ducking-notice"
                  className="text-[10px] text-[var(--status-ok)]"
                >
                  {lastDuckingNotice}
                </div>
              )}
            </div>
          </>
        ) : (
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                const nextLane: AutomationLane = {
                  enabled: false,
                  points: buildPanPresetPoints("flat", safeDurationMs),
                };
                if (!arePanLanesEqual(effectivePanLane, nextLane)) {
                  onPanLaneChange?.(nextLane);
                }
              }}
              className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              中央固定
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                const nextLane: AutomationLane = {
                  enabled: true,
                  points: buildPanPresetPoints("sweep", safeDurationMs),
                };
                if (!arePanLanesEqual(effectivePanLane, nextLane)) {
                  onPanLaneChange?.(nextLane);
                }
              }}
              className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              L → R パン移動
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
