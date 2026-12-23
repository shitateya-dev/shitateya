import {
  ArrowLeftRight,
  Check,
  ClipboardPaste,
  Copy,
  Gauge,
  Music,
  Plus,
  Redo2,
  RotateCcw,
  Snowflake,
  Trash2,
  Undo2,
} from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  createStudioDragSessionController,
  isImeComposingStudioKey,
  isPrimaryPointerEvent,
  type StudioDragSessionController,
} from "../../app/studioCanvasPointerGuards";
import {
  addSpeedPointAtTime,
  applySpeedRampPreset,
  clampFreezeHoldMs,
  clampSourceTimeMs,
  clampSpeed,
  computeRetimedDurationMs,
  createDefaultSpeedRampConfig,
  DEFAULT_FREEZE_HOLD_MS,
  evaluateSpeedAtSourceTime,
  FRAME_INTERPOLATION_OPTIONS,
  type FrameInterpolationMode,
  formatDurationSeconds,
  formatSpeedMultiplier,
  generateSpeedRampCurveSvgPath,
  insertFreezeFrame,
  MAX_FREEZE_HOLD_MS,
  MAX_SPEED_MULTIPLIER,
  MIN_FREEZE_HOLD_MS,
  MIN_SPEED_MULTIPLIER,
  mapSourceTimeToOutputTime,
  normalizeSpeedRampConfig,
  removeFreezeSegment,
  removeSpeedPoint,
  SPEED_EASE_OPTIONS,
  SPEED_RAMP_PRESETS,
  type SpeedEaseMode,
  type SpeedPoint,
  type SpeedRampConfig,
  type SpeedRampPresetId,
  speedRampPointToSvg,
  svgPointToSpeedRamp,
  updateFreezeSegment,
  updateSpeedPoint,
} from "./speedRampCurve";

export interface SpeedRampPanelProps {
  readonly clipId: string;
  readonly sourceDurationMs: number;
  readonly playheadOffsetMs: number;
  readonly config: SpeedRampConfig;
  readonly onChange: (next: SpeedRampConfig) => void;
  readonly onApply?: (clipId: string, config: SpeedRampConfig, retimedDurationMs: number) => void;
  readonly onSeekOffsetMs?: (sourceTimeMs: number) => void;
  readonly canUndo?: boolean;
  readonly canRedo?: boolean;
  readonly hasClipboard?: boolean;
  readonly isSameClipboardSource?: boolean;
  readonly opsStatusMessage?: string | null;
  readonly onUndo?: () => void;
  readonly onRedo?: () => void;
  readonly onCopyConfig?: () => void;
  readonly onPasteConfig?: () => void;
  readonly disabled?: boolean;
}

export interface SpeedRampPanelActions {
  readonly selectPreset: (presetId: SpeedRampPresetId) => SpeedRampConfig;
  readonly reset: () => SpeedRampConfig;
  readonly addPointAtPlayhead: (speed?: number, ease?: SpeedEaseMode) => SpeedPoint;
  readonly updatePoint: (
    pointId: string,
    patch: Partial<Pick<SpeedPoint, "sourceTimeMs" | "speed" | "ease">>,
  ) => SpeedRampConfig;
  readonly removePoint: (pointId: string) => SpeedRampConfig;
  readonly insertFreezeAtPlayhead: (holdDurationMs: number) => SpeedRampConfig;
  readonly updateFreeze: (
    freezeId: string,
    patch: Partial<{ sourceTimeMs: number; holdDurationMs: number }>,
  ) => SpeedRampConfig;
  readonly removeFreeze: (freezeId: string) => SpeedRampConfig;
  readonly toggleReverse: () => SpeedRampConfig;
  readonly togglePreservePitch: () => SpeedRampConfig;
  readonly setInterpolation: (mode: FrameInterpolationMode) => SpeedRampConfig;
  readonly apply: () => number;
}

/**
 * Cohesive UI command dispatcher shared by SpeedRampPanel event handlers and scenario tests.
 */
