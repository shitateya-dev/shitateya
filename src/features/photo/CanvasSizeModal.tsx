import {
  AlertTriangle,
  ArrowLeftRight,
  BookmarkPlus,
  Lock,
  Maximize2,
  Trash2,
  Unlock,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  blurFocusedTextEntryInModal,
  createDualBackdropCloseGuard,
} from "../../app/modalFocusGuards";
import { isImeComposingKeyEvent } from "../../app/pointerImeGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import type { StudioStateController } from "../../app/useStudioState";
import type { LayerTransformDto, ProjectSnapshotDto_Serialize } from "../../generated/bindings";
import {
  type AnchorGridArrowState,
  CANVAS_FILL_MODE_OPTIONS,
  CANVAS_SCALE_SHORTCUTS,
  CANVAS_SOLID_QUICK_SWATCHES,
  type CanvasAnchor,
  type CanvasExtensionFillMode,
  type CanvasResizePlan,
  type CanvasSizePreset,
  type CustomCanvasSizePreset,
  clampCanvasDimension,
  computeAnchorGridDirectionArrows,
  computeCanvasResizePlan,
  computeScaledCanvasDimensions,
  computeShiftedLayerTransform,
  DEFAULT_BLUR_FIT_RADIUS_PX,
  DEFAULT_CANVAS_FILL_HEX,
  findMatchingCanvasSizePreset,
  formatCanvasAspectRatio,
  getCanvasAnchorFactors,
  getCanvasAnchorMeta,
  loadCustomCanvasPresets,
  MAX_CANVAS_SIZE_PX,
  MIN_CANVAS_SIZE_PX,
  normalizeCanvasFillHex,
  PHOTO_CANVAS_SIZE_PRESETS,
  removeCustomCanvasPreset,
  saveCustomCanvasPresets,
  validateAndCreateCustomCanvasPreset,
} from "./canvasSizeEngine";
import { executeSetLayerTransform } from "./photoLayerCommands";
import {
  getPhotoProState,
  photoProActions,
  resolveEffectiveLayerTransform,
  resolveProjectCanvasExtensionFill,
} from "./photoProStore";

export interface ApplyCanvasResizeResult {
  readonly plan: CanvasResizePlan;
  readonly shiftedLayerCount: number;
}

export async function executeApplyCanvasResize(
  studio: StudioStateController,
  project: ProjectSnapshotDto_Serialize | null,
  plan: CanvasResizePlan,
  options?: {
    onSetLayerTransform?: (layerId: string, transform: LayerTransformDto) => void | Promise<void>;
  },
): Promise<ApplyCanvasResizeResult> {
  if (!project) {
    return { plan, shiftedLayerCount: 0 };
  }

  const proState = getPhotoProState();
  const layersToShift = project.layers.filter((layer) => !layer.locked);
  const precomputedTransforms = layersToShift.map((layer) => ({
    layer,
    nextTransform: computeShiftedLayerTransform(
      resolveEffectiveLayerTransform(layer, proState),
      plan.offsetX,
      plan.offsetY,
    ),
  }));

  if (studio.updateProjectSettings) {
    await studio.updateProjectSettings({
      width: plan.targetWidth,
      height: plan.targetHeight,
      fps: project.canvas.fps || 30,
      ...(plan.fillMode === "solid" ? { backgroundHex: plan.fillHex } : {}),
    });
  }

  photoProActions.setProjectCanvasExtensionFill(project.id, {
    mode: plan.fillMode,
    fillHex: plan.fillHex,
    blurRadiusPx: DEFAULT_BLUR_FIT_RADIUS_PX,
  });

  let shiftedLayerCount = 0;
  if (plan.offsetX !== 0 || plan.offsetY !== 0) {
    for (const item of precomputedTransforms) {
      await executeSetLayerTransform(
        studio,
        item.layer,
        item.nextTransform,
        options?.onSetLayerTransform,
      );
      shiftedLayerCount += 1;
    }
  }

  return { plan, shiftedLayerCount };
}

export interface CanvasSizeModalProps {
  open: boolean;
  studio: StudioStateController;
  project: ProjectSnapshotDto_Serialize | null;
  onClose: () => void;
  onApply?: (plan: CanvasResizePlan) => void | Promise<void>;
  onSetLayerTransform?: (layerId: string, transform: LayerTransformDto) => void | Promise<void>;
  initialAnchor?: CanvasAnchor;
  initialFillMode?: CanvasExtensionFillMode;
  initialRelativeMode?: boolean;
}

export function isCanvasSizeChangeNoop(params: {
  readonly plan: CanvasResizePlan;
  readonly savedFillMode: CanvasExtensionFillMode;
  readonly savedFillHex: string;
}): boolean {
  if (!params.plan.isUnchanged) return false;
  if (params.plan.fillMode !== params.savedFillMode) return false;
  if (params.plan.fillMode !== "solid") return true;
  return (
    normalizeCanvasFillHex(params.plan.fillHex, DEFAULT_CANVAS_FILL_HEX) ===
    normalizeCanvasFillHex(params.savedFillHex, DEFAULT_CANVAS_FILL_HEX)
  );
}

