import {
  AlertTriangle,
  ArrowLeftRight,
  BookmarkPlus,
  Copy,
  Download,
  FileJson,
  Lock,
  Maximize2,
  Redo2,
  Search,
  Star,
  Trash2,
  Undo2,
  Unlock,
  Upload,
  X,
} from "lucide-react";
import { type ChangeEvent, useEffect, useMemo, useRef, useState } from "react";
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
  MAX_CANVAS_SIZE_PX,
  MIN_CANVAS_SIZE_PX,
  normalizeCanvasFillHex,
  PHOTO_CANVAS_SIZE_PRESETS,
} from "./canvasSizeEngine";
import {
  CANVAS_SIZE_HISTORY_MAX,
  type CanvasSizeCustomSpec,
  type CanvasSizeDraftState,
  type CanvasSizeHistoryState,
  type CanvasSizeImportConflictPolicy,
  type CanvasSizeSnapshot,
  computeCanvasSizeDiff,
  createCanvasSizeHistory,
  createCanvasSizeSpec,
  filterCanvasSizeSpecs,
  formatCanvasSizePackJson,
  formatCanvasSizePlanCsv,
  formatCanvasSizePlanMarkdown,
  getFillModeLabel,
  importCanvasSizePackJson,
  loadCanvasSizeSpecs,
  pushCanvasSizeHistory,
  redoCanvasSizeHistory,
  removeCanvasSizeSpec,
  saveCanvasSizeSpecs,
  toggleCanvasSizeSpecFavorite,
  undoCanvasSizeHistory,
} from "./canvasSizePresetStore";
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
        className="inline-block h-2.5 w-2.5 rounded-[2px] bg-[var(--accent-focus)] ring-2 ring-[var(--accent-tint)]"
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

type ShareExportFormat = "markdown" | "csv" | "json";