export function createSpeedRampPanelActions(params: {
  readonly clipId: string;
  readonly sourceDurationMs: number;
  readonly playheadOffsetMs: number;
  readonly config: SpeedRampConfig;
  readonly onChange: (next: SpeedRampConfig) => void;
  readonly onApply?: (clipId: string, config: SpeedRampConfig, retimedDurationMs: number) => void;
}): SpeedRampPanelActions {
  const { clipId, sourceDurationMs, playheadOffsetMs, config, onChange, onApply } = params;

  return {
    selectPreset(presetId) {
      const next = applySpeedRampPreset(presetId, sourceDurationMs);
      onChange(next);
      return next;
    },
    reset() {
      const next = createDefaultSpeedRampConfig();
      onChange(next);
      return next;
    },
    addPointAtPlayhead(speed, ease = "smooth") {
      const { config: next, addedPoint } = addSpeedPointAtTime(
        config,
        playheadOffsetMs,
        sourceDurationMs,
        speed,
        ease,
      );
      onChange(next);
      return addedPoint;
    },
    updatePoint(pointId, patch) {
      const target = config.points.find((pt) => pt.id === pointId);
      if (!target) return config;
      const sanitizedPatch: {
        sourceTimeMs?: number;
        speed?: number;
        ease?: SpeedEaseMode;
      } = {};
      if (patch.sourceTimeMs !== undefined && Number.isFinite(patch.sourceTimeMs)) {
        sanitizedPatch.sourceTimeMs = patch.sourceTimeMs;
      }
      if (patch.speed !== undefined && Number.isFinite(patch.speed)) {
        sanitizedPatch.speed = patch.speed;
      }
      if (patch.ease !== undefined) {
        sanitizedPatch.ease = patch.ease;
      }
      const next = updateSpeedPoint(config, pointId, sanitizedPatch, sourceDurationMs);
      const updated = next.points.find((pt) => pt.id === pointId);
      if (
        updated &&
        updated.sourceTimeMs === target.sourceTimeMs &&
        Math.abs(updated.speed - target.speed) < 1e-9 &&
        updated.ease === target.ease
      ) {
        return config;
      }
      onChange(next);
      return next;
    },
    removePoint(pointId) {
      const next = removeSpeedPoint(config, pointId);
      onChange(next);
      return next;
    },
    insertFreezeAtPlayhead(holdDurationMs) {
      const { config: next } = insertFreezeFrame(
        config,
        playheadOffsetMs,
        holdDurationMs,
        sourceDurationMs,
      );
      onChange(next);
      return next;
    },
    updateFreeze(freezeId, patch) {
      const target = config.freezes.find((fz) => fz.id === freezeId);
      if (!target) return config;
      const sanitizedPatch: Partial<{ sourceTimeMs: number; holdDurationMs: number }> = {};
      if (patch.sourceTimeMs !== undefined && Number.isFinite(patch.sourceTimeMs)) {
        sanitizedPatch.sourceTimeMs = patch.sourceTimeMs;
      }
      if (patch.holdDurationMs !== undefined && Number.isFinite(patch.holdDurationMs)) {
        sanitizedPatch.holdDurationMs = patch.holdDurationMs;
      }
      const next = updateFreezeSegment(config, freezeId, sanitizedPatch, sourceDurationMs);
      const updated = next.freezes.find((fz) => fz.id === freezeId);
      if (
        updated &&
        updated.sourceTimeMs === target.sourceTimeMs &&
        updated.holdDurationMs === target.holdDurationMs
      ) {
        return config;
      }
      onChange(next);
      return next;
    },
    removeFreeze(freezeId) {
      const next = removeFreezeSegment(config, freezeId);
      onChange(next);
      return next;
    },
    toggleReverse() {
      const next: SpeedRampConfig = {
        ...config,
        reverse: !config.reverse,
      };
      onChange(next);
      return next;
    },
    togglePreservePitch() {
      const next: SpeedRampConfig = {
        ...config,
        preservePitch: !config.preservePitch,
      };
      onChange(next);
      return next;
    },
    setInterpolation(mode) {
      if (config.interpolation === mode) return config;
      const next: SpeedRampConfig = {
        ...config,
        interpolation: mode,
      };
      onChange(next);
      return next;
    },
    apply() {
      const normalized = normalizeSpeedRampConfig(config, sourceDurationMs);
      const retimedDurationMs = computeRetimedDurationMs(normalized, sourceDurationMs);
      onApply?.(clipId, normalized, retimedDurationMs);
      return retimedDurationMs;
    },
  };
}

const SVG_WIDTH = 320;
const SVG_HEIGHT = 176;
const DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

