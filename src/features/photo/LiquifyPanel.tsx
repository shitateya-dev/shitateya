import { Eye, EyeOff, Grid, RotateCcw, Sparkles, Undo2, Waves } from "lucide-react";
import { type PointerEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  createStudioDragSessionController,
  isPrimaryPointerEvent,
  type StudioDragSessionController,
  useStudioRangeSliderDrafts,
} from "../../app/studioCanvasPointerGuards";
import {
  appendLiquifyStroke,
  applyLiquifyPreset,
  applyLiquifyWarpToRgba,
  clampLiquifyIntensity,
  clampLiquifyRadius,
  clampLiquifyStrength,
  compileLiquifyDisplacementField,
  detectActiveLiquifyPreset,
  hasActiveLiquify,
  isIdentityLiquifyConfig,
  LIQUIFY_BRUSH_MODES,
  LIQUIFY_DEFAULT_RADIUS,
  LIQUIFY_DEFAULT_STRENGTH,
  LIQUIFY_INTENSITY_MAX,
  LIQUIFY_INTENSITY_MIN,
  LIQUIFY_PRESETS,
  LIQUIFY_RADIUS_MAX,
  LIQUIFY_RADIUS_MIN,
  LIQUIFY_STRENGTH_MAX,
  LIQUIFY_STRENGTH_MIN,
  type LiquifyBrushMode,
  type LiquifyConfig,
  type LiquifyPresetId,
  normalizeLiquifyConfig,
  resetLiquifyConfig,
  sampleDisplacementAtNormalized,
  toggleLiquifyEnabled,
  undoLastLiquifyStroke,
} from "./liquifyWarpEngine";

export interface LiquifyPanelProps {
  config: LiquifyConfig;
  layerName?: string;
  sampleRgba?: Uint8ClampedArray;
  sampleWidth?: number;
  sampleHeight?: number;
  disabled?: boolean;
  onChange: (next: LiquifyConfig) => void;
  onReset?: () => void;
}

const FALLBACK_PAD_W = 120;
const FALLBACK_PAD_H = 72;

/**
 * Deterministic studio preview sample (portrait silhouette + subtle grid)
 * used when no live photo sample buffer is attached yet.
 */
function createFallbackLiquifySample(
  width: number,
  height: number,
): { rgba: Uint8ClampedArray; width: number; height: number } {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const cx = width * 0.5;
  const headY = height * 0.42;
  const headRx = width * 0.16;
  const headRy = height * 0.28;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      const isGridLine = x % 12 === 0 || y % 12 === 0;
      const nx = (x - cx) / Math.max(1, headRx);
      const ny = (y - headY) / Math.max(1, headRy);
      const inHead = nx * nx + ny * ny <= 1;
      const inShoulders = y >= height * 0.68 && Math.abs(x - cx) <= width * 0.3;

      if (inHead) {
        rgba[idx] = isGridLine ? 228 : 210;
        rgba[idx + 1] = isGridLine ? 186 : 166;
        rgba[idx + 2] = isGridLine ? 156 : 138;
        rgba[idx + 3] = 255;
      } else if (inShoulders) {
        rgba[idx] = isGridLine ? 98 : 74;
        rgba[idx + 1] = isGridLine ? 132 : 108;
        rgba[idx + 2] = isGridLine ? 176 : 154;
        rgba[idx + 3] = 255;
      } else {
        rgba[idx] = isGridLine ? 52 : 34;
        rgba[idx + 1] = isGridLine ? 58 : 38;
        rgba[idx + 2] = isGridLine ? 68 : 46;
        rgba[idx + 3] = 255;
      }
    }
  }

  return { rgba, width, height };
}

const FALLBACK_LIQUIFY_SAMPLE = createFallbackLiquifySample(FALLBACK_PAD_W, FALLBACK_PAD_H);

