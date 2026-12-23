import {
  BookmarkPlus,
  ClipboardCopy,
  ClipboardPaste,
  Download,
  Eye,
  EyeOff,
  Grid,
  Redo2,
  RotateCcw,
  Search,
  Share2,
  Sparkles,
  Star,
  Trash2,
  Undo2,
  Upload,
  Waves,
  X,
} from "lucide-react";
import { type PointerEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createStudioDragSessionController,
  isImeComposingStudioKey,
  isPrimaryPointerEvent,
  type StudioDragSessionController,
  useStudioRangeSliderDrafts,
} from "../../app/studioCanvasPointerGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  applySettingsPreservingEnabled,
  cloneLiquifySettings,
  countLiquifySettingsDiff,
  createLiquifyHistory,
  deleteLiquifyPreset,
  exportLiquifyPresetsJson,
  filterAndSortLiquifyPresets,
  importLiquifyPresetsJson,
  LIQUIFY_HISTORY_LIMIT,
  type LiquifyAbSlot,
  type LiquifyCustomPreset,
  type LiquifyDuplicatePolicy,
  type LiquifyHistoryState,
  type LiquifyRecipeSettings,
  loadLiquifyPresetsFromStorage,
  pushLiquifyHistory,
  redoLiquifyHistory,
  saveCustomLiquifyPreset,
  saveLiquifyPresetsToStorage,
  toggleLiquifyPresetFavorite,
  undoLiquifyHistory,
} from "./liquifyPresetStore";
import {
  appendLiquifyStroke,
  applyLiquifyPreset,
  applyLiquifyWarpToRgba,
  clampLiquifyIntensity,
  clampLiquifyRadius,
  clampLiquifyStrength,
  cloneLiquifyConfig,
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

let sharedLiquifyClipboard: LiquifyRecipeSettings | null = null;

function formatBrushLabel(mode: LiquifyBrushMode): string {
  return LIQUIFY_BRUSH_MODES.find((item) => item.id === mode)?.label ?? "押し出し";
}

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

  const initialSettings: LiquifyRecipeSettings = {
    mode: "push",
    radius: LIQUIFY_DEFAULT_RADIUS,
    strength: LIQUIFY_DEFAULT_STRENGTH,
    config: safeConfig,
  };
  const [historyState, setHistoryState] = useState<LiquifyHistoryState>(() =>
    createLiquifyHistory(initialSettings),
  );
  const [abSlot, setAbSlot] = useState<LiquifyAbSlot>("a");
  const [slotA, setSlotA] = useState<LiquifyRecipeSettings>(() =>
    cloneLiquifySettings(initialSettings),
  );
  const [slotB, setSlotB] = useState<LiquifyRecipeSettings | null>(null);
  const [hasClipboard, setHasClipboard] = useState<boolean>(() => sharedLiquifyClipboard !== null);

  const initialLoadedPresetsRef = useRef<ReturnType<typeof loadLiquifyPresetsFromStorage> | null>(
    null,
  );
  if (!initialLoadedPresetsRef.current) {
    initialLoadedPresetsRef.current = loadLiquifyPresetsFromStorage();
  }
  const [customPresets, setCustomPresets] = useState<readonly LiquifyCustomPreset[]>(
    () => initialLoadedPresetsRef.current?.presets ?? [],
  );
  const [recipeName, setRecipeName] = useState<string>("");
  const [recipeMemo, setRecipeMemo] = useState<string>("");
  const [recipeSearch, setRecipeSearch] = useState<string>("");
  const [favoriteOnly, setFavoriteOnly] = useState<boolean>(false);
  const [shareOpen, setShareOpen] = useState<boolean>(false);
  const [shareJson, setShareJson] = useState<string>("");
  const [duplicatePolicy, setDuplicatePolicy] = useState<LiquifyDuplicatePolicy>("skip");
  const [feedback, setFeedback] = useState<{ tone: "ok" | "warn"; text: string } | null>(() =>
    initialLoadedPresetsRef.current?.recovered
      ? {
          tone: "warn",
          text: "保存データが壊れていたため、自作レシピ一覧を初期状態へ復旧しました。",
        }
      : null,
  );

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
  const prevLayerNameRef = useRef<string | undefined>(layerName);
  const layerNameRef = useRef<string | undefined>(layerName);
  const controlsDisabledRef = useRef<boolean>(disabled || !safeConfig.enabled);
  const intensityDragOriginLayerRef = useRef<string | undefined>(layerName);
  const focusedEscapeCleanupRef = useRef<(() => void) | null>(null);
  const selfMutationPendingRef = useRef<boolean>(false);
  const prevConfigRef = useRef<LiquifyConfig>(safeConfig);
  activeModeRef.current = activeMode;
  brushRadiusRef.current = brushRadius;
  brushStrengthRef.current = brushStrength;
  safeConfigRef.current = safeConfig;
  onChangeRef.current = onChange;
  layerNameRef.current = layerName;
  controlsDisabledRef.current = disabled || !safeConfig.enabled;

  const releaseFocusedEscape = useCallback(() => {
    const cleanup = focusedEscapeCleanupRef.current;
    focusedEscapeCleanupRef.current = null;
    cleanup?.();
  }, []);

  const bindScopedInputEscape = useCallback(
    (event: React.FocusEvent<HTMLInputElement>) => {
      releaseFocusedEscape();
      const inputEl = event.currentTarget;
      let active = true;
      const unregister = registerModalEscapeHandler(() => {
        if (!active) return;
        active = false;
        focusedEscapeCleanupRef.current = null;
        unregister();
        inputEl?.blur?.();
      });
      focusedEscapeCleanupRef.current = () => {
        if (!active) return;
        active = false;
        unregister();
      };
    },
    [releaseFocusedEscape],
  );

  const buildSettingsSnapshot = (
    overrideConfig: LiquifyConfig = safeConfigRef.current,
    overrideBrush?: Partial<{ mode: LiquifyBrushMode; radius: number; strength: number }>,
  ): LiquifyRecipeSettings => ({
    mode: overrideBrush?.mode ?? activeModeRef.current,
    radius: overrideBrush?.radius ?? brushRadiusRef.current,
    strength: overrideBrush?.strength ?? brushStrengthRef.current,
    config: cloneLiquifyConfig(overrideConfig),
  });

  const emitConfigWithHistory = (
    nextConfig: LiquifyConfig,
    overrideBrush?: Partial<{ mode: LiquifyBrushMode; radius: number; strength: number }>,
  ) => {
    const nextSnap = buildSettingsSnapshot(nextConfig, overrideBrush);
    selfMutationPendingRef.current = true;
    prevConfigRef.current = nextConfig;
    setHistoryState((prev) => pushLiquifyHistory(prev, nextSnap, LIQUIFY_HISTORY_LIMIT));
    onChangeRef.current(nextConfig);
  };

  const dragControllerRef = useRef<StudioDragSessionController<
    { readonly config: LiquifyConfig; readonly layerName: string | undefined },
    { config: LiquifyConfig; anchor: { x: number; y: number } }
  > | null>(null);

  useEffect(() => {
    const layerChanged = prevLayerNameRef.current !== layerName;
    if (layerChanged) {
      prevLayerNameRef.current = layerName;
      releaseFocusedEscape();
      dragControllerRef.current?.cancel();
      cancelIntensityDrag(undefined, true);
      setDraftConfig(null);
      setCursorNorm(null);
      setFeedback(null);
      selfMutationPendingRef.current = false;
      prevConfigRef.current = safeConfig;
      const resetSnap: LiquifyRecipeSettings = {
        mode: activeModeRef.current,
        radius: brushRadiusRef.current,
        strength: brushStrengthRef.current,
        config: safeConfig,
      };
      setHistoryState(createLiquifyHistory(resetSnap));
      setAbSlot("a");
      setSlotA(cloneLiquifySettings(resetSnap));
      setSlotB(null);
      setHasClipboard(sharedLiquifyClipboard !== null);
      return;
    }
    if (selfMutationPendingRef.current) {
      selfMutationPendingRef.current = false;
      prevConfigRef.current = safeConfig;
      return;
    }
    if (prevConfigRef.current !== safeConfig) {
      prevConfigRef.current = safeConfig;
      const externalSnap: LiquifyRecipeSettings = {
        mode: activeModeRef.current,
        radius: brushRadiusRef.current,
        strength: brushStrengthRef.current,
        config: safeConfig,
      };
      setHistoryState(createLiquifyHistory(externalSnap));
    }
  }, [cancelIntensityDrag, layerName, releaseFocusedEscape, safeConfig]);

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
        draft.config.strokes.length !== origin.config.strokes.length ||
        draft.config.strokes.some((stroke, idx) => stroke.id !== origin.config.strokes[idx]?.id),
      onWindowPointerMove: (event, session) => {
        if (event === lastMoveEventRef.current) return;
        if (controlsDisabledRef.current || layerNameRef.current !== session.origin.layerName) {
          return;
        }
        stepDraftStroke(
          event.pointerId,
          event.clientX,
          event.clientY,
          session.origin.config,
          session.draft,
        );
      },
      onCommit: (draft, origin) => {
        setDraftConfig(null);
        if (controlsDisabledRef.current || layerNameRef.current !== origin.layerName) {
          return;
        }
        emitConfigWithHistory(draft.config);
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
      releaseFocusedEscape();
      dragControllerRef.current?.dispose();
    };
  }, [releaseFocusedEscape]);

  useEffect(() => {
    if (controlsDisabled) {
      releaseFocusedEscape();
      dragControllerRef.current?.cancel();
      cancelIntensityDrag(undefined, true);
    }
  }, [cancelIntensityDrag, controlsDisabled, releaseFocusedEscape]);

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
      origin: { config: safeConfig, layerName },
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
    if (layerNameRef.current !== active.origin.layerName) return;
    lastMoveEventRef.current = e.nativeEvent;
    stepDraftStroke(e.pointerId, e.clientX, e.clientY, active.origin.config, active.draft);
  };

  const handlePadPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    dragControllerRef.current?.commit(e.pointerId);
  };

  const handlePadPointerCancel = (e: PointerEvent<HTMLDivElement>) => {
    dragControllerRef.current?.cancel(e.pointerId);
  };

  const handleToggleMaster = () => {
    if (disabled) return;
    selfMutationPendingRef.current = true;
    const next = toggleLiquifyEnabled(safeConfig);
    prevConfigRef.current = next;
    onChange(next);
  };

  const handleUndoStroke = () => {
    if (disabled || strokeCount === 0) return;
    emitConfigWithHistory(undoLastLiquifyStroke(safeConfig));
  };

  const handleReset = () => {
    if (disabled) return;
    if (onReset) {
      if (!isIdentityLiquifyConfig(safeConfig) || !safeConfig.enabled) {
        selfMutationPendingRef.current = true;
      }
      onReset();
      return;
    }
    emitConfigWithHistory(resetLiquifyConfig());
  };

  const handleApplyPreset = (presetId: LiquifyPresetId) => {
    if (disabled) return;
    const presetConfig = applyLiquifyPreset(presetId, safeConfig);
    emitConfigWithHistory({ ...presetConfig, enabled: safeConfig.enabled });
  };

  const handleTogglePinEdges = (checked: boolean) => {
    if (controlsDisabled) return;
    emitConfigWithHistory({
      ...safeConfig,
      pinEdges: checked,
      strokes: safeConfig.strokes.map((stroke) => ({ ...stroke, pinEdges: checked })),
    });
  };

  const applyRecipeSettings = (nextSettings: LiquifyRecipeSettings, pushToHistory: boolean) => {
    const merged = applySettingsPreservingEnabled(nextSettings, safeConfigRef.current.enabled);
    setActiveMode(merged.mode);
    setBrushRadius(merged.radius);
    setBrushStrength(merged.strength);
    selfMutationPendingRef.current = true;
    prevConfigRef.current = merged.config;
    if (pushToHistory) {
      setHistoryState((prev) => pushLiquifyHistory(prev, merged, LIQUIFY_HISTORY_LIMIT));
    }
    onChangeRef.current(merged.config);
  };

  const handleHistoryUndo = () => {
    if (disabled) return;
    const result = undoLiquifyHistory(historyState);
    if (!result) return;
    setHistoryState(result.history);
    applyRecipeSettings(result.value, false);
    setFeedback({ tone: "ok", text: "1つ前の状態へ戻しました。" });
  };

  const handleHistoryRedo = () => {
    if (disabled) return;
    const result = redoLiquifyHistory(historyState);
    if (!result) return;
    setHistoryState(result.history);
    applyRecipeSettings(result.value, false);
    setFeedback({ tone: "ok", text: "戻した変形を進め直しました。" });
  };

  const handleCopySettings = () => {
    if (disabled) return;
    sharedLiquifyClipboard = cloneLiquifySettings(buildSettingsSnapshot());
    setHasClipboard(true);
    setFeedback({
      tone: "ok",
      text: "現在のゆがみ設定一式を控えへ複写しました。別の写真にも貼り付けできます。",
    });
  };

  const handlePasteSettings = () => {
    if (disabled || !sharedLiquifyClipboard) return;
    applyRecipeSettings(sharedLiquifyClipboard, true);
    setFeedback({
      tone: "ok",
      text: "控えたゆがみ設定一式を貼り付けました（一時無効状態は保持）。",
    });
  };

  const handleSwitchAbSlot = (target: LiquifyAbSlot) => {
    if (disabled) return;
    const currentSnap = buildSettingsSnapshot();
    if (target === abSlot) {
      if (target === "a") {
        setSlotA(currentSnap);
        setFeedback({ tone: "ok", text: "現在の調整を案Aへ記録しました。" });
      } else {
        setSlotB(currentSnap);
        setFeedback({ tone: "ok", text: "現在の調整を案Bへ記録しました。" });
      }
      return;
    }

    if (abSlot === "a") {
      setSlotA(currentSnap);
      if (!slotB) {
        setSlotB(currentSnap);
        setAbSlot("b");
        setFeedback({
          tone: "ok",
          text: "現在の状態を案Aと案Bへ保存しました。案Bを調整して見比べてください。",
        });
        return;
      }
      setAbSlot("b");
      applyRecipeSettings(slotB, true);
      setFeedback({ tone: "ok", text: "案Bへ切り替えました（一時無効状態は保持）。" });
      return;
    }

    setSlotB(currentSnap);
    setAbSlot("a");
    applyRecipeSettings(slotA, true);
    setFeedback({ tone: "ok", text: "案Aへ切り替えました（一時無効状態は保持）。" });
  };

  const persistPresets = (next: readonly LiquifyCustomPreset[]) => {
    setCustomPresets(next);
    saveLiquifyPresetsToStorage(next);
  };

  const handleSaveCustomPreset = () => {
    if (disabled) return;
    const res = saveCustomLiquifyPreset(customPresets, {
      name: recipeName,
      memo: recipeMemo,
      settings: buildSettingsSnapshot(),
    });
    setFeedback({ tone: res.ok ? "ok" : "warn", text: res.message });
    if (!res.ok) return;
    persistPresets(res.nextPresets);
    setRecipeName("");
    setRecipeMemo("");
  };

  const handleApplyCustomPreset = (preset: LiquifyCustomPreset) => {
    if (disabled) return;
    applyRecipeSettings(preset.settings, true);
    setFeedback({
      tone: "ok",
      text: `レシピ「${preset.name}」を適用しました（一時無効状態は保持）。`,
    });
  };

  const handleToggleFavoritePreset = (presetId: string) => {
    persistPresets(toggleLiquifyPresetFavorite(customPresets, presetId));
  };

  const handleDeleteCustomPreset = (preset: LiquifyCustomPreset) => {
    persistPresets(deleteLiquifyPreset(customPresets, preset.id));
    setFeedback({ tone: "ok", text: `レシピ「${preset.name}」を削除しました。` });
  };

  const handleExportJson = () => {
    const res = exportLiquifyPresetsJson(customPresets);
    setFeedback({ tone: res.ok ? "ok" : "warn", text: res.message });
    if (!res.ok) return;
    setShareJson(res.json);
  };

  const handleImportJson = () => {
    const res = importLiquifyPresetsJson(customPresets, shareJson, duplicatePolicy);
    setFeedback({ tone: res.ok ? "ok" : "warn", text: res.message });
    if (!res.ok) return;
    persistPresets(res.nextPresets);
  };

  const currentSnapshot = useMemo<LiquifyRecipeSettings>(
    () => ({
      mode: activeMode,
      radius: brushRadius,
      strength: brushStrength,
      config: safeConfig,
    }),
    [activeMode, brushRadius, brushStrength, safeConfig],
  );

  const abDiffCount = useMemo(() => {
    if (!slotB) return null;
    const compareA = abSlot === "a" ? currentSnapshot : slotA;
    const compareB = abSlot === "b" ? currentSnapshot : slotB;
    return countLiquifySettingsDiff(compareA, compareB);
  }, [abSlot, currentSnapshot, slotA, slotB]);

  const filteredPresets = useMemo(
    () => filterAndSortLiquifyPresets(customPresets, { query: recipeSearch, favoriteOnly }),
    [customPresets, recipeSearch, favoriteOnly],
  );

  const activeModeMeta =
    LIQUIFY_BRUSH_MODES.find((item) => item.id === activeMode) ?? LIQUIFY_BRUSH_MODES[0];

  const canHistoryUndo = !disabled && historyState.past.length > 0;
  const canHistoryRedo = !disabled && historyState.future.length > 0;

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

      {/* Compact Operations Bar: Dedicated Undo/Redo + Copy/Paste + A/B Compare */}
      <div
        data-testid="liquify-ops-bar"
        className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
      >
        <div className="flex items-center justify-between gap-1">
          <div className="flex min-w-0 items-center gap-1">
            <button
              type="button"
              disabled={!canHistoryUndo}
              data-testid="liquify-history-undo-button"
              onClick={handleHistoryUndo}
              title="この画面の操作履歴を1つ戻す"
              className="flex h-[20px] shrink-0 items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Undo2 className="h-2.5 w-2.5 shrink-0" />
              <span>戻す</span>
            </button>
            <button
              type="button"
              disabled={!canHistoryRedo}
              data-testid="liquify-history-redo-button"
              onClick={handleHistoryRedo}
              title="戻した変形を進め直す"
              className="flex h-[20px] shrink-0 items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Redo2 className="h-2.5 w-2.5 shrink-0" />
              <span>進む</span>
            </button>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              disabled={disabled}
              data-testid="liquify-copy-button"
              onClick={handleCopySettings}
              title="現在のゆがみ設定一式を控えへ複写"
              className="flex h-[20px] shrink-0 items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <ClipboardCopy className="h-2.5 w-2.5 shrink-0" />
              <span>複写</span>
            </button>
            <button
              type="button"
              disabled={disabled || !hasClipboard}
              data-testid="liquify-paste-button"
              onClick={handlePasteSettings}
              title="控えたゆがみ設定一式をこの写真へ貼り付け"
              className="flex h-[20px] shrink-0 items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <ClipboardPaste className="h-2.5 w-2.5 shrink-0" />
              <span>貼付</span>
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-1">
          <div className="flex min-w-0 items-center gap-1">
            <span className="shrink-0 text-[10px] text-[var(--text-muted)]">2案比較:</span>
            <button
              type="button"
              disabled={disabled}
              data-testid="liquify-ab-a"
              aria-pressed={abSlot === "a"}
              onClick={() => handleSwitchAbSlot("a")}
              className={`h-[20px] shrink-0 rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                abSlot === "a"
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              案A
            </button>
            <button
              type="button"
              disabled={disabled}
              data-testid="liquify-ab-b"
              aria-pressed={abSlot === "b"}
              onClick={() => handleSwitchAbSlot("b")}
              className={`h-[20px] shrink-0 rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                abSlot === "b"
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              {slotB ? "案B" : "案B作成"}
            </button>
          </div>
          <span
            data-testid="liquify-ab-diff-badge"
            className={`shrink-0 rounded-[2px] px-1.5 py-0 font-mono text-[10px] tabular-nums ${
              abDiffCount === null
                ? "bg-[var(--bg-panel)] text-[var(--text-muted)]"
                : abDiffCount > 0
                  ? "bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                  : "bg-[var(--bg-panel)] text-[var(--text-secondary)]"
            }`}
          >
            {abDiffCount === null ? "未作成" : abDiffCount === 0 ? "同一" : `差分 ${abDiffCount}`}
          </span>
        </div>
      </div>

      {feedback && (
        <div
          role={feedback.tone === "warn" ? "alert" : "status"}
          data-testid="liquify-feedback-message"
          className={`block rounded-[2px] border px-2 py-1 text-[10px] ${
            feedback.tone === "warn"
              ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
              : "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
          }`}
        >
          {feedback.text}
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

        <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-[var(--text-muted)]">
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
            emitConfigWithHistory({
              ...safeConfig,
              intensity: clampLiquifyIntensity(v),
            })
          }
          rangeBindings={(() => {
            const baseBindings = intensityDrafts.bindRange(
              "liquify.intensity",
              safeConfig.intensity,
              undefined,
              (val) => {
                if (
                  controlsDisabledRef.current ||
                  layerNameRef.current !== intensityDragOriginLayerRef.current
                ) {
                  return;
                }
                emitConfigWithHistory({
                  ...safeConfigRef.current,
                  intensity: clampLiquifyIntensity(val),
                });
              },
            );
            return {
              ...baseBindings,
              onPointerDown: (e) => {
                intensityDragOriginLayerRef.current = layerNameRef.current;
                baseBindings.onPointerDown(e);
              },
            };
          })()}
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

      {/* Custom Saved Recipes & Team JSON Sharing */}
      <details
        open
        data-testid="liquify-custom-presets-details"
        className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
      >
        <summary className="flex cursor-pointer list-none items-center justify-between px-2 py-1 text-[10px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
          <span className="flex items-center gap-1">
            <BookmarkPlus className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
            <span>自作レシピ・共有</span>
          </span>
          <span className="font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
            {customPresets.length}件
          </span>
        </summary>

        <div className="space-y-1.5 border-t border-[var(--border-subtle)] p-1.5">
          {/* Save Form */}
          <div className="space-y-1">
            <div className="flex items-center gap-1">
              <input
                type="text"
                data-testid="liquify-recipe-name-input"
                aria-label="レシピ名"
                placeholder="レシピ名"
                value={recipeName}
                disabled={disabled}
                onFocus={bindScopedInputEscape}
                onBlur={releaseFocusedEscape}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.repeat && !isImeComposingStudioKey(e)) {
                    e.preventDefault();
                    handleSaveCustomPreset();
                  }
                }}
                onChange={(e) => setRecipeName(e.target.value)}
                className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              />
              <button
                type="button"
                disabled={disabled}
                data-testid="liquify-recipe-save-button"
                onClick={handleSaveCustomPreset}
                className="flex h-[22px] shrink-0 items-center gap-0.5 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2 text-[10px] font-medium text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <span>保存</span>
              </button>
            </div>
            <input
              type="text"
              data-testid="liquify-recipe-memo-input"
              aria-label="用途メモ"
              placeholder="用途メモ（任意）"
              value={recipeMemo}
              disabled={disabled}
              onFocus={bindScopedInputEscape}
              onBlur={releaseFocusedEscape}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.repeat && !isImeComposingStudioKey(e)) {
                  e.preventDefault();
                  handleSaveCustomPreset();
                }
              }}
              onChange={(e) => setRecipeMemo(e.target.value)}
              className="h-[20px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            />
          </div>

          {/* Search & Favorite Filter Bar */}
          <div className="space-y-1">
            <div className="flex items-center gap-1">
              <div className="relative min-w-0 flex-1">
                <Search className="pointer-events-none absolute top-1/2 left-1.5 h-2.5 w-2.5 -translate-y-1/2 text-[var(--text-muted)]" />
                <input
                  type="text"
                  data-testid="liquify-recipe-search-input"
                  aria-label="レシピ検索"
                  placeholder="名前・メモで検索"
                  value={recipeSearch}
                  onChange={(e) => setRecipeSearch(e.target.value)}
                  className="h-[20px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] pr-1.5 pl-5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
              </div>
              <button
                type="button"
                data-testid="liquify-recipe-fav-filter-button"
                aria-pressed={favoriteOnly}
                onClick={() => setFavoriteOnly((prev) => !prev)}
                className={`flex h-[20px] shrink-0 items-center gap-0.5 rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors ${
                  favoriteOnly
                    ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Star className="h-2.5 w-2.5 shrink-0" />
                <span>のみ</span>
              </button>
            </div>
            <div className="flex items-center justify-between gap-1 text-[10px]">
              <span
                data-testid="liquify-recipe-count"
                className="font-mono text-[var(--text-muted)] tabular-nums"
              >
                表示 {filteredPresets.length} / {customPresets.length} 件
              </span>
              <div className="flex items-center gap-1">
                {(recipeSearch.length > 0 || favoriteOnly) && (
                  <button
                    type="button"
                    data-testid="liquify-recipe-filter-clear-button"
                    onClick={() => {
                      setRecipeSearch("");
                      setFavoriteOnly(false);
                    }}
                    className="flex h-[18px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <X className="h-2.5 w-2.5" />
                    <span>解除</span>
                  </button>
                )}
                <button
                  type="button"
                  data-testid="liquify-share-toggle-button"
                  aria-expanded={shareOpen}
                  onClick={() => setShareOpen((prev) => !prev)}
                  className={`flex h-[18px] items-center gap-0.5 rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors ${
                    shareOpen
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--tone-blue-fg)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <Share2 className="h-2.5 w-2.5 shrink-0" />
                  <span>共有JSON</span>
                </button>
              </div>
            </div>
          </div>

          {/* Collapsible JSON Share Drawer */}
          {shareOpen && (
            <div
              data-testid="liquify-share-drawer"
              className="space-y-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-1">
                <span className="text-[10px] font-medium text-[var(--text-secondary)]">
                  設定パック共有
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    data-testid="liquify-export-json-button"
                    onClick={handleExportJson}
                    className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  >
                    <Download className="h-2.5 w-2.5 shrink-0" />
                    <span>書出</span>
                  </button>
                  <button
                    type="button"
                    disabled={disabled}
                    data-testid="liquify-import-json-button"
                    onClick={handleImportJson}
                    className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-medium text-[var(--tone-blue-fg)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <Upload className="h-2.5 w-2.5 shrink-0" />
                    <span>読込</span>
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-1 text-[10px]">
                <span className="shrink-0 text-[var(--text-muted)]">重複時:</span>
                <div className="flex flex-wrap items-center gap-0.5">
                  {(
                    [
                      { key: "skip", label: "無視" },
                      { key: "overwrite", label: "上書き" },
                      { key: "rename", label: "別名追加" },
                    ] as const
                  ).map((item) => {
                    const selected = duplicatePolicy === item.key;
                    return (
                      <button
                        key={item.key}
                        type="button"
                        disabled={disabled}
                        data-testid={`liquify-dup-${item.key}`}
                        aria-pressed={selected}
                        onClick={() => setDuplicatePolicy(item.key)}
                        className={`h-[18px] rounded-[2px] border px-1 text-[10px] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                          selected
                            ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] font-medium text-[var(--tone-blue-fg)]"
                            : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        {item.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <textarea
                data-testid="liquify-share-textarea"
                aria-label="共有JSONテキスト"
                disabled={disabled}
                placeholder="書き出した設定パック、または受け取った共有JSONをここへ貼り付け"
                value={shareJson}
                onChange={(e) => setShareJson(e.target.value)}
                rows={4}
                className="w-full resize-y rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              />
            </div>
          )}

          {/* Custom Preset List */}
          {filteredPresets.length === 0 ? (
            <div
              data-testid="liquify-recipe-empty"
              className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-2 text-center text-[10px] text-[var(--text-muted)]"
            >
              {customPresets.length === 0
                ? "保存済みの自作レシピはまだありません。"
                : "条件に一致するレシピはありません。"}
            </div>
          ) : (
            <ul data-testid="liquify-recipe-list" className="m-0 list-none space-y-1 p-0">
              {filteredPresets.map((preset) => (
                <li
                  key={preset.id}
                  data-testid="liquify-recipe-row"
                  className="space-y-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1"
                >
                  <div className="flex items-center justify-between gap-1">
                    <div className="flex min-w-0 items-center gap-1">
                      <button
                        type="button"
                        aria-label={`${preset.name} をお気に入り${preset.favorite ? "解除" : "登録"}`}
                        aria-pressed={preset.favorite}
                        onClick={() => handleToggleFavoritePreset(preset.id)}
                        className={`flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[2px] border transition-colors ${
                          preset.favorite
                            ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                            : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        <Star className="h-2.5 w-2.5" />
                      </button>
                      <span className="truncate text-[10px] font-medium text-[var(--text-primary)]">
                        {preset.name}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() => handleApplyCustomPreset(preset)}
                        className="h-[18px] rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 text-[10px] font-medium text-[var(--tone-blue-fg)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                      >
                        適用
                      </button>
                      <button
                        type="button"
                        disabled={disabled}
                        aria-label={`${preset.name}を削除`}
                        onClick={() => handleDeleteCustomPreset(preset)}
                        className="flex h-[18px] w-[18px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--btn-danger-border)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                      >
                        <Trash2 className="h-2.5 w-2.5" />
                      </button>
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-1 text-[10px] text-[var(--text-muted)]">
                    <span className="truncate">{preset.memo || "メモなし"}</span>
                    <span className="shrink-0 font-mono tabular-nums">
                      {formatBrushLabel(preset.settings.mode)}・
                      {preset.settings.config.strokes.length}回
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </details>
    </section>
  );
}