function DraftNumericInput({
  id,
  testId,
  ariaLabel,
  resetKey,
  value,
  min,
  max,
  step,
  disabled,
  parse,
  onCommit,
  className,
}: {
  readonly id?: string;
  readonly testId?: string;
  readonly ariaLabel?: string;
  readonly resetKey?: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly disabled: boolean;
  readonly parse: (raw: string) => number | null;
  readonly onCommit: (next: number) => void;
  readonly className: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const draftRef = useRef<string | null>(null);
  const cancelRef = useRef(false);
  const settledRef = useRef(false);
  const prevResetKeyRef = useRef(resetKey);

  const updateDraft = (next: string | null) => {
    draftRef.current = next;
    setDraft(next);
  };

  useEffect(() => {
    const keyChanged = prevResetKeyRef.current !== resetKey;
    prevResetKeyRef.current = resetKey;
    if (disabled || keyChanged) {
      draftRef.current = null;
      setDraft(null);
      cancelRef.current = false;
      settledRef.current = false;
    }
  }, [disabled, resetKey]);

  const commitDraft = (raw: string) => {
    if (settledRef.current || draftRef.current === null) return;
    settledRef.current = true;
    const parsed = parse(raw);
    updateDraft(null);
    if (parsed !== null && Number.isFinite(parsed) && Math.abs(parsed - value) > 1e-9) {
      onCommit(parsed);
    }
  };

  return (
    <input
      id={id}
      data-testid={testId}
      aria-label={ariaLabel}
      type="number"
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      value={draft ?? String(value)}
      onFocus={() => {
        cancelRef.current = false;
        settledRef.current = false;
        updateDraft(String(value));
      }}
      onChange={(e) => {
        settledRef.current = false;
        updateDraft(e.target.value);
      }}
      onBlur={(e) => {
        if (cancelRef.current || settledRef.current || draftRef.current === null) {
          cancelRef.current = false;
          settledRef.current = false;
          updateDraft(null);
          return;
        }
        commitDraft(e.target.value);
      }}
      onKeyDown={(e) => {
        if (isImeComposingStudioKey(e)) return;
        if (e.key === "Enter") {
          e.preventDefault();
          e.stopPropagation();
          commitDraft(e.currentTarget.value);
          e.currentTarget.blur();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          cancelRef.current = true;
          settledRef.current = true;
          updateDraft(null);
          e.currentTarget.blur();
        }
      }}
      className={className}
    />
  );
}

export function SpeedRampPanel({
  clipId,
  sourceDurationMs,
  playheadOffsetMs,
  config,
  onChange,
  onApply,
  onSeekOffsetMs,
  canUndo = false,
  canRedo = false,
  hasClipboard = false,
  isSameClipboardSource = false,
  opsStatusMessage = null,
  onUndo,
  onRedo,
  onCopyConfig,
  onPasteConfig,
  disabled = false,
}: SpeedRampPanelProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [selectedPointId, setSelectedPointId] = useState<string | null>(
    config.points[0]?.id ?? null,
  );
  const [freezeHoldMs, setFreezeHoldMs] = useState<number>(DEFAULT_FREEZE_HOLD_MS);
  const [draftDrag, setDraftDrag] = useState<{
    id: string;
    sourceTimeMs: number;
    speed: number;
  } | null>(null);
  const actionsRef = useRef<SpeedRampPanelActions | null>(null);
  const viewportRef = useRef<ReturnType<typeof generateSpeedRampCurveSvgPath>["viewport"] | null>(
    null,
  );
  const lastMoveEventRef = useRef<Event | null>(null);
  const dragControllerRef = useRef<StudioDragSessionController<
    { id: string; sourceTimeMs: number; speed: number },
    { id: string; sourceTimeMs: number; speed: number }
  > | null>(null);

  const safeDurationMs = Math.max(100, Number.isFinite(sourceDurationMs) ? sourceDurationMs : 1000);
  const clampedPlayheadMs = clampSourceTimeMs(playheadOffsetMs, safeDurationMs);

  const actions = useMemo(
    () =>
      createSpeedRampPanelActions({
        clipId,
        sourceDurationMs: safeDurationMs,
        playheadOffsetMs: clampedPlayheadMs,
        config,
        onChange,
        onApply,
      }),
    [clipId, safeDurationMs, clampedPlayheadMs, config, onChange, onApply],
  );

  // Merge active pointer drag preview so the curve and readout update continuously
  const liveConfig = useMemo<SpeedRampConfig>(() => {
    const normalized = normalizeSpeedRampConfig(config, safeDurationMs);
    if (!draftDrag) return normalized;
    return normalizeSpeedRampConfig(
      {
        ...normalized,
        points: normalized.points.map((pt) =>
          pt.id === draftDrag.id
            ? { ...pt, sourceTimeMs: draftDrag.sourceTimeMs, speed: draftDrag.speed }
            : pt,
        ),
      },
      safeDurationMs,
    );
  }, [config, draftDrag, safeDurationMs]);

  const retimedDurationMs = useMemo(
    () => computeRetimedDurationMs(liveConfig, safeDurationMs),
    [liveConfig, safeDurationMs],
  );

  const curveGeometry = useMemo(
    () =>
      generateSpeedRampCurveSvgPath(liveConfig, safeDurationMs, {
        width: SVG_WIDTH,
        height: SVG_HEIGHT,
        padLeft: 42,
        padBottom: 24,
      }),
    [liveConfig, safeDurationMs],
  );

  const playheadSpeed = useMemo(
    () => evaluateSpeedAtSourceTime(liveConfig, clampedPlayheadMs),
    [liveConfig, clampedPlayheadMs],
  );

  const playheadOutputMs = useMemo(
    () => mapSourceTimeToOutputTime(liveConfig, clampedPlayheadMs, safeDurationMs),
    [liveConfig, clampedPlayheadMs, safeDurationMs],
  );

  const playheadSvg = useMemo(
    () => speedRampPointToSvg(clampedPlayheadMs, playheadSpeed, curveGeometry.viewport),
    [clampedPlayheadMs, playheadSpeed, curveGeometry.viewport],
  );

  const activeSelectedPoint = useMemo(() => {
    if (liveConfig.points.length === 0) return null;
    return (
      liveConfig.points.find((pt) => pt.id === selectedPointId) ?? liveConfig.points[0] ?? null
    );
  }, [liveConfig.points, selectedPointId]);

  const durationDeltaPct = Math.round(
    ((retimedDurationMs - safeDurationMs) / safeDurationMs) * 100,
  );
  const deltaBadgeText =
    durationDeltaPct === 0
      ? "±0%"
      : durationDeltaPct > 0
        ? `+${durationDeltaPct}%`
        : `${durationDeltaPct}%`;

  const accentStroke = liveConfig.reverse ? "#a78bfa" : "#f59e0b";
  const accentFill = liveConfig.reverse ? "rgba(167, 139, 250, 0.14)" : "rgba(245, 158, 11, 0.14)";
  const accentTextToken = liveConfig.reverse ? "var(--tone-purple-fg)" : "var(--tone-amber-fg)";

  const { viewport } = curveGeometry;
  actionsRef.current = actions;
  viewportRef.current = viewport;

  const clientToSpeedRamp = (clientX: number, clientY: number) => {
    const svg = svgRef.current;
    const activeViewport = viewportRef.current ?? viewport;
    if (!svg || !Number.isFinite(clientX) || !Number.isFinite(clientY)) return null;
    const rect = svg.getBoundingClientRect();
    if (
      !Number.isFinite(rect.width) ||
      !Number.isFinite(rect.height) ||
      rect.width <= 0 ||
      rect.height <= 0
    ) {
      return null;
    }
    const svgX = ((clientX - rect.left) / rect.width) * activeViewport.width;
    const svgY = ((clientY - rect.top) / rect.height) * activeViewport.height;
    if (!Number.isFinite(svgX) || !Number.isFinite(svgY)) return null;
    return svgPointToSpeedRamp(svgX, svgY, activeViewport);
  };

  if (!dragControllerRef.current) {
    dragControllerRef.current = createStudioDragSessionController({
      hasChanged: (origin, draft) =>
        origin.sourceTimeMs !== draft.sourceTimeMs || Math.abs(origin.speed - draft.speed) > 1e-6,
      onWindowPointerMove: (event, session) => {
        if (event === lastMoveEventRef.current) return;
        const next = clientToSpeedRamp(event.clientX, event.clientY);
        if (!next) return;
        const updated = {
          id: session.origin.id,
          sourceTimeMs: next.sourceTimeMs,
          speed: next.speed,
        };
        dragControllerRef.current?.update(event.pointerId, updated);
        setDraftDrag(updated);
      },
      onCommit: (draft) => {
        lastMoveEventRef.current = null;
        setDraftDrag(null);
        actionsRef.current?.updatePoint(draft.id, {
          sourceTimeMs: draft.sourceTimeMs,
          speed: draft.speed,
        });
      },
      onCancel: () => {
        lastMoveEventRef.current = null;
        setDraftDrag(null);
      },
      onRestore: () => {
        lastMoveEventRef.current = null;
        setDraftDrag(null);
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

  // clipId 切替時は進行中ドラッグを無確定で破棄・復元する
  const prevClipIdRef = useRef(clipId);
  useEffect(() => {
    if (prevClipIdRef.current !== clipId) {
      prevClipIdRef.current = clipId;
      dragControllerRef.current?.cancel();
    }
  }, [clipId]);

  const handlePointPointerDown = (e: ReactPointerEvent<SVGCircleElement>, point: SpeedPoint) => {
    const controller = dragControllerRef.current;
    if (disabled || !isPrimaryPointerEvent(e) || !controller || controller.isActive()) return;
    e.stopPropagation();
    const initial = {
      id: point.id,
      sourceTimeMs: point.sourceTimeMs,
      speed: point.speed,
    };
    const started = controller.begin({
      pointerId: e.pointerId,
      button: e.button,
      origin: initial,
      initialDraft: initial,
      target: svgRef.current,
    });
    if (!started) return;
    setSelectedPointId(point.id);
    setDraftDrag(initial);
  };

  const handleSvgPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (disabled || !isPrimaryPointerEvent(e) || dragControllerRef.current?.isActive()) return;
    const hit = clientToSpeedRamp(e.clientX, e.clientY);
    if (!hit) return;
    onSeekOffsetMs?.(hit.sourceTimeMs);
  };

  const handleSvgPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const controller = dragControllerRef.current;
    const active = controller?.getActive();
    if (!controller || !active || active.pointerId !== e.pointerId || disabled) return;
    lastMoveEventRef.current = e.nativeEvent;
    const next = clientToSpeedRamp(e.clientX, e.clientY);
    if (!next) return;
    const updated = {
      id: active.origin.id,
      sourceTimeMs: next.sourceTimeMs,
      speed: next.speed,
    };
    controller.update(e.pointerId, updated);
    setDraftDrag(updated);
  };

  const handleSvgPointerUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    dragControllerRef.current?.commit(e.pointerId);
  };

  const handleSvgPointerCancel = (e: ReactPointerEvent<SVGSVGElement>) => {
    dragControllerRef.current?.cancel(e.pointerId);
  };

  const handlePointKeyDown = (e: ReactKeyboardEvent<SVGCircleElement>, point: SpeedPoint) => {
    if (disabled || isImeComposingStudioKey(e)) return;
    const timeStep = e.shiftKey ? 250 : 50;
    const speedStep = e.shiftKey ? 0.5 : 0.1;

    if (e.key === "ArrowLeft") {
      e.preventDefault();
      actions.updatePoint(point.id, { sourceTimeMs: point.sourceTimeMs - timeStep });
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      actions.updatePoint(point.id, { sourceTimeMs: point.sourceTimeMs + timeStep });
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      actions.updatePoint(point.id, { speed: Number((point.speed + speedStep).toFixed(2)) });
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      actions.updatePoint(point.id, { speed: Number((point.speed - speedStep).toFixed(2)) });
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      actions.removePoint(point.id);
    }
  };

  const plotLeft = viewport.padLeft;
  const plotRight = viewport.width - viewport.padRight;
  const plotTop = viewport.padTop;
  const plotBottom = viewport.height - viewport.padBottom;

  return (
    <section
      data-testid="speed-ramp-panel"
      data-clip-id={clipId}
      aria-label="スピードランプ・リタイムコントロール"
      className={`space-y-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2 ${
        disabled ? "pointer-events-none" : ""
      }`}
    >
      {/* Header: Title + Live Output Duration Readout */}
      <div
        data-testid="speed-ramp-header"
        className="flex flex-wrap items-center justify-between gap-x-1.5 gap-y-1 text-[10px]"
      >
        <div className="flex shrink-0 items-center gap-1 whitespace-nowrap">
          <Gauge className="h-3.5 w-3.5 shrink-0" style={{ color: accentTextToken }} />
          <span
            data-testid="speed-ramp-title"
            className="whitespace-nowrap font-semibold text-[var(--text-primary)]"
          >
            スピードランプ
          </span>
        </div>
        <div
          data-testid="speed-ramp-duration-readout"
          className="flex shrink-0 items-center gap-1 whitespace-nowrap font-mono text-[10px] tabular-nums"
        >
          <span className="whitespace-nowrap text-[var(--text-muted)]">
            {formatDurationSeconds(safeDurationMs)}
          </span>
          <span
            data-testid="speed-ramp-duration-arrow"
            aria-hidden="true"
            className="shrink-0 whitespace-nowrap text-[var(--text-muted)]"
          >
            →
          </span>
          <span className="whitespace-nowrap font-semibold" style={{ color: accentTextToken }}>
            {formatDurationSeconds(retimedDurationMs)}
          </span>
          <span className="shrink-0 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1 text-[10px] text-[var(--text-secondary)]">
            {deltaBadgeText}
          </span>
        </div>
      </div>

      {/* Playhead Telemetry Strip */}
      <div className="flex items-center justify-between rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1 text-[10px] tabular-nums text-[var(--text-muted)]">
        <span>
          再生位置:{" "}
          <strong className="font-medium text-[var(--text-primary)]">
            {formatDurationSeconds(clampedPlayheadMs)}
          </strong>
          {" → "}出力{" "}
          <strong className="font-medium text-[var(--text-secondary)]">
            {formatDurationSeconds(playheadOutputMs)}
          </strong>
        </span>
        <span
          data-testid="speed-ramp-playhead-speed"
          className="font-semibold text-[var(--text-primary)]"
        >
          {liveConfig.reverse ? "-" : ""}
          {formatSpeedMultiplier(playheadSpeed)}
        </span>
      </div>

      {/* Undo/Redo & Copy/Paste Operations Bar */}
      {(onUndo || onRedo || onCopyConfig || onPasteConfig) && (
        <div
          data-testid="speed-ramp-ops-bar"
          className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5"
        >
          <div className="flex flex-wrap items-center gap-1">
            {onUndo && (
              <button
                type="button"
                disabled={disabled || !canUndo}
                data-testid="speed-ramp-undo-btn"
                title="直前の速度変更を元に戻す"
                onClick={onUndo}
                className="flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Undo2 className="h-2.5 w-2.5 shrink-0" />
                戻す
              </button>
            )}
            {onRedo && (
              <button
                type="button"
                disabled={disabled || !canRedo}
                data-testid="speed-ramp-redo-btn"
                title="取り消した速度変更をやり直す"
                onClick={onRedo}
                className="flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Redo2 className="h-2.5 w-2.5 shrink-0" />
                やり直す
              </button>
            )}
            {onCopyConfig && (
              <button
                type="button"
                disabled={disabled}
                data-testid="speed-ramp-copy-btn"
                title="このクリップの速度カーブをコピー"
                onClick={onCopyConfig}
                className="flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Copy className="h-2.5 w-2.5 shrink-0" />
                コピー
              </button>
            )}
            {onPasteConfig && (
              <button
                type="button"
                disabled={disabled || !hasClipboard || isSameClipboardSource}
                data-testid="speed-ramp-paste-btn"
                title={
                  !hasClipboard
                    ? "先に別クリップの速度カーブをコピーしてください"
                    : isSameClipboardSource
                      ? "コピー元と同じクリップには貼り付けできません"
                      : "コピーした速度カーブをこのクリップの尺へ合わせて貼り付け"
                }
                onClick={onPasteConfig}
                className="flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <ClipboardPaste className="h-2.5 w-2.5 shrink-0" />
                貼付
              </button>
            )}
          </div>
          {opsStatusMessage && (
            <p
              role="status"
              data-testid="speed-ramp-ops-status"
              aria-live="polite"
              className="text-[10px] leading-snug text-[var(--text-secondary)]"
            >
              {opsStatusMessage}
            </p>
          )}
        </div>
      )}

      {/* Quick Presets Bar */}
      <div data-testid="speed-ramp-presets" className="grid grid-cols-2 gap-1 2xl:grid-cols-3">
        {SPEED_RAMP_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            disabled={disabled}
            data-speed-preset={preset.id}
            title={preset.description}
            onClick={() => {
              const next = actions.selectPreset(preset.id);
              setSelectedPointId(next.points[0]?.id ?? null);
            }}
            className="h-[22px] whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            {preset.label}
          </button>
        ))}
        <button
          type="button"
          disabled={disabled}
          data-testid="speed-ramp-reset"
          onClick={() => {
            actions.reset();
            setSelectedPointId(null);
          }}
          className="flex h-[22px] items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          <RotateCcw className="h-2.5 w-2.5 shrink-0" />
          リセット
        </button>
      </div>

      {/* Interactive SVG Speed Curve Graph */}
      <div className="relative overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--meter-well-bg)]">
        <svg
          ref={svgRef}
          data-testid="speed-ramp-curve-svg"
          viewBox={`0 0 ${viewport.width} ${viewport.height}`}
          role="img"
          aria-label={`スピードランプカーブ (${liveConfig.points.length} 点, フリーズ ${liveConfig.freezes.length} 件)`}
          onPointerDown={handleSvgPointerDown}
          onPointerMove={handleSvgPointerMove}
          onPointerUp={handleSvgPointerUp}
          onPointerCancel={handleSvgPointerCancel}
          onLostPointerCapture={handleSvgPointerCancel}
          className="block h-[176px] w-full touch-none select-none"
        >
          <defs>
            <pattern
              id={`freeze-hatch-${clipId}`}
              width="6"
              height="6"
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(45)"
            >
              <line
                x1="0"
                y1="0"
                x2="0"
                y2="6"
                stroke="#38bdf8"
                strokeWidth="1.5"
                strokeOpacity="0.35"
              />
            </pattern>
          </defs>

          {/* Plot canvas */}
          <rect
            x={plotLeft}
            y={plotTop}
            width={plotRight - plotLeft}
            height={plotBottom - plotTop}
            fill="#15181e"
            stroke="#2a2f3a"
            strokeWidth="1"
          />

          {/* Horizontal logarithmic speed grid lines */}
          {curveGeometry.speedTicks.map((tick) => {
            const isUnity = Math.abs(tick.speed - 1) < 1e-6;
            return (
              <g key={`speed_${tick.speed}`}>
                <line
                  x1={plotLeft}
                  y1={tick.svgY}
                  x2={plotRight}
                  y2={tick.svgY}
                  stroke={isUnity ? "#475166" : "#222731"}
                  strokeWidth={isUnity ? "1.1" : "1"}
                  strokeDasharray={isUnity ? "3 2" : undefined}
                />
                <text
                  x={plotLeft - 4}
                  y={tick.svgY + 3.5}
                  textAnchor="end"
                  fill={isUnity ? "#c8d1e0" : "#9aa4b6"}
                  fontSize="10"
                >
                  {tick.label}
                </text>
              </g>
            );
          })}

          {/* Vertical time grid lines */}
          {curveGeometry.timeTicks.map((tick) => (
            <g key={`time_${tick.sourceTimeMs}`}>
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
                fill="#9aa4b6"
                fontSize="10"
              >
                {tick.label}
              </text>
            </g>
          ))}

          {/* Freeze-frame hold zones shaded distinctly in ice cyan */}
          {curveGeometry.freezeZones.map((zone) => {
            const rectX = Math.max(
              plotLeft,
              Math.min(plotRight - zone.widthPx, zone.svgX - zone.widthPx * 0.5),
            );
            const labelPillW = Math.max(28, zone.label.length * 6.5 + 8);
            const labelCenterX = Math.max(
              plotLeft + labelPillW * 0.5 + 1,
              Math.min(plotRight - labelPillW * 0.5 - 1, rectX + zone.widthPx * 0.5),
            );
            return (
              <g key={zone.id} data-freeze-zone-id={zone.id}>
                <rect
                  x={rectX}
                  y={plotTop}
                  width={zone.widthPx}
                  height={plotBottom - plotTop}
                  fill={`url(#freeze-hatch-${clipId})`}
                  stroke="#38bdf8"
                  strokeOpacity="0.65"
                  strokeWidth="1"
                />
                <line
                  x1={zone.svgX}
                  y1={plotTop}
                  x2={zone.svgX}
                  y2={plotBottom}
                  stroke="#38bdf8"
                  strokeWidth="1.25"
                />
                <rect
                  x={labelCenterX - labelPillW * 0.5}
                  y={plotTop + 2}
                  width={labelPillW}
                  height={14}
                  rx="2"
                  fill="#0f172a"
                  fillOpacity="0.88"
                />
                <text
                  x={labelCenterX}
                  y={plotTop + 12.5}
                  textAnchor="middle"
                  fill="#7dd3fc"
                  fontSize="10"
                  fontWeight="600"
                >
                  {zone.label}
                </text>
              </g>
            );
          })}

          {/* Shaded speed area relative to 1.0x baseline */}
          {curveGeometry.areaPath && (
            <path d={curveGeometry.areaPath} fill={accentFill} stroke="none" />
          )}

          {/* Main speed ramp curve */}
          {curveGeometry.linePath && (
            <path
              data-testid="speed-ramp-curve-path"
              d={curveGeometry.linePath}
              fill="none"
              stroke={accentStroke}
              strokeWidth="1.8"
              strokeLinejoin="round"
            />
          )}

          {/* Live playhead indicator */}
          <line
            x1={playheadSvg.svgX}
            y1={plotTop}
            x2={playheadSvg.svgX}
            y2={plotBottom}
            stroke="#ef5350"
            strokeWidth="1"
            strokeDasharray="2 2"
          />
          <circle
            cx={playheadSvg.svgX}
            cy={playheadSvg.svgY}
            r="3"
            fill="#ef5350"
            stroke="#121418"
            strokeWidth="1"
          />

          {/* Interactive draggable speed point nodes */}
          {curveGeometry.points.map((pt) => {
            const isSelected = activeSelectedPoint?.id === pt.id;
            return (
              <g key={pt.id}>
                <circle
                  data-speed-point-id={pt.id}
                  cx={pt.svgX}
                  cy={pt.svgY}
                  r={isSelected ? 5.2 : 4}
                  fill={isSelected ? "#ffffff" : accentStroke}
                  stroke="#121418"
                  strokeWidth="1.5"
                  tabIndex={disabled ? -1 : 0}
                  role="slider"
                  aria-label={`速度点 ${formatDurationSeconds(pt.sourceTimeMs)} (${formatSpeedMultiplier(pt.speed)})`}
                  aria-valuemin={MIN_SPEED_MULTIPLIER}
                  aria-valuemax={MAX_SPEED_MULTIPLIER}
                  aria-valuenow={pt.speed}
                  onPointerDown={(e) => handlePointPointerDown(e, pt)}
                  onKeyDown={(e) => handlePointKeyDown(e, pt)}
                  className="cursor-grab active:cursor-grabbing"
                />
              </g>
            );
          })}
        </svg>

        {/* Bottom inline graph bar */}
        <div className="flex flex-wrap items-center justify-between gap-1 border-t border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-2 py-1 text-[10px] text-[var(--text-secondary)]">
          <span>
            {liveConfig.points.length === 0
              ? "点未設定（等速 1.00x）"
              : `速度点 ${liveConfig.points.length} 個・ドラッグで移動`}
          </span>
          <button
            type="button"
            disabled={disabled}
            data-testid="speed-ramp-add-point"
            onClick={() => {
              const added = actions.addPointAtPlayhead();
              setSelectedPointId(added.id);
            }}
            className="flex shrink-0 items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Plus className="h-2.5 w-2.5 text-[var(--accent-focus)]" />
            現在位置に速度点
          </button>
        </div>
      </div>

      {/* Retime Controls: Freeze Insertion + Reverse / Pitch Toggles */}
      <div className="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          disabled={disabled}
          data-testid="speed-ramp-reverse-toggle"
          aria-pressed={liveConfig.reverse}
          onClick={() => actions.toggleReverse()}
          className={`flex h-[24px] items-center justify-center gap-1 rounded-[2px] border px-2 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            liveConfig.reverse
              ? "border-[var(--tone-purple-border)] bg-[var(--tone-purple-bg)] text-[var(--tone-purple-fg)]"
              : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <ArrowLeftRight className="h-3 w-3" />
          逆再生 {liveConfig.reverse ? "ON" : "OFF"}
        </button>

        <button
          type="button"
          disabled={disabled}
          data-testid="speed-ramp-pitch-toggle"
          aria-pressed={liveConfig.preservePitch}
          onClick={() => actions.togglePreservePitch()}
          className={`flex h-[24px] items-center justify-center gap-1 rounded-[2px] border px-2 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            liveConfig.preservePitch
              ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Music className="h-3 w-3" />
          ピッチ維持 {liveConfig.preservePitch ? "ON" : "OFF"}
        </button>
      </div>

      {/* Insert Freeze Frame Row */}
      <div className="flex flex-wrap items-center gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1.5">
        <Snowflake className="h-3.5 w-3.5 shrink-0 text-[var(--tone-cyan-fg)]" />
        <label
          htmlFor={`freeze-hold-input-${clipId}`}
          className="shrink-0 text-[10px] text-[var(--text-secondary)]"
        >
          静止時間
        </label>
        <DraftNumericInput
          id={`freeze-hold-input-${clipId}`}
          testId="speed-ramp-freeze-hold-input"
          resetKey={clipId}
          min={MIN_FREEZE_HOLD_MS}
          max={MAX_FREEZE_HOLD_MS}
          step={50}
          disabled={disabled}
          value={freezeHoldMs}
          parse={(raw) => {
            const parsed = Number.parseInt(raw, 10);
            return Number.isFinite(parsed) ? clampFreezeHoldMs(parsed) : null;
          }}
          onCommit={(next) => setFreezeHoldMs(next)}
          className={`h-[22px] w-20 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-right font-mono text-[10px] tabular-nums text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] ${DISABLED_BTN_CLASS}`}
        />
        <span className="text-[10px] text-[var(--text-muted)]">ms</span>
        <button
          type="button"
          disabled={disabled}
          data-testid="speed-ramp-insert-freeze"
          onClick={() => actions.insertFreezeAtPlayhead(freezeHoldMs)}
          className={`ml-auto flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] px-2 text-[10px] font-medium text-[var(--tone-cyan-fg)] hover:bg-[var(--tone-cyan-bg-hover)] ${DISABLED_BTN_CLASS}`}
        >
          <Snowflake className="h-2.5 w-2.5" />
          フリーズ挿入
        </button>
      </div>

      {/* Frame Interpolation Mode Selector */}
      <div className="space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-x-1.5 gap-y-0.5 text-[10px]">
          <span className="shrink-0 whitespace-nowrap text-[var(--text-secondary)]">
            フレーム補間方式
          </span>
          <span className="truncate text-[10px] text-[var(--text-muted)]">
            {
              FRAME_INTERPOLATION_OPTIONS.find((opt) => opt.id === liveConfig.interpolation)
                ?.description
            }
          </span>
        </div>
        <fieldset
          data-testid="speed-ramp-interpolation"
          aria-label="フレーム補間方式"
          className="m-0 flex flex-wrap gap-1 border-0 p-0"
        >
          {FRAME_INTERPOLATION_OPTIONS.map((option) => {
            const active = liveConfig.interpolation === option.id;
            return (
              <button
                key={option.id}
                type="button"
                disabled={disabled}
                data-interpolation-mode={option.id}
                aria-pressed={active}
                title={option.description}
                onClick={() => actions.setInterpolation(option.id)}
                className={`flex min-h-[24px] flex-auto items-center justify-center whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium leading-tight transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  active
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                {option.label}
              </button>
            );
          })}
        </fieldset>
      </div>

      {/* Per-Point Speed / Easing Editor & List */}
      {liveConfig.points.length > 0 && (
        <div
          data-testid="speed-ramp-points-list"
          className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5"
        >
          <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)]">
            <span>速度ポイント一覧 ({liveConfig.points.length})</span>
            <span>
              倍率 {MIN_SPEED_MULTIPLIER}x〜{MAX_SPEED_MULTIPLIER}x
            </span>
          </div>
          <div className="space-y-1">
            {liveConfig.points.map((pt) => {
              const isSelected = activeSelectedPoint?.id === pt.id;
              return (
                <div
                  key={pt.id}
                  data-speed-point-row={pt.id}
                  className={`flex flex-wrap items-center gap-1 rounded-[2px] border px-1.5 py-1 text-[10px] ${
                    isSelected
                      ? "border-[var(--accent-focus)] bg-[var(--bg-surface)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
                  }`}
                >
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => {
                      setSelectedPointId(pt.id);
                      onSeekOffsetMs?.(pt.sourceTimeMs);
                    }}
                    className={`w-11 shrink-0 rounded-[2px] border border-transparent text-left font-mono text-[10px] tabular-nums text-[var(--text-secondary)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
                  >
                    {formatDurationSeconds(pt.sourceTimeMs)}
                  </button>
                  <DraftNumericInput
                    ariaLabel={`${formatDurationSeconds(pt.sourceTimeMs)} の速度倍率`}
                    resetKey={clipId}
                    min={MIN_SPEED_MULTIPLIER}
                    max={MAX_SPEED_MULTIPLIER}
                    step={0.05}
                    disabled={disabled}
                    value={pt.speed}
                    parse={(raw) => {
                      const parsed = Number.parseFloat(raw);
                      return Number.isFinite(parsed) ? clampSpeed(parsed) : null;
                    }}
                    onCommit={(speed) => actions.updatePoint(pt.id, { speed })}
                    className={`h-[20px] w-14 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 text-right font-mono text-[10px] tabular-nums text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] ${DISABLED_BTN_CLASS}`}
                  />
                  <span className="text-[10px] text-[var(--text-muted)]">x</span>
                  <div className="ml-auto flex flex-wrap items-center gap-0.5">
                    {SPEED_EASE_OPTIONS.map((easeOpt) => {
                      const active = pt.ease === easeOpt.id;
                      return (
                        <button
                          key={easeOpt.id}
                          type="button"
                          disabled={disabled}
                          aria-pressed={active}
                          onClick={() => actions.updatePoint(pt.id, { ease: easeOpt.id })}
                          className={`h-[19px] rounded-[2px] border border-transparent px-1 text-[10px] ${DISABLED_BTN_CLASS} ${
                            active
                              ? "bg-[var(--accent-tint)] font-medium text-[var(--text-primary)]"
                              : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          {easeOpt.label}
                        </button>
                      );
                    })}
                    <button
                      type="button"
                      disabled={disabled}
                      aria-label={`速度点 ${formatDurationSeconds(pt.sourceTimeMs)} を削除`}
                      onClick={() => actions.removePoint(pt.id)}
                      className={`ml-0.5 flex h-[19px] w-[19px] items-center justify-center rounded-[2px] border border-transparent text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--btn-danger-fg)] ${DISABLED_BTN_CLASS}`}
                    >
                      <Trash2 className="h-2.5 w-2.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Freeze Segments List */}
      {liveConfig.freezes.length > 0 && (
        <div
          data-testid="speed-ramp-freezes-list"
          className="space-y-1 rounded-[2px] border border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] p-1.5"
        >
          <div className="text-[10px] font-medium text-[var(--tone-cyan-fg)]">
            フリーズフレーム ({liveConfig.freezes.length})
          </div>
          {liveConfig.freezes.map((fz) => (
            <div
              key={fz.id}
              data-freeze-row={fz.id}
              className="flex flex-wrap items-center gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 py-1 text-[10px]"
            >
              <Snowflake className="h-2.5 w-2.5 shrink-0 text-[var(--tone-cyan-fg)]" />
              <span className="font-mono tabular-nums text-[var(--text-secondary)]">
                @{formatDurationSeconds(fz.sourceTimeMs)}
              </span>
              <DraftNumericInput
                ariaLabel={`${formatDurationSeconds(fz.sourceTimeMs)} のフリーズ静止時間`}
                resetKey={clipId}
                min={MIN_FREEZE_HOLD_MS}
                max={MAX_FREEZE_HOLD_MS}
                step={50}
                disabled={disabled}
                value={fz.holdDurationMs}
                parse={(raw) => {
                  const parsed = Number.parseInt(raw, 10);
                  return Number.isFinite(parsed) ? clampFreezeHoldMs(parsed) : null;
                }}
                onCommit={(holdDurationMs) => actions.updateFreeze(fz.id, { holdDurationMs })}
                className={`ml-auto h-[20px] w-20 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-right font-mono text-[10px] tabular-nums text-[var(--text-primary)] outline-none focus:border-[var(--tone-cyan-border)] ${DISABLED_BTN_CLASS}`}
              />
              <span className="text-[10px] text-[var(--text-muted)]">ms</span>
              <button
                type="button"
                disabled={disabled}
                aria-label={`フリーズ ${formatDurationSeconds(fz.sourceTimeMs)} を削除`}
                onClick={() => actions.removeFreeze(fz.id)}
                className={`flex h-[19px] w-[19px] items-center justify-center rounded-[2px] border border-transparent text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--btn-danger-fg)] ${DISABLED_BTN_CLASS}`}
              >
                <Trash2 className="h-2.5 w-2.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Apply Footer */}
      {onApply && (
        <button
          type="button"
          disabled={disabled}
          data-testid="speed-ramp-apply"
          onClick={() => actions.apply()}
          className="flex h-[26px] w-full items-center justify-center gap-1.5 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[10px] font-semibold text-[var(--text-primary)] transition-colors hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
        >
          <Check className="h-3 w-3" />
          リタイムを適用 ({formatDurationSeconds(retimedDurationMs)})
        </button>
      )}
    </section>
  );
}