interface CompactLiquifySliderProps {
  testId: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  suffix?: string;
  disabled: boolean;
  onChange: (value: number) => void;
  rangeBindings?: Partial<{
    onPointerDown: (e: PointerEvent<HTMLInputElement>) => void;
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
    onPointerUp: (e: PointerEvent<HTMLInputElement>) => void;
    onPointerCancel: (e: PointerEvent<HTMLInputElement>) => void;
    onLostPointerCapture: (e: PointerEvent<HTMLInputElement>) => void;
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  }>;
}

function CompactLiquifySlider({
  testId,
  label,
  value,
  min,
  max,
  step = 1,
  suffix = "%",
  disabled,
  onChange,
  rangeBindings,
}: CompactLiquifySliderProps) {
  const ratio = Math.max(0, Math.min(1, (value - min) / Math.max(1e-6, max - min)));
  return (
    <div className="space-y-0.5">
      <div className="flex items-center justify-between gap-2 text-[10px]">
        <span className="truncate text-[var(--text-secondary)]">{label}</span>
        <span
          data-testid={`${testId}-value`}
          className={`min-w-[38px] shrink-0 rounded-[2px] px-1 py-0 text-right font-mono text-[10px] tabular-nums ${
            disabled
              ? "bg-[var(--select-bg-disabled)] text-[var(--select-fg-disabled)]"
              : "bg-[var(--bg-panel)] text-[var(--text-primary)]"
          }`}
        >
          {Math.round(value)}
          {suffix}
        </span>
      </div>
      <div className="relative flex h-4 items-center">
        <div className="pointer-events-none relative h-[2px] w-full bg-[var(--border-default)]">
          <span
            className={`absolute top-0 left-0 h-[2px] ${
              disabled ? "bg-[var(--select-fg-disabled)]" : "bg-[var(--accent-focus)]"
            }`}
            style={{ width: `${ratio * 100}%` }}
          />
        </div>
        <input
          type="range"
          data-testid={testId}
          aria-label={label}
          min={min}
          max={max}
          step={step}
          value={value}
          disabled={disabled}
          onChange={rangeBindings?.onChange ?? ((e) => onChange(Number.parseFloat(e.target.value)))}
          onPointerDown={rangeBindings?.onPointerDown}
          onPointerUp={rangeBindings?.onPointerUp}
          onPointerCancel={rangeBindings?.onPointerCancel}
          onLostPointerCapture={rangeBindings?.onLostPointerCapture}
          onKeyDown={rangeBindings?.onKeyDown}
          className="st-range absolute inset-0 h-full w-full disabled:cursor-not-allowed disabled:opacity-100"
        />
      </div>
    </div>
  );
}

/**
 * Compact Japanese Non-Destructive Liquify / Mesh Warp Studio panel.
 */
