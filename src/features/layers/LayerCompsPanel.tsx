import {
  ArrowDown,
  ArrowUp,
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Pencil,
  Redo2,
  RefreshCw,
  Search,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { isImeComposingKeyEvent } from "../../app/useStudioShortcuts";
import type { BlendModeDto, LayerDto_Serialize, LayerTransformDto } from "../../generated/bindings";
import {
  applyLayerCompPlan,
  captureLayerComp,
  computeLayerCompPairDiff,
  computeLayerCompStructuredDiff,
  countLayerCompDiffs,
  duplicateLayerComp,
  filterLayerComps,
  LAYER_COMP_STATUS_META,
  LAYER_COMP_STATUS_ORDER,
  type LayerComp,
  type LayerCompApplyPlan,
  type LayerCompStatus,
  moveLayerComp,
  normalizeLayerCompStatus,
  renameLayerComp,
  stepLayerComp,
  suggestNextLayerCompName,
  updateLayerComp,
  updateLayerCompMeta,
} from "./layerCompsEngine";
import {
  exportLayerCompsToCsv,
  exportLayerCompsToJson,
  exportLayerCompsToMarkdown,
  importLayerCompsFromJson,
  type LayerCompImportConflictPolicy,
} from "./layerCompsExchangeEngine";

export interface LayerCompsPanelProps {
  projectId: string | null;
  layers: readonly LayerDto_Serialize[];
  comps: readonly LayerComp[];
  activeCompId: string | null;
  onChangeComps: (nextComps: LayerComp[]) => void;
  onActiveCompChange: (compId: string | null) => void;
  onToggleVisibility: (layerId: string, visible: boolean) => void | Promise<void>;
  onSetOpacity: (layerId: string, opacity: number) => void | Promise<void>;
  onSetBlendMode?: (layerId: string, blendMode: BlendModeDto) => void | Promise<void>;
  onUpdateTransform: (layerId: string, transform: LayerTransformDto) => void | Promise<void>;
  onApplyLayerComp?: (comp: LayerComp, plan: LayerCompApplyPlan) => void | Promise<void>;
}

const MAX_HISTORY_STEPS = 50;

interface CompHistorySnapshot {
  readonly comps: LayerComp[];
  readonly activeCompId: string | null;
}

function cloneComps(comps: readonly LayerComp[]): LayerComp[] {
  return comps.map((c) => ({
    ...c,
    layers: c.layers.map((s) => ({
      ...s,
      ...(s.transform ? { transform: { ...s.transform } } : {}),
    })),
  }));
}

function formatCompTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "--:--";
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
}

function formatCaptureScopeSummary(comp: LayerComp): string {
  const parts: string[] = [];
  if (comp.captureVisibility) parts.push("表示");
  if (comp.captureOpacity) parts.push("不透明度");
  if (comp.capturePosition) parts.push("配置");
  return parts.length > 0 ? parts.join("・") : "記録対象なし";
}

