import {
  Eraser,
  Paintbrush,
  Play,
  Redo2,
  RotateCcw,
  Shield,
  SplitSquareHorizontal,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import {
  type ChangeEvent,
  type KeyboardEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { isImeComposingKeyEvent } from "../../app/pointerImeGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import { commands } from "../../generated/bindings";
import {
  CFILL_MAX_BRUSH_RADIUS_PX,
  CFILL_MAX_COLOR_ADAPT_PCT,
  CFILL_MAX_FEATHER_PX,
  CFILL_MAX_PATCH_RADIUS,
  CFILL_MAX_SEARCH_RADIUS,
  CFILL_MAX_SEED,
  CFILL_MIN_BRUSH_RADIUS_PX,
  CFILL_MIN_COLOR_ADAPT_PCT,
  CFILL_MIN_FEATHER_PX,
  CFILL_MIN_PATCH_RADIUS,
  CFILL_MIN_SEARCH_RADIUS,
  CFILL_MIN_SEED,
  type ContentAwareFillCompareMode,
  type ContentAwareFillParams,
  type ContentAwareFillRunStats,
  type ContentAwareFillToolMode,
  countMaskPixels,
  detectTauriRuntime,
  extractRectsFromMask,
  runBrowserFallbackContentAwareFill,
  toIpcColorAdaptation,
} from "./contentAwareFillEngine";
import { contentAwareFillActions, useContentAwareFillLayerState } from "./contentAwareFillStore";

export interface ContentAwareFillNativeRunnerParams {
  readonly width: number;
  readonly height: number;
  readonly sourceRgba: Uint8ClampedArray;
  readonly fillMask: Uint8Array;
  readonly exclusionMask: Uint8Array;
  readonly params: ContentAwareFillParams;
  /** Converted `0.0..=1.0` value sent to Tauri IPC `content_aware_fill_image`. */
  readonly colorAdaptation: number;
}

export interface ContentAwareFillPanelProps {
  readonly projectId: string | null;
  readonly layerId: string | null;
  readonly layerName?: string;
  /** Whether the collapsible panel is currently open (gates global Escape registration). */
  readonly isOpen?: boolean;
  /** Local image file path for real Tauri IPC `content_aware_fill_image` execution. */
  readonly sourceFilePath?: string | null;
  /** Optional explicit output file path for real Tauri IPC `content_aware_fill_image`. */
  readonly outputFilePath?: string | null;
  readonly disabled?: boolean;
  /** Optional native runner override (Tauri IPC `content_aware_fill_image`). */
  readonly onRunNativeFill?: (
    req: ContentAwareFillNativeRunnerParams,
  ) => Promise<{ rgba: Uint8ClampedArray; stats: ContentAwareFillRunStats }>;
  /** Optional callback fired when the user commits an applied fill result. */
  readonly onApplied?: (rgba: Uint8ClampedArray, stats: ContentAwareFillRunStats) => void;
  /** Optional callback fired when real Tauri IPC writes a filled PNG to disk. */
  readonly onNativeOutputWritten?: (outputPath: string, stats: ContentAwareFillRunStats) => void;
}

const BTN_BASE =
  "inline-flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const BTN_ACTIVE =
  "inline-flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-primary)] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const BTN_FILL_ACTIVE =
  "inline-flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-1 text-[10px] font-medium text-[var(--btn-danger-fg)] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const BTN_EXCLUDE_ACTIVE =
  "inline-flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-1 text-[10px] font-medium text-[var(--tone-emerald-fg)] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const INPUT_BASE =
  "w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] tabular-nums focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

function isGuardedActionKey(e: KeyboardEvent<HTMLElement>): boolean {
  if (isImeComposingKeyEvent(e)) return true;
  if (e.repeat || e.altKey || e.ctrlKey || e.metaKey) return true;
  return false;
}

interface CfillSliderProps {
  readonly testId: string;
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly suffix: string;
  readonly disabled: boolean;
  readonly onChange: (val: number) => void;
}

function CfillSlider({
  testId,
  label,
  value,
  min,
  max,
  suffix,
  disabled,
  onChange,
}: CfillSliderProps) {
  const ratio = Math.max(0, Math.min(1, (value - min) / Math.max(1e-6, max - min)));
  return (
    <div className="space-y-0.5">
      <div className="flex items-center justify-between gap-2 text-[10px]">
        <span
          className={disabled ? "text-[var(--select-fg-disabled)]" : "text-[var(--text-secondary)]"}
        >
          {label}
        </span>
        <span
          data-testid={`${testId}-value`}
          className={`min-w-[44px] shrink-0 rounded-[2px] border px-1 py-0 text-right font-mono text-[10px] tabular-nums ${
            disabled
              ? "border-[var(--select-border-disabled)] bg-[var(--select-bg-disabled)] text-[var(--select-fg-disabled)]"
              : "border-transparent bg-[var(--bg-panel)] text-[var(--text-primary)]"
          }`}
        >
          {value}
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
          step={1}
          value={value}
          disabled={disabled}
          onChange={(e: ChangeEvent<HTMLInputElement>) => {
            const parsed = Number(e.target.value);
            if (Number.isFinite(parsed)) onChange(Math.round(parsed));
          }}
          className="st-range absolute inset-0 h-full w-full cursor-pointer disabled:cursor-not-allowed disabled:opacity-100"
        />
      </div>
    </div>
  );
}

/**
 * Pure-Japanese Content-Aware Fill & Object Removal panel.
 * Supports red fill mask, green exclusion mask, eraser, rectangle additions,
 * patch/search/color-adaptation/feather/seed controls, before/after/split preview,
 * dedicated Undo/Redo history, single role="alert" banner, LIFO Escape, and
 * explicit Tauri IPC vs browser fallback status.
 */
export function ContentAwareFillPanel({
  projectId,
  layerId,
  layerName,
  isOpen = true,
  sourceFilePath = null,
  outputFilePath = null,
  disabled = false,
  onRunNativeFill,
  onApplied,
  onNativeOutputWritten,
}: ContentAwareFillPanelProps) {
  const state = useContentAwareFillLayerState(projectId, layerId);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const paintingRef = useRef(false);
  const [running, setRunning] = useState(false);
  const [rectX, setRectX] = useState("38");
  const [rectY, setRectY] = useState("26");
  const [rectW, setRectW] = useState("20");
  const [rectH, setRectH] = useState("22");
  const [seedText, setSeedText] = useState(String(state.params.seed));
  const [nativeRectNotice, setNativeRectNotice] = useState<string | null>(null);

  const normalizedSourcePath = sourceFilePath?.trim() || "";
  const derivedOutputPath =
    outputFilePath?.trim() ||
    (normalizedSourcePath ? normalizedSourcePath.replace(/(\.[^./\\]+)?$/, "-cfill.png") : "");
  const canInvokeTauriIpc =
    detectTauriRuntime() && Boolean(normalizedSourcePath) && Boolean(derivedOutputPath);
  const canRunNative = Boolean(onRunNativeFill) || canInvokeTauriIpc;
  const isLocked = disabled || running;

  useEffect(() => {
    setSeedText(String(state.params.seed));
  }, [state.params.seed]);

  const fillCount = useMemo(() => countMaskPixels(state.fillMask), [state.fillMask]);
  const excludeCount = useMemo(() => countMaskPixels(state.exclusionMask), [state.exclusionMask]);

  // Paint preview canvas with source / result / split comparison and red/green mask overlays
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof canvas.getContext !== "function") return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const {
      width,
      height,
      sourceRgba,
      resultRgba,
      fillMask,
      exclusionMask,
      compareMode,
      splitPositionPct,
    } = state;
    const imgData = ctx.createImageData(width, height);
    const out = imgData.data;
    const splitX = Math.round((width * splitPositionPct) / 100);

    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const idx = row + x;
        const p = idx * 4;
        const showResult =
          Boolean(resultRgba) &&
          (compareMode === "result" || (compareMode === "split" && x >= splitX));
        const base = showResult && resultRgba ? resultRgba : sourceRgba;
        let r = base[p];
        let g = base[p + 1];
        let b = base[p + 2];
        const a = base[p + 3];

        if (compareMode !== "result" || !resultRgba) {
          if (fillMask[idx] > 0) {
            r = Math.round(r * 0.45 + 224 * 0.55);
            g = Math.round(g * 0.45 + 64 * 0.55);
            b = Math.round(b * 0.45 + 64 * 0.55);
          } else if (exclusionMask[idx] > 0) {
            r = Math.round(r * 0.45 + 48 * 0.55);
            g = Math.round(g * 0.45 + 196 * 0.55);
            b = Math.round(b * 0.45 + 118 * 0.55);
          }
        } else {
          // Subtle overlay when showing fill result so users still see exclusion boundary if desired
          if (exclusionMask[idx] > 0) {
            r = Math.round(r * 0.8 + 48 * 0.2);
            g = Math.round(g * 0.8 + 196 * 0.2);
            b = Math.round(b * 0.8 + 118 * 0.2);
          }
        }

        out[p] = r;
        out[p + 1] = g;
        out[p + 2] = b;
        out[p + 3] = a;
      }
    }
    ctx.putImageData(imgData, 0, 0);
  }, [state]);

  // LIFO Escape handler: dismiss alert first, then disarm active paint mode
  const errorRef = useRef(state.error);
  const toolModeRef = useRef(state.toolMode);
  errorRef.current = state.error;
  toolModeRef.current = state.toolMode;

  const hasEscapeTarget = isOpen && (Boolean(state.error) || state.toolMode !== "none");
  useEffect(() => {
    if (!hasEscapeTarget) return;
    return registerModalEscapeHandler(() => {
      if (errorRef.current) {
        contentAwareFillActions.setError(projectId, layerId, null);
        return;
      }
      if (toolModeRef.current !== "none") {
        contentAwareFillActions.setToolMode(projectId, layerId, "none");
      }
    });
  }, [hasEscapeTarget, projectId, layerId]);

  const paintFromPointer = useCallback(
    (e: PointerEvent<HTMLCanvasElement>, recordUndo: boolean) => {
      if (isLocked || state.toolMode === "none") return;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const x = ((e.clientX - rect.left) / rect.width) * state.width;
      const y = ((e.clientY - rect.top) / rect.height) * state.height;
      contentAwareFillActions.paintAt(projectId, layerId, x, y, undefined, { recordUndo });
    },
    [isLocked, layerId, projectId, state.height, state.toolMode, state.width],
  );

  const runFill = useCallback(
    async (applyToLayer: boolean) => {
      if (isLocked) return;
      setRunning(true);
      setNativeRectNotice(null);
      try {
        if (onRunNativeFill) {
          const colorAdaptation = toIpcColorAdaptation(state.params.colorAdaptationPct);
          const outcome = await onRunNativeFill({
            width: state.width,
            height: state.height,
            sourceRgba: new Uint8ClampedArray(state.sourceRgba),
            fillMask: new Uint8Array(state.fillMask),
            exclusionMask: new Uint8Array(state.exclusionMask),
            params: { ...state.params },
            colorAdaptation,
          });
          contentAwareFillActions.commitResult(
            projectId,
            layerId,
            outcome.rgba,
            outcome.stats,
            applyToLayer,
          );
          if (applyToLayer) {
            onApplied?.(outcome.rgba, outcome.stats);
          }
          return;
        }

        if (canInvokeTauriIpc && applyToLayer) {
          const previewOutcome = runBrowserFallbackContentAwareFill(
            state.sourceRgba,
            state.width,
            state.height,
            state.fillMask,
            state.exclusionMask,
            state.params,
          );
          if (!previewOutcome.ok) {
            contentAwareFillActions.setError(projectId, layerId, previewOutcome.error);
            return;
          }
          const fillRectsRes = extractRectsFromMask(state.fillMask, state.width, state.height);
          if (!fillRectsRes.ok) {
            contentAwareFillActions.setError(projectId, layerId, fillRectsRes.error);
            return;
          }
          const exRectsRes = extractRectsFromMask(state.exclusionMask, state.width, state.height);
          if (!exRectsRes.ok) {
            contentAwareFillActions.setError(projectId, layerId, exRectsRes.error);
            return;
          }
          const colorAdaptation = toIpcColorAdaptation(state.params.colorAdaptationPct);
          const res = await commands.contentAwareFillImage({
            inputPath: normalizedSourcePath,
            outputPath: derivedOutputPath,
            fillMaskPath: null,
            exclusionMaskPath: null,
            fillRects: fillRectsRes.rects,
            exclusionRects: exRectsRes.rects,
            patchRadius: state.params.patchRadius,
            searchRadius: state.params.searchRadius,
            colorAdaptation,
            featherPx: state.params.featherPx,
            seed: state.params.seed,
            maxIterations: null,
            overwrite: true,
          });
          const nativeStats: ContentAwareFillRunStats = {
            backend: "tauri",
            width: res.width,
            height: res.height,
            filledPixels: res.filledPixels,
            excludedPixels: res.excludedPixels,
            iterations: res.iterations,
          };
          setNativeRectNotice(`デスクトップ高精度補完を出力しました: ${res.outputPath}`);
          onNativeOutputWritten?.(res.outputPath, nativeStats);
          contentAwareFillActions.commitResult(
            projectId,
            layerId,
            previewOutcome.result.rgba,
            nativeStats,
            true,
          );
          return;
        }

        const outcome = runBrowserFallbackContentAwareFill(
          state.sourceRgba,
          state.width,
          state.height,
          state.fillMask,
          state.exclusionMask,
          state.params,
        );
        if (!outcome.ok) {
          contentAwareFillActions.setError(projectId, layerId, outcome.error);
          return;
        }
        contentAwareFillActions.commitResult(
          projectId,
          layerId,
          outcome.result.rgba,
          outcome.result.stats,
          applyToLayer,
        );
        if (applyToLayer) {
          onApplied?.(outcome.result.rgba, outcome.result.stats);
        }
      } catch (err) {
        const message =
          err instanceof Error && err.message.trim()
            ? err.message
            : "不要物除去の実行中にエラーが発生しました。";
        contentAwareFillActions.setError(projectId, layerId, message);
      } finally {
        setRunning(false);
      }
    },
    [
      canInvokeTauriIpc,
      derivedOutputPath,
      isLocked,
      layerId,
      normalizedSourcePath,
      onApplied,
      onNativeOutputWritten,
      onRunNativeFill,
      projectId,
      state,
    ],
  );

  const handleAddRect = useCallback(
    (target: "fill" | "exclude") => {
      if (isLocked) return;
      const x = Number(rectX);
      const y = Number(rectY);
      const w = Number(rectW);
      const h = Number(rectH);
      contentAwareFillActions.addRect(projectId, layerId, target, { x, y, width: w, height: h });
    },
    [isLocked, layerId, projectId, rectH, rectW, rectX, rectY],
  );

  const handleSeedCommit = useCallback(
    (raw: string) => {
      setSeedText(raw);
      const trimmed = raw.trim();
      if (!trimmed) return;
      const parsed = Number(trimmed);
      if (!Number.isInteger(parsed) || parsed < CFILL_MIN_SEED || parsed > CFILL_MAX_SEED) {
        contentAwareFillActions.setError(
          projectId,
          layerId,
          `シードは ${CFILL_MIN_SEED}〜${CFILL_MAX_SEED} の整数で入力してください。`,
        );
        return;
      }
      contentAwareFillActions.updateParams(projectId, layerId, { seed: parsed });
    },
    [layerId, projectId],
  );

  const handleActionKeyDown = (e: KeyboardEvent<HTMLButtonElement>, action: () => void) => {
    if (e.key !== "Enter" && e.key !== " " && e.key !== "Spacebar") return;
    if (isGuardedActionKey(e)) {
      e.preventDefault();
      return;
    }
    e.preventDefault();
    action();
  };

  const modeButtons: ReadonlyArray<{
    id: ContentAwareFillToolMode;
    label: string;
    testId: string;
    activeClass: string;
    icon: "fill" | "exclude" | "erase";
  }> = [
    {
      id: "fill",
      label: "消去(赤)",
      testId: "cfill-mode-fill",
      activeClass: BTN_FILL_ACTIVE,
      icon: "fill",
    },
    {
      id: "exclude",
      label: "除外(緑)",
      testId: "cfill-mode-exclude",
      activeClass: BTN_EXCLUDE_ACTIVE,
      icon: "exclude",
    },
    {
      id: "erase",
      label: "消しゴム",
      testId: "cfill-mode-erase",
      activeClass: BTN_ACTIVE,
      icon: "erase",
    },
  ];

  const compareButtons: ReadonlyArray<{
    id: ContentAwareFillCompareMode;
    label: string;
    testId: string;
  }> = [
    { id: "result", label: "補完後", testId: "cfill-compare-result" },
    { id: "before", label: "元画像", testId: "cfill-compare-before" },
    { id: "split", label: "左右比較", testId: "cfill-compare-split" },
  ];

  return (
    <div
      data-testid="content-aware-fill-panel"
      className="space-y-2 bg-[var(--bg-panel)] p-2.5 text-[10px] text-[var(--text-primary)]"
    >
      {/* Execution mode & layer context */}
      <div className="flex flex-wrap items-center justify-between gap-1">
        <span className="truncate font-medium text-[var(--text-secondary)]">
          対象: {layerName ?? "サンプル画像"}
        </span>
        <span
          data-testid="cfill-backend-badge"
          className={`shrink-0 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${
            canRunNative
              ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
              : "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
          }`}
        >
          {canRunNative
            ? "デスクトップ高精度補完"
            : "ブラウザ簡易プレビュー（デスクトップ版で高精度補完）"}
        </span>
      </div>
      {nativeRectNotice && (
        <div
          data-testid="cfill-native-notice"
          className="rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--toast-success-bg)] px-2 py-1 text-[10px] text-[var(--tone-emerald-fg)] break-all"
        >
          {nativeRectNotice}
        </div>
      )}

      {/* Single role="alert" banner */}
      {state.error && (
        <div
          role="alert"
          data-testid="cfill-error-banner"
          className="flex items-start justify-between gap-1.5 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2 py-1.5 text-[10px] text-[var(--btn-danger-fg)]"
        >
          <span className="min-w-0 break-words">{state.error}</span>
          <button
            type="button"
            data-testid="cfill-error-dismiss"
            aria-label="エラーを閉じる"
            onClick={() => contentAwareFillActions.setError(projectId, layerId, null)}
            className="shrink-0 rounded-[2px] p-0.5 text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)]"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Mask preview canvas */}
      <div className="relative overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)]">
        <canvas
          ref={canvasRef}
          width={state.width}
          height={state.height}
          data-testid="cfill-preview-canvas"
          onPointerDown={(e) => {
            paintingRef.current = true;
            if (typeof e.currentTarget.setPointerCapture === "function") {
              try {
                e.currentTarget.setPointerCapture(e.pointerId);
              } catch {}
            }
            paintFromPointer(e, true);
          }}
          onPointerMove={(e) => {
            if (paintingRef.current) paintFromPointer(e, false);
          }}
          onPointerUp={(e) => {
            paintingRef.current = false;
            if (typeof e.currentTarget.releasePointerCapture === "function") {
              try {
                e.currentTarget.releasePointerCapture(e.pointerId);
              } catch {}
            }
          }}
          onPointerCancel={() => {
            paintingRef.current = false;
          }}
          onPointerLeave={() => {
            paintingRef.current = false;
          }}
          className="block aspect-[3/2] w-full cursor-crosshair touch-none"
        />
        {state.compareMode === "split" && state.resultRgba && (
          <div
            aria-hidden="true"
            data-testid="cfill-split-divider"
            className="pointer-events-none absolute top-0 bottom-0 w-[2px] bg-[var(--accent-focus)]"
            style={{ left: `${state.splitPositionPct}%` }}
          />
        )}
      </div>

      {/* Mask pixel counts & applied badge */}
      <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
        <span data-testid="cfill-mask-counts" className="tabular-nums">
          赤マスク {fillCount}px / 緑除外 {excludeCount}px
        </span>
        {state.resultStats && (
          <span
            data-testid="cfill-result-badge"
            className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0 text-[10px] text-[var(--text-primary)] tabular-nums"
          >
            {state.applied ? "適用済" : "下見中"} · {state.resultStats.filledPixels}px
          </span>
        )}
      </div>

      {/* Mask tool selector */}
      <div className="grid grid-cols-3 gap-1">
        {modeButtons.map((btn) => {
          const active = state.toolMode === btn.id;
          return (
            <button
              key={btn.id}
              type="button"
              data-testid={btn.testId}
              aria-pressed={active}
              disabled={isLocked}
              onClick={() => contentAwareFillActions.setToolMode(projectId, layerId, btn.id)}
              onKeyDown={(e) =>
                handleActionKeyDown(e, () =>
                  contentAwareFillActions.setToolMode(projectId, layerId, btn.id),
                )
              }
              className={active ? btn.activeClass : BTN_BASE}
            >
              {btn.icon === "fill" && <Paintbrush className="h-3 w-3 shrink-0" />}
              {btn.icon === "exclude" && <Shield className="h-3 w-3 shrink-0" />}
              {btn.icon === "erase" && <Eraser className="h-3 w-3 shrink-0" />}
              <span>{btn.label}</span>
            </button>
          );
        })}
      </div>

      {/* Quick rectangle mask helper */}
      <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
        <div className="flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
          <span>矩形マスク指定（x, y, 幅, 高さ）</span>
          <button
            type="button"
            data-testid="cfill-clear-masks-btn"
            disabled={isLocked}
            onClick={() => contentAwareFillActions.clearMasks(projectId, layerId)}
            onKeyDown={(e) =>
              handleActionKeyDown(e, () => contentAwareFillActions.clearMasks(projectId, layerId))
            }
            className="inline-flex items-center gap-0.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Trash2 className="h-3 w-3" />
            <span>全消去</span>
          </button>
        </div>
        <div className="grid grid-cols-4 gap-1">
          <input
            type="number"
            data-testid="cfill-rect-x"
            aria-label="矩形X座標"
            value={rectX}
            disabled={isLocked}
            onChange={(e) => setRectX(e.target.value)}
            className={INPUT_BASE}
          />
          <input
            type="number"
            data-testid="cfill-rect-y"
            aria-label="矩形Y座標"
            value={rectY}
            disabled={isLocked}
            onChange={(e) => setRectY(e.target.value)}
            className={INPUT_BASE}
          />
          <input
            type="number"
            data-testid="cfill-rect-w"
            aria-label="矩形幅"
            value={rectW}
            disabled={isLocked}
            onChange={(e) => setRectW(e.target.value)}
            className={INPUT_BASE}
          />
          <input
            type="number"
            data-testid="cfill-rect-h"
            aria-label="矩形高さ"
            value={rectH}
            disabled={isLocked}
            onChange={(e) => setRectH(e.target.value)}
            className={INPUT_BASE}
          />
        </div>
        <div className="grid grid-cols-2 gap-1">
          <button
            type="button"
            data-testid="cfill-add-fill-rect-btn"
            disabled={isLocked}
            onClick={() => handleAddRect("fill")}
            onKeyDown={(e) => handleActionKeyDown(e, () => handleAddRect("fill"))}
            className={BTN_BASE}
          >
            赤矩形を追加
          </button>
          <button
            type="button"
            data-testid="cfill-add-exclude-rect-btn"
            disabled={isLocked}
            onClick={() => handleAddRect("exclude")}
            onKeyDown={(e) => handleActionKeyDown(e, () => handleAddRect("exclude"))}
            className={BTN_BASE}
          >
            緑矩形を追加
          </button>
        </div>
      </div>

      {/* Parameters */}
      <div className="space-y-1.5">
        <CfillSlider
          testId="cfill-brush-radius"
          label="ブラシサイズ"
          value={state.params.brushRadiusPx}
          min={CFILL_MIN_BRUSH_RADIUS_PX}
          max={CFILL_MAX_BRUSH_RADIUS_PX}
          suffix="px"
          disabled={isLocked}
          onChange={(v) =>
            contentAwareFillActions.updateParams(projectId, layerId, { brushRadiusPx: v })
          }
        />
        <CfillSlider
          testId="cfill-patch-radius"
          label="パッチ半径"
          value={state.params.patchRadius}
          min={CFILL_MIN_PATCH_RADIUS}
          max={CFILL_MAX_PATCH_RADIUS}
          suffix=""
          disabled={isLocked}
          onChange={(v) =>
            contentAwareFillActions.updateParams(projectId, layerId, { patchRadius: v })
          }
        />
        <CfillSlider
          testId="cfill-search-radius"
          label="探索半径"
          value={state.params.searchRadius}
          min={CFILL_MIN_SEARCH_RADIUS}
          max={CFILL_MAX_SEARCH_RADIUS}
          suffix="px"
          disabled={isLocked}
          onChange={(v) =>
            contentAwareFillActions.updateParams(projectId, layerId, { searchRadius: v })
          }
        />
        <CfillSlider
          testId="cfill-color-adaptation"
          label="色なじみ"
          value={state.params.colorAdaptationPct}
          min={CFILL_MIN_COLOR_ADAPT_PCT}
          max={CFILL_MAX_COLOR_ADAPT_PCT}
          suffix="%"
          disabled={isLocked}
          onChange={(v) =>
            contentAwareFillActions.updateParams(projectId, layerId, { colorAdaptationPct: v })
          }
        />
        <CfillSlider
          testId="cfill-feather-px"
          label="境界ぼかし"
          value={state.params.featherPx}
          min={CFILL_MIN_FEATHER_PX}
          max={CFILL_MAX_FEATHER_PX}
          suffix="px"
          disabled={isLocked}
          onChange={(v) =>
            contentAwareFillActions.updateParams(projectId, layerId, { featherPx: v })
          }
        />
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor={`cfill-seed-${layerId ?? "none"}`}
            className="text-[10px] text-[var(--text-secondary)]"
          >
            シード（再現性）
          </label>
          <input
            id={`cfill-seed-${layerId ?? "none"}`}
            type="number"
            data-testid="cfill-seed-input"
            min={CFILL_MIN_SEED}
            max={CFILL_MAX_SEED}
            value={seedText}
            disabled={isLocked}
            onChange={(e) => handleSeedCommit(e.target.value)}
            className="w-24 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-right font-mono text-[10px] text-[var(--text-primary)] tabular-nums focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          />
        </div>
      </div>

      {/* Compare mode */}
      <div className="space-y-1">
        <div className="grid grid-cols-3 gap-1">
          {compareButtons.map((btn) => {
            const active = state.compareMode === btn.id;
            return (
              <button
                key={btn.id}
                type="button"
                data-testid={btn.testId}
                aria-pressed={active}
                disabled={isLocked}
                onClick={() => contentAwareFillActions.setCompareMode(projectId, layerId, btn.id)}
                className={active ? BTN_ACTIVE : BTN_BASE}
              >
                {btn.id === "split" && <SplitSquareHorizontal className="h-3 w-3 shrink-0" />}
                <span>{btn.label}</span>
              </button>
            );
          })}
        </div>
        {state.compareMode === "split" && (
          <CfillSlider
            testId="cfill-split-slider"
            label="比較分割位置"
            value={state.splitPositionPct}
            min={0}
            max={100}
            suffix="%"
            disabled={isLocked}
            onChange={(v) => contentAwareFillActions.setSplitPositionPct(projectId, layerId, v)}
          />
        )}
      </div>

      {/* Primary actions */}
      <div className="grid grid-cols-2 gap-1">
        <button
          type="button"
          data-testid="cfill-preview-btn"
          disabled={isLocked}
          onClick={() => void runFill(false)}
          onKeyDown={(e) => handleActionKeyDown(e, () => void runFill(false))}
          className={BTN_BASE}
        >
          <Play className="h-3 w-3 shrink-0" />
          <span>{running ? "処理中…" : "プレビュー実行"}</span>
        </button>
        <button
          type="button"
          data-testid="cfill-apply-btn"
          disabled={isLocked}
          onClick={() => void runFill(true)}
          onKeyDown={(e) => handleActionKeyDown(e, () => void runFill(true))}
          className={BTN_ACTIVE}
        >
          <span>適用</span>
        </button>
      </div>

      {/* Undo / Redo / Reset */}
      <div className="grid grid-cols-3 gap-1">
        <button
          type="button"
          data-testid="cfill-undo-btn"
          disabled={isLocked || state.undoStack.length === 0}
          onClick={() => contentAwareFillActions.undo(projectId, layerId)}
          onKeyDown={(e) =>
            handleActionKeyDown(e, () => contentAwareFillActions.undo(projectId, layerId))
          }
          className={BTN_BASE}
        >
          <Undo2 className="h-3 w-3 shrink-0" />
          <span>元に戻す</span>
        </button>
        <button
          type="button"
          data-testid="cfill-redo-btn"
          disabled={isLocked || state.redoStack.length === 0}
          onClick={() => contentAwareFillActions.redo(projectId, layerId)}
          onKeyDown={(e) =>
            handleActionKeyDown(e, () => contentAwareFillActions.redo(projectId, layerId))
          }
          className={BTN_BASE}
        >
          <Redo2 className="h-3 w-3 shrink-0" />
          <span>やり直し</span>
        </button>
        <button
          type="button"
          data-testid="cfill-reset-btn"
          disabled={isLocked}
          onClick={() => contentAwareFillActions.resetParams(projectId, layerId)}
          onKeyDown={(e) =>
            handleActionKeyDown(e, () => contentAwareFillActions.resetParams(projectId, layerId))
          }
          className={BTN_BASE}
        >
          <RotateCcw className="h-3 w-3 shrink-0" />
          <span>リセット</span>
        </button>
      </div>
    </div>
  );
}