function triggerTextDownload(content: string, filename: string, mimeType: string): void {
  if (typeof document === "undefined" || typeof URL === "undefined") return;
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function makeInitialDraft(params: {
  currentWidth: number;
  currentHeight: number;
  anchor: CanvasAnchor;
  fillMode: CanvasExtensionFillMode;
  fillHex: string;
  relativeMode: boolean;
}): CanvasSizeDraftState {
  return {
    relativeMode: params.relativeMode,
    targetWidth: params.currentWidth,
    targetHeight: params.currentHeight,
    deltaW: 0,
    deltaH: 0,
    aspectLocked: false,
    anchor: params.anchor,
    fillMode: params.fillMode,
    fillHex: params.fillHex,
  };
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
  const [customPresets, setCustomPresets] = useState<CanvasSizeCustomSpec[]>(
    () => loadCanvasSizeSpecs().specs,
  );
  const [storageNotice, setStorageNotice] = useState<string | null>(() => {
    const loaded = loadCanvasSizeSpecs();
    if (loaded.storageCorrupt) {
      return "保存されていた独自規格データが破損していたため、初期状態で読み込みました。";
    }
    if (loaded.recoveredCorruptCount > 0) {
      return `破損・範囲外の独自規格 ${loaded.recoveredCorruptCount} 件を除外して復旧しました。`;
    }
    return null;
  });
  const [customPresetName, setCustomPresetName] = useState<string>("");
  const [customPresetMemo, setCustomPresetMemo] = useState<string>("");
  const [customPresetError, setCustomPresetError] = useState<string | null>(null);
  const [specsDrawerOpen, setSpecsDrawerOpen] = useState<boolean>(false);
  const [specsQuery, setSpecsQuery] = useState<string>("");
  const [shareDrawerOpen, setShareDrawerOpen] = useState<boolean>(false);
  const [shareFormat, setShareFormat] = useState<ShareExportFormat>("markdown");
  const [conflictPolicy, setConflictPolicy] = useState<CanvasSizeImportConflictPolicy>("skip");
  const [importText, setImportText] = useState<string>("");
  const [shareNotice, setShareNotice] = useState<{
    kind: "ok" | "error";
    text: string;
  } | null>(null);
  const [snapshotA, setSnapshotA] = useState<CanvasSizeSnapshot | null>(null);
  const [snapshotB, setSnapshotB] = useState<CanvasSizeSnapshot | null>(null);
  const [history, setHistory] = useState<CanvasSizeHistoryState>(() =>
    createCanvasSizeHistory(
      makeInitialDraft({
        currentWidth,
        currentHeight,
        anchor: initialAnchor,
        fillMode: defaultFillMode,
        fillHex: defaultFillHex,
        relativeMode: initialRelativeMode,
      }),
    ),
  );
  const importFileRef = useRef<HTMLInputElement | null>(null);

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
    setCustomPresetMemo("");
    setCustomPresetError(null);
    setSpecsDrawerOpen(false);
    setSpecsQuery("");
    setShareDrawerOpen(false);
    setImportText("");
    setShareNotice(null);
    backdropGuardRef.current.reset();
  }, [scopeKey]);

  useEffect(() => {
    if (!open || busyRef.current) return;
    const saved = resolveProjectCanvasExtensionFill(getPhotoProState(), project?.id);
    const resolvedFillMode = initialFillMode ?? saved?.mode ?? "solid";
    const resolvedFillHex = normalizeCanvasFillHex(
      saved?.fillHex ?? project?.canvas.backgroundHex,
      DEFAULT_CANVAS_FILL_HEX,
    );
    setRelativeMode(initialRelativeMode);
    setTargetWidth(currentWidth);
    setTargetHeight(currentHeight);
    setDeltaW(0);
    setDeltaH(0);
    setAspectLocked(false);
    setLockedRatio(currentWidth / Math.max(1, currentHeight));
    setAnchor(initialAnchor);
    setFillMode(resolvedFillMode);
    setFillHex(resolvedFillHex);
    setHistory(
      createCanvasSizeHistory(
        makeInitialDraft({
          currentWidth,
          currentHeight,
          anchor: initialAnchor,
          fillMode: resolvedFillMode,
          fillHex: resolvedFillHex,
          relativeMode: initialRelativeMode,
        }),
      ),
    );
    setSnapshotA(null);
    setSnapshotB(null);
    const loaded = loadCanvasSizeSpecs();
    setCustomPresets(loaded.specs);
    if (loaded.storageCorrupt) {
      setStorageNotice(
        "保存されていた独自規格データが破損していたため、初期状態で読み込みました。",
      );
    } else if (loaded.recoveredCorruptCount > 0) {
      setStorageNotice(
        `破損・範囲外の独自規格 ${loaded.recoveredCorruptCount} 件を除外して復旧しました。`,
      );
    } else {
      setStorageNotice(null);
    }
    setCustomPresetName("");
    setCustomPresetMemo("");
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

  const filteredSpecs = useMemo(
    () => filterCanvasSizeSpecs(customPresets, specsQuery),
    [customPresets, specsQuery],
  );

  const abDiff = useMemo(() => computeCanvasSizeDiff(snapshotA, snapshotB), [snapshotA, snapshotB]);

  const sharePreview = useMemo(() => {
    if (shareFormat === "markdown") {
      return formatCanvasSizePlanMarkdown(plan, customPresets);
    }
    if (shareFormat === "csv") {
      return formatCanvasSizePlanCsv(plan, customPresets);
    }
    const packed = formatCanvasSizePackJson(customPresets);
    return packed.ok ? packed.json : (packed.error ?? "");
  }, [shareFormat, plan, customPresets]);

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
  const canUndo = history.index > 0;
  const canRedo = history.index < history.entries.length - 1;

  const currentDraft = (): CanvasSizeDraftState => ({
    relativeMode,
    targetWidth,
    targetHeight,
    deltaW,
    deltaH,
    aspectLocked,
    anchor,
    fillMode,
    fillHex,
  });

  const applyDraftWithoutHistory = (draft: CanvasSizeDraftState) => {
    setRelativeMode(draft.relativeMode);
    setTargetWidth(draft.targetWidth);
    setTargetHeight(draft.targetHeight);
    setDeltaW(draft.deltaW);
    setDeltaH(draft.deltaH);
    setAspectLocked(draft.aspectLocked);
    setAnchor(draft.anchor);
    setFillMode(draft.fillMode);
    setFillHex(draft.fillHex);
    setLockedRatio(draft.targetWidth / Math.max(1, draft.targetHeight));
  };

  const commitDraftPatch = (patch: Partial<CanvasSizeDraftState>) => {
    const nextDraft: CanvasSizeDraftState = { ...currentDraft(), ...patch };
    applyDraftWithoutHistory(nextDraft);
    setHistory((prev) => pushCanvasSizeHistory(prev, nextDraft));
  };

  const handleUndo = () => {
    if (busyRef.current || !canUndo) return;
    const nextHistory = undoCanvasSizeHistory(history);
    const entry = nextHistory.entries[nextHistory.index];
    if (!entry) return;
    setHistory(nextHistory);
    applyDraftWithoutHistory(entry);
  };

  const handleRedo = () => {
    if (busyRef.current || !canRedo) return;
    const nextHistory = redoCanvasSizeHistory(history);
    const entry = nextHistory.entries[nextHistory.index];
    if (!entry) return;
    setHistory(nextHistory);
    applyDraftWithoutHistory(entry);
  };

  const captureSnapshot = (): CanvasSizeSnapshot => ({
    width: plan.targetWidth,
    height: plan.targetHeight,
    relativeMode,
    deltaW: plan.deltaWidth,
    deltaH: plan.deltaHeight,
    aspectLocked,
    anchor,
    fillMode,
    fillHex: plan.fillHex,
  });

  const handleApplySnapshot = (snap: CanvasSizeSnapshot | null) => {
    if (busyRef.current || !snap) return;
    commitDraftPatch({
      relativeMode: false,
      targetWidth: snap.width,
      targetHeight: snap.height,
      deltaW: snap.width - currentWidth,
      deltaH: snap.height - currentHeight,
      aspectLocked: snap.aspectLocked,
      anchor: snap.anchor,
      fillMode: snap.fillMode,
      fillHex: snap.fillHex,
    });
  };

  const handleSelectPreset = (preset: Pick<CanvasSizePreset, "width" | "height">) => {
    if (busyRef.current) return;
    commitDraftPatch({
      relativeMode: false,
      targetWidth: preset.width,
      targetHeight: preset.height,
      deltaW: preset.width - currentWidth,
      deltaH: preset.height - currentHeight,
    });
  };

  const handleApplyCustomSpec = (spec: CanvasSizeCustomSpec) => {
    if (busyRef.current) return;
    if (spec.hasExtendedSpec) {
      commitDraftPatch({
        relativeMode: false,
        targetWidth: spec.width,
        targetHeight: spec.height,
        deltaW: spec.width - currentWidth,
        deltaH: spec.height - currentHeight,
        anchor: spec.anchor,
        fillMode: spec.fillMode,
        fillHex: spec.fillHex,
      });
    } else {
      handleSelectPreset(spec);
    }
  };

  const handleApplyScaleShortcut = (scalePct: number) => {
    if (busyRef.current) return;
    const scaled = computeScaledCanvasDimensions(currentWidth, currentHeight, scalePct);
    commitDraftPatch({
      relativeMode: false,
      targetWidth: scaled.width,
      targetHeight: scaled.height,
      deltaW: scaled.width - currentWidth,
      deltaH: scaled.height - currentHeight,
    });
  };

  const handleSaveCustomPreset = () => {
    if (busyRef.current) return;
    const result = createCanvasSizeSpec(
      {
        label: customPresetName,
        memo: customPresetMemo,
        width: plan.targetWidth,
        height: plan.targetHeight,
        anchor,
        fillMode,
        fillHex: plan.fillHex,
      },
      customPresets,
    );
    if (!result.ok) {
      setCustomPresetError(result.error);
      return;
    }
    setCustomPresets(result.nextSpecs);
    saveCanvasSizeSpecs(result.nextSpecs);
    setCustomPresetName("");
    setCustomPresetMemo("");
    setCustomPresetError(null);
  };

  const handleToggleFavoriteSpec = (specId: string) => {
    if (busyRef.current) return;
    const next = toggleCanvasSizeSpecFavorite(customPresets, specId);
    setCustomPresets(next);
    saveCanvasSizeSpecs(next);
  };

  const handleDeleteCustomPreset = (presetId: string) => {
    if (busyRef.current) return;
    const next = removeCanvasSizeSpec(customPresets, presetId);
    setCustomPresets(next);
    saveCanvasSizeSpecs(next);
  };

  const handleCopySharePreview = async () => {
    if (busyRef.current) return;
    if (shareFormat === "json" && customPresets.length === 0) {
      setShareNotice({
        kind: "error",
        text: "保存済みの独自規格が0件のためJSONコピーはできません。",
      });
      return;
    }
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(sharePreview);
      }
      setShareNotice({ kind: "ok", text: "プレビュー内容をコピーしました。" });
    } catch {
      setShareNotice({
        kind: "error",
        text: "クリップボードへのコピーに失敗しました。プレビュー欄から手動でコピーしてください。",
      });
    }
  };

  const handleDownloadSharePreview = () => {
    if (busyRef.current) return;
    if (shareFormat === "markdown") {
      const md = formatCanvasSizePlanMarkdown(plan, customPresets);
      triggerTextDownload(md, "canvas-size-spec.md", "text/markdown;charset=utf-8");
      setShareNotice({ kind: "ok", text: "仕様書（Markdown）を書き出しました。" });
      return;
    }
    if (shareFormat === "csv") {
      const csv = formatCanvasSizePlanCsv(plan, customPresets);
      triggerTextDownload(csv, "canvas-size-spec.csv", "text/csv;charset=utf-8");
      setShareNotice({ kind: "ok", text: "仕様書（CSV）を書き出しました。" });
      return;
    }
    const packed = formatCanvasSizePackJson(customPresets);
    if (!packed.ok) {
      setShareNotice({
        kind: "error",
        text: packed.error ?? "保存済みの独自規格が0件のためJSON書き出しはできません。",
      });
      return;
    }
    triggerTextDownload(packed.json, "canvas-size-pack.json", "application/json;charset=utf-8");
    setShareNotice({ kind: "ok", text: "独自規格パック（JSON）を書き出しました。" });
  };

  const handleImportJson = () => {
    if (busyRef.current) return;
    const result = importCanvasSizePackJson(importText, customPresets, conflictPolicy);
    if (!result.ok) {
      setShareNotice({ kind: "error", text: result.error ?? "JSON取り込みに失敗しました。" });
      return;
    }
    setCustomPresets(result.nextSpecs);
    saveCanvasSizeSpecs(result.nextSpecs);
    const { added, overwritten, renamed, skipped, rejected } = result.summary;
    setShareNotice({
      kind: "ok",
      text: `取り込み完了: 追加 ${added} / 上書き ${overwritten} / 別名 ${renamed} / スキップ ${skipped} / 除外 ${rejected}`,
    });
    setImportText("");
  };

  const handleImportFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setImportText(reader.result);
        setShareNotice({ kind: "ok", text: `ファイル「${file.name}」を読み込みました。` });
      }
    };
    reader.onerror = () => {
      setShareNotice({ kind: "error", text: "ファイルの読み込みに失敗しました。" });
    };
    reader.readAsText(file, "utf-8");
    event.target.value = "";
  };

  const handleSwitchMode = (nextRelative: boolean) => {
    if (nextRelative === relativeMode) return;
    if (nextRelative) {
      commitDraftPatch({
        relativeMode: true,
        deltaW: plan.targetWidth - currentWidth,
        deltaH: plan.targetHeight - currentHeight,
      });
    } else {
      commitDraftPatch({
        relativeMode: false,
        targetWidth: plan.targetWidth,
        targetHeight: plan.targetHeight,
      });
    }
  };

  const handleAbsoluteWidthChange = (raw: number) => {
    if (!Number.isFinite(raw)) return;
    const nextW = Math.max(1, Math.round(raw));
    if (aspectLocked) {
      const nextH = clampCanvasDimension(nextW / Math.max(0.01, lockedRatio), currentHeight);
      commitDraftPatch({ targetWidth: nextW, targetHeight: nextH });
    } else {
      commitDraftPatch({ targetWidth: nextW });
    }
  };

  const handleAbsoluteHeightChange = (raw: number) => {
    if (!Number.isFinite(raw)) return;
    const nextH = Math.max(1, Math.round(raw));
    if (aspectLocked) {
      const nextW = clampCanvasDimension(nextH * Math.max(0.01, lockedRatio), currentWidth);
      commitDraftPatch({ targetWidth: nextW, targetHeight: nextH });
    } else {
      commitDraftPatch({ targetHeight: nextH });
    }
  };

  const handleSwapDimensions = () => {
    const nextW = plan.targetHeight;
    const nextH = plan.targetWidth;
    commitDraftPatch({
      relativeMode: false,
      targetWidth: nextW,
      targetHeight: nextH,
      deltaW: nextW - currentWidth,
      deltaH: nextH - currentHeight,
    });
  };

  const handleToggleAspectLock = () => {
    const next = !aspectLocked;
    commitDraftPatch({ aspectLocked: next });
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
        className="relative z-10 flex max-h-[calc(100vh-24px)] w-full max-w-[680px] flex-col overflow-hidden rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[12px] shadow-2xl"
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

        {/* Dedicated 1-Row Operations Toolbar: History / A-B Compare / Drawers */}
        <div
          data-testid="canvas-size-ops-toolbar"
          className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-1.5"
        >
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              data-testid="canvas-size-undo-btn"
              disabled={busy || !canUndo}
              onClick={handleUndo}
              title="1つ前の設定に戻す"
              className="inline-flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Undo2 className="h-3 w-3" />
              <span>戻す</span>
            </button>
            <button
              type="button"
              data-testid="canvas-size-redo-btn"
              disabled={busy || !canRedo}
              onClick={handleRedo}
              title="戻した設定をやり直す"
              className="inline-flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Redo2 className="h-3 w-3" />
              <span>進む</span>
            </button>
            <span
              data-testid="canvas-size-history-count"
              className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] tabular-nums"
            >
              履歴 {history.index + 1}/{CANVAS_SIZE_HISTORY_MAX}
            </span>

            <span className="mx-0.5 h-3.5 w-px bg-[var(--border-default)]" aria-hidden="true" />

            <button
              type="button"
              data-testid="canvas-size-record-a-btn"
              disabled={busy}
              onClick={() => setSnapshotA(captureSnapshot())}
              className="inline-flex h-[22px] items-center whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              案A記録
            </button>
            {snapshotA && (
              <button
                type="button"
                data-testid="canvas-size-apply-a-btn"
                disabled={busy}
                onClick={() => handleApplySnapshot(snapshotA)}
                className="inline-flex h-[22px] items-center whitespace-nowrap rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 text-[10px] font-medium text-[var(--tone-blue-fg)] hover:bg-[var(--tone-blue-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                案A
              </button>
            )}
            <button
              type="button"
              data-testid="canvas-size-record-b-btn"
              disabled={busy}
              onClick={() => setSnapshotB(captureSnapshot())}
              className="inline-flex h-[22px] items-center whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              案B記録
            </button>
            {snapshotB && (
              <button
                type="button"
                data-testid="canvas-size-apply-b-btn"
                disabled={busy}
                onClick={() => handleApplySnapshot(snapshotB)}
                className="inline-flex h-[22px] items-center whitespace-nowrap rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 text-[10px] font-medium text-[var(--tone-emerald-fg)] hover:bg-[var(--tone-emerald-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                案B
              </button>
            )}
            {snapshotA && snapshotB && (
              <span
                data-testid="canvas-size-ab-diff"
                title={`案A→案B 寸法差 ${abDiff.dimensionLabel}`}
                className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tone-amber-fg)] tabular-nums"
              >
                差分 {abDiff.count}項目 ({abDiff.dimensionLabel})
              </span>
            )}
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="canvas-size-specs-toggle"
              aria-expanded={specsDrawerOpen}
              disabled={busy}
              onClick={() => setSpecsDrawerOpen((prev) => !prev)}
              className={`inline-flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border px-2 text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                specsDrawerOpen
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Star className="h-3 w-3" />
              <span>独自規格 ({customPresets.length})</span>
            </button>
            <button
              type="button"
              data-testid="canvas-size-share-toggle"
              aria-expanded={shareDrawerOpen}
              disabled={busy}
              onClick={() => setShareDrawerOpen((prev) => !prev)}
              className={`inline-flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border px-2 text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                shareDrawerOpen
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <FileJson className="h-3 w-3" />
              <span>仕様・共有</span>
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="space-y-2.5 overflow-y-auto p-3">
          {storageNotice && (
            <div
              role="status"
              data-testid="canvas-size-storage-notice"
              className="flex items-center justify-between gap-2 rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2.5 py-1 text-[10px] text-[var(--tone-amber-fg)]"
            >
              <span>{storageNotice}</span>
              <button
                type="button"
                onClick={() => setStorageNotice(null)}
                className="shrink-0 underline"
              >
                閉じる
              </button>
            </div>
          )}

          {/* Collapsible Custom Specs Manager Drawer */}
          {specsDrawerOpen && (
            <div
              data-testid="canvas-size-specs-drawer"
              className="space-y-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="text-[11px] font-medium text-[var(--text-primary)]">
                  独自規格管理（メモ・検索・★先頭固定）
                </span>
                <label className="flex min-w-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5">
                  <Search className="h-3 w-3 shrink-0 text-[var(--text-secondary)]" />
                  <input
                    type="search"
                    aria-label="独自規格を検索"
                    data-testid="canvas-size-specs-search"
                    value={specsQuery}
                    onChange={(e) => setSpecsQuery(e.target.value)}
                    placeholder="名前・メモ・寸法で検索"
                    className="w-44 min-w-0 bg-transparent text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none"
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-[1fr_1.4fr_auto]">
                <input
                  type="text"
                  disabled={busy}
                  aria-label="独自規格名（詳細）"
                  data-testid="canvas-size-spec-name-input"
                  value={customPresetName}
                  onChange={(e) => {
                    setCustomPresetName(e.target.value);
                    if (customPresetError) setCustomPresetError(null);
                  }}
                  placeholder="規格名（例: LPメインバナー）"
                  className="h-[24px] min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                />
                <input
                  type="text"
                  disabled={busy}
                  aria-label="独自規格メモ"
                  data-testid="canvas-size-spec-memo-input"
                  value={customPresetMemo}
                  onChange={(e) => setCustomPresetMemo(e.target.value)}
                  onKeyDown={(e) => {
                    if (isImeComposingKeyEvent(e)) return;
                    if (e.key === "Enter") {
                      e.preventDefault();
                      if (!busy) handleSaveCustomPreset();
                    }
                  }}
                  placeholder="用途メモ（任意: 例 上部余白広め）"
                  className="h-[24px] min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                />
                <button
                  type="button"
                  disabled={busy}
                  data-testid="canvas-size-spec-save-btn"
                  onClick={handleSaveCustomPreset}
                  className="inline-flex h-[24px] shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <BookmarkPlus className="h-3 w-3 text-[var(--accent-focus)]" />
                  <span>現在設定を保存</span>
                </button>
              </div>

              {filteredSpecs.length === 0 ? (
                <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2 text-[10px] text-[var(--text-secondary)]">
                  {customPresets.length === 0
                    ? "保存済みの独自規格はありません。現在の寸法・基準位置・余白設定を名前付きで保存できます。"
                    : "検索条件に一致する独自規格がありません。"}
                </div>
              ) : (
                <div className="max-h-[168px] space-y-1 overflow-y-auto pr-0.5">
                  {filteredSpecs.map((spec) => (
                    <div
                      key={spec.id}
                      data-testid={`canvas-size-spec-card-${spec.id}`}
                      className="flex items-center justify-between gap-2 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1"
                    >
                      <button
                        type="button"
                        disabled={busy}
                        data-testid={`canvas-size-spec-fav-${spec.id}`}
                        aria-pressed={spec.favorite}
                        aria-label={
                          spec.favorite
                            ? `${spec.label} のお気に入り解除`
                            : `${spec.label} をお気に入り登録`
                        }
                        onClick={() => handleToggleFavoriteSpec(spec.id)}
                        className={`shrink-0 rounded-[2px] border border-transparent p-0.5 hover:bg-[var(--bg-hover)] disabled:opacity-100 ${
                          spec.favorite
                            ? "text-[var(--tone-amber-fg)]"
                            : "text-[var(--text-secondary)]"
                        }`}
                      >
                        <Star className="h-3 w-3" fill={spec.favorite ? "currentColor" : "none"} />
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        data-testid={`canvas-size-spec-apply-${spec.id}`}
                        onClick={() => handleApplyCustomSpec(spec)}
                        className="min-w-0 flex-1 text-left hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-100"
                      >
                        <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                          <span className="truncate font-medium text-[var(--text-primary)]">
                            {spec.label}
                          </span>
                          <span className="rounded-[2px] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-secondary)] tabular-nums">
                            {spec.width}×{spec.height}
                          </span>
                          <span className="text-[10px] text-[var(--text-secondary)]">
                            {getCanvasAnchorMeta(spec.anchor).label} /{" "}
                            {getFillModeLabel(spec.fillMode)}
                          </span>
                          {spec.fillMode === "solid" && (
                            <span
                              className="inline-block h-2.5 w-2.5 rounded-[2px] border border-[var(--border-default)]"
                              style={{ backgroundColor: spec.fillHex }}
                              title={spec.fillHex}
                            />
                          )}
                        </div>
                        {spec.memo && (
                          <div className="truncate text-[10px] text-[var(--text-secondary)]">
                            {spec.memo}
                          </div>
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        data-testid={`canvas-size-spec-delete-${spec.id}`}
                        aria-label={`${spec.label} を削除`}
                        onClick={() => handleDeleteCustomPreset(spec.id)}
                        className="shrink-0 rounded-[2px] border border-transparent p-1 text-[var(--text-secondary)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:opacity-100"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Collapsible 3-Format Spec Export & Safe JSON Import Drawer */}
          {shareDrawerOpen && (
            <div
              data-testid="canvas-size-share-drawer"
              className="space-y-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <div className="flex items-center gap-1">
                  {(
                    [
                      { id: "markdown", label: "Markdown" },
                      { id: "csv", label: "CSV" },
                      { id: "json", label: "JSON" },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      disabled={busy}
                      data-testid={`canvas-size-share-tab-${tab.id}`}
                      aria-pressed={shareFormat === tab.id}
                      onClick={() => {
                        setShareFormat(tab.id);
                        setShareNotice(null);
                      }}
                      className={`h-[22px] rounded-[2px] border px-2 text-[10px] font-medium disabled:opacity-100 ${
                        shareFormat === tab.id
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={busy}
                    data-testid="canvas-size-share-copy-btn"
                    onClick={() => void handleCopySharePreview()}
                    className="inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-100"
                  >
                    <Copy className="h-3 w-3" />
                    <span>コピー</span>
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    data-testid="canvas-size-share-export-btn"
                    onClick={handleDownloadSharePreview}
                    className="inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-100"
                  >
                    <Download className="h-3 w-3 text-[var(--accent-focus)]" />
                    <span>書き出し</span>
                  </button>
                </div>
              </div>

              <textarea
                readOnly
                aria-label="仕様・共有プレビュー"
                data-testid="canvas-size-share-preview"
                rows={4}
                value={sharePreview}
                className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] outline-none"
              />

              <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="text-[10px] font-medium text-[var(--text-primary)]">
                    JSON規格パック取り込み
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <label className="flex items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                      <span>重複時の扱い:</span>
                      <select
                        data-testid="canvas-size-conflict-policy"
                        value={conflictPolicy}
                        onChange={(e) =>
                          setConflictPolicy(e.target.value as CanvasSizeImportConflictPolicy)
                        }
                        className="h-[22px] rounded-[2px] border px-1.5 text-[10px]"
                      >
                        <option value="skip">スキップ</option>
                        <option value="overwrite">上書き</option>
                        <option value="rename">別名保存</option>
                      </select>
                    </label>
                    <input
                      ref={importFileRef}
                      type="file"
                      accept=".json,application/json"
                      onChange={handleImportFileChange}
                      className="hidden"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      data-testid="canvas-size-import-file-btn"
                      onClick={() => importFileRef.current?.click()}
                      className="inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-100"
                    >
                      <Upload className="h-3 w-3" />
                      <span>ファイル選択</span>
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      data-testid="canvas-size-import-run-btn"
                      onClick={handleImportJson}
                      className="inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-100"
                    >
                      <span>取り込み</span>
                    </button>
                  </div>
                </div>
                <textarea
                  aria-label="取り込むJSONデータ"
                  data-testid="canvas-size-import-input"
                  rows={2}
                  value={importText}
                  onChange={(e) => setImportText(e.target.value)}
                  placeholder="ここにJSON規格パックを貼り付けるかファイルを選択してください"
                  className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent-focus)]"
                />
              </div>

              {shareNotice && (
                <div
                  role={shareNotice.kind === "error" ? "alert" : "status"}
                  data-testid="canvas-size-share-notice"
                  className={`rounded-[2px] border px-2 py-1 text-[10px] ${
                    shareNotice.kind === "error"
                      ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                      : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                  }`}
                >
                  {shareNotice.text}
                </div>
              )}
            </div>
          )}
          {/* 1. Curated SNS / Design Presets */}
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                SNS・定番サイズプリセット
              </span>
              <span className="text-[10px] text-[var(--text-secondary)] tabular-nums">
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
                        selected ? "text-[var(--text-primary)]" : "text-[var(--text-secondary)]"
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
                    className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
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
                        onClick={() => handleApplyCustomSpec(preset)}
                        className="flex items-center gap-1 border border-transparent px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                      >
                        {preset.favorite && (
                          <Star
                            className="h-2.5 w-2.5 shrink-0 text-[var(--tone-amber-fg)]"
                            fill="currentColor"
                            aria-hidden="true"
                          />
                        )}
                        <span className="max-w-[140px] truncate font-medium">{preset.label}</span>
                        <span className="text-[10px] text-[var(--text-secondary)] tabular-nums">
                          {preset.width}×{preset.height}
                        </span>
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        data-testid={`canvas-size-custom-delete-${preset.id}`}
                        aria-label={`${preset.label} を削除`}
                        onClick={() => handleDeleteCustomPreset(preset.id)}
                        className="flex h-full items-center border border-transparent border-l-[var(--border-subtle)] px-1 text-[var(--text-secondary)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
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
                        if (Number.isFinite(v)) commitDraftPatch({ deltaW: Math.round(v) });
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
                        if (Number.isFinite(v)) commitDraftPatch({ deltaH: Math.round(v) });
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
                    onClick={() => commitDraftPatch({ anchor: cell.id })}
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
                className="mt-2 text-center text-[10px] text-[var(--text-secondary)] tabular-nums"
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
                      <rect
                        data-testid="canvas-checker-base"
                        width="8"
                        height="8"
                        style={{ fill: "var(--bg-surface)" }}
                      />
                      <rect
                        data-testid="canvas-checker-alt"
                        width="4"
                        height="4"
                        style={{ fill: "var(--bg-active)" }}
                      />
                      <rect x="4" y="4" width="4" height="4" style={{ fill: "var(--bg-active)" }} />
                    </pattern>
                    <linearGradient id="canvas-size-blur-grad" x1="0" y1="0" x2="1" y2="1">
                      <stop
                        offset="0%"
                        style={{ stopColor: "var(--accent-focus)", stopOpacity: 0.36 }}
                      />
                      <stop
                        offset="50%"
                        style={{ stopColor: "var(--tone-purple-icon)", stopOpacity: 0.26 }}
                      />
                      <stop
                        offset="100%"
                        style={{ stopColor: "var(--bg-active)", stopOpacity: 0.6 }}
                      />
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
                    style={{ stroke: "var(--accent-focus)" }}
                    strokeWidth="1.6"
                  />

                  {/* Original / Old Canvas Rect (dual dark+light dashed border stays visible on white, black, transparent, and blur fills) */}
                  <rect
                    x={oldRect.x}
                    y={oldRect.y}
                    width={oldRect.width}
                    height={oldRect.height}
                    rx={1.5}
                    style={{ fill: "var(--accent-tint)" }}
                    fillOpacity="0.35"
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
                    style={{ fill: "var(--accent-focus)", stroke: "var(--bg-surface)" }}
                    strokeWidth="1.2"
                  />
                </svg>
              </div>

              <div className="mt-1.5 flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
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
                      commitDraftPatch({ fillHex: normalizeCanvasFillHex(e.target.value) });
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
                          commitDraftPatch({ fillHex: hex });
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
                    onClick={() => commitDraftPatch({ fillMode: option.id })}
                    className={`flex flex-col items-start rounded-[3px] border px-2 py-1.5 text-left transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                      selected
                        ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <span className="whitespace-nowrap text-[11px] font-medium">
                      {option.label}
                    </span>
                    <span className="mt-0.5 text-[10px] leading-tight text-[var(--text-secondary)]">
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
          <span className="min-w-0 text-[10px] text-[var(--text-secondary)] tabular-nums">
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
              className="whitespace-nowrap rounded-[3px] border border-transparent bg-[var(--accent-focus)] px-3.5 py-1 text-[11px] font-medium text-[var(--accent-on-solid)] enabled:hover:opacity-90 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              {busy ? "適用中..." : "サイズを適用"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