export function LayerCompsPanel({
  projectId,
  layers,
  comps,
  activeCompId,
  onChangeComps,
  onActiveCompChange,
  onToggleVisibility,
  onSetOpacity,
  onSetBlendMode,
  onUpdateTransform,
  onApplyLayerComp,
}: LayerCompsPanelProps) {
  const suggestedName = useMemo(() => suggestNextLayerCompName(comps), [comps]);
  const [draftName, setDraftName] = useState("");
  const [captureVisibility, setCaptureVisibility] = useState(true);
  const [captureOpacity, setCaptureOpacity] = useState(true);
  const [capturePosition, setCapturePosition] = useState(true);
  const [editingCompId, setEditingCompId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | LayerCompStatus>("all");
  const [expandedDiffCompId, setExpandedDiffCompId] = useState<string | null>(null);
  const [diffBaseMode, setDiffBaseMode] = useState<string>("current");
  const [exchangeOpen, setExchangeOpen] = useState(false);
  const [exchangeFormat, setExchangeFormat] = useState<"markdown" | "csv" | "json">("markdown");
  const [exchangeText, setExchangeText] = useState("");
  const [importPolicy, setImportPolicy] = useState<LayerCompImportConflictPolicy>("skip");
  const [statusFeedback, setStatusFeedback] = useState<string | null>(null);
  const [past, setPast] = useState<CompHistorySnapshot[]>([]);
  const [future, setFuture] = useState<CompHistorySnapshot[]>([]);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const suppressCompBlurRef = useRef(false);

  const activeComp = useMemo(
    () => comps.find((item) => item.id === activeCompId) ?? null,
    [comps, activeCompId],
  );
  const activeDiffCount = useMemo(
    () => countLayerCompDiffs(activeComp, layers),
    [activeComp, layers],
  );
  const visibleComps = useMemo(
    () => filterLayerComps(comps, { query: searchQuery, statusFilter }),
    [comps, searchQuery, statusFilter],
  );

  const captureEnabled = captureVisibility || captureOpacity || capturePosition;
  const canSave = Boolean(projectId) && layers.length > 0 && captureEnabled;

  useEffect(() => {
    if (editingCompId && renameInputRef.current) {
      renameInputRef.current.focus();
      renameInputRef.current.select();
    }
  }, [editingCompId]);

  const commitComps = (nextComps: LayerComp[], nextActiveId?: string | null) => {
    setPast((prev) => [
      ...prev.slice(-(MAX_HISTORY_STEPS - 1)),
      { comps: cloneComps(comps), activeCompId },
    ]);
    setFuture([]);
    onChangeComps(nextComps);
    if (nextActiveId !== undefined) {
      const validNextId =
        nextActiveId && nextComps.some((c) => c.id === nextActiveId) ? nextActiveId : null;
      onActiveCompChange(validNextId);
    }
  };

  const handleUndo = () => {
    const prev = past[past.length - 1];
    if (!prev) return;
    setFuture((f) =>
      [{ comps: cloneComps(comps), activeCompId }, ...f].slice(0, MAX_HISTORY_STEPS),
    );
    setPast((p) => p.slice(0, -1));
    onChangeComps(prev.comps);
    const validId =
      prev.activeCompId && prev.comps.some((c) => c.id === prev.activeCompId)
        ? prev.activeCompId
        : null;
    onActiveCompChange(validId);
    setStatusFeedback("直前の変更を元に戻しました");
  };

  const handleRedo = () => {
    const next = future[0];
    if (!next) return;
    setPast((p) => [
      ...p.slice(-(MAX_HISTORY_STEPS - 1)),
      { comps: cloneComps(comps), activeCompId },
    ]);
    setFuture((f) => f.slice(1));
    onChangeComps(next.comps);
    const validId =
      next.activeCompId && next.comps.some((c) => c.id === next.activeCompId)
        ? next.activeCompId
        : null;
    onActiveCompChange(validId);
    setStatusFeedback("取り消した変更をやり直しました");
  };

  const handleSaveComp = () => {
    if (!canSave) return;
    const resolvedName = draftName.trim() || suggestedName;
    const created = captureLayerComp(resolvedName, layers, {
      captureVisibility,
      captureOpacity,
      capturePosition,
      status: "draft",
    });
    const nextComps = [...comps, created];
    commitComps(nextComps, created.id);
    setDraftName("");
    setStatusFeedback(`「${created.name}」を保存しました`);
  };

  const handleApplyComp = async (comp: LayerComp) => {
    const plan = await applyLayerCompPlan(comp, layers, {
      onToggleVisibility,
      onSetOpacity,
      onSetBlendMode,
      onUpdateTransform,
      onApplyLayerComp,
    });
    onActiveCompChange(comp.id);
    if (plan.skippedLockedLayerIds.length > 0) {
      setStatusFeedback(
        `「${comp.name}」へ切り替えました（ロック中 ${plan.skippedLockedLayerIds.length} 件を除外）`,
      );
    } else {
      setStatusFeedback(`「${comp.name}」へ切り替えました`);
    }
  };

  const handleStepComp = (direction: -1 | 1) => {
    const target = stepLayerComp(comps, activeCompId, direction);
    if (!target) return;
    void handleApplyComp(target);
  };

  const handleUpdateComp = (comp: LayerComp) => {
    const updated = updateLayerComp(comp, layers);
    const nextComps = comps.map((item) => (item.id === comp.id ? updated : item));
    commitComps(nextComps, updated.id);
    setStatusFeedback(`「${updated.name}」を現在の状態で更新しました`);
  };

  const beginInlineRename = (comp: LayerComp) => {
    suppressCompBlurRef.current = false;
    setEditingCompId(comp.id);
    setRenameDraft(comp.name);
  };

  const commitInlineRename = (comp: LayerComp) => {
    suppressCompBlurRef.current = true;
    const trimmed = renameDraft.trim();
    setEditingCompId(null);
    if (!trimmed || trimmed === comp.name) return;
    const renamed = renameLayerComp(comp, trimmed);
    const nextComps = comps.map((item) => (item.id === comp.id ? renamed : item));
    commitComps(nextComps);
    setStatusFeedback(`「${renamed.name}」へ名前を変更しました`);
  };

  const handleDuplicateComp = (comp: LayerComp) => {
    const duplicated = duplicateLayerComp(comp, comps);
    const index = comps.findIndex((item) => item.id === comp.id);
    const nextComps =
      index >= 0
        ? [...comps.slice(0, index + 1), duplicated, ...comps.slice(index + 1)]
        : [...comps, duplicated];
    commitComps(nextComps, duplicated.id);
    setStatusFeedback(`「${duplicated.name}」を複製しました`);
  };

  const handleDeleteComp = (comp: LayerComp) => {
    const nextComps = comps.filter((item) => item.id !== comp.id);
    const nextActiveId = activeCompId === comp.id ? null : activeCompId;
    commitComps(nextComps, nextActiveId);
    if (editingCompId === comp.id) setEditingCompId(null);
    if (expandedDiffCompId === comp.id) setExpandedDiffCompId(null);
    setStatusFeedback(`「${comp.name}」を削除しました`);
  };

  const handleMoveComp = (comp: LayerComp, direction: -1 | 1) => {
    const nextComps = moveLayerComp(comps, comp.id, direction);
    if (nextComps.every((item, idx) => item.id === comps[idx]?.id)) return;
    commitComps(nextComps);
    setStatusFeedback(`「${comp.name}」を${direction === -1 ? "上" : "下"}へ移動しました`);
  };

  const handleChangeMeta = (
    comp: LayerComp,
    patch: { readonly status?: LayerCompStatus; readonly note?: string },
  ) => {
    const updated = updateLayerCompMeta(comp, patch);
    const nextComps = comps.map((item) => (item.id === comp.id ? updated : item));
    commitComps(nextComps);
  };

  const handleExport = (format: "markdown" | "csv" | "json") => {
    setExchangeFormat(format);
    if (comps.length === 0) {
      setExchangeText("");
      setStatusFeedback("書き出せるバリエーション案がありません");
      return;
    }
    const output =
      format === "markdown"
        ? exportLayerCompsToMarkdown(comps)
        : format === "csv"
          ? exportLayerCompsToCsv(comps)
          : exportLayerCompsToJson(comps, layers);
    setExchangeText(output);
    const label =
      format === "markdown" ? "Markdown 仕様一覧" : format === "csv" ? "CSV 台帳" : "JSON パック";
    setStatusFeedback(`${comps.length} 案を ${label} 形式で生成しました`);
  };

  const handleCopyExchange = async () => {
    if (!exchangeText.trim()) {
      setStatusFeedback("コピーするテキストがありません");
      return;
    }
    try {
      await navigator.clipboard.writeText(exchangeText);
      setStatusFeedback("クリップボードへコピーしました");
    } catch {
      setStatusFeedback("プレビュー欄のテキストを選択してコピーしてください");
    }
  };

  const handleSaveExchangeFile = () => {
    if (!exchangeText.trim()) {
      setStatusFeedback("先に書き出しを生成してください");
      return;
    }
    const ext = exchangeFormat === "markdown" ? "md" : exchangeFormat === "csv" ? "csv" : "json";
    const mime =
      exchangeFormat === "markdown"
        ? "text/markdown;charset=utf-8"
        : exchangeFormat === "csv"
          ? "text/csv;charset=utf-8"
          : "application/json;charset=utf-8";
    const blob = new Blob([exchangeText], { type: mime });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `layer-comps.${ext}`;
    anchor.click();
    URL.revokeObjectURL(url);
    setStatusFeedback(`layer-comps.${ext} を保存しました`);
  };

  const handleImportJson = () => {
    const result = importLayerCompsFromJson(exchangeText, comps, layers, importPolicy);
    if (!result.ok) {
      setStatusFeedback(
        `${result.error ?? "取り込みに失敗しました"}${
          result.invalidCount > 0 ? `（無効 ${result.invalidCount} 件）` : ""
        }`,
      );
      return;
    }
    if (result.addedCount > 0 || result.updatedCount > 0) {
      commitComps(result.comps, activeCompId);
    }
    const missingNote =
      result.missingLayerRefCount > 0 ? ` / 欠損層 ${result.missingLayerRefCount} 件` : "";
    setStatusFeedback(
      `追加 ${result.addedCount} 件 / 更新 ${result.updatedCount} 件 / スキップ ${result.skippedCount} 件 / 無効 ${result.invalidCount} 件${missingNote}`,
    );
  };

  return (
    <section
      aria-label="レイヤーカンプ（バリエーション比較）"
      data-testid="layer-comps-panel"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-panel)]"
    >
      {/* Top Capture & Quick-Cycle Bar */}
      <div className="shrink-0 space-y-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-2">
        <div className="flex items-center gap-1">
          <input
            type="text"
            value={draftName}
            onChange={(e) => setDraftName(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (isImeComposingKeyEvent(e)) return;
              if (e.key === "Enter") {
                e.preventDefault();
                handleSaveComp();
              } else if (e.key === "Escape") {
                setDraftName("");
              }
            }}
            placeholder={suggestedName}
            aria-label="バリエーション名"
            data-testid="layer-comp-name-input"
            disabled={!projectId}
            className="h-[24px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          />
          <button
            type="button"
            disabled={!canSave}
            onClick={handleSaveComp}
            data-testid="layer-comp-save-btn"
            title="現在のレイヤー状態を新しい案として保存"
            className="flex h-[24px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] transition-colors enabled:hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <BookmarkPlus className="h-3 w-3 text-[var(--accent-focus)]" />
            <span>保存</span>
          </button>
          <div className="flex shrink-0 items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)]">
            <button
              type="button"
              disabled={comps.length === 0}
              onClick={() => handleStepComp(-1)}
              aria-label="前の案へ切り替え"
              title="前の案へ（◀）"
              data-testid="layer-comp-prev-btn"
              className="flex h-[22px] w-[20px] items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <ChevronLeft className="h-3 w-3" />
            </button>
            <button
              type="button"
              disabled={comps.length === 0}
              onClick={() => handleStepComp(1)}
              aria-label="次の案へ切り替え"
              title="次の案へ（▶）"
              data-testid="layer-comp-next-btn"
              className="flex h-[22px] w-[20px] items-center justify-center border-l border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <ChevronRight className="h-3 w-3" />
            </button>
          </div>
        </div>

        {/* Capture Flags + Dedicated Undo/Redo + Spec/Share Toggle */}
        <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
          <div className="flex items-center gap-1.5">
            <span className="shrink-0 text-[10px] text-[var(--text-muted)]">記録:</span>
            <label className="flex shrink-0 cursor-pointer items-center gap-0.5">
              <input
                type="checkbox"
                checked={captureVisibility}
                onChange={(e) => setCaptureVisibility(e.target.checked)}
                data-testid="layer-comp-capture-visibility"
                className="h-3 w-3 accent-[var(--accent-focus)]"
              />
              <span>表示</span>
            </label>
            <label className="flex shrink-0 cursor-pointer items-center gap-0.5">
              <input
                type="checkbox"
                checked={captureOpacity}
                onChange={(e) => setCaptureOpacity(e.target.checked)}
                data-testid="layer-comp-capture-opacity"
                className="h-3 w-3 accent-[var(--accent-focus)]"
              />
              <span>透過</span>
            </label>
            <label className="flex shrink-0 cursor-pointer items-center gap-0.5">
              <input
                type="checkbox"
                checked={capturePosition}
                onChange={(e) => setCapturePosition(e.target.checked)}
                data-testid="layer-comp-capture-position"
                className="h-3 w-3 accent-[var(--accent-focus)]"
              />
              <span>配置</span>
            </label>
          </div>

          <div className="flex items-center gap-0.5">
            <button
              type="button"
              disabled={past.length === 0}
              data-testid="layer-comp-undo-btn"
              aria-label="バリエーション操作を元に戻す"
              title="元に戻す"
              onClick={handleUndo}
              className="flex h-[20px] w-[20px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Undo2 className="h-2.5 w-2.5" />
            </button>
            <button
              type="button"
              disabled={future.length === 0}
              data-testid="layer-comp-redo-btn"
              aria-label="バリエーション操作をやり直す"
              title="やり直す"
              onClick={handleRedo}
              className="flex h-[20px] w-[20px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Redo2 className="h-2.5 w-2.5" />
            </button>
            <button
              type="button"
              data-testid="layer-comp-exchange-toggle-btn"
              aria-expanded={exchangeOpen}
              onClick={() => setExchangeOpen((prev) => !prev)}
              className={`inline-flex h-[20px] items-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium ${
                exchangeOpen
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Download className="h-2.5 w-2.5" />
              <span>仕様・共有</span>
            </button>
          </div>
        </div>

        {/* Search & Status Filter */}
        <div className="space-y-1">
          <div className="relative">
            <Search className="pointer-events-none absolute left-1.5 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              type="search"
              aria-label="案名・提案メモを検索"
              data-testid="layer-comp-search-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => e.stopPropagation()}
              placeholder="案名・提案メモを検索"
              className="h-[22px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] pl-5 pr-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent-focus)]"
            />
          </div>
          <div className="flex flex-wrap items-center gap-1 text-[10px]">
            <button
              type="button"
              data-testid="layer-comp-status-filter-all"
              aria-pressed={statusFilter === "all"}
              onClick={() => setStatusFilter("all")}
              className={`h-[19px] rounded-[2px] border px-1.5 font-medium ${
                statusFilter === "all"
                  ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                  : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              すべて ({comps.length})
            </button>
            {LAYER_COMP_STATUS_ORDER.map((st) => {
              const count = comps.filter((c) => normalizeLayerCompStatus(c.status) === st).length;
              const active = statusFilter === st;
              return (
                <button
                  key={st}
                  type="button"
                  data-testid={`layer-comp-status-filter-${st}`}
                  aria-pressed={active}
                  onClick={() => setStatusFilter(st)}
                  className={`h-[19px] rounded-[2px] border px-1.5 font-medium ${
                    active
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {LAYER_COMP_STATUS_META[st].labelJa} ({count})
                </button>
              );
            })}
          </div>
        </div>

        {/* Spec Export & JSON Share Drawer */}
        {exchangeOpen && (
          <div
            data-testid="layer-comp-exchange-panel"
            className="space-y-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2 text-[10px]"
          >
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                data-testid="layer-comp-export-md-btn"
                onClick={() => handleExport("markdown")}
                className="h-[20px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                Markdown
              </button>
              <button
                type="button"
                data-testid="layer-comp-export-csv-btn"
                onClick={() => handleExport("csv")}
                className="h-[20px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                CSV
              </button>
              <button
                type="button"
                data-testid="layer-comp-export-json-btn"
                onClick={() => handleExport("json")}
                className="h-[20px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                JSON
              </button>
              <button
                type="button"
                data-testid="layer-comp-exchange-copy-btn"
                onClick={() => void handleCopyExchange()}
                className="ml-auto inline-flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <Copy className="h-2.5 w-2.5" />
                <span>コピー</span>
              </button>
              <button
                type="button"
                data-testid="layer-comp-exchange-save-btn"
                onClick={handleSaveExchangeFile}
                className="inline-flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <Download className="h-2.5 w-2.5" />
                <span>保存</span>
              </button>
            </div>

            <textarea
              aria-label="仕様書・共有 JSON テキスト"
              data-testid="layer-comp-exchange-textarea"
              rows={4}
              value={exchangeText}
              onChange={(e) => setExchangeText(e.target.value)}
              onKeyDown={(e) => e.stopPropagation()}
              placeholder="Markdown / CSV / JSON の出力確認、または共有 JSON を貼り付けて取り込み"
              className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] leading-snug text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
            />

            <div className="flex items-center gap-1">
              <select
                aria-label="重複時の処理"
                data-testid="layer-comp-import-policy-select"
                value={importPolicy}
                onChange={(e) => setImportPolicy(e.target.value as LayerCompImportConflictPolicy)}
                className="h-[20px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)]"
              >
                <option value="skip">重複: スキップ</option>
                <option value="overwrite">重複: 上書き更新</option>
                <option value="rename">重複: 別名追加</option>
              </select>
              <button
                type="button"
                data-testid="layer-comp-import-json-btn"
                onClick={handleImportJson}
                className="inline-flex h-[20px] shrink-0 items-center gap-0.5 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Upload className="h-2.5 w-2.5" />
                <span>JSON 取込</span>
              </button>
            </div>
          </div>
        )}

        {/* Active Comp Summary + Unsaved Diff Indicator */}
        {activeComp && activeDiffCount > 0 && (
          <div
            data-testid="layer-comp-unsaved-banner"
            className="flex items-center justify-between gap-1.5 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1 text-[10px] text-[var(--tone-amber-fg)]"
          >
            <span className="truncate font-medium">未保存の変更 ({activeDiffCount})</span>
            <button
              type="button"
              onClick={() => handleUpdateComp(activeComp)}
              data-testid="layer-comp-unsaved-update-btn"
              className="shrink-0 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--tone-amber-fg)] hover:bg-[var(--bg-hover)]"
            >
              現在の状態で更新
            </button>
          </div>
        )}
      </div>

      {/* Status Toast / Feedback Banner */}
      {statusFeedback && (
        <div
          role="status"
          data-testid="layer-comp-status-banner"
          className="flex shrink-0 items-center justify-between gap-1 border-b border-[var(--border-subtle)] bg-[var(--accent-tint)] px-2 py-1 text-[10px] text-[var(--text-primary)]"
        >
          <span className="truncate">{statusFeedback}</span>
          <button
            type="button"
            aria-label="通知を閉じる"
            onClick={() => setStatusFeedback(null)}
            className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-2.5 w-2.5" />
          </button>
        </div>
      )}

      {/* Saved Comps List */}
      <ul
        aria-label="保存済みバリエーション一覧"
        className="m-0 flex min-h-0 flex-1 list-none flex-col gap-1.5 overflow-y-auto p-2"
      >
        {comps.length === 0 ? (
          <li
            data-testid="layer-comps-empty"
            className="shrink-0 rounded-[3px] border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-4 text-center"
          >
            <p className="text-[11px] font-medium text-[var(--text-secondary)]">
              保存された案がありません
            </p>
            <p className="mt-1 text-[10px] leading-relaxed text-[var(--text-muted)]">
              現在のレイヤー表示・不透明度・配置を「保存」すると、A案・B案をワンクリックで切り替え比較できます。
            </p>
          </li>
        ) : visibleComps.length === 0 ? (
          <li
            data-testid="layer-comps-empty-search"
            className="shrink-0 space-y-1.5 rounded-[3px] border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-3 text-center"
          >
            <p className="text-[10px] text-[var(--text-muted)]">条件に一致する案が見つかりません</p>
            <button
              type="button"
              onClick={() => {
                setSearchQuery("");
                setStatusFilter("all");
              }}
              className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              絞り込みを解除
            </button>
          </li>
        ) : (
          visibleComps.map((comp) => {
            const globalIndex = comps.findIndex((c) => c.id === comp.id);
            const isActive = comp.id === activeCompId;
            const isEditing = comp.id === editingCompId;
            const compStatus = normalizeLayerCompStatus(comp.status);
            const rowDiffCount = isActive ? activeDiffCount : countLayerCompDiffs(comp, layers);
            const showDiffBadge = isActive && rowDiffCount > 0;
            const isDiffExpanded = expandedDiffCompId === comp.id;

            const baseComp =
              diffBaseMode !== "current"
                ? (comps.find((c) => c.id === diffBaseMode && c.id !== comp.id) ?? null)
                : null;
            const structuredDiff = isDiffExpanded
              ? baseComp
                ? computeLayerCompPairDiff(comp, baseComp, layers)
                : computeLayerCompStructuredDiff(comp, layers)
              : null;

            return (
              <li
                key={comp.id}
                data-layer-comp-row={comp.id}
                data-layer-comp-active={isActive ? "true" : "false"}
                className={`shrink-0 rounded-[3px] border transition-colors ${
                  isActive
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <div className="flex items-start gap-1.5 px-2 pt-1.5 pb-1">
                  <span
                    aria-hidden="true"
                    className={`mt-1 h-2 w-2 shrink-0 rounded-full ${
                      isActive
                        ? "bg-[var(--accent-focus)]"
                        : "border border-[var(--border-default)] bg-transparent"
                    }`}
                  />

                  {isEditing ? (
                    <div className="flex min-w-0 flex-1 items-center gap-1">
                      <input
                        ref={renameInputRef}
                        type="text"
                        value={renameDraft}
                        onChange={(e) => setRenameDraft(e.target.value)}
                        onBlur={() => {
                          if (suppressCompBlurRef.current) {
                            suppressCompBlurRef.current = false;
                            return;
                          }
                          commitInlineRename(comp);
                        }}
                        onKeyDown={(e) => {
                          e.stopPropagation();
                          if (isImeComposingKeyEvent(e)) return;
                          if (e.key === "Enter") {
                            e.preventDefault();
                            suppressCompBlurRef.current = true;
                            commitInlineRename(comp);
                          } else if (e.key === "Escape") {
                            e.preventDefault();
                            suppressCompBlurRef.current = true;
                            setEditingCompId(null);
                          }
                        }}
                        aria-label="バリエーション名を編集"
                        data-comp-rename-input={comp.id}
                        className="h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--bg-canvas)] px-1.5 text-[11px] text-[var(--text-primary)] outline-none"
                      />
                      <button
                        type="button"
                        aria-label="名前変更を確定"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => commitInlineRename(comp)}
                        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[2px] text-[var(--accent-focus)] hover:bg-[var(--bg-active)]"
                      >
                        <Check className="h-3 w-3" />
                      </button>
                    </div>
                  ) : (
                    <div className="min-w-0 flex-1 space-y-1">
                      <button
                        type="button"
                        onClick={() => void handleApplyComp(comp)}
                        onDoubleClick={() => beginInlineRename(comp)}
                        data-comp-select-btn={comp.id}
                        title={`「${comp.name}」へ切り替え（ダブルクリックで名前変更）`}
                        className="block w-full min-w-0 text-left"
                      >
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-[11px] font-semibold text-[var(--text-primary)]">
                            {comp.name}
                          </span>
                          {showDiffBadge && (
                            <span
                              data-comp-diff-badge={comp.id}
                              className="shrink-0 rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1 py-0 text-[10px] font-semibold tabular-nums text-[var(--tone-amber-fg)]"
                            >
                              変更 {rowDiffCount}件
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 flex items-center gap-1 text-[10px] tabular-nums text-[var(--text-muted)]">
                          <span>{formatCompTimestamp(comp.updatedAt)}</span>
                          <span>·</span>
                          <span>{comp.layers.length}層</span>
                          <span>·</span>
                          <span className="truncate">{formatCaptureScopeSummary(comp)}</span>
                        </div>
                      </button>

                      {/* Status & Proposal Note */}
                      <div className="flex items-center gap-1">
                        <select
                          aria-label={`${comp.name} の承認状態`}
                          data-comp-status-select={comp.id}
                          value={compStatus}
                          onChange={(e) =>
                            handleChangeMeta(comp, { status: e.target.value as LayerCompStatus })
                          }
                          className={`h-[19px] shrink-0 rounded-[2px] border px-1 text-[10px] font-medium outline-none ${LAYER_COMP_STATUS_META[compStatus].badgeClass}`}
                        >
                          {LAYER_COMP_STATUS_ORDER.map((st) => (
                            <option key={st} value={st}>
                              {LAYER_COMP_STATUS_META[st].labelJa}
                            </option>
                          ))}
                        </select>
                        <input
                          type="text"
                          aria-label={`${comp.name} の提案メモ`}
                          data-comp-note-input={comp.id}
                          value={comp.note ?? ""}
                          onChange={(e) => handleChangeMeta(comp, { note: e.target.value })}
                          onKeyDown={(e) => e.stopPropagation()}
                          placeholder="提案メモ"
                          maxLength={200}
                          className="h-[19px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent-focus)]"
                        />
                      </div>
                    </div>
                  )}
                </div>

                {/* Expandable Structured Layer Diff Preview */}
                {isDiffExpanded && structuredDiff && (
                  <div
                    data-testid="layer-comp-diff-drawer"
                    className="mx-2 mb-1.5 space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5 text-[10px]"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-semibold text-[var(--text-secondary)]">比較基準</span>
                      <select
                        aria-label="差分比較基準"
                        data-testid="layer-comp-diff-base-select"
                        value={diffBaseMode}
                        onChange={(e) => setDiffBaseMode(e.target.value)}
                        className="h-[19px] min-w-0 max-w-[140px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 text-[10px] text-[var(--text-primary)]"
                      >
                        <option value="current">現在の画面</option>
                        {comps
                          .filter((c) => c.id !== comp.id)
                          .map((other) => (
                            <option key={other.id} value={other.id}>
                              {other.name}
                            </option>
                          ))}
                      </select>
                    </div>
                    {structuredDiff.items.length === 0 ? (
                      <div className="text-[10px] text-[var(--text-muted)]">差分はありません</div>
                    ) : (
                      <div className="space-y-1">
                        {structuredDiff.items.map((item) => (
                          <div
                            key={`${item.kind}-${item.layerName}`}
                            className={`rounded-[2px] border px-1.5 py-1 ${
                              item.kind === "missing"
                                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
                            }`}
                          >
                            <div className="font-semibold">
                              {item.kind === "missing" ? `欠損: ${item.layerName}` : item.layerName}
                            </div>
                            <div className="text-[10px] text-[var(--text-secondary)]">
                              {item.changes.join(" / ")}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Action Row */}
                <div className="flex flex-wrap items-center justify-between gap-1 border-t border-[var(--border-subtle)] px-1.5 py-1">
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void handleApplyComp(comp)}
                      data-comp-apply-btn={comp.id}
                      className={`h-[20px] shrink-0 rounded-[2px] border px-1.5 text-[10px] font-semibold transition-colors ${
                        isActive
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      適用
                    </button>
                    <button
                      type="button"
                      onClick={() => handleUpdateComp(comp)}
                      data-comp-update-btn={comp.id}
                      title="現在のレイヤー状態でこの案を上書き更新"
                      className="flex h-[20px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
                    >
                      <RefreshCw className="h-2.5 w-2.5" />
                      <span>現在の状態で更新</span>
                    </button>
                    <button
                      type="button"
                      data-comp-diff-toggle={comp.id}
                      aria-expanded={isDiffExpanded}
                      onClick={() =>
                        setExpandedDiffCompId((prev) => (prev === comp.id ? null : comp.id))
                      }
                      className={`flex h-[20px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border px-1 text-[10px] ${
                        isDiffExpanded
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      <ChevronDown
                        className={`h-2.5 w-2.5 transition-transform ${
                          isDiffExpanded ? "rotate-180" : ""
                        }`}
                      />
                      <span>差分</span>
                    </button>
                  </div>

                  <div className="flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      disabled={globalIndex <= 0}
                      aria-label={`${comp.name} を上へ移動`}
                      title="上へ移動"
                      data-comp-move-up-btn={comp.id}
                      onClick={() => handleMoveComp(comp, -1)}
                      className="flex h-5 w-4 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-active)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      <ArrowUp className="h-2.5 w-2.5" />
                    </button>
                    <button
                      type="button"
                      disabled={globalIndex >= comps.length - 1}
                      aria-label={`${comp.name} を下へ移動`}
                      title="下へ移動"
                      data-comp-move-down-btn={comp.id}
                      onClick={() => handleMoveComp(comp, 1)}
                      className="flex h-5 w-4 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-active)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      <ArrowDown className="h-2.5 w-2.5" />
                    </button>
                    <button
                      type="button"
                      aria-label={`${comp.name} の名前を変更`}
                      title="名前を変更"
                      data-comp-rename-btn={comp.id}
                      onClick={() => beginInlineRename(comp)}
                      className="flex h-5 w-4 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-active)] hover:text-[var(--text-primary)]"
                    >
                      <Pencil className="h-2.5 w-2.5" />
                    </button>
                    <button
                      type="button"
                      aria-label={`${comp.name} を複製`}
                      title="複製"
                      data-comp-duplicate-btn={comp.id}
                      onClick={() => handleDuplicateComp(comp)}
                      className="flex h-5 w-4 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-active)] hover:text-[var(--text-primary)]"
                    >
                      <Copy className="h-2.5 w-2.5" />
                    </button>
                    <button
                      type="button"
                      aria-label={`${comp.name} を削除`}
                      title="削除"
                      data-comp-delete-btn={comp.id}
                      onClick={() => handleDeleteComp(comp)}
                      className="flex h-5 w-4 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-active)] hover:text-[var(--status-danger)]"
                    >
                      <Trash2 className="h-2.5 w-2.5" />
                    </button>
                  </div>
                </div>
              </li>
            );
          })
        )}
      </ul>
    </section>
  );
}