export function LiquifyPanel({
  config,
  layerName,
  sampleRgba,
  sampleWidth,
  sampleHeight,
  disabled = false,
  onChange,
  onReset,
}: LiquifyPanelProps) {
  const safeConfig = useMemo(() => normalizeLiquifyConfig(config), [config]);
  const [activeMode, setActiveMode] = useState<LiquifyBrushMode>("push");
  const [brushRadius, setBrushRadius] = useState<number>(LIQUIFY_DEFAULT_RADIUS);
  const [brushStrength, setBrushStrength] = useState<number>(LIQUIFY_DEFAULT_STRENGTH);
  const [showMeshGrid, setShowMeshGrid] = useState<boolean>(true);
  const [cursorNorm, setCursorNorm] = useState<{ x: number; y: number } | null>(null);
  const [draftConfig, setDraftConfig] = useState<LiquifyConfig | null>(null);
  const intensityDrafts = useStudioRangeSliderDrafts();
  const { cancelActive: cancelIntensityDrag } = intensityDrafts;

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const padRef = useRef<HTMLDivElement | null>(null);
  const activeModeRef = useRef(activeMode);
  const brushRadiusRef = useRef(brushRadius);
  const brushStrengthRef = useRef(brushStrength);
  const safeConfigRef = useRef(safeConfig);
  const onChangeRef = useRef(onChange);
  const lastMoveEventRef = useRef<Event | null>(null);
  activeModeRef.current = activeMode;
  brushRadiusRef.current = brushRadius;
  brushStrengthRef.current = brushStrength;
  safeConfigRef.current = safeConfig;
  onChangeRef.current = onChange;

  const dragControllerRef = useRef<StudioDragSessionController<
    LiquifyConfig,
    { config: LiquifyConfig; anchor: { x: number; y: number } }
  > | null>(null);

  const displayIntensity = intensityDrafts.getValue("liquify.intensity", safeConfig.intensity);
  const displayConfig = useMemo<LiquifyConfig>(() => {
    const base = draftConfig ?? safeConfig;
    if (base.intensity === displayIntensity) return base;
    return { ...base, intensity: displayIntensity };
  }, [displayIntensity, draftConfig, safeConfig]);

  const hasCustomSample = Boolean(
    sampleRgba &&
      sampleWidth &&
      sampleHeight &&
      sampleWidth > 0 &&
      sampleHeight > 0 &&
      sampleRgba.length >= sampleWidth * sampleHeight * 4,
  );

  const previewSource = useMemo(() => {
    if (hasCustomSample && sampleRgba && sampleWidth && sampleHeight) {
      return { rgba: sampleRgba, width: sampleWidth, height: sampleHeight };
    }
    return FALLBACK_LIQUIFY_SAMPLE;
  }, [hasCustomSample, sampleRgba, sampleWidth, sampleHeight]);

  const warpedPreviewRgba = useMemo(
    () =>
      applyLiquifyWarpToRgba(
        previewSource.rgba,
        previewSource.width,
        previewSource.height,
        displayConfig,
      ),
    [previewSource, displayConfig],
  );

  const compiledField = useMemo(
    () => compileLiquifyDisplacementField(displayConfig, 17, 17),
    [displayConfig],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    canvas.width = previewSource.width;
    canvas.height = previewSource.height;
    const imageData = ctx.createImageData(previewSource.width, previewSource.height);
    imageData.data.set(warpedPreviewRgba);
    ctx.putImageData(imageData, 0, 0);
  }, [previewSource.width, previewSource.height, warpedPreviewRgba]);

  const isActive = hasActiveLiquify(displayConfig);
  const isIdentity = isIdentityLiquifyConfig(displayConfig);
  const activePresetId = detectActiveLiquifyPreset(displayConfig);
  const controlsDisabled = disabled || !safeConfig.enabled;
  const strokeCount = displayConfig.strokes.length;

  // Build compact warped SVG mesh lines to visualize live deformation on the drag pad
  const meshPaths = useMemo(() => {
    if (!showMeshGrid) return [];
    const lines: string[] = [];
    const steps = 6;
    const samples = 12;
    for (let i = 1; i < steps; i += 1) {
      const fixed = i / steps;
      const hPts: string[] = [];
      const vPts: string[] = [];
      for (let s = 0; s <= samples; s += 1) {
        const t = s / samples;
        // Forward approximation: destination moves opposite backward offset
        const [hDx, hDy] = sampleDisplacementAtNormalized(compiledField, t, fixed);
        hPts.push(`${((t - hDx) * 100).toFixed(1)},${((fixed - hDy) * 100).toFixed(1)}`);
        const [vDx, vDy] = sampleDisplacementAtNormalized(compiledField, fixed, t);
        vPts.push(`${((fixed - vDx) * 100).toFixed(1)},${((t - vDy) * 100).toFixed(1)}`);
      }
      lines.push(`M ${hPts.join(" L ")}`);
      lines.push(`M ${vPts.join(" L ")}`);
    }
    return lines;
  }, [compiledField, showMeshGrid]);

  const toNormalizedPadCoords = (
    clientX: number,
    clientY: number,
  ): { x: number; y: number } | null => {
    const el = padRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)),
    };
  };

  const stepDraftStroke = (
    pointerId: number,
    clientX: number,
    clientY: number,
    origin: LiquifyConfig,
    prevDraft: { config: LiquifyConfig; anchor: { x: number; y: number } },
  ) => {
    const pt = toNormalizedPadCoords(clientX, clientY);
    if (!pt) return;
    setCursorNorm(pt);
    const prev = prevDraft.anchor;
    const dx = pt.x - prev.x;
    const dy = pt.y - prev.y;
    const dist = Math.hypot(dx, dy);
    const mode = activeModeRef.current;
    const minStep = mode === "push" ? 0.015 : 0.035;
    if (dist < minStep) return;

    const nextConfig = appendLiquifyStroke(prevDraft.config, {
      mode,
      x: prev.x,
      y: prev.y,
      dx: mode === "push" ? dx : 0,
      dy: mode === "push" ? dy : 0,
      radius: brushRadiusRef.current,
      strength: brushStrengthRef.current,
      pinEdges: origin.pinEdges,
    });
    dragControllerRef.current?.update(pointerId, { config: nextConfig, anchor: pt });
    setDraftConfig(nextConfig);
  };

  if (!dragControllerRef.current) {
    dragControllerRef.current = createStudioDragSessionController({
      hasChanged: (origin, draft) =>
        draft.config.strokes.length !== origin.strokes.length ||
        draft.config.strokes.some((stroke, idx) => stroke.id !== origin.strokes[idx]?.id),
      onWindowPointerMove: (event, session) => {
        if (event === lastMoveEventRef.current) return;
        stepDraftStroke(
          event.pointerId,
          event.clientX,
          event.clientY,
          session.origin,
          session.draft,
        );
      },
      onCommit: (draft) => {
        setDraftConfig(null);
        onChangeRef.current(draft.config);
      },
      onCancel: () => {
        setDraftConfig(null);
        setCursorNorm(null);
      },
      onRestore: () => {
        setDraftConfig(null);
      },
    });
  }

  useEffect(() => {
    return () => {
      dragControllerRef.current?.dispose();
    };
  }, []);

  useEffect(() => {
    if (controlsDisabled) {
      dragControllerRef.current?.cancel();
      cancelIntensityDrag();
    }
  }, [cancelIntensityDrag, controlsDisabled]);

  const handlePadPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    const controller = dragControllerRef.current;
    if (controlsDisabled || !isPrimaryPointerEvent(e) || !controller || controller.isActive()) {
      return;
    }
    const pt = toNormalizedPadCoords(e.clientX, e.clientY);
    if (!pt) return;

    const mode = activeModeRef.current;
    const initialConfig =
      mode === "push"
        ? safeConfig
        : appendLiquifyStroke(safeConfig, {
            mode,
            x: pt.x,
            y: pt.y,
            dx: 0,
            dy: 0,
            radius: brushRadiusRef.current,
            strength: brushStrengthRef.current,
            pinEdges: safeConfig.pinEdges,
          });

    const started = controller.begin({
      pointerId: e.pointerId,
      button: e.button,
      origin: safeConfig,
      initialDraft: { config: initialConfig, anchor: pt },
      target: e.currentTarget,
    });
    if (!started) return;
    setCursorNorm(pt);
    setDraftConfig(initialConfig);
  };

  const handlePadPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const controller = dragControllerRef.current;
    const active = controller?.getActive();
    if (!active) {
      const pt = toNormalizedPadCoords(e.clientX, e.clientY);
      if (pt) setCursorNorm(pt);
      return;
    }
    if (controlsDisabled || active.pointerId !== e.pointerId) return;
    lastMoveEventRef.current = e.nativeEvent;
    stepDraftStroke(e.pointerId, e.clientX, e.clientY, active.origin, active.draft);
  };

  const handlePadPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    dragControllerRef.current?.commit(e.pointerId);
  };

  const handlePadPointerCancel = (e: PointerEvent<HTMLDivElement>) => {
    dragControllerRef.current?.cancel(e.pointerId);
  };

  const handleToggleMaster = () => {
    if (disabled) return;
    onChange(toggleLiquifyEnabled(safeConfig));
  };

  const handleUndoStroke = () => {
    if (disabled || strokeCount === 0) return;
    onChange(undoLastLiquifyStroke(safeConfig));
  };

  const handleReset = () => {
    if (disabled) return;
    if (onReset) {
      onReset();
      return;
    }
    onChange(resetLiquifyConfig());
  };

  const handleApplyPreset = (presetId: LiquifyPresetId) => {
    if (disabled) return;
    onChange(applyLiquifyPreset(presetId, safeConfig));
  };

  const handleTogglePinEdges = (checked: boolean) => {
    if (controlsDisabled) return;
    onChange({
      ...safeConfig,
      pinEdges: checked,
      strokes: safeConfig.strokes.map((stroke) => ({ ...stroke, pinEdges: checked })),
    });
  };

  const activeModeMeta =
    LIQUIFY_BRUSH_MODES.find((item) => item.id === activeMode) ?? LIQUIFY_BRUSH_MODES[0];

  return (
    <section
      data-testid="liquify-panel"
      aria-label="ゆがみ補正"
      className="space-y-1.5 px-2 py-1.5 text-[var(--text-primary)]"
    >
      {/* Compact Top Action Bar: Status + Enable/Disable + Single Clear Reset */}
      <div className="flex items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            aria-hidden="true"
            className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] border ${
              isActive
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
            }`}
          >
            <Waves className="h-2.5 w-2.5" strokeWidth={1.85} />
          </span>
          <span className="truncate text-[10px] font-medium text-[var(--text-secondary)]">
            {layerName ? `対象: ${layerName}` : "対象レイヤー"}
          </span>
          <span
            data-testid="liquify-status-badge"
            className={`shrink-0 rounded-[2px] px-1 py-0 text-[10px] font-medium ${
              !safeConfig.enabled
                ? "bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : isActive
                  ? "bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                  : "bg-[var(--bg-panel)] text-[var(--text-muted)]"
            }`}
          >
            {!safeConfig.enabled ? "一時無効" : isActive ? "適用中" : "元のまま"}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="liquify-master-toggle"
            aria-pressed={safeConfig.enabled}
            aria-label="ゆがみ補正の有効切替"
            title={
              safeConfig.enabled ? "ゆがみ補正を一時無効にして元画像を確認" : "ゆがみ補正を有効化"
            }
            onClick={handleToggleMaster}
            className={`flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              safeConfig.enabled
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
            }`}
          >
            {safeConfig.enabled ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
            <span>{safeConfig.enabled ? "有効" : "無効"}</span>
          </button>

          <button
            type="button"
            disabled={disabled || (isIdentity && safeConfig.enabled)}
            data-testid="liquify-reset-button"
            onClick={handleReset}
            title="ゆがみ補正のストロークと強度をすべて初期状態へ戻す"
            aria-label="ゆがみ補正をリセット"
            className="flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--btn-danger-border)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <RotateCcw className="h-2.5 w-2.5 shrink-0" />
            <span>リセット</span>
          </button>
        </div>
      </div>

      {!safeConfig.enabled && (
        <div
          data-testid="liquify-disabled-banner"
          className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1 text-[10px] text-[var(--tone-amber-fg)]"
        >
          一時無効中 — 元画像の形のまま表示しています
        </div>
      )}

      {/* 6 Brush Mode Pills */}
      <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
        <div className="flex items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
          <span className="font-medium">ブラシ種別</span>
          <span className="truncate text-[10px] text-[var(--text-muted)]">
            {activeModeMeta.label}
          </span>
        </div>
        <fieldset aria-label="ゆがみブラシ種別" className="m-0 grid grid-cols-3 gap-1 border-0 p-0">
          {LIQUIFY_BRUSH_MODES.map((item) => {
            const selected = activeMode === item.id;
            return (
              <button
                key={item.id}
                type="button"
                disabled={controlsDisabled}
                data-testid={`liquify-mode-${item.id}`}
                data-liquify-mode={item.id}
                aria-pressed={selected}
                title={item.description}
                onClick={() => setActiveMode(item.id)}
                className={`h-[22px] shrink-0 rounded-[2px] border px-1.5 text-[10px] font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  selected
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </fieldset>
      </div>

      {/* Interactive Live Warp Mini-Canvas Pad */}
      <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
        <div className="flex items-center justify-between gap-1 text-[10px]">
          <span className="truncate font-medium text-[var(--text-secondary)]">
            直接ドラッグ変形パッド
          </span>
          <div className="flex shrink-0 items-center gap-1">
            <span
              data-testid="liquify-stroke-count"
              className="rounded-[2px] bg-[var(--bg-panel)] px-1 py-0 font-mono text-[10px] text-[var(--text-secondary)] tabular-nums"
            >
              {strokeCount}回
            </span>
            <button
              type="button"
              disabled={controlsDisabled}
              data-testid="liquify-mesh-toggle"
              aria-pressed={showMeshGrid}
              title="変形格子の表示を切り替え"
              onClick={() => setShowMeshGrid((prev) => !prev)}
              className={`flex h-[18px] shrink-0 items-center gap-0.5 rounded-[2px] border px-1 text-[10px] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                showMeshGrid
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)]"
              }`}
            >
              <Grid className="h-2.5 w-2.5 shrink-0" />
              <span>格子</span>
            </button>
            <button
              type="button"
              disabled={disabled || strokeCount === 0}
              data-testid="liquify-undo-stroke-button"
              onClick={handleUndoStroke}
              title="直前の変形を1回戻す"
              aria-label="1手戻す"
              className="flex h-[18px] shrink-0 items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Undo2 className="h-2.5 w-2.5 shrink-0" />
              <span>1手戻す</span>
            </button>
          </div>
        </div>

        <div
          ref={padRef}
          role="application"
          aria-label="ゆがみ補正ドラッグ領域"
          data-testid="liquify-warp-pad"
          data-preview-source={hasCustomSample ? "live-photo" : "placeholder"}
          onPointerDown={handlePadPointerDown}
          onPointerMove={handlePadPointerMove}
          onPointerUp={handlePadPointerUp}
          onPointerCancel={handlePadPointerCancel}
          onLostPointerCapture={handlePadPointerCancel}
          onPointerLeave={() => {
            if (!dragControllerRef.current?.isActive()) {
              setCursorNorm(null);
            }
          }}
          className={`relative h-[96px] w-full select-none overflow-hidden rounded-[2px] border bg-[var(--meter-well-bg)] touch-none ${
            controlsDisabled
              ? "cursor-not-allowed border-[var(--select-border-disabled)] opacity-100"
              : "cursor-crosshair border-[var(--border-default)]"
          }`}
        >
          <canvas
            ref={canvasRef}
            width={previewSource.width}
            height={previewSource.height}
            data-testid="liquify-preview-canvas"
            className="h-full w-full object-fill"
          />

          {showMeshGrid && (
            <svg
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              aria-hidden="true"
              data-testid="liquify-mesh-overlay"
              className="pointer-events-none absolute inset-0 h-full w-full"
            >
              {meshPaths.map((d) => (
                <path
                  key={d}
                  d={d}
                  fill="none"
                  stroke="rgba(255, 255, 255, 0.24)"
                  strokeWidth="0.6"
                />
              ))}
            </svg>
          )}

          {cursorNorm && !controlsDisabled && (
            <span
              aria-hidden="true"
              style={{
                left: `${cursorNorm.x * 100}%`,
                top: `${cursorNorm.y * 100}%`,
                width: `${brushRadius * 200}%`,
                height: `${brushRadius * 200}%`,
              }}
              className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/80 shadow-[0_0_0_1px_rgba(0,0,0,0.65)]"
            />
          )}
        </div>

        <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)]">
          <span data-testid="liquify-preview-source-label">
            {hasCustomSample ? "実画像連動" : "画像未読込（見本）"} ({previewSource.width}×
            {previewSource.height})
          </span>
          <span>ドラッグまたはクリックで変形</span>
        </div>
      </div>

      {/* Brush Size / Strength / Overall Intensity / Pin Edges */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
        <CompactLiquifySlider
          testId="liquify-radius-slider"
          label="ブラシサイズ"
          value={Math.round(brushRadius * 100)}
          min={Math.round(LIQUIFY_RADIUS_MIN * 100)}
          max={Math.round(LIQUIFY_RADIUS_MAX * 100)}
          step={1}
          disabled={controlsDisabled}
          onChange={(pct) => setBrushRadius(clampLiquifyRadius(pct / 100))}
        />

        <CompactLiquifySlider
          testId="liquify-strength-slider"
          label="強さ"
          value={brushStrength}
          min={LIQUIFY_STRENGTH_MIN}
          max={LIQUIFY_STRENGTH_MAX}
          step={1}
          disabled={controlsDisabled}
          onChange={(v) => setBrushStrength(clampLiquifyStrength(v))}
        />

        <CompactLiquifySlider
          testId="liquify-intensity-slider"
          label="全体強度"
          value={displayIntensity}
          min={LIQUIFY_INTENSITY_MIN}
          max={LIQUIFY_INTENSITY_MAX}
          step={1}
          disabled={controlsDisabled}
          onChange={(v) =>
            onChange({
              ...safeConfig,
              intensity: clampLiquifyIntensity(v),
            })
          }
          rangeBindings={intensityDrafts.bindRange(
            "liquify.intensity",
            safeConfig.intensity,
            undefined,
            (val) =>
              onChangeRef.current({
                ...safeConfigRef.current,
                intensity: clampLiquifyIntensity(val),
              }),
          )}
        />

        <label className="flex cursor-pointer items-center justify-between gap-2 pt-0.5 text-[10px] text-[var(--text-secondary)]">
          <span className="truncate">端を固定（四辺のはがれを防止）</span>
          <input
            type="checkbox"
            data-testid="liquify-pin-edges-checkbox"
            aria-label="端を固定"
            disabled={controlsDisabled}
            checked={safeConfig.pinEdges}
            onChange={(e) => handleTogglePinEdges(e.target.checked)}
            className="h-3.5 w-3.5 shrink-0 accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
          />
        </label>
      </div>

      {/* Collapsible 4 Studio Quick Presets */}
      <details
        data-testid="liquify-presets-details"
        className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
      >
        <summary className="flex cursor-pointer list-none items-center justify-between px-2 py-1 text-[10px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
          <span className="flex items-center gap-1">
            <Sparkles className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
            <span>クイックプリセット</span>
          </span>
          <span className="text-[10px] text-[var(--text-muted)]">
            {activePresetId ? "適用中" : "開閉"}
          </span>
        </summary>
        <div className="grid grid-cols-2 gap-1 border-t border-[var(--border-subtle)] p-1.5">
          {LIQUIFY_PRESETS.map((preset) => {
            const selected = activePresetId === preset.id && safeConfig.enabled;
            return (
              <button
                key={preset.id}
                type="button"
                disabled={disabled}
                data-testid={`liquify-preset-${preset.id}`}
                data-liquify-preset={preset.id}
                aria-pressed={selected}
                title={preset.description}
                onClick={() => handleApplyPreset(preset.id)}
                className={`h-[24px] shrink-0 rounded-[2px] border px-1.5 text-left text-[10px] font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  selected
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      </details>
    </section>
  );
}
