import {
  Bookmark,
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ClipboardPaste,
  Copy,
  Download,
  Eye,
  EyeOff,
  Lock,
  PaintBucket,
  Plus,
  Redo2,
  RotateCcw,
  ScanSearch,
  Share2,
  Sparkles,
  Star,
  Trash2,
  Undo2,
  Unlock,
  Upload,
  X,
} from "lucide-react";
import { type ChangeEvent, type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { isImeComposingKeyEvent } from "../../app/pointerImeGuards";
import { useStudioRangeSliderDrafts } from "../../app/studioCanvasPointerGuards";
import {
  resolveEffectiveSwatchColorForLayer,
  SEMANTIC_EXPAND_PX_MAX,
  SEMANTIC_EXPAND_PX_MIN,
  SEMANTIC_GAP_CLOSE_MAX,
  SEMANTIC_GAP_CLOSE_MIN,
  type SemanticPaintProjectState,
  summarizeSwatchUsage,
} from "./semanticPaintEngine";
import {
  countSemanticPaintDiffs,
  createEmptySemanticPaintPresetStore,
  deleteCustomSemanticPaintRecipe,
  exportSemanticPaintCsv,
  exportSemanticPaintMarkdown,
  exportSemanticPaintPackJson,
  extractSemanticPaintParams,
  filterSemanticPaintRecipes,
  formatSemanticPaintParamsSummary,
  importSemanticPaintPackJson,
  listAllSemanticPaintRecipes,
  loadSemanticPaintClipboard,
  loadSemanticPaintPresetStore,
  type SemanticPaintExportFormat,
  type SemanticPaintImportConflictPolicy,
  type SemanticPaintRecipeParams,
  saveCustomSemanticPaintRecipe,
  saveSemanticPaintClipboard,
  toggleSemanticPaintRecipeFavorite,
} from "./semanticPaintPresetStore";
import {
  resolveProjectSemanticHistory,
  semanticPaintActions,
  useSemanticPaintState,
} from "./semanticPaintStore";

const COMPACT_BTN_CLASS =
  "flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-1 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const COMPACT_BTN_ACTIVE_CLASS =
  "flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1 py-1 text-[10px] font-medium text-[var(--text-primary)] transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

export interface SemanticPaintLayerRgbaSample {
  readonly data: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
}

export interface SemanticPaintPanelProps {
  readonly projectId: string | null;
  readonly layerId: string | null;
  readonly layerName?: string;
  readonly disabled?: boolean;
  readonly onCaptureLayerBaseRgba?: () => SemanticPaintLayerRgbaSample | null;
}

function resolveActiveSwatch(projectState: SemanticPaintProjectState) {
  return (
    projectState.palette.swatches.find(
      (swatch) => swatch.colorId === projectState.palette.activeColorId,
    ) ?? projectState.palette.swatches[0]
  );
}

/**
 * 部位別セマンティック色見本パレット・隙間閉じ塗り・塗り残し検査・
 * 承認済み話/カット固有色保護を操作する Photo Studio 右インスペクタパネル。
 */
export function SemanticPaintPanel({
  projectId,
  layerId,
  layerName,
  disabled = false,
  onCaptureLayerBaseRgba,
}: SemanticPaintPanelProps) {
  const storeState = useSemanticPaintState();
  const scopeKey = projectId && projectId.trim().length > 0 ? projectId.trim() : "__default__";
  const projectState = storeState.byProject[scopeKey] ?? {
    palette: {
      swatches: [],
      activeColorId: "",
      settingDocTitle: null,
      settingRevision: null,
    },
    layers: {},
    gapClosePx: 3,
    expandPx: 1,
    lineThreshold: 160,
    preserveLineArt: true,
  };
  const resolvedProjectState = useMemo(
    () =>
      projectState.palette.swatches.length > 0
        ? projectState
        : semanticPaintActions.exportProjectSnapshot(projectId),
    [projectState, projectId],
  );
  const history = resolveProjectSemanticHistory(storeState, projectId);
  const layerMap = layerId ? resolvedProjectState.layers[layerId] : undefined;
  const activeSwatch = resolveActiveSwatch(resolvedProjectState);
  const activeCutOverride =
    activeSwatch && layerMap ? (layerMap.cutColorOverrides[activeSwatch.colorId] ?? null) : null;

  const sliderDrafts = useStudioRangeSliderDrafts<undefined>();
  const [selectedGroup, setSelectedGroup] = useState<string>("すべて");
  const [newGroupDraft, setNewGroupDraft] = useState("");
  const [newPartDraft, setNewPartDraft] = useState("");
  const [newHexDraft, setNewHexDraft] = useState("#10B981");
  const [settingDocDraft, setSettingDocDraft] = useState(
    resolvedProjectState.palette.settingDocTitle ?? "第1話 キャラクター色指定",
  );
  const [settingRevDraft, setSettingRevDraft] = useState(
    resolvedProjectState.palette.settingRevision ?? "採用版 v1",
  );
  const [cutOverrideLabelDraft, setCutOverrideLabelDraft] = useState(
    activeCutOverride?.label ?? "回想用",
  );
  const [cutOverrideHexDraft, setCutOverrideHexDraft] = useState(
    activeCutOverride?.hex ?? "#9A7B56",
  );
  const [statusNotice, setStatusNotice] = useState<{
    readonly text: string;
    readonly tone: "status" | "alert";
  } | null>(null);
  const preserveNoticeOnNextColorIdRef = useRef<string | null>(null);

  // 独自色指定レシピ・コピー貼付・A/B比較・3形式色指定表共有（SSR 安全に useEffect で復元）
  const [presetStore, setPresetStore] = useState(createEmptySemanticPaintPresetStore);
  const [clipboardParams, setClipboardParams] = useState<SemanticPaintRecipeParams | null>(null);
  const [slotA, setSlotA] = useState<SemanticPaintRecipeParams | null>(null);
  const [slotB, setSlotB] = useState<SemanticPaintRecipeParams | null>(null);
  const [activeSlot, setActiveSlot] = useState<"A" | "B" | null>(null);
  const [recipesOpen, setRecipesOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [recipeQuery, setRecipeQuery] = useState("");
  const [newRecipeName, setNewRecipeName] = useState("");
  const [newRecipeMemo, setNewRecipeMemo] = useState("");
  const [exportFormat, setExportFormat] = useState<SemanticPaintExportFormat>("json");
  const [conflictPolicy, setConflictPolicy] = useState<SemanticPaintImportConflictPolicy>("skip");
  const [importText, setImportText] = useState("");
  const [shareNotice, setShareNotice] = useState<{ kind: "info" | "error"; text: string } | null>(
    null,
  );
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setPresetStore(loadSemanticPaintPresetStore());
    setClipboardParams(loadSemanticPaintClipboard());
  }, []);

  const currentParams = useMemo(
    () =>
      extractSemanticPaintParams({
        gapClosePx: resolvedProjectState.gapClosePx,
        expandPx: resolvedProjectState.expandPx,
        preserveLineArt: resolvedProjectState.preserveLineArt,
        palette: resolvedProjectState.palette,
      }),
    [
      resolvedProjectState.gapClosePx,
      resolvedProjectState.expandPx,
      resolvedProjectState.preserveLineArt,
      resolvedProjectState.palette,
    ],
  );

  const showStatus = (text: string) => setStatusNotice({ text, tone: "status" });
  const showAlert = (text: string) => setStatusNotice({ text, tone: "alert" });

  const applyRecipeParams = (target: SemanticPaintRecipeParams) => {
    sliderDrafts.cancelActive(undefined, false);
    if (
      target.gapClosePx !== resolvedProjectState.gapClosePx ||
      target.expandPx !== resolvedProjectState.expandPx ||
      target.preserveLineArt !== resolvedProjectState.preserveLineArt
    ) {
      semanticPaintActions.setFillParams(
        {
          gapClosePx: target.gapClosePx,
          expandPx: target.expandPx,
          preserveLineArt: target.preserveLineArt,
        },
        projectId,
      );
    }
    const existingByKey = new Map(
      resolvedProjectState.palette.swatches.map((sw) => [`${sw.group}\u0000${sw.part}`, sw]),
    );
    for (const incoming of target.swatches) {
      const existing = existingByKey.get(`${incoming.group}\u0000${incoming.part}`);
      if (existing) {
        if (existing.hex.toUpperCase() !== incoming.hex.toUpperCase()) {
          semanticPaintActions.updateSwatchColor(existing.colorId, incoming.hex, projectId);
        }
      } else {
        semanticPaintActions.addSwatch(
          {
            group: incoming.group,
            part: incoming.part,
            hex: incoming.hex,
            settingRef: resolvedProjectState.palette.settingDocTitle
              ? {
                  docTitle: resolvedProjectState.palette.settingDocTitle,
                  revisionLabel: resolvedProjectState.palette.settingRevision ?? "採用版 v1",
                  syncedAt: new Date().toISOString(),
                }
              : null,
          },
          projectId,
        );
      }
    }
  };

  const handleCopySettings = () => {
    const saved = saveSemanticPaintClipboard(currentParams);
    setClipboardParams(saved);
    showStatus("現在の色指定と隙間閉じ設定をコピーしました");
  };

  const handlePasteSettings = () => {
    if (!clipboardParams || disabled) return;
    setActiveSlot(null);
    applyRecipeParams(clipboardParams);
    showStatus("コピー済みの色指定と設定を貼り付けました");
  };

  const handleSaveSlot = (slot: "A" | "B") => {
    if (slot === "A") setSlotA(currentParams);
    else setSlotB(currentParams);
    setActiveSlot(slot);
    showStatus(`${slot}案に現在の配色設定を記録しました`);
  };

  const handleApplySlot = (slot: "A" | "B") => {
    const target = slot === "A" ? slotA : slotB;
    if (!target || disabled) return;
    setActiveSlot(slot);
    applyRecipeParams(target);
    showStatus(`${slot}案の配色設定に切り替えました`);
  };

  const handleSaveRecipe = () => {
    const res = saveCustomSemanticPaintRecipe(presetStore, {
      label: newRecipeName,
      memo: newRecipeMemo,
      params: currentParams,
    });
    if (!res.ok) {
      showAlert(res.error);
      return;
    }
    setPresetStore(res.state);
    setNewRecipeName("");
    setNewRecipeMemo("");
    showStatus(`「${res.recipe.label}」を保存しました`);
  };

  const handleToggleFavorite = (recipeId: string) => {
    setPresetStore((prev) => toggleSemanticPaintRecipeFavorite(prev, recipeId));
  };

  const handleDeleteRecipe = (recipeId: string, label: string) => {
    const res = deleteCustomSemanticPaintRecipe(presetStore, recipeId);
    if (!res.ok) {
      showAlert(res.error);
      return;
    }
    setPresetStore(res.state);
    showStatus(`「${label}」を削除しました`);
  };

  const exportResult = useMemo(() => {
    if (exportFormat === "markdown") return exportSemanticPaintMarkdown(currentParams);
    if (exportFormat === "csv") return exportSemanticPaintCsv(currentParams);
    return exportSemanticPaintPackJson(presetStore.customRecipes);
  }, [exportFormat, currentParams, presetStore.customRecipes]);

  const handleCopyExport = async () => {
    if (!exportResult.ok) {
      setShareNotice({ kind: "error", text: exportResult.error });
      return;
    }
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(exportResult.text);
        setShareNotice({ kind: "info", text: "プレビュー内容をコピーしました。" });
      } else {
        setShareNotice({ kind: "error", text: "クリップボードへ書き込めませんでした。" });
      }
    } catch {
      setShareNotice({ kind: "error", text: "クリップボードへのコピーに失敗しました。" });
    }
  };

  const handleDownloadExport = () => {
    if (!exportResult.ok) {
      setShareNotice({ kind: "error", text: exportResult.error });
      return;
    }
    try {
      const mime =
        exportFormat === "markdown"
          ? "text/markdown;charset=utf-8"
          : exportFormat === "csv"
            ? "text/csv;charset=utf-8"
            : "application/json;charset=utf-8";
      const ext = exportFormat === "markdown" ? "md" : exportFormat === "csv" ? "csv" : "json";
      const blob = new Blob([exportResult.text], { type: mime });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `semantic-paint-spec.${ext}`;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
      setShareNotice({ kind: "info", text: `色指定データを書き出しました（.${ext}）。` });
    } catch {
      setShareNotice({ kind: "error", text: "ファイルの書き出しに失敗しました。" });
    }
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === "string" ? reader.result : "";
      setImportText(text);
      setShareNotice({
        kind: "info",
        text: "ファイルを読み込みました。取り込みを押してください。",
      });
    };
    reader.onerror = () => {
      setShareNotice({ kind: "error", text: "ファイルの読み込みに失敗しました。" });
    };
    reader.readAsText(file);
    event.target.value = "";
  };

  const handleImportJson = () => {
    const res = importSemanticPaintPackJson(presetStore, importText, conflictPolicy);
    if (!res.ok) {
      setShareNotice({ kind: "error", text: res.error });
      return;
    }
    setPresetStore(res.state);
    setShareNotice({ kind: "info", text: res.summary });
  };

  const allRecipes = useMemo(() => listAllSemanticPaintRecipes(presetStore), [presetStore]);
  const filteredRecipes = useMemo(
    () => filterSemanticPaintRecipes(allRecipes, recipeQuery),
    [allRecipes, recipeQuery],
  );
  const abDiffCount = useMemo(() => countSemanticPaintDiffs(slotA, slotB), [slotA, slotB]);
  const customCount = presetStore.customRecipes.length;

  const groups = useMemo(() => {
    const unique = new Set<string>();
    for (const swatch of resolvedProjectState.palette.swatches) {
      unique.add(swatch.group);
    }
    return ["すべて", ...Array.from(unique)];
  }, [resolvedProjectState.palette.swatches]);

  const effectiveSelectedGroup = groups.includes(selectedGroup) ? selectedGroup : "すべて";

  const filteredSwatches = useMemo(() => {
    if (effectiveSelectedGroup === "すべて") {
      return resolvedProjectState.palette.swatches;
    }
    return resolvedProjectState.palette.swatches.filter(
      (swatch) => swatch.group === effectiveSelectedGroup,
    );
  }, [resolvedProjectState.palette.swatches, effectiveSelectedGroup]);

  const usageByColorId = useMemo(
    () => summarizeSwatchUsage(resolvedProjectState),
    [resolvedProjectState],
  );

  const isInspectingCurrentLayer = Boolean(
    storeState.inspection.active &&
      layerId &&
      storeState.inspection.layerId === layerId &&
      storeState.inspection.projectScope === scopeKey,
  );
  const candidates = isInspectingCurrentLayer ? storeState.inspection.candidates : [];
  const activeCandidate =
    candidates.length > 0
      ? candidates[Math.min(storeState.inspection.activeIndex, candidates.length - 1)]
      : null;

  const isApproved = layerMap?.approvalStatus === "approved";
  const layerRegionCount = layerMap?.regions.length ?? 0;
  const excludedRegions = layerMap?.excludedRegions ?? [];

  const displayGapClosePx = Math.round(
    sliderDrafts.getValue("gapClosePx", resolvedProjectState.gapClosePx),
  );
  const displayExpandPx = Math.round(
    sliderDrafts.getValue("expandPx", resolvedProjectState.expandPx),
  );

  const gapCloseBinding = disabled
    ? undefined
    : sliderDrafts.bindRange(
        "gapClosePx",
        resolvedProjectState.gapClosePx,
        undefined,
        (nextVal) => {
          if (!Number.isFinite(nextVal)) return;
          const rounded = Math.round(nextVal);
          if (rounded === resolvedProjectState.gapClosePx) return;
          semanticPaintActions.setFillParams({ gapClosePx: rounded }, projectId);
        },
      );

  const expandBinding = disabled
    ? undefined
    : sliderDrafts.bindRange("expandPx", resolvedProjectState.expandPx, undefined, (nextVal) => {
        if (!Number.isFinite(nextVal)) return;
        const rounded = Math.round(nextVal);
        if (rounded === resolvedProjectState.expandPx) return;
        semanticPaintActions.setFillParams({ expandPx: rounded }, projectId);
      });

  const prevFillRef = useRef({
    scopeKey,
    layerId,
    gapClosePx: resolvedProjectState.gapClosePx,
    expandPx: resolvedProjectState.expandPx,
  });

  useEffect(() => {
    if (disabled) {
      sliderDrafts.cancelActive(undefined, false);
    }
  }, [disabled, sliderDrafts]);

  useEffect(() => {
    const prev = prevFillRef.current;
    const contextChanged = prev.scopeKey !== scopeKey || prev.layerId !== layerId;
    const draggedChanged =
      (sliderDrafts.isKeyDragging("gapClosePx") &&
        prev.gapClosePx !== resolvedProjectState.gapClosePx) ||
      (sliderDrafts.isKeyDragging("expandPx") && prev.expandPx !== resolvedProjectState.expandPx);
    if (contextChanged || draggedChanged) {
      sliderDrafts.cancelActive(undefined, false);
    }
    if (contextChanged) {
      setStatusNotice(null);
    }
    prevFillRef.current = {
      scopeKey,
      layerId,
      gapClosePx: resolvedProjectState.gapClosePx,
      expandPx: resolvedProjectState.expandPx,
    };
  }, [
    scopeKey,
    layerId,
    resolvedProjectState.gapClosePx,
    resolvedProjectState.expandPx,
    sliderDrafts,
  ]);

  const settingSyncKey = `${scopeKey}::${resolvedProjectState.palette.settingDocTitle ?? ""}::${resolvedProjectState.palette.settingRevision ?? ""}`;
  const prevSettingSyncKeyRef = useRef(settingSyncKey);
  useEffect(() => {
    if (prevSettingSyncKeyRef.current === settingSyncKey) return;
    prevSettingSyncKeyRef.current = settingSyncKey;
    setSettingDocDraft(resolvedProjectState.palette.settingDocTitle ?? "第1話 キャラクター色指定");
    setSettingRevDraft(resolvedProjectState.palette.settingRevision ?? "採用版 v1");
  }, [
    settingSyncKey,
    resolvedProjectState.palette.settingDocTitle,
    resolvedProjectState.palette.settingRevision,
  ]);

  const activeColorId = activeSwatch?.colorId ?? null;
  const activeCutOverrideHex = activeCutOverride?.hex ?? null;
  const activeCutOverrideLabel = activeCutOverride?.label ?? null;
  const cutOverrideSyncKey = `${scopeKey}::${layerId ?? ""}::${activeColorId ?? ""}::${activeCutOverrideHex ?? ""}::${activeCutOverrideLabel ?? ""}`;
  const prevCutOverrideSyncKeyRef = useRef(cutOverrideSyncKey);

  const prevColorIdRef = useRef(activeColorId);
  useEffect(() => {
    if (prevColorIdRef.current === activeColorId) return;
    prevColorIdRef.current = activeColorId;
    if (preserveNoticeOnNextColorIdRef.current === activeColorId) {
      preserveNoticeOnNextColorIdRef.current = null;
      return;
    }
    preserveNoticeOnNextColorIdRef.current = null;
    setStatusNotice(null);
  }, [activeColorId]);

  useEffect(() => {
    if (prevCutOverrideSyncKeyRef.current === cutOverrideSyncKey) return;
    prevCutOverrideSyncKeyRef.current = cutOverrideSyncKey;
    setCutOverrideHexDraft(activeCutOverrideHex ?? "#9A7B56");
    setCutOverrideLabelDraft(activeCutOverrideLabel ?? "回想用");
    setStatusNotice((prev) => (prev?.tone === "alert" ? null : prev));
  }, [cutOverrideSyncKey, activeCutOverrideHex, activeCutOverrideLabel]);

  const handleTextInputKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposingKeyEvent(e)) {
      e.stopPropagation();
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.blur();
    } else if (e.key === "Enter") {
      e.stopPropagation();
    }
  };

  const handleAddSwatch = () => {
    if (disabled) return;
    const group = newGroupDraft.trim() || "主人公";
    const part = newPartDraft.trim() || "小物";
    const created = semanticPaintActions.addSwatch(
      {
        group,
        part,
        hex: newHexDraft,
        settingRef: resolvedProjectState.palette.settingDocTitle
          ? {
              docTitle: resolvedProjectState.palette.settingDocTitle,
              revisionLabel: resolvedProjectState.palette.settingRevision ?? "採用版 v1",
              syncedAt: new Date().toISOString(),
            }
          : null,
      },
      projectId,
    );
    setNewPartDraft("");
    preserveNoticeOnNextColorIdRef.current = created.colorId;
    showStatus(`「${created.group}・${created.part}」(${created.hex}) を追加しました`);
  };

  const handleRunInspection = () => {
    if (disabled) return;
    if (!layerId) {
      showAlert("検査するレイヤーを選択してください");
      return;
    }
    const sample = onCaptureLayerBaseRgba?.();
    if (!sample) {
      showAlert("キャンバス画像を取得できませんでした");
      return;
    }
    const found = semanticPaintActions.runUnpaintedInspection(
      {
        layerId,
        sourceRgba: sample.data,
        width: sample.width,
        height: sample.height,
      },
      projectId,
    );
    showStatus(
      found.length > 0
        ? `未着色候補を ${found.length} 件検出しました（プレビューのみ表示）`
        : "閉領域の塗り残しはありません",
    );
  };

  const handleFillActiveCandidate = () => {
    if (disabled || !layerId || !activeCandidate || !activeSwatch) return;
    semanticPaintActions.fillUnpaintedCandidate(
      {
        layerId,
        candidate: activeCandidate,
        width: storeState.inspection.width,
        height: storeState.inspection.height,
        colorId: activeSwatch.colorId,
      },
      projectId,
    );
    showStatus(`未着色候補を「${activeSwatch.group}・${activeSwatch.part}」で着色しました`);
  };

  const handleExcludeActiveCandidate = () => {
    if (disabled || !layerId || !activeCandidate) return;
    semanticPaintActions.excludeUnpaintedCandidate(
      {
        layerId,
        candidate: activeCandidate,
        width: storeState.inspection.width,
        height: storeState.inspection.height,
        reason: "意図した透明",
      },
      projectId,
    );
    showStatus("選択中の候補を「意図した透明」として除外しました");
  };

  return (
    <section
      data-testid="semantic-paint-panel"
      aria-label="部位別色見本・隙間閉じ塗り"
      className="min-w-0 max-w-full space-y-2 overflow-hidden px-2 py-1.5 text-[var(--text-primary)]"
    >
      {/* 上部バー：対象レイヤー・有効切替・Undo/Redo */}
      <div className="flex items-center justify-between gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-1">
        <div className="flex min-w-0 items-center gap-1">
          <PaintBucket className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
          <span className="truncate text-[10px] font-medium text-[var(--text-secondary)]">
            {layerName ? `対象: ${layerName}` : "対象レイヤー"}
          </span>
          {layerRegionCount > 0 && (
            <span
              data-testid="semantic-paint-region-count"
              className="shrink-0 whitespace-nowrap rounded-[2px] bg-[var(--accent-tint)] px-1 text-[10px] font-medium text-[var(--tone-blue-fg)] tabular-nums"
            >
              {layerRegionCount}領域
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            data-testid="semantic-paint-undo-btn"
            disabled={disabled || history.past.length === 0}
            onClick={() => {
              sliderDrafts.cancelActive(undefined, false);
              semanticPaintActions.undo(projectId);
              showStatus("直前の色指定・塗り操作を元に戻しました");
            }}
            title="色指定・塗りを元に戻す"
            aria-label="色指定・塗りを元に戻す"
            className="flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Undo2 className="h-2.5 w-2.5" />
          </button>
          <button
            type="button"
            data-testid="semantic-paint-redo-btn"
            disabled={disabled || history.future.length === 0}
            onClick={() => {
              sliderDrafts.cancelActive(undefined, false);
              semanticPaintActions.redo(projectId);
              showStatus("やり直しました");
            }}
            title="色指定・塗りをやり直す"
            aria-label="色指定・塗りをやり直す"
            className="flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Redo2 className="h-2.5 w-2.5" />
          </button>
          {layerId && layerMap && (
            <button
              type="button"
              data-testid="semantic-paint-layer-toggle"
              aria-pressed={layerMap.enabled}
              disabled={disabled}
              onClick={() =>
                semanticPaintActions.setLayerEnabled(layerId, !layerMap.enabled, projectId)
              }
              title={layerMap.enabled ? "この絵の塗りを一時非表示" : "この絵の塗りを表示"}
              className="flex h-5 items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              {layerMap.enabled ? (
                <Eye className="h-2.5 w-2.5" />
              ) : (
                <EyeOff className="h-2.5 w-2.5" />
              )}
            </button>
          )}
        </div>
      </div>

      {/* 1. 隙間閉じバケツ塗りモード＆設定 */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5">
        <button
          type="button"
          data-testid="semantic-paint-bucket-toggle"
          aria-pressed={storeState.bucketPaintActive}
          disabled={disabled || !layerId}
          onClick={() => {
            if (disabled || !layerId) return;
            semanticPaintActions.toggleBucketPaintActive();
          }}
          className={`flex w-full items-center justify-center gap-1.5 rounded-[2px] border px-2 py-1 text-[10.5px] font-semibold transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
            storeState.bucketPaintActive
              ? "border-[var(--accent-focus)] bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
              : "border-[var(--tone-blue-border)] bg-[var(--accent-tint)] text-[var(--text-primary)] hover:bg-[var(--tone-blue-bg-hover)]"
          }`}
        >
          <PaintBucket className="h-3 w-3 shrink-0" />
          <span className="truncate">
            {storeState.bucketPaintActive && !disabled && layerId
              ? "隙間閉じ塗り中（キャンバスをクリック）"
              : "選択中の部位色でキャンバスを塗る"}
          </span>
        </button>

        <div className="grid grid-cols-2 gap-1.5">
          <div className="space-y-0.5">
            <div
              className={`flex items-center justify-between text-[10px] ${
                disabled ? "text-[var(--select-fg-disabled)]" : "text-[var(--text-secondary)]"
              }`}
            >
              <span className="truncate">線の隙間閉じ</span>
              <span
                data-testid="semantic-paint-gap-value"
                className={`rounded-[2px] border px-1 font-mono text-[10px] tabular-nums ${
                  disabled
                    ? "border-[var(--select-border-disabled)] bg-[var(--select-bg-disabled)] text-[var(--select-fg-disabled)]"
                    : "border-transparent text-[var(--text-primary)]"
                }`}
              >
                {displayGapClosePx}px
              </span>
            </div>
            <input
              type="range"
              data-testid="semantic-paint-gap-slider"
              aria-label="線の隙間閉じ幅"
              min={SEMANTIC_GAP_CLOSE_MIN}
              max={SEMANTIC_GAP_CLOSE_MAX}
              step={1}
              value={displayGapClosePx}
              disabled={disabled}
              onPointerDown={gapCloseBinding?.onPointerDown}
              onChange={gapCloseBinding?.onChange}
              onPointerUp={gapCloseBinding?.onPointerUp}
              onPointerCancel={gapCloseBinding?.onPointerCancel}
              onLostPointerCapture={gapCloseBinding?.onLostPointerCapture}
              onKeyDown={gapCloseBinding?.onKeyDown}
              className="st-range h-3 w-full cursor-pointer disabled:cursor-not-allowed disabled:opacity-100"
            />
          </div>

          <div className="space-y-0.5">
            <div
              className={`flex items-center justify-between text-[10px] ${
                disabled ? "text-[var(--select-fg-disabled)]" : "text-[var(--text-secondary)]"
              }`}
            >
              <span className="truncate">縁の隙間拡張</span>
              <span
                data-testid="semantic-paint-expand-value"
                className={`rounded-[2px] border px-1 font-mono text-[10px] tabular-nums ${
                  disabled
                    ? "border-[var(--select-border-disabled)] bg-[var(--select-bg-disabled)] text-[var(--select-fg-disabled)]"
                    : "border-transparent text-[var(--text-primary)]"
                }`}
              >
                {displayExpandPx}px
              </span>
            </div>
            <input
              type="range"
              data-testid="semantic-paint-expand-slider"
              aria-label="縁の隙間拡張"
              min={SEMANTIC_EXPAND_PX_MIN}
              max={SEMANTIC_EXPAND_PX_MAX}
              step={1}
              value={displayExpandPx}
              disabled={disabled}
              onPointerDown={expandBinding?.onPointerDown}
              onChange={expandBinding?.onChange}
              onPointerUp={expandBinding?.onPointerUp}
              onPointerCancel={expandBinding?.onPointerCancel}
              onLostPointerCapture={expandBinding?.onLostPointerCapture}
              onKeyDown={expandBinding?.onKeyDown}
              className="st-range h-3 w-full cursor-pointer disabled:cursor-not-allowed disabled:opacity-100"
            />
          </div>
        </div>

        <label
          className={`flex items-center gap-1.5 text-[10px] ${
            disabled
              ? "cursor-not-allowed text-[var(--select-fg-disabled)]"
              : "cursor-pointer text-[var(--text-secondary)]"
          }`}
        >
          <input
            type="checkbox"
            data-testid="semantic-paint-preserve-lines"
            checked={resolvedProjectState.preserveLineArt}
            disabled={disabled}
            onChange={(e) => {
              if (disabled || e.target.checked === resolvedProjectState.preserveLineArt) return;
              semanticPaintActions.setFillParams({ preserveLineArt: e.target.checked }, projectId);
            }}
            className="h-3 w-3 accent-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
          />
          <span className="truncate">主線を潰さずに塗る（線画保持）</span>
        </label>
      </div>

      {/* 2. 対象・部位ごとの色見本パレット */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5">
        <div className="flex items-center justify-between gap-1">
          <span className="text-[10px] font-semibold text-[var(--text-primary)]">
            人物・部位ごとの色見本
          </span>
          <span className="text-[10px] text-[var(--text-secondary)]">
            色変更で同一部位を一括更新
          </span>
        </div>

        {/* グループ絞り込みチップ */}
        <div className="flex flex-wrap gap-1">
          {groups.map((group) => {
            const active = effectiveSelectedGroup === group;
            return (
              <button
                key={group}
                type="button"
                data-testid={`semantic-group-filter-${group}`}
                aria-pressed={active}
                disabled={disabled}
                onClick={() => {
                  if (disabled || active) return;
                  setSelectedGroup(group);
                }}
                className={`h-[19px] shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  active
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                {group}
              </button>
            );
          })}
        </div>

        {/* 部位別色見本一覧 */}
        <div className="max-h-40 space-y-1 overflow-y-auto pr-0.5">
          {filteredSwatches.map((swatch) => {
            const isSelected = swatch.colorId === resolvedProjectState.palette.activeColorId;
            const usage = usageByColorId[swatch.colorId];
            const effective = resolveEffectiveSwatchColorForLayer(
              resolvedProjectState.palette,
              layerMap,
              swatch.colorId,
            );
            const hasSpecialLayerColor =
              effective && effective.source !== "palette" && effective.hex !== swatch.hex;
            return (
              <div
                key={swatch.colorId}
                data-testid={`semantic-swatch-row-${swatch.colorId}`}
                className={`flex items-center gap-1.5 rounded-[2px] border px-1.5 py-1 transition-colors ${
                  disabled
                    ? "border-[var(--select-border-disabled)] bg-[var(--select-bg-disabled)]"
                    : isSelected
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <input
                  type="color"
                  data-testid={`semantic-swatch-color-${swatch.colorId}`}
                  aria-label={`${swatch.group}・${swatch.part} の色を一括変更`}
                  value={swatch.hex}
                  disabled={disabled}
                  onChange={(e) => {
                    if (disabled || e.target.value.toUpperCase() === swatch.hex.toUpperCase()) {
                      return;
                    }
                    semanticPaintActions.updateSwatchColor(
                      swatch.colorId,
                      e.target.value,
                      projectId,
                    );
                    showStatus(
                      `「${swatch.group}・${swatch.part}」を ${e.target.value.toUpperCase()} へ一括更新`,
                    );
                  }}
                  className="h-5 w-5 shrink-0 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:opacity-100"
                />
                <button
                  type="button"
                  data-testid={`semantic-swatch-select-${swatch.colorId}`}
                  disabled={disabled}
                  onClick={() => {
                    if (disabled || isSelected) return;
                    preserveNoticeOnNextColorIdRef.current = null;
                    setStatusNotice(null);
                    semanticPaintActions.setActiveColorId(swatch.colorId, projectId);
                  }}
                  className="flex min-w-0 flex-1 flex-col text-left disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <span
                    className={`truncate text-[10px] font-medium ${
                      disabled ? "text-[var(--select-fg-disabled)]" : "text-[var(--text-primary)]"
                    }`}
                  >
                    {swatch.group}・{swatch.part}
                  </span>
                  <span
                    className={`flex items-center gap-1 font-mono text-[10px] ${
                      disabled ? "text-[var(--select-fg-disabled)]" : "text-[var(--text-secondary)]"
                    }`}
                  >
                    <span>{swatch.hex}</span>
                    {usage && usage.regionCount > 0 && (
                      <span
                        className={`truncate font-sans text-[10px] ${
                          disabled
                            ? "text-[var(--select-fg-disabled)]"
                            : "text-[var(--text-secondary)]"
                        }`}
                      >
                        {usage.layerIds.length}枚/{usage.regionCount}箇所
                      </span>
                    )}
                    {hasSpecialLayerColor && (
                      <span className="rounded-[2px] bg-[var(--tone-amber-bg)] px-1 font-sans text-[10px] text-[var(--tone-amber-fg)]">
                        {effective.source === "cut_override" ? "個別色" : "固定中"}
                      </span>
                    )}
                  </span>
                </button>
                {resolvedProjectState.palette.swatches.length > 1 && (
                  <button
                    type="button"
                    data-testid={`semantic-swatch-delete-${swatch.colorId}`}
                    aria-label={`${swatch.group}・${swatch.part} を削除`}
                    disabled={disabled}
                    onClick={() => semanticPaintActions.removeSwatch(swatch.colorId, projectId)}
                    className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] border border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <Trash2 className="h-2.5 w-2.5" />
                  </button>
                )}
              </div>
            );
          })}
        </div>

        {/* 新規色見本の追加 */}
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto_auto] items-center gap-1 pt-0.5">
          <input
            type="text"
            data-testid="semantic-add-group-input"
            aria-label="追加する対象グループ名"
            placeholder="人物/対象"
            value={newGroupDraft}
            disabled={disabled}
            onChange={(e) => setNewGroupDraft(e.target.value)}
            onKeyDown={handleTextInputKeyDown}
            className="min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          />
          <input
            type="text"
            data-testid="semantic-add-part-input"
            aria-label="追加する部位名"
            placeholder="部位名"
            value={newPartDraft}
            disabled={disabled}
            onChange={(e) => setNewPartDraft(e.target.value)}
            onKeyDown={handleTextInputKeyDown}
            className="min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          />
          <input
            type="color"
            data-testid="semantic-add-hex-input"
            aria-label="追加する色"
            value={newHexDraft}
            disabled={disabled}
            onChange={(e) => {
              if (disabled) return;
              setNewHexDraft(e.target.value.toUpperCase());
            }}
            className="h-5 w-5 shrink-0 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:opacity-100"
          />
          <button
            type="button"
            data-testid="semantic-add-swatch-btn"
            disabled={disabled}
            onClick={handleAddSwatch}
            className="flex h-5 shrink-0 items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Plus className="h-2.5 w-2.5" />
            <span>追加</span>
          </button>
        </div>
      </div>

      {/* 3. 未着色（塗り残し）検査・順次確認・意図した透明除外 */}
      <div className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5">
        <div className="flex items-center justify-between gap-1">
          <span className="flex items-center gap-1 text-[10px] font-semibold text-[var(--text-primary)]">
            <ScanSearch className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
            <span className="truncate">塗り残し検査</span>
          </span>
          <span className="shrink-0 text-[10px] text-[var(--text-secondary)]">書き出し非混入</span>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            data-testid="semantic-inspect-run-btn"
            disabled={disabled || !layerId}
            onClick={handleRunInspection}
            className="flex min-w-0 flex-1 items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Sparkles className="h-3 w-3 shrink-0" />
            <span className="truncate">未着色候補を検出</span>
          </button>
          {isInspectingCurrentLayer && (
            <button
              type="button"
              data-testid="semantic-inspect-close-btn"
              disabled={disabled}
              onClick={() => {
                if (disabled) return;
                semanticPaintActions.clearInspection();
              }}
              className="shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              枠を消す
            </button>
          )}
        </div>

        {isInspectingCurrentLayer && (
          <div
            data-testid="semantic-inspect-results"
            className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
          >
            <div className="flex items-center justify-between gap-1 text-[10px]">
              <span data-testid="semantic-inspect-counter" className="font-medium tabular-nums">
                {candidates.length > 0
                  ? `候補 ${storeState.inspection.activeIndex + 1} / ${candidates.length} 件`
                  : "塗り残し候補なし"}
              </span>
              {candidates.length > 1 && (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    data-testid="semantic-inspect-prev-btn"
                    aria-label="前の塗り残しへ"
                    disabled={disabled}
                    onClick={() => {
                      if (disabled) return;
                      semanticPaintActions.stepUnpaintedCandidate(-1);
                    }}
                    className="flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <ChevronLeft className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    data-testid="semantic-inspect-next-btn"
                    aria-label="次の塗り残しへ"
                    disabled={disabled}
                    onClick={() => {
                      if (disabled) return;
                      semanticPaintActions.stepUnpaintedCandidate(1);
                    }}
                    className="flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <ChevronRight className="h-3 w-3" />
                  </button>
                </div>
              )}
            </div>

            {activeCandidate && (
              <>
                <div className="text-[10px] text-[var(--text-secondary)] tabular-nums">
                  位置 ({activeCandidate.centroidX}, {activeCandidate.centroidY}) ・面積{" "}
                  {activeCandidate.pixelCount}px
                </div>
                <div className="grid grid-cols-2 gap-1">
                  <button
                    type="button"
                    data-testid="semantic-inspect-fill-btn"
                    disabled={disabled || !activeSwatch}
                    onClick={handleFillActiveCandidate}
                    className="truncate rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--tone-blue-bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    ここを塗る
                  </button>
                  <button
                    type="button"
                    data-testid="semantic-inspect-exclude-btn"
                    disabled={disabled}
                    onClick={handleExcludeActiveCandidate}
                    className="truncate rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    透明として除外
                  </button>
                </div>
              </>
            )}
          </div>
        )}

        {excludedRegions.length > 0 && (
          <div className="space-y-1">
            <div className="text-[10px] font-medium text-[var(--text-secondary)]">
              意図した透明として除外 ({excludedRegions.length}件)
            </div>
            <div className="space-y-0.5">
              {excludedRegions.map((item) => (
                <div
                  key={item.candidateId}
                  data-testid={`semantic-excluded-row-${item.candidateId}`}
                  className="flex items-center justify-between gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px]"
                >
                  <span className="truncate text-[var(--text-secondary)] tabular-nums">
                    {item.reason} ({item.centroidX},{item.centroidY})
                  </span>
                  <button
                    type="button"
                    data-testid={`semantic-excluded-restore-${item.candidateId}`}
                    disabled={disabled || !layerId}
                    onClick={() => {
                      if (!layerId) return;
                      semanticPaintActions.restoreExcludedRegion(
                        layerId,
                        item.candidateId,
                        projectId,
                      );
                      showStatus("除外を解除しました");
                    }}
                    className="shrink-0 rounded-[2px] border border-transparent px-1 text-[10px] text-[var(--tone-blue-fg)] hover:underline disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 disabled:no-underline"
                  >
                    復元
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* 4. 作品設定の採用版リンク・承認済み話/回想カット保護（任意） */}
      <details
        data-testid="semantic-setting-protection-details"
        className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)]"
      >
        <summary className="flex cursor-pointer list-none items-center justify-between gap-1 bg-[var(--bg-surface)] px-1.5 py-1 text-[10px] font-semibold text-[var(--text-secondary)] select-none hover:text-[var(--text-primary)] [&::-webkit-details-marker]:hidden">
          <span className="flex min-w-0 items-center gap-1">
            <BookOpen className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
            <span className="truncate">設定資料リンク・承認済み/回想保護</span>
          </span>
          {(isApproved || activeCutOverride || resolvedProjectState.palette.settingDocTitle) && (
            <span className="shrink-0 rounded-[2px] bg-[var(--accent-tint)] px-1 text-[10px] text-[var(--tone-blue-fg)]">
              {isApproved ? "承認固定" : activeCutOverride ? activeCutOverride.label : "連携中"}
            </span>
          )}
        </summary>

        <div className="space-y-2 border-t border-[var(--border-subtle)] p-1.5 text-[10px]">
          {/* レイヤー承認済み固定トグル */}
          <div className="flex items-center justify-between gap-1.5">
            <span className="truncate text-[var(--text-secondary)]">
              この絵を承認済みとして固定
            </span>
            <button
              type="button"
              data-testid="semantic-layer-approval-toggle"
              aria-pressed={isApproved}
              disabled={disabled || !layerId}
              onClick={() => {
                if (!layerId) return;
                semanticPaintActions.setLayerApprovalStatus(
                  layerId,
                  isApproved ? "editing" : "approved",
                  projectId,
                );
                showStatus(
                  isApproved
                    ? "承認固定を解除しました（パレット改訂に追従）"
                    : "この絵を承認済みとして固定しました（以後の色改訂から保護）",
                );
              }}
              className={`flex shrink-0 items-center gap-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                isApproved
                  ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              {isApproved ? <Lock className="h-2.5 w-2.5" /> : <Unlock className="h-2.5 w-2.5" />}
              <span>{isApproved ? "承認固定中" : "編集追従"}</span>
            </button>
          </div>

          {/* 回想用などカット固有色上書き */}
          {activeSwatch && layerId && (
            <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
              <div className="truncate text-[10px] text-[var(--text-secondary)]">
                「{activeSwatch.group}・{activeSwatch.part}」のこの絵専用色（回想用など）
              </div>
              <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-1">
                <input
                  type="text"
                  data-testid="semantic-cut-override-label"
                  aria-label="カット個別色の用途名"
                  disabled={disabled}
                  value={cutOverrideLabelDraft}
                  onChange={(e) => setCutOverrideLabelDraft(e.target.value)}
                  onKeyDown={handleTextInputKeyDown}
                  className="min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                />
                <input
                  type="color"
                  data-testid="semantic-cut-override-hex"
                  aria-label="カット個別色"
                  disabled={disabled}
                  value={cutOverrideHexDraft}
                  onChange={(e) => {
                    if (disabled) return;
                    setCutOverrideHexDraft(e.target.value.toUpperCase());
                  }}
                  className="h-5 w-5 shrink-0 cursor-pointer rounded-[2px] border border-[var(--border-default)] bg-transparent p-0 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:opacity-100"
                />
                <button
                  type="button"
                  data-testid="semantic-cut-override-apply-btn"
                  disabled={disabled}
                  onClick={() => {
                    if (disabled) return;
                    const nextLabel = cutOverrideLabelDraft.trim() || "回想用";
                    const nextHex = cutOverrideHexDraft.toUpperCase();
                    if (
                      activeCutOverride &&
                      activeCutOverride.hex.toUpperCase() === nextHex &&
                      activeCutOverride.label === nextLabel
                    ) {
                      return;
                    }
                    semanticPaintActions.setLayerCutColorOverride(
                      layerId,
                      activeSwatch.colorId,
                      { hex: nextHex, label: nextLabel },
                      projectId,
                    );
                    showStatus(
                      `この絵の「${activeSwatch.group}・${activeSwatch.part}」へ個別色を設定しました`,
                    );
                  }}
                  className="shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  設定
                </button>
              </div>
              {activeCutOverride && (
                <button
                  type="button"
                  data-testid="semantic-cut-override-clear-btn"
                  disabled={disabled}
                  onClick={() => {
                    if (disabled) return;
                    semanticPaintActions.setLayerCutColorOverride(
                      layerId,
                      activeSwatch.colorId,
                      null,
                      projectId,
                    );
                    showStatus("この絵の個別色を解除しました");
                  }}
                  className="rounded-[2px] border border-transparent text-[10px] text-[var(--tone-blue-fg)] hover:underline disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 disabled:no-underline"
                >
                  個別色「{activeCutOverride.label}」({activeCutOverride.hex}) を解除
                </button>
              )}
            </div>
          )}

          {/* 任意の設定資料採用版リンク */}
          <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
            <div className="text-[10px] text-[var(--text-secondary)]">
              作品設定資料の採用版リンク（任意・未連携でも利用可）
            </div>
            <div className="grid grid-cols-[minmax(0,1fr)_64px] gap-1">
              <input
                type="text"
                data-testid="semantic-setting-doc-input"
                aria-label="設定資料名"
                disabled={disabled}
                value={settingDocDraft}
                onChange={(e) => {
                  setSettingDocDraft(e.target.value);
                  setStatusNotice((prev) => (prev?.tone === "alert" ? null : prev));
                }}
                onKeyDown={handleTextInputKeyDown}
                className="min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              />
              <input
                type="text"
                data-testid="semantic-setting-rev-input"
                aria-label="採用版ラベル"
                disabled={disabled}
                value={settingRevDraft}
                onChange={(e) => setSettingRevDraft(e.target.value)}
                onKeyDown={handleTextInputKeyDown}
                className="min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-primary)] outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              />
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                data-testid="semantic-setting-link-btn"
                disabled={disabled}
                onClick={() => {
                  if (disabled) return;
                  const nextDoc = settingDocDraft.trim();
                  if (nextDoc.length === 0) {
                    showAlert("設定資料名を入力してください");
                    return;
                  }
                  const nextRev = settingRevDraft.trim() || "採用版 v1";
                  if (settingRevDraft !== nextRev) {
                    setSettingRevDraft(nextRev);
                  }
                  if (
                    nextDoc === resolvedProjectState.palette.settingDocTitle &&
                    nextRev === (resolvedProjectState.palette.settingRevision ?? "採用版 v1")
                  ) {
                    setStatusNotice((prev) => (prev?.tone === "alert" ? null : prev));
                    return;
                  }
                  semanticPaintActions.linkSettingDocument(nextDoc, nextRev, projectId);
                  showStatus(`設定資料「${nextDoc} (${nextRev})」へ関連付けました`);
                }}
                className="flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                採用版を紐づけ
              </button>
              {resolvedProjectState.palette.settingDocTitle && (
                <button
                  type="button"
                  data-testid="semantic-setting-unlink-btn"
                  disabled={disabled}
                  onClick={() => {
                    if (disabled) return;
                    semanticPaintActions.linkSettingDocument(null, null, projectId);
                    showStatus("設定資料との連携を解除しました（単独パレットとして継続）");
                  }}
                  className="shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  解除
                </button>
              )}
            </div>
          </div>
        </div>
      </details>

      {/* レイヤー塗りリセット・状態通知 */}
      <div className="flex items-center justify-between gap-1 text-[10px]">
        <span
          data-testid="semantic-paint-status-notice"
          role={statusNotice?.tone ?? "status"}
          className={`truncate ${
            statusNotice?.tone === "alert"
              ? "font-medium text-[var(--btn-danger-fg)]"
              : "text-[var(--text-secondary)]"
          }`}
        >
          {statusNotice?.text ??
            (activeSwatch
              ? `選択中: ${activeSwatch.group}・${activeSwatch.part} (${activeSwatch.hex})`
              : "色見本を選択してください")}
        </span>
        {layerId && (layerRegionCount > 0 || excludedRegions.length > 0) && (
          <button
            type="button"
            data-testid="semantic-paint-clear-layer-btn"
            disabled={disabled}
            onClick={() => {
              sliderDrafts.cancelActive(undefined, false);
              semanticPaintActions.clearLayerPaint(layerId, projectId);
              showStatus("この絵の部位塗りをクリアしました");
            }}
            className="flex shrink-0 items-center gap-0.5 rounded-[2px] border border-transparent px-1 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <RotateCcw className="h-2.5 w-2.5" />
            <span>塗りを消去</span>
          </button>
        )}
      </div>

      {/* 5. 独自色指定レシピ・コピー貼付・2案（A/B）比較・3形式色指定表共有 */}
      <div className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5">
        <div className="grid grid-cols-2 gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="semantic-paint-copy-btn"
            onClick={handleCopySettings}
            className={COMPACT_BTN_CLASS}
          >
            <Copy className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">設定をコピー</span>
          </button>
          <button
            type="button"
            disabled={disabled || !clipboardParams}
            data-testid="semantic-paint-paste-btn"
            onClick={handlePasteSettings}
            className={COMPACT_BTN_CLASS}
          >
            <ClipboardPaste className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">貼付</span>
          </button>
        </div>

        <div className="grid grid-cols-4 gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="semantic-paint-slot-a-save-btn"
            onClick={() => handleSaveSlot("A")}
            className={COMPACT_BTN_CLASS}
          >
            <span className="truncate">A記録</span>
          </button>
          <button
            type="button"
            disabled={disabled || !slotA}
            aria-pressed={activeSlot === "A"}
            data-testid="semantic-paint-slot-a-apply-btn"
            onClick={() => handleApplySlot("A")}
            className={activeSlot === "A" ? COMPACT_BTN_ACTIVE_CLASS : COMPACT_BTN_CLASS}
          >
            <span className="truncate">A案</span>
          </button>
          <button
            type="button"
            disabled={disabled}
            data-testid="semantic-paint-slot-b-save-btn"
            onClick={() => handleSaveSlot("B")}
            className={COMPACT_BTN_CLASS}
          >
            <span className="truncate">B記録</span>
          </button>
          <button
            type="button"
            disabled={disabled || !slotB}
            aria-pressed={activeSlot === "B"}
            data-testid="semantic-paint-slot-b-apply-btn"
            onClick={() => handleApplySlot("B")}
            className={activeSlot === "B" ? COMPACT_BTN_ACTIVE_CLASS : COMPACT_BTN_CLASS}
          >
            <span className="truncate">B案</span>
          </button>
        </div>

        <div className="flex min-w-0 items-center gap-1">
          <button
            type="button"
            aria-expanded={recipesOpen}
            data-testid="semantic-paint-recipes-toggle-btn"
            onClick={() => setRecipesOpen((prev) => !prev)}
            className={`flex-1 ${recipesOpen ? COMPACT_BTN_ACTIVE_CLASS : COMPACT_BTN_CLASS}`}
          >
            <Bookmark className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">レシピ ({allRecipes.length})</span>
            {recipesOpen ? (
              <ChevronUp className="h-2.5 w-2.5 shrink-0" />
            ) : (
              <ChevronDown className="h-2.5 w-2.5 shrink-0" />
            )}
          </button>
          <button
            type="button"
            aria-expanded={shareOpen}
            data-testid="semantic-paint-share-toggle-btn"
            onClick={() => setShareOpen((prev) => !prev)}
            className={`flex-1 ${shareOpen ? COMPACT_BTN_ACTIVE_CLASS : COMPACT_BTN_CLASS}`}
          >
            <Share2 className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">共有</span>
            {shareOpen ? (
              <ChevronUp className="h-2.5 w-2.5 shrink-0" />
            ) : (
              <ChevronDown className="h-2.5 w-2.5 shrink-0" />
            )}
          </button>
          <span
            data-testid="semantic-paint-ab-diff-badge"
            className={`shrink-0 whitespace-nowrap rounded-[2px] border px-1.5 py-1 text-[10px] font-medium tabular-nums ${
              abDiffCount > 0
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
            }`}
          >
            差分 {abDiffCount}
          </span>
        </div>

        {presetStore.warning && (
          <div
            data-testid="semantic-paint-store-warning"
            className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-1 text-[10px] leading-snug text-[var(--btn-danger-fg)]"
          >
            {presetStore.warning}
          </div>
        )}
      </div>

      {recipesOpen && (
        <div
          data-testid="semantic-paint-recipe-drawer"
          className="min-w-0 space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
        >
          <div className="flex items-center gap-1">
            <input
              type="text"
              value={recipeQuery}
              data-testid="semantic-paint-recipe-search-input"
              aria-label="レシピ検索"
              placeholder="レシピ名・メモ・部位を検索"
              onChange={(e) => setRecipeQuery(e.target.value)}
              onKeyDown={handleTextInputKeyDown}
              className="min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
            {recipeQuery && (
              <button
                type="button"
                aria-label="検索をクリア"
                data-testid="semantic-paint-recipe-search-clear-btn"
                onClick={() => setRecipeQuery("")}
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          <div
            data-testid="semantic-paint-recipe-count"
            className="text-[10px] text-[var(--text-secondary)] tabular-nums"
          >
            表示 {filteredRecipes.length} / {allRecipes.length} 件（独自 {customCount}件）
          </div>

          <div
            data-testid="semantic-paint-recipe-list"
            className="max-h-48 space-y-1 overflow-y-auto pr-0.5"
          >
            {filteredRecipes.length === 0 ? (
              <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-2 text-center text-[10px] text-[var(--text-secondary)]">
                該当するレシピがありません。
              </div>
            ) : (
              filteredRecipes.map((recipe) => (
                <div
                  key={recipe.id}
                  data-testid={`semantic-paint-recipe-row-${recipe.label}`}
                  className="flex min-w-0 items-start gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1"
                >
                  <button
                    type="button"
                    aria-pressed={recipe.favorite}
                    aria-label={`${recipe.label}をお気に入りに切替`}
                    data-testid={`semantic-paint-recipe-fav-${recipe.label}`}
                    onClick={() => handleToggleFavorite(recipe.id)}
                    className={`mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] border transition-colors ${
                      recipe.favorite
                        ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <Star
                      className="h-2.5 w-2.5"
                      fill={recipe.favorite ? "currentColor" : "none"}
                    />
                  </button>
                  <button
                    type="button"
                    disabled={disabled}
                    data-testid={`semantic-paint-recipe-apply-${recipe.label}`}
                    onClick={() => {
                      setActiveSlot(null);
                      applyRecipeParams(recipe.params);
                      showStatus(`「${recipe.label}」を適用しました`);
                    }}
                    className="min-w-0 flex-1 rounded-[2px] px-1 py-0.5 text-left transition-colors hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-100"
                  >
                    <div className="flex min-w-0 items-center gap-1">
                      <span className="truncate text-[10px] font-medium text-[var(--text-primary)]">
                        {recipe.label}
                      </span>
                      {recipe.isBuiltIn && (
                        <span className="shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1 py-0 text-[10px] text-[var(--text-secondary)]">
                          既定
                        </span>
                      )}
                    </div>
                    <div className="truncate text-[10px] text-[var(--text-secondary)]">
                      {formatSemanticPaintParamsSummary(recipe.params)}
                    </div>
                    {recipe.memo && (
                      <div className="truncate text-[10px] text-[var(--text-secondary)]">
                        {recipe.memo}
                      </div>
                    )}
                  </button>
                  <button
                    type="button"
                    disabled={recipe.isBuiltIn}
                    aria-label={
                      recipe.isBuiltIn
                        ? `${recipe.label}は既定のため削除不可`
                        : `${recipe.label}を削除`
                    }
                    title={recipe.isBuiltIn ? "既定パレットは削除できません" : "削除"}
                    data-testid={`semantic-paint-recipe-delete-${recipe.label}`}
                    onClick={() => handleDeleteRecipe(recipe.id, recipe.label)}
                    className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <Trash2 className="h-2.5 w-2.5" />
                  </button>
                </div>
              ))
            )}
          </div>

          <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
            <input
              type="text"
              value={newRecipeName}
              maxLength={40}
              data-testid="semantic-paint-recipe-name-input"
              aria-label="保存するレシピ名"
              placeholder="新しいレシピ名（例: 第3話・雨天）"
              onChange={(e) => setNewRecipeName(e.target.value)}
              onKeyDown={handleTextInputKeyDown}
              className="w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
            <input
              type="text"
              value={newRecipeMemo}
              maxLength={120}
              data-testid="semantic-paint-recipe-memo-input"
              aria-label="保存するレシピのメモ"
              placeholder="メモ（任意）"
              onChange={(e) => setNewRecipeMemo(e.target.value)}
              onKeyDown={handleTextInputKeyDown}
              className="w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
            <button
              type="button"
              data-testid="semantic-paint-recipe-save-btn"
              onClick={handleSaveRecipe}
              className="flex w-full items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--accent-tint)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--tone-blue-bg-hover)]"
            >
              <Bookmark className="h-2.5 w-2.5 shrink-0" />
              <span>現在設定を保存</span>
            </button>
          </div>
        </div>
      )}

      {shareOpen && (
        <div
          data-testid="semantic-paint-share-drawer"
          className="min-w-0 space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
        >
          <div className="flex items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
            <span className="font-medium text-[var(--text-primary)]">色指定表・設定の共有</span>
            <span className="tabular-nums">独自 {customCount}件</span>
          </div>

          <div className="grid grid-cols-3 gap-1">
            {(["markdown", "csv", "json"] as const).map((fmt) => (
              <button
                key={fmt}
                type="button"
                aria-pressed={exportFormat === fmt}
                data-testid={`semantic-paint-export-fmt-${fmt}`}
                onClick={() => setExportFormat(fmt)}
                className={exportFormat === fmt ? COMPACT_BTN_ACTIVE_CLASS : COMPACT_BTN_CLASS}
              >
                {fmt === "markdown" ? "Markdown" : fmt === "csv" ? "CSV" : "JSON"}
              </button>
            ))}
          </div>

          <pre
            data-testid="semantic-paint-export-preview"
            className="max-h-28 w-full min-w-0 overflow-auto whitespace-pre-wrap break-all rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5 font-mono text-[10px] leading-snug text-[var(--text-primary)]"
          >
            {exportResult.ok ? exportResult.text : exportResult.error}
          </pre>

          <div className="grid grid-cols-2 gap-1">
            <button
              type="button"
              disabled={!exportResult.ok}
              data-testid="semantic-paint-export-copy-btn"
              onClick={() => void handleCopyExport()}
              className={COMPACT_BTN_CLASS}
            >
              <Copy className="h-2.5 w-2.5 shrink-0" />
              <span className="truncate">コピー</span>
            </button>
            <button
              type="button"
              disabled={!exportResult.ok}
              data-testid="semantic-paint-export-download-btn"
              onClick={handleDownloadExport}
              className={COMPACT_BTN_CLASS}
            >
              <Download className="h-2.5 w-2.5 shrink-0" />
              <span className="truncate">書き出し</span>
            </button>
          </div>

          <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <label
                htmlFor="semantic-paint-import-policy"
                className="shrink-0 whitespace-nowrap text-[10px] text-[var(--text-secondary)]"
              >
                重複時
              </label>
              <select
                id="semantic-paint-import-policy"
                data-testid="semantic-paint-import-policy-select"
                value={conflictPolicy}
                onChange={(e) =>
                  setConflictPolicy(e.target.value as SemanticPaintImportConflictPolicy)
                }
                className="min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 py-1 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
              >
                <option value="skip">スキップ</option>
                <option value="overwrite">上書き</option>
                <option value="rename">別名保存</option>
              </select>
              <button
                type="button"
                data-testid="semantic-paint-import-file-btn"
                onClick={() => fileInputRef.current?.click()}
                className={`${COMPACT_BTN_CLASS} shrink-0 px-1.5`}
              >
                <Upload className="h-2.5 w-2.5 shrink-0" />
                <span>読込</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={handleFileChange}
              />
            </div>

            <textarea
              rows={3}
              value={importText}
              data-testid="semantic-paint-import-textarea"
              aria-label="取り込む設定データ"
              placeholder="JSON形式のレシピデータを貼り付け"
              onChange={(e) => setImportText(e.target.value)}
              className="w-full min-w-0 resize-y rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />

            <button
              type="button"
              data-testid="semantic-paint-import-apply-btn"
              onClick={handleImportJson}
              className="flex w-full items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--accent-tint)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--tone-blue-bg-hover)]"
            >
              <Upload className="h-2.5 w-2.5 shrink-0" />
              <span>取り込み</span>
            </button>
          </div>

          {shareNotice && (
            <div
              data-testid="semantic-paint-share-notice"
              className={`rounded-[2px] border px-1.5 py-1 text-[10px] leading-snug ${
                shareNotice.kind === "error"
                  ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
                  : "border-[var(--tone-blue-border)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
              }`}
            >
              {shareNotice.text}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