function renderAnchorCellGlyph(cell: AnchorGridArrowState) {
  if (cell.isAnchor) {
    return (
      <span
        aria-hidden="true"
        className="inline-block h-2.5 w-2.5 rounded-[2px] bg-[var(--accent-focus)] shadow-[0_0_0_2px_rgba(75,141,248,0.28)]"
      />
    );
  }
  if (cell.kind === "none" || (cell.dx === 0 && cell.dy === 0)) {
    return <span aria-hidden="true" className="h-1 w-1 rounded-full bg-[var(--border-default)]" />;
  }
  const angleDeg = (Math.atan2(cell.dy, cell.dx) * 180) / Math.PI;
  const strokeClass =
    cell.kind === "shrink" ? "text-[var(--tone-amber-fg)]" : "text-[var(--text-secondary)]";
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      className={`h-3.5 w-3.5 ${strokeClass}`}
      style={{ transform: `rotate(${angleDeg}deg)` }}
    >
      <path
        d="M2.5 8h10M9 4.5 12.5 8 9 11.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function formatSignedPx(value: number): string {
  return value > 0 ? `+${value}` : `${value}`;
}

export function CanvasSizeModal({
  open,
  studio,
  project,
  onClose,
  onApply,
  onSetLayerTransform,
  initialAnchor = "center",
  initialFillMode,
  initialRelativeMode = false,
}: CanvasSizeModalProps) {
  const currentWidth = clampCanvasDimension(project?.canvas.width ?? 1920, 1920);
  const currentHeight = clampCanvasDimension(project?.canvas.height ?? 1080, 1080);
  const existingFillConfig = resolveProjectCanvasExtensionFill(getPhotoProState(), project?.id);
  const defaultFillMode: CanvasExtensionFillMode =
    initialFillMode ?? existingFillConfig?.mode ?? "solid";
  const defaultFillHex = normalizeCanvasFillHex(
    existingFillConfig?.fillHex ?? project?.canvas.backgroundHex,
    DEFAULT_CANVAS_FILL_HEX,
  );

  const [relativeMode, setRelativeMode] = useState<boolean>(initialRelativeMode);
  const [targetWidth, setTargetWidth] = useState<number>(currentWidth);
  const [targetHeight, setTargetHeight] = useState<number>(currentHeight);
  const [deltaW, setDeltaW] = useState<number>(0);
  const [deltaH, setDeltaH] = useState<number>(0);
  const [aspectLocked, setAspectLocked] = useState<boolean>(false);
  const [lockedRatio, setLockedRatio] = useState<number>(
    () => currentWidth / Math.max(1, currentHeight),
  );
  const [anchor, setAnchor] = useState<CanvasAnchor>(initialAnchor);
  const [fillMode, setFillMode] = useState<CanvasExtensionFillMode>(defaultFillMode);
  const [fillHex, setFillHex] = useState<string>(defaultFillHex);
  const [busy, setBusy] = useState<boolean>(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(true);
  const openRef = useRef(open);
  openRef.current = open;
  const scopeEpochRef = useRef(0);
  const applyRunIdRef = useRef(0);
  const backdropMouseDownRef = useRef(false);
  const [customPresets, setCustomPresets] = useState<CustomCanvasSizePreset[]>(() =>
    loadCustomCanvasPresets(),
  );
  const [customPresetName, setCustomPresetName] = useState<string>("");
  const [customPresetError, setCustomPresetError] = useState<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      scopeEpochRef.current += 1;
    };
  }, []);

  const scopeKey = `${open ? "open" : "closed"}:${project?.id ?? ""}`;
  useEffect(() => {
    if (!scopeKey) return;
    scopeEpochRef.current += 1;
    busyRef.current = false;
    setBusy(false);
    setApplyError(null);
    setCustomPresetName("");
    setCustomPresetError(null);
    backdropGuardRef.current.reset();
  }, [scopeKey]);

  useEffect(() => {
    if (!open || busyRef.current) return;
    const saved = resolveProjectCanvasExtensionFill(getPhotoProState(), project?.id);
    setRelativeMode(initialRelativeMode);
    setTargetWidth(currentWidth);
    setTargetHeight(currentHeight);
    setDeltaW(0);
    setDeltaH(0);
    setAspectLocked(false);
    setLockedRatio(currentWidth / Math.max(1, currentHeight));
    setAnchor(initialAnchor);
    setFillMode(initialFillMode ?? saved?.mode ?? "solid");
    setFillHex(
      normalizeCanvasFillHex(
        saved?.fillHex ?? project?.canvas.backgroundHex,
        DEFAULT_CANVAS_FILL_HEX,
      ),
    );
    setCustomPresets(loadCustomCanvasPresets());
    setCustomPresetName("");
    setCustomPresetError(null);
  }, [
    open,
    project?.id,
    project?.canvas.backgroundHex,
    currentWidth,
    currentHeight,
    initialAnchor,
    initialFillMode,
    initialRelativeMode,
  ]);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const busyRef = useRef(busy);
  busyRef.current = busy;

  const backdropGuardRef = useRef(
    createDualBackdropCloseGuard({
      isBusy: () => busyRef.current,
      onClose: () => {
        if (!busyRef.current) onCloseRef.current();
      },
      onInvalidateMouseRef: () => {
        backdropMouseDownRef.current = false;
      },
    }),
  );

  useEffect(() => {
    if (!open) return;
    return registerModalEscapeHandler(() => {
      if (busyRef.current) return;
      if (blurFocusedTextEntryInModal(dialogRef.current)) return;
      onCloseRef.current();
    });
  }, [open]);

  useEffect(() => {
    const guard = backdropGuardRef.current;
    return () => {
      guard.reset();
    };
  }, []);

  const plan = useMemo(
    () =>
      computeCanvasResizePlan({
        currentWidth,
        currentHeight,
        targetWidth,
        targetHeight,
        anchor,
        relativeMode,
        deltaW,
        deltaH,
        fillMode,
        fillHex,
      }),
    [
      currentWidth,
      currentHeight,
      targetWidth,
      targetHeight,
      anchor,
      relativeMode,
      deltaW,
      deltaH,
      fillMode,
      fillHex,
    ],
  );

  const anchorArrows = useMemo(
    () => computeAnchorGridDirectionArrows(anchor, plan.deltaWidth, plan.deltaHeight),
    [anchor, plan.deltaWidth, plan.deltaHeight],
  );

  const activePreset = useMemo(
    () => findMatchingCanvasSizePreset(plan.targetWidth, plan.targetHeight),
    [plan.targetWidth, plan.targetHeight],
  );

  const savedFillMode: CanvasExtensionFillMode = existingFillConfig?.mode ?? "solid";
  const savedFillHex = normalizeCanvasFillHex(
    existingFillConfig?.fillHex ?? project?.canvas.backgroundHex,
    DEFAULT_CANVAS_FILL_HEX,
  );
  const isNoopApply = isCanvasSizeChangeNoop({
    plan,
    savedFillMode,
    savedFillHex,
  });

  if (!open) {
    return null;
  }

  const anchorMeta = getCanvasAnchorMeta(anchor);
  const { ax, ay } = getCanvasAnchorFactors(anchor);
  const unlockedLayerCount = (project?.layers ?? []).filter((layer) => !layer.locked).length;

  const handleSelectPreset = (preset: Pick<CanvasSizePreset, "width" | "height">) => {
    if (busyRef.current) return;
    setRelativeMode(false);
    setTargetWidth(preset.width);
    setTargetHeight(preset.height);
    setDeltaW(preset.width - currentWidth);
    setDeltaH(preset.height - currentHeight);
    setLockedRatio(preset.width / Math.max(1, preset.height));
  };

  const handleApplyScaleShortcut = (scalePct: number) => {
    if (busyRef.current) return;
    const scaled = computeScaledCanvasDimensions(currentWidth, currentHeight, scalePct);
    setRelativeMode(false);
    setTargetWidth(scaled.width);
    setTargetHeight(scaled.height);
    setDeltaW(scaled.width - currentWidth);
    setDeltaH(scaled.height - currentHeight);
    setLockedRatio(scaled.width / Math.max(1, scaled.height));
  };

  const handleSaveCustomPreset = () => {
    if (busyRef.current) return;
    const result = validateAndCreateCustomCanvasPreset(
      customPresetName,
      plan.targetWidth,
      plan.targetHeight,
      customPresets,
    );
    if (!result.ok) {
      setCustomPresetError(result.error);
      return;
    }
    setCustomPresets(result.nextPresets);
    saveCustomCanvasPresets(result.nextPresets);
    setCustomPresetName("");
    setCustomPresetError(null);
  };

  const handleDeleteCustomPreset = (presetId: string) => {
    if (busyRef.current) return;
    const next = removeCustomCanvasPreset(customPresets, presetId);
    setCustomPresets(next);
    saveCustomCanvasPresets(next);
  };

  const handleSwitchMode = (nextRelative: boolean) => {
    if (nextRelative === relativeMode) return;
    if (nextRelative) {
      setDeltaW(plan.targetWidth - currentWidth);
      setDeltaH(plan.targetHeight - currentHeight);
    } else {
      setTargetWidth(plan.targetWidth);
      setTargetHeight(plan.targetHeight);
    }
    setRelativeMode(nextRelative);
  };

  const handleAbsoluteWidthChange = (raw: number) => {
    if (!Number.isFinite(raw)) return;
    const nextW = Math.max(1, Math.round(raw));
    setTargetWidth(nextW);
    if (aspectLocked) {
      const nextH = clampCanvasDimension(nextW / Math.max(0.01, lockedRatio), currentHeight);
      setTargetHeight(nextH);
    } else {
      setLockedRatio(nextW / Math.max(1, targetHeight));
    }
  };

  const handleAbsoluteHeightChange = (raw: number) => {
    if (!Number.isFinite(raw)) return;
    const nextH = Math.max(1, Math.round(raw));
    setTargetHeight(nextH);
    if (aspectLocked) {
      const nextW = clampCanvasDimension(nextH * Math.max(0.01, lockedRatio), currentWidth);
      setTargetWidth(nextW);
    } else {
      setLockedRatio(targetWidth / Math.max(1, nextH));
    }
  };

  const handleSwapDimensions = () => {
    const nextW = plan.targetHeight;
    const nextH = plan.targetWidth;
    setRelativeMode(false);
    setTargetWidth(nextW);
    setTargetHeight(nextH);
    setDeltaW(nextW - currentWidth);
    setDeltaH(nextH - currentHeight);
    setLockedRatio(nextW / Math.max(1, nextH));
  };

  const handleToggleAspectLock = () => {
    setAspectLocked((prev) => {
      const next = !prev;
      if (next) {
        setLockedRatio(plan.targetWidth / Math.max(1, plan.targetHeight));
      }
      return next;
    });
  };

  const handleApply = async () => {
    if (busyRef.current || isNoopApply) return;
    const epoch = scopeEpochRef.current;
    const runId = applyRunIdRef.current + 1;
    applyRunIdRef.current = runId;
    const isCurrent = () =>
      mountedRef.current &&
      openRef.current &&
      scopeEpochRef.current === epoch &&
      applyRunIdRef.current === runId;

    busyRef.current = true;
    setBusy(true);
    setApplyError(null);
    try {
      if (onApply) {
        await onApply(plan);
      } else {
        await executeApplyCanvasResize(studio, project, plan, { onSetLayerTransform });
      }
      if (isCurrent()) {
        onCloseRef.current();
      }
    } catch (err) {
      if (isCurrent()) {
        setApplyError(
          err instanceof Error ? err.message : "キャンバスサイズの適用に失敗しました。",
        );
      }
    } finally {
      if (isCurrent()) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  };

  // Map normalized [0, 1] boxes into the SVG preview viewport with safe inner margin
  const svgW = 220;
  const svgH = 122;
  const plotPad = 12;
  const plotSize = Math.min(svgW - plotPad * 2, svgH - plotPad * 2);
  const plotLeft = (svgW - plotSize) / 2;
  const plotTop = (svgH - plotSize) / 2;

  const toSvgRect = (box: CanvasResizePlan["oldBox"]) => ({
    x: plotLeft + box.x * plotSize,
    y: plotTop + box.y * plotSize,
    width: Math.max(4, box.width * plotSize),
    height: Math.max(4, box.height * plotSize),
  });

  const oldRect = toSvgRect(plan.oldBox);
  const newRect = toSvgRect(plan.newBox);
  const anchorDotX = oldRect.x + oldRect.width * ax;
  const anchorDotY = oldRect.y + oldRect.height * ay;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-3"
      role="dialog"
      aria-modal="true"
      aria-label="キャンバスサイズ・余白変更"
      data-testid="canvas-size-modal"
      onPointerDown={(event) => {
        backdropGuardRef.current.pointerDown({
          pointerId: event.pointerId,
          button: event.button,
          isBackdropTarget: event.target === event.currentTarget,
        });
      }}
      onPointerUp={(event) => {
        backdropGuardRef.current.pointerUp({
          pointerId: event.pointerId,
          button: event.button,
          isBackdropTarget: event.target === event.currentTarget,
        });
      }}
      onPointerCancel={(event) => {
        backdropGuardRef.current.pointerCancel(event.pointerId);
      }}
      onMouseDown={(event) => {
        backdropMouseDownRef.current =
          event.button === 0 && event.target === event.currentTarget && !busy;
        backdropGuardRef.current.mouseDown({
          button: event.button,
          isBackdropTarget: event.target === event.currentTarget,
        });
      }}
      onMouseUp={(event) => {
        const startedOnBackdrop = backdropMouseDownRef.current;
        backdropMouseDownRef.current = false;
        if (
          startedOnBackdrop &&
          event.button === 0 &&
          event.target === event.currentTarget &&
          !busy
        ) {
          backdropGuardRef.current.mouseUp({
            button: event.button,
            isBackdropTarget: event.target === event.currentTarget,
          });
        } else {
          backdropGuardRef.current.mouseUp({
            button: event.button,
            isBackdropTarget: false,
          });
        }
      }}
    >
      <div
        ref={dialogRef}
        className="relative z-10 flex max-h-[calc(100vh-24px)] w-full max-w-[640px] flex-col overflow-hidden rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[12px] shadow-2xl"
      >
        {/* Header */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-[var(--border-default)] px-3.5 py-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2 font-semibold text-[var(--text-primary)]">
            <Maximize2
              className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]"
              strokeWidth={1.8}
            />
            <span className="truncate">キャンバスサイズ・余白変更</span>
            <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-normal text-[var(--text-secondary)] tabular-nums">
              現在 {currentWidth}×{currentHeight} px (
              {formatCanvasAspectRatio(currentWidth, currentHeight)})
            </span>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (!busy) onClose();
            }}
            aria-label="閉じる"
            className="flex h-6 w-6 items-center justify-center rounded-[3px] border border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="space-y-2.5 overflow-y-auto p-3">
          {/* 1. Curated SNS / Design Presets */}
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                SNS・定番サイズプリセット
              </span>
              <span className="text-[10px] text-[var(--text-muted)] tabular-nums">
                変換後比率 {formatCanvasAspectRatio(plan.targetWidth, plan.targetHeight)}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
              {PHOTO_CANVAS_SIZE_PRESETS.map((preset) => {
                const selected = activePreset?.id === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={busy}
                    data-testid={`canvas-size-preset-${preset.id}`}
                    data-canvas-preset={preset.id}
                    aria-pressed={selected}
                    onClick={() => handleSelectPreset(preset)}
                    className={`flex items-center justify-between gap-1.5 whitespace-nowrap rounded-[3px] border px-2 py-1.5 text-left transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                      selected
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <span className="truncate text-[11px] font-medium">{preset.label}</span>
                    <span
                      className={`shrink-0 text-[10px] tabular-nums ${
                        selected ? "text-[var(--text-secondary)]" : "text-[var(--text-muted)]"
                      }`}
                    >
                      {preset.width}×{preset.height}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Scale Shortcuts & Custom Canvas Presets */}
            <div className="mt-1.5 space-y-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <div className="flex flex-wrap items-center gap-1">
                  <span className="text-[10px] font-medium text-[var(--text-secondary)]">
                    倍率指定:
                  </span>
                  {CANVAS_SCALE_SHORTCUTS.map((pct) => (
                    <button
                      key={pct}
                      type="button"
                      disabled={busy}
                      data-testid={`canvas-size-scale-${pct}`}
                      onClick={() => handleApplyScaleShortcut(pct)}
                      className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] tabular-nums hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      {pct}%
                    </button>
                  ))}
                </div>

                <div className="flex min-w-0 flex-1 items-center justify-end gap-1 sm:max-w-[280px]">
                  <input
                    type="text"
                    disabled={busy}
                    aria-label="カスタムプリセット名"
                    data-testid="canvas-size-custom-name-input"
                    value={customPresetName}
                    onChange={(e) => {
                      setCustomPresetName(e.target.value);
                      if (customPresetError) setCustomPresetError(null);
                    }}
                    onKeyDown={(e) => {
                      if (isImeComposingKeyEvent(e)) return;
                      if (e.key === "Enter") {
                        e.preventDefault();
                        if (!busy) handleSaveCustomPreset();
                      }
                    }}
                    placeholder="現在サイズを保存（例: 記事見出し）"
                    className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  />
                  <button
                    type="button"
                    disabled={busy}
                    data-testid="canvas-size-custom-save-btn"
                    onClick={handleSaveCustomPreset}
                    className="inline-flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <BookmarkPlus className="h-3 w-3 text-[var(--accent-focus)]" />
                    <span>保存</span>
                  </button>
                </div>
              </div>

              {customPresetError && (
                <div
                  data-testid="canvas-size-custom-error"
                  role="alert"
                  className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-0.5 text-[10px] text-[var(--tone-amber-fg)]"
                >
                  {customPresetError}
                </div>
              )}

              {customPresets.length > 0 && (
                <div
                  data-testid="canvas-size-custom-list"
                  className="flex flex-wrap items-center gap-1"
                >
                  {customPresets.map((preset) => (
                    <div
                      key={preset.id}
                      data-testid={`canvas-size-custom-preset-${preset.id}`}
                      className="inline-flex items-center overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)]"
                    >
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleSelectPreset(preset)}
                        className="flex items-center gap-1 border border-transparent px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                      >
                        <span className="max-w-[140px] truncate font-medium">{preset.label}</span>
                        <span className="text-[10px] text-[var(--text-muted)] tabular-nums">
                          {preset.width}×{preset.height}
                        </span>
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        data-testid={`canvas-size-custom-delete-${preset.id}`}
                        aria-label={`${preset.label} を削除`}
                        onClick={() => handleDeleteCustomPreset(preset.id)}
                        className="flex h-full items-center border border-transparent border-l-[var(--border-subtle)] px-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                      >
                        <Trash2 className="h-2.5 w-2.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* 2. Mode Toggle + Numeric Dimensions + Lock + Swap */}
          <div className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2.5">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <fieldset
                className="m-0 inline-flex items-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5"
                aria-label="サイズ入力モード"
              >
                <button
                  type="button"
                  disabled={busy}
                  data-testid="canvas-size-mode-absolute"
                  aria-pressed={!relativeMode}
                  onClick={() => handleSwitchMode(false)}
                  className={`whitespace-nowrap rounded-[2px] px-2 py-0.5 text-[10px] font-medium disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                    !relativeMode
                      ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  絶対サイズ (px)
                </button>
                <button
                  type="button"
                  disabled={busy}
                  data-testid="canvas-size-mode-relative"
                  aria-pressed={relativeMode}
                  onClick={() => handleSwitchMode(true)}
                  className={`whitespace-nowrap rounded-[2px] px-2 py-0.5 text-[10px] font-medium disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                    relativeMode
                      ? "bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  余白追加 (±px)
                </button>
              </fieldset>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  data-testid="canvas-size-aspect-lock"
                  aria-pressed={aspectLocked}
                  disabled={busy || relativeMode}
                  onClick={handleToggleAspectLock}
                  className={`inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border px-2 text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                    aspectLocked
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {aspectLocked ? (
                    <Lock className="h-3 w-3 text-[var(--accent-focus)]" />
                  ) : (
                    <Unlock className="h-3 w-3" />
                  )}
                  <span>縦横比を維持</span>
                </button>

                <button
                  type="button"
                  disabled={busy}
                  data-testid="canvas-size-swap"
                  onClick={handleSwapDimensions}
                  className="inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <ArrowLeftRight className="h-3 w-3" />
                  <span>縦横入替</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {relativeMode ? (
                <>
                  <label className="flex min-w-0 items-center justify-between gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1">
                    <span className="whitespace-nowrap text-[10px] text-[var(--text-secondary)]">
                      幅の増減 (±px)
                    </span>
                    <input
                      type="number"
                      disabled={busy}
                      aria-label="幅の増減"
                      data-testid="canvas-size-delta-width"
                      min={-(currentWidth - MIN_CANVAS_SIZE_PX)}
                      max={MAX_CANVAS_SIZE_PX - currentWidth}
                      value={deltaW}
                      onKeyDown={(e) => {
                        if (isImeComposingKeyEvent(e)) return;
                        if (e.key === "Enter") {
                          e.preventDefault();
                          e.currentTarget.blur();
                        }
                      }}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        if (Number.isFinite(v)) setDeltaW(Math.round(v));
                      }}
                      className="w-20 min-w-0 bg-transparent text-right text-[11px] font-medium text-[var(--text-primary)] tabular-nums outline-none disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    />
                  </label>
                  <label className="flex min-w-0 items-center justify-between gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1">
                    <span className="whitespace-nowrap text-[10px] text-[var(--text-secondary)]">
                      高さの増減 (±px)
                    </span>
                    <input
                      type="number"
                      disabled={busy}
                      aria-label="高さの増減"
                      data-testid="canvas-size-delta-height"
                      min={-(currentHeight - MIN_CANVAS_SIZE_PX)}
                      max={MAX_CANVAS_SIZE_PX - currentHeight}
                      value={deltaH}
                      onKeyDown={(e) => {
                        if (isImeComposingKeyEvent(e)) return;
                        if (e.key === "Enter") {
                          e.preventDefault();
                          e.currentTarget.blur();
                        }
                      }}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        if (Number.isFinite(v)) setDeltaH(Math.round(v));
                      }}
                      className="w-20 min-w-0 bg-transparent text-right text-[11px] font-medium text-[var(--text-primary)] tabular-nums outline-none disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    />
                  </label>
                </>
              ) : (
                <>
                  <label className="flex min-w-0 items-center justify-between gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1">
                    <span className="whitespace-nowrap text-[10px] text-[var(--text-secondary)]">
                      幅 (px)
                    </span>
                    <input
                      type="number"
                      disabled={busy}
                      aria-label="キャンバス幅"
                      data-testid="canvas-size-width-input"
                      min={MIN_CANVAS_SIZE_PX}
                      max={MAX_CANVAS_SIZE_PX}
                      value={targetWidth}
                      onKeyDown={(e) => {
                        if (isImeComposingKeyEvent(e)) return;
                        if (e.key === "Enter") {
                          e.preventDefault();
                          e.currentTarget.blur();
                        }
                      }}
                      onChange={(e) => handleAbsoluteWidthChange(Number(e.target.value))}
                      className="w-20 min-w-0 bg-transparent text-right text-[11px] font-medium text-[var(--text-primary)] tabular-nums outline-none disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    />
                  </label>
                  <label className="flex min-w-0 items-center justify-between gap-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1">
                    <span className="whitespace-nowrap text-[10px] text-[var(--text-secondary)]">
                      高さ (px)
                    </span>
                    <input
                      type="number"
                      disabled={busy}
                      aria-label="キャンバス高さ"
                      data-testid="canvas-size-height-input"
                      min={MIN_CANVAS_SIZE_PX}
                      max={MAX_CANVAS_SIZE_PX}
                      value={targetHeight}
                      onKeyDown={(e) => {
                        if (isImeComposingKeyEvent(e)) return;
                        if (e.key === "Enter") {
                          e.preventDefault();
                          e.currentTarget.blur();
                        }
                      }}
                      onChange={(e) => handleAbsoluteHeightChange(Number(e.target.value))}
                      className="w-20 min-w-0 bg-transparent text-right text-[11px] font-medium text-[var(--text-primary)] tabular-nums outline-none disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    />
                  </label>
                </>
              )}
            </div>
          </div>

          {/* 3. 9-Point Anchor Grid + Live SVG Before/After Bounds Preview */}
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[196px_1fr]">
            {/* 9-Point Anchor Grid */}
            <div className="flex flex-col justify-between rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2.5">
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                  9点基準位置
                </span>
                <span
                  data-testid="canvas-anchor-label"
                  className="rounded-[2px] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)]"
                >
                  {anchorMeta.label}
                </span>
              </div>

              <fieldset
                className="mx-auto grid w-[132px] grid-cols-3 gap-1 border-0 p-0"
                aria-label="9点基準アンカー"
              >
                {anchorArrows.map((cell) => (
                  <button
                    key={cell.id}
                    type="button"
                    disabled={busy}
                    data-testid={`canvas-anchor-${cell.id}`}
                    data-canvas-anchor={cell.id}
                    aria-label={`基準位置: ${cell.label}`}
                    aria-pressed={cell.isAnchor}
                    title={`基準位置: ${cell.label}`}
                    onClick={() => setAnchor(cell.id)}
                    className={`flex h-[36px] items-center justify-center rounded-[3px] border transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                      cell.isAnchor
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {renderAnchorCellGlyph(cell)}
                  </button>
                ))}
              </fieldset>

              <div
                data-testid="canvas-offset-readout"
                className="mt-2 text-center text-[10px] text-[var(--text-muted)] tabular-nums"
              >
                移動量 X:{formatSignedPx(plan.offsetX)} / Y:{formatSignedPx(plan.offsetY)} px
              </div>
            </div>

            {/* Live Before/After Bounds Preview Diagram */}
            <div className="flex flex-col justify-between rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2.5">
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                  変更前後の領域図
                </span>
                <span
                  data-testid="canvas-size-dimension-summary"
                  className="text-[10px] font-medium text-[var(--text-primary)] tabular-nums"
                >
                  現在 {plan.currentWidth}×{plan.currentHeight} → 変更後 {plan.targetWidth}×
                  {plan.targetHeight}
                </span>
              </div>

              <div className="flex items-center justify-center rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1">
                <svg
                  data-testid="canvas-size-preview-svg"
                  viewBox={`0 0 ${svgW} ${svgH}`}
                  className="h-[116px] w-full max-w-[240px]"
                  role="img"
                  aria-label={`キャンバスサイズ変更プレビュー: 現在 ${plan.currentWidth}×${plan.currentHeight} から 変更後 ${plan.targetWidth}×${plan.targetHeight}`}
                >
                  <defs>
                    <pattern
                      id="canvas-size-checker"
                      width="8"
                      height="8"
                      patternUnits="userSpaceOnUse"
                    >
                      <rect width="8" height="8" fill="#1c1f26" />
                      <rect width="4" height="4" fill="#2a2f3a" />
                      <rect x="4" y="4" width="4" height="4" fill="#2a2f3a" />
                    </pattern>
                    <linearGradient id="canvas-size-blur-grad" x1="0" y1="0" x2="1" y2="1">
                      <stop offset="0%" stopColor="#3b82f6" stopOpacity="0.38" />
                      <stop offset="50%" stopColor="#6366f1" stopOpacity="0.28" />
                      <stop offset="100%" stopColor="#1e293b" stopOpacity="0.55" />
                    </linearGradient>
                  </defs>

                  {/* Target / New Canvas Rect */}
                  <rect
                    data-testid="canvas-preview-new-box"
                    x={newRect.x}
                    y={newRect.y}
                    width={newRect.width}
                    height={newRect.height}
                    rx={2}
                    fill={
                      fillMode === "transparent"
                        ? "url(#canvas-size-checker)"
                        : fillMode === "blur_fit"
                          ? "url(#canvas-size-blur-grad)"
                          : plan.fillHex
                    }
                    stroke="#4b8df8"
                    strokeWidth="1.6"
                  />

                  {/* Original / Old Canvas Rect (dual dark+light dashed border stays visible on white, black, transparent, and blur fills) */}
                  <rect
                    x={oldRect.x}
                    y={oldRect.y}
                    width={oldRect.width}
                    height={oldRect.height}
                    rx={1.5}
                    fill="rgba(15, 23, 42, 0.08)"
                    stroke="#0f172a"
                    strokeOpacity="0.85"
                    strokeWidth="2.2"
                    strokeDasharray="4 2.5"
                  />
                  <rect
                    data-testid="canvas-preview-old-box"
                    x={oldRect.x}
                    y={oldRect.y}
                    width={oldRect.width}
                    height={oldRect.height}
                    rx={1.5}
                    fill="none"
                    stroke="#f8fafc"
                    strokeWidth="1.1"
                    strokeDasharray="4 2.5"
                  />

                  {/* Anchor Pin */}
                  <circle
                    cx={anchorDotX}
                    cy={anchorDotY}
                    r="3.2"
                    fill="#4b8df8"
                    stroke="#111318"
                    strokeWidth="1.2"
                  />
                </svg>
              </div>

              <div className="mt-1.5 flex items-center justify-between text-[10px] text-[var(--text-muted)]">
                <span className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1">
                    <span className="inline-block h-2 w-3 border border-dashed border-[var(--text-secondary)]" />
                    現在
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="inline-block h-2 w-3 border border-[var(--accent-focus)]" />
                    変更後
                  </span>
                </span>
                <span className="tabular-nums">
                  差分 {formatSignedPx(plan.deltaWidth)}×{formatSignedPx(plan.deltaHeight)} px
                </span>
              </div>

              {plan.willCrop && (
                <div
                  data-testid="canvas-size-crop-warning"
                  role="alert"
                  className="mt-1.5 flex items-start gap-1.5 rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1 text-[10px] leading-snug text-[var(--tone-amber-fg)]"
                >
                  <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-[var(--tone-amber-fg)]" />
                  <span>
                    サイズ縮小により外側の領域が切り抜かれます（各レイヤーの位置は基準点に合わせて保持）
                  </span>
                </div>
              )}
            </div>
          </div>

          {/* 4. Extension Fill Background Selector */}
          <div className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2.5">
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                余白の背景埋め
              </span>
              {fillMode === "solid" && (
                <div className="flex items-center gap-1.5">
                  <input
                    type="color"
                    disabled={busy}
                    aria-label="余白の塗りつぶし色"
                    data-testid="canvas-fill-color-picker"
                    value={plan.fillHex}
                    onChange={(e) => {
                      if (busyRef.current) return;
                      setFillHex(normalizeCanvasFillHex(e.target.value));
                    }}
                    className="h-4 w-5 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:opacity-100"
                  />
                  <span className="font-mono text-[10px] text-[var(--text-primary)] tabular-nums">
                    {plan.fillHex}
                  </span>
                  <div className="flex items-center gap-1">
                    {CANVAS_SOLID_QUICK_SWATCHES.map((hex) => (
                      <button
                        key={hex}
                        type="button"
                        disabled={busy}
                        aria-label={`背景色 ${hex}`}
                        onClick={() => {
                          if (busyRef.current) return;
                          setFillHex(hex);
                        }}
                        className={`h-3.5 w-3.5 rounded-[2px] border disabled:cursor-not-allowed disabled:opacity-100 ${
                          plan.fillHex === hex
                            ? "border-[var(--accent-focus)] ring-1 ring-[var(--accent-focus)]"
                            : "border-[var(--border-default)]"
                        }`}
                        style={{ backgroundColor: hex }}
                      />
                    ))}
                  </div>
                </div>
              )}
            </div>

            <fieldset
              className="m-0 grid grid-cols-1 gap-1.5 border-0 p-0 sm:grid-cols-3"
              aria-label="余白の埋め方"
            >
              {CANVAS_FILL_MODE_OPTIONS.map((option) => {
                const selected = fillMode === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    disabled={busy}
                    data-testid={`canvas-fill-${option.id}`}
                    data-canvas-fill={option.id}
                    aria-pressed={selected}
                    onClick={() => setFillMode(option.id)}
                    className={`flex flex-col items-start rounded-[3px] border px-2 py-1.5 text-left transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                      selected
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <span className="whitespace-nowrap text-[11px] font-medium">
                      {option.label}
                    </span>
                    <span className="mt-0.5 text-[10px] leading-tight text-[var(--text-muted)]">
                      {option.description}
                    </span>
                  </button>
                );
              })}
            </fieldset>
          </div>
          {applyError && (
            <div
              role="alert"
              data-testid="canvas-size-apply-error"
              className="rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2.5 py-1.5 text-[11px] text-[var(--btn-danger-fg)]"
            >
              {applyError}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--border-default)] px-3.5 py-2">
          <span className="min-w-0 text-[10px] text-[var(--text-muted)] tabular-nums">
            {isNoopApply
              ? "現在の設定と同じため変更はありません"
              : unlockedLayerCount > 0
                ? `既存レイヤー ${unlockedLayerCount} 件を基準位置に合わせてオフセット`
                : "キャンバス解像度と背景設定を更新"}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                if (!busy) onClose();
              }}
              className="whitespace-nowrap rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              キャンセル
            </button>
            <button
              type="button"
              data-testid="canvas-size-apply-button"
              disabled={busy || isNoopApply}
              onClick={() => void handleApply()}
              className="whitespace-nowrap rounded-[3px] border border-transparent bg-[var(--accent-focus)] px-3.5 py-1 text-[11px] font-medium text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              {busy ? "適用中..." : "サイズを適用"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
