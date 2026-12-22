import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Circle,
  Copy,
  Download,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Search,
  Square,
  Star,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import {
  type ActionMacroExecutionSummary,
  type ActionMacroStepExecutor,
  ActionRecorderSession,
  type ActionRecorderSessionState,
  appendStepToCustomActionMacro,
  countActiveActionMacroFavorites,
  duplicateActionMacro,
  filterAndSortActionMacros,
  formatMacroCategoryLabelJa,
  formatMacroStepKindLabelJa,
  getBuiltInActionMacros,
  isBuiltInActionMacroId,
  loadActionMacroFavorites,
  loadActionMacros,
  type MacroActionCategory,
  moveMacroStep,
  parseActionMacrosJson,
  QUICK_MACRO_STEP_TEMPLATES,
  type RecordedActionMacro,
  removeMacroStep,
  runActionMacroSequential,
  saveActionMacroFavorites,
  saveActionMacros,
  serializeActionMacrosJson,
  toggleActionMacroFavorite,
  toggleMacroStep,
  updateCustomActionMacroMeta,
} from "./actionsMacroEngine";
import type { PresetWorkspaceMode } from "./presetCatalog";

export interface ActionsMacroPanelProps {
  activeStudioMode?: PresetWorkspaceMode;
  onExecuteStep?: ActionMacroStepExecutor;
  onExecutionComplete?: (summary: ActionMacroExecutionSummary) => void;
  className?: string;
}

type CategoryFilter = "all" | MacroActionCategory;

const CATEGORY_FILTERS: readonly { id: CategoryFilter; labelJa: string }[] = [
  { id: "all", labelJa: "すべて" },
  { id: "photo", labelJa: "写真" },
  { id: "timeline", labelJa: "動画" },
  { id: "both", labelJa: "共通" },
] as const;

export function ActionsMacroPanel({
  activeStudioMode,
  onExecuteStep,
  onExecutionComplete,
  className = "",
}: ActionsMacroPanelProps) {
  const recorderRef = useRef<ActionRecorderSession | null>(null);
  if (!recorderRef.current) {
    recorderRef.current = new ActionRecorderSession();
  }

  const [macros, setMacros] = useState<RecordedActionMacro[]>(() => loadActionMacros());
  const [recorderState, setRecorderState] = useState<ActionRecorderSessionState>(() =>
    recorderRef.current ? recorderRef.current.getState() : new ActionRecorderSession().getState(),
  );
  const [draftName, setDraftName] = useState("");
  const [draftCategory, setDraftCategory] = useState<MacroActionCategory>(() =>
    activeStudioMode === "photo" ? "photo" : activeStudioMode === "timeline" ? "timeline" : "both",
  );
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>(
    QUICK_MACRO_STEP_TEMPLATES[0].templateId,
  );
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [favoriteIds, setFavoriteIds] = useState<string[]>(() => loadActionMacroFavorites());
  const [editingMacroId, setEditingMacroId] = useState<string | null>(null);
  const [editNameDraft, setEditNameDraft] = useState("");
  const [editDescDraft, setEditDescDraft] = useState("");
  const [appendTemplateId, setAppendTemplateId] = useState<string>(
    QUICK_MACRO_STEP_TEMPLATES[0].templateId,
  );
  const [expandedMacroId, setExpandedMacroId] = useState<string | null>(
    () => loadActionMacros()[0]?.id ?? null,
  );
  const [runningMacroId, setRunningMacroId] = useState<string | null>(null);
  const [executionBanner, setExecutionBanner] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [shareDrawerMode, setShareDrawerMode] = useState<"closed" | "export" | "import">("closed");
  const [shareText, setShareText] = useState("");

  const builtInCount = useMemo(
    () => macros.filter((macro) => Boolean(macro.builtIn)).length,
    [macros],
  );
  const customCount = macros.length - builtInCount;
  const activeFavoriteCount = useMemo(
    () => countActiveActionMacroFavorites(macros, favoriteIds),
    [macros, favoriteIds],
  );

  const filteredMacros = useMemo(
    () =>
      filterAndSortActionMacros(macros, {
        category: categoryFilter,
        query: searchQuery,
        favoritesOnly,
        favoriteIds,
      }),
    [categoryFilter, favoriteIds, favoritesOnly, macros, searchQuery],
  );

  const updateMacrosAndPersist = (
    updater: (prev: RecordedActionMacro[]) => RecordedActionMacro[],
  ) => {
    setMacros((prev) => {
      const next = updater(prev);
      saveActionMacros(next);
      return next;
    });
  };

  const handleStartRecording = () => {
    const recorder = recorderRef.current;
    if (!recorder) return;
    const actionName = draftName.trim() || `マイアクション ${customCount + 1}`;
    const nextRec = recorder.startRecording(actionName, draftCategory);
    setRecorderState(nextRec);
    setErrorBanner(null);
    setExecutionBanner(
      `「${nextRec.name}」の操作記録を開始しました。下のメニューから手順を追加してください。`,
    );
  };

  const handleAddRecordedStep = () => {
    const recorder = recorderRef.current;
    if (!recorder || !recorderState.active) return;
    const template =
      QUICK_MACRO_STEP_TEMPLATES.find((item) => item.templateId === selectedTemplateId) ??
      QUICK_MACRO_STEP_TEMPLATES[0];
    recorder.recordStep({
      kind: template.kind,
      labelJa: template.labelJa,
      params: { ...template.params },
    });
    setRecorderState(recorder.getState());
    setErrorBanner(null);
  };

  const handleStopRecording = () => {
    const recorder = recorderRef.current;
    if (!recorder) return;
    const saved = recorder.stopRecording();
    setRecorderState(recorder.getState());
    if (!saved) {
      setErrorBanner("記録された手順がありません。1件以上追加してから記録停止してください。");
      return;
    }
    setMacros((prev) => [...prev.filter((item) => item.id !== saved.id), saved]);
    setExpandedMacroId(saved.id);
    setDraftName("");
    setErrorBanner(null);
    setExecutionBanner(
      `独自アクション「${saved.name}」（${saved.steps.length}手順）を保存しました。`,
    );
  };

  const handleCancelRecording = () => {
    const recorder = recorderRef.current;
    if (!recorder) return;
    recorder.cancelRecording();
    setRecorderState(recorder.getState());
    setErrorBanner(null);
    setExecutionBanner("操作記録を中止しました。");
  };

  const handleToggleStep = (macroId: string, stepId: string) => {
    updateMacrosAndPersist((prev) =>
      prev.map((macro) => (macro.id === macroId ? toggleMacroStep(macro, stepId) : macro)),
    );
  };

  const handleMoveStep = (macroId: string, stepId: string, direction: -1 | 1) => {
    updateMacrosAndPersist((prev) =>
      prev.map((macro) => (macro.id === macroId ? moveMacroStep(macro, stepId, direction) : macro)),
    );
  };

  const handleRemoveStep = (macroId: string, stepId: string) => {
    updateMacrosAndPersist((prev) =>
      prev.map((macro) => {
        if (macro.id !== macroId) return macro;
        if (macro.steps.length <= 1) return macro;
        return removeMacroStep(macro, stepId);
      }),
    );
  };

  const handleResetBuiltInMacro = (macroId: string) => {
    const original = getBuiltInActionMacros().find((item) => item.id === macroId);
    if (!original) return;
    setMacros((prev) => prev.map((macro) => (macro.id === macroId ? original : macro)));
    setExecutionBanner(`「${original.name}」を初期手順に戻しました。`);
    setErrorBanner(null);
  };

  const handleDuplicateMacro = (macro: RecordedActionMacro) => {
    const duplicated = duplicateActionMacro(macro);
    updateMacrosAndPersist((prev) => [...prev, duplicated]);
    setExpandedMacroId(duplicated.id);
    setErrorBanner(null);
    setExecutionBanner(`「${duplicated.name}」を複製して保存しました。`);
  };

  const handleToggleFavorite = (macroId: string) => {
    setFavoriteIds((prev) => {
      const next = toggleActionMacroFavorite(prev, macroId);
      saveActionMacroFavorites(next);
      return next;
    });
  };

  const handleStartEditMeta = (macro: RecordedActionMacro) => {
    if (macro.builtIn || isBuiltInActionMacroId(macro.id)) {
      setErrorBanner("定番アクションは編集できません。複製してから変更してください。");
      return;
    }
    setEditingMacroId(macro.id);
    setEditNameDraft(macro.name);
    setEditDescDraft(macro.description);
    setErrorBanner(null);
  };

  const handleSaveEditMeta = (macro: RecordedActionMacro) => {
    const res = updateCustomActionMacroMeta(macro, editNameDraft, editDescDraft);
    if (!res.ok) {
      setErrorBanner(res.messageJa);
      return;
    }
    updateMacrosAndPersist((prev) => prev.map((item) => (item.id === macro.id ? res.macro : item)));
    setEditingMacroId(null);
    setErrorBanner(null);
    setExecutionBanner(res.messageJa);
  };

  const handleAppendStep = (macro: RecordedActionMacro) => {
    const template =
      QUICK_MACRO_STEP_TEMPLATES.find((item) => item.templateId === appendTemplateId) ??
      QUICK_MACRO_STEP_TEMPLATES[0];
    const res = appendStepToCustomActionMacro(macro, {
      kind: template.kind,
      labelJa: template.labelJa,
      params: { ...template.params },
    });
    if (!res.ok) {
      setErrorBanner(res.messageJa);
      return;
    }
    updateMacrosAndPersist((prev) => prev.map((item) => (item.id === macro.id ? res.macro : item)));
    setErrorBanner(null);
    setExecutionBanner(res.messageJa);
  };

  const handleDeleteMacro = (macro: RecordedActionMacro) => {
    if (macro.builtIn || isBuiltInActionMacroId(macro.id)) return;
    updateMacrosAndPersist((prev) => prev.filter((item) => item.id !== macro.id));
    setFavoriteIds((prev) => {
      const next = prev.filter((id) => id !== macro.id);
      saveActionMacroFavorites(next);
      return next;
    });
    if (expandedMacroId === macro.id) {
      setExpandedMacroId(null);
    }
    if (editingMacroId === macro.id) {
      setEditingMacroId(null);
    }
    setErrorBanner(null);
    setExecutionBanner(`独自アクション「${macro.name}」を削除しました。`);
  };

  const handleRunMacro = async (macro: RecordedActionMacro) => {
    setRunningMacroId(macro.id);
    setErrorBanner(null);
    try {
      const executor: ActionMacroStepExecutor = onExecuteStep ?? (() => ({ status: "applied" }));
      const summary = await runActionMacroSequential(macro, executor);
      setExecutionBanner(summary.summaryJa);
      onExecutionComplete?.(summary);
    } finally {
      setRunningMacroId(null);
    }
  };

  const handleOpenExport = () => {
    const customMacros = macros.filter((item) => !item.builtIn);
    const targetMacros = customMacros.length > 0 ? customMacros : macros;
    const serialized = serializeActionMacrosJson(targetMacros);
    setShareText(serialized);
    setShareDrawerMode("export");
    setErrorBanner(null);
    setExecutionBanner(
      `${targetMacros.length}件のアクションを書き出しました。共有先で読み込み欄に貼り付けてください。`,
    );
  };

  const handleCopyExport = () => {
    if (!shareText) return;
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(shareText).catch(() => {});
    }
    setExecutionBanner("書き出しデータをクリップボードにコピーしました。");
  };

  const handleOpenImport = () => {
    setShareText("");
    setShareDrawerMode((prev) => (prev === "import" ? "closed" : "import"));
    setErrorBanner(null);
  };

  const handleImportSubmit = () => {
    const parsed = parseActionMacrosJson(shareText);
    if (!parsed.ok) {
      setErrorBanner(parsed.errorJa);
      return;
    }
    updateMacrosAndPersist((prev) => {
      const incomingIds = new Set(parsed.macros.map((item) => item.id));
      const kept = prev.filter((item) => item.builtIn || !incomingIds.has(item.id));
      return [...kept, ...parsed.macros];
    });
    setExpandedMacroId(parsed.macros[0]?.id ?? null);
    setShareDrawerMode("closed");
    setShareText("");
    setErrorBanner(null);
    setExecutionBanner(`${parsed.macros.length}件のアクションを読み込んで保存しました。`);
  };

  return (
    <section
      data-testid="actions-macro-panel"
      aria-label="操作記録・アクション一括再生パネル"
      className={`flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-panel)] text-[var(--text-primary)] ${className}`}
    >
      {/* Compact Header & Recorder Bar */}
      <div className="shrink-0 space-y-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <Circle
              className={`h-2.5 w-2.5 shrink-0 ${
                recorderState.active
                  ? "fill-[var(--status-danger)] text-[var(--status-danger)]"
                  : "fill-[var(--accent-focus)] text-[var(--accent-focus)]"
              }`}
            />
            <h2 className="truncate text-[11px] font-semibold tracking-[0.02em] text-[var(--text-primary)]">
              操作記録・アクション一括再生
            </h2>
          </div>
          <div className="flex shrink-0 items-center gap-1.5 text-[10px] text-[var(--text-muted)] tabular-nums">
            <span>定番 {builtInCount}</span>
            <span>/</span>
            <span>独自 {customCount}</span>
          </div>
        </div>

        {/* Recorder Input Row */}
        <div className="flex flex-wrap items-center gap-1.5">
          <input
            type="text"
            aria-label="新しいアクション名"
            data-testid="actions-recorder-name-input"
            disabled={recorderState.active}
            value={recorderState.active ? recorderState.name : draftName}
            onChange={(e) => setDraftName(e.target.value)}
            placeholder="アクション名（例: マイ定番仕上げ）"
            className="h-[24px] min-w-[140px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          />
          <select
            aria-label="アクションの対象"
            data-testid="actions-recorder-category-select"
            disabled={recorderState.active}
            value={recorderState.active ? recorderState.category : draftCategory}
            onChange={(e) => setDraftCategory(e.target.value as MacroActionCategory)}
            className="h-[24px] shrink-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <option value="photo">写真</option>
            <option value="timeline">動画</option>
            <option value="both">共通</option>
          </select>

          {!recorderState.active ? (
            <button
              type="button"
              data-testid="actions-record-start"
              onClick={handleStartRecording}
              className="flex h-[24px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 text-[10px] font-semibold text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)]"
            >
              <Circle className="h-2.5 w-2.5 fill-current" />
              <span>記録開始</span>
            </button>
          ) : (
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                data-testid="actions-record-stop"
                onClick={handleStopRecording}
                className="flex h-[24px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 text-[10px] font-semibold text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)]"
              >
                <Square className="h-2.5 w-2.5 fill-current" />
                <span>記録停止</span>
              </button>
              <button
                type="button"
                data-testid="actions-record-cancel"
                aria-label="記録を中止"
                onClick={handleCancelRecording}
                className="flex h-[24px] shrink-0 items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                中止
              </button>
            </div>
          )}
        </div>

        {/* Quick-Add Step Row While Recording */}
        {recorderState.active && (
          <div
            data-testid="actions-recorder-live-bar"
            className="space-y-1.5 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] p-1.5"
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="shrink-0 text-[10px] font-semibold text-[var(--btn-danger-fg)] tabular-nums">
                記録中（{recorderState.steps.length}手順）
              </span>
              <select
                aria-label="記録する手順を選択"
                data-testid="actions-recorder-step-select"
                value={selectedTemplateId}
                onChange={(e) => setSelectedTemplateId(e.target.value)}
                className="h-[22px] min-w-[140px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
              >
                {QUICK_MACRO_STEP_TEMPLATES.map((tpl) => (
                  <option key={tpl.templateId} value={tpl.templateId}>
                    [{formatMacroStepKindLabelJa(tpl.kind)}] {tpl.labelJa}
                  </option>
                ))}
              </select>
              <button
                type="button"
                data-testid="actions-record-add-step"
                onClick={handleAddRecordedStep}
                className="flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Plus className="h-2.5 w-2.5" />
                <span>手順を追加</span>
              </button>
            </div>

            {recorderState.steps.length > 0 && (
              <ol className="flex flex-wrap gap-1 text-[10px] text-[var(--text-secondary)]">
                {recorderState.steps.map((step, index) => (
                  <li
                    key={step.id}
                    className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5"
                  >
                    {index + 1}. {step.labelJa}
                  </li>
                ))}
              </ol>
            )}
          </div>
        )}
      </div>

      {/* Search & Favorites Bar */}
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1.5">
        <label className="flex h-[22px] min-w-[140px] flex-1 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5">
          <Search className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
          <input
            type="text"
            data-testid="actions-search-input"
            aria-label="アクションを検索"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="名前・説明・手順を検索"
            className="min-w-0 flex-1 bg-transparent text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              aria-label="検索をクリア"
              onClick={() => setSearchQuery("")}
              className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            >
              <X className="h-2.5 w-2.5" />
            </button>
          )}
        </label>
        <button
          type="button"
          data-testid="actions-favorites-only-btn"
          aria-pressed={favoritesOnly}
          onClick={() => setFavoritesOnly((prev) => !prev)}
          className={`flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border px-1.5 text-[10px] font-medium transition-colors ${
            favoritesOnly
              ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
              : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          <Star className={`h-2.5 w-2.5 ${favoritesOnly ? "fill-current" : ""}`} />
          <span>お気に入り</span>
          <span className="tabular-nums">{activeFavoriteCount}</span>
        </button>
        <span
          data-testid="actions-match-count"
          className="shrink-0 whitespace-nowrap text-[10px] text-[var(--text-muted)] tabular-nums"
        >
          一致 {filteredMacros.length} / {macros.length} 件
        </span>
      </div>

      {/* Category Filter Pills */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5 py-1">
        <div role="tablist" aria-label="アクション対象フィルタ" className="flex items-center gap-1">
          {CATEGORY_FILTERS.map((filter) => {
            const active = categoryFilter === filter.id;
            return (
              <button
                key={filter.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-action-category-filter={filter.id}
                onClick={() => setCategoryFilter(filter.id)}
                className={`h-[20px] shrink-0 rounded-[2px] border px-2 text-[10px] font-medium transition-colors ${
                  active
                    ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                    : "border-transparent bg-transparent text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                {filter.labelJa}
              </button>
            );
          })}
        </div>
        <span className="shrink-0 text-[10px] text-[var(--text-muted)]">
          チェックで個別 ON/OFF・順番変更が可能
        </span>
      </div>

      {/* Crisp Japanese Execution / Error Banners */}
      {executionBanner && (
        <div
          data-testid="actions-execution-banner"
          role="status"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--tone-emerald-border)] bg-[var(--toast-success-bg)] px-2.5 py-1.5 text-[10px] text-[var(--tone-emerald-fg)]"
        >
          <span className="min-w-0 truncate">{executionBanner}</span>
          <button
            type="button"
            aria-label="実行結果を閉じる"
            onClick={() => setExecutionBanner(null)}
            className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] text-[var(--tone-emerald-fg)] hover:bg-[var(--tone-emerald-bg-hover)]"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {errorBanner && (
        <div
          data-testid="actions-error-banner"
          role="alert"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2.5 py-1.5 text-[10px] text-[var(--btn-danger-fg)]"
        >
          <span className="min-w-0 truncate">{errorBanner}</span>
          <button
            type="button"
            aria-label="エラー表示を閉じる"
            onClick={() => setErrorBanner(null)}
            className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)]"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Action List Cards */}
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {filteredMacros.length === 0 ? (
          <div
            data-testid="actions-empty-state"
            className="rounded-[2px] border border-dashed border-[var(--border-default)] px-3 py-5 text-center text-[11px] text-[var(--text-muted)]"
          >
            {favoritesOnly
              ? "お気に入りに登録されたアクションがありません。星アイコンで固定できます。"
              : searchQuery.trim()
                ? "検索条件に一致するアクションが見つかりませんでした。"
                : "該当するアクションがありません。上の「記録開始」から新しく作成できます。"}
          </div>
        ) : (
          <ul className="space-y-1.5" aria-label="アクション一覧">
            {filteredMacros.map((macro) => {
              const expanded = expandedMacroId === macro.id;
              const enabledCount = macro.steps.filter((step) => step.enabled).length;
              const totalCount = macro.steps.length;
              const isRunning = runningMacroId === macro.id;
              const isBuiltIn = Boolean(macro.builtIn || isBuiltInActionMacroId(macro.id));
              const isFavorite = favoriteIds.includes(macro.id);
              const isEditing = editingMacroId === macro.id;

              return (
                <li
                  key={macro.id}
                  data-testid="action-macro-card"
                  data-action-macro-name={macro.name}
                  className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)]"
                >
                  <div className="flex items-center justify-between gap-2 px-2 py-1.5">
                    <button
                      type="button"
                      aria-expanded={expanded}
                      onClick={() => setExpandedMacroId(expanded ? null : macro.id)}
                      className="flex min-w-0 flex-1 items-center gap-1.5 text-left focus:outline-none"
                    >
                      {expanded ? (
                        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
                      )}
                      <span className="truncate text-[11px] font-semibold text-[var(--text-primary)]">
                        {macro.name}
                      </span>
                      <span
                        className={`shrink-0 rounded-[2px] border px-1 py-0 text-[10px] font-semibold ${
                          isBuiltIn
                            ? "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                            : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                        }`}
                      >
                        {isBuiltIn ? "定番" : "独自"}
                      </span>
                      <span className="shrink-0 rounded-[2px] bg-[var(--bg-panel)] px-1 py-0 text-[10px] text-[var(--text-secondary)]">
                        {formatMacroCategoryLabelJa(macro.category)}
                      </span>
                      <span className="shrink-0 text-[10px] text-[var(--text-muted)] tabular-nums">
                        {enabledCount}/{totalCount} 手順
                      </span>
                    </button>

                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        data-testid="actions-favorite-toggle"
                        aria-pressed={isFavorite}
                        title={isFavorite ? "お気に入りを解除" : "お気に入りに固定"}
                        aria-label={`${macro.name} をお気に入り${isFavorite ? "解除" : "登録"}`}
                        onClick={() => handleToggleFavorite(macro.id)}
                        className={`flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[2px] border transition-colors ${
                          isFavorite
                            ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                            : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        <Star className={`h-3 w-3 ${isFavorite ? "fill-current" : ""}`} />
                      </button>
                      <button
                        type="button"
                        data-testid="actions-run-button"
                        disabled={isRunning || enabledCount === 0}
                        onClick={() => void handleRunMacro(macro)}
                        className="flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                      >
                        <Play className="h-2.5 w-2.5 fill-current" />
                        <span>一括実行</span>
                      </button>
                      <button
                        type="button"
                        title="複製して独自アクションを作成"
                        aria-label={`${macro.name} を複製`}
                        onClick={() => handleDuplicateMacro(macro)}
                        className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      >
                        <Copy className="h-3 w-3" />
                      </button>
                      {isBuiltIn ? (
                        <button
                          type="button"
                          title="定番アクションの手順を初期状態に戻す"
                          aria-label={`${macro.name} を初期手順に戻す`}
                          onClick={() => handleResetBuiltInMacro(macro.id)}
                          className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                          <RotateCcw className="h-3 w-3" />
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            data-testid="actions-edit-btn"
                            title="名前と説明を編集"
                            aria-label={`${macro.name} を編集`}
                            onClick={() => handleStartEditMeta(macro)}
                            className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                          >
                            <Pencil className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            title="この独自アクションを削除"
                            aria-label={`${macro.name} を削除`}
                            onClick={() => handleDeleteMacro(macro)}
                            className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--btn-danger-border)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)]"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {isEditing ? (
                    <div
                      data-testid="actions-edit-form"
                      className="space-y-1.5 border-t border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-2"
                    >
                      <input
                        type="text"
                        data-testid="actions-edit-name-input"
                        aria-label="編集するアクション名"
                        value={editNameDraft}
                        onChange={(e) => setEditNameDraft(e.target.value)}
                        className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                      />
                      <input
                        type="text"
                        data-testid="actions-edit-desc-input"
                        aria-label="編集するアクションの説明"
                        value={editDescDraft}
                        onChange={(e) => setEditDescDraft(e.target.value)}
                        placeholder="説明（任意）"
                        className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
                      />
                      <div className="flex justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => setEditingMacroId(null)}
                          className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        >
                          キャンセル
                        </button>
                        <button
                          type="button"
                          data-testid="actions-edit-save-btn"
                          onClick={() => handleSaveEditMeta(macro)}
                          className="flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        >
                          <Check className="h-3 w-3" />
                          保存
                        </button>
                      </div>
                    </div>
                  ) : (
                    <p className="px-2 pb-1.5 text-[10px] leading-snug text-[var(--text-secondary)]">
                      {macro.description}
                    </p>
                  )}

                  {expanded && (
                    <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1.5">
                      <ol className="space-y-1" aria-label={`${macro.name} の手順一覧`}>
                        {macro.steps.map((step, index) => (
                          <li
                            key={step.id}
                            data-testid="action-macro-step-row"
                            className={`flex items-center justify-between gap-2 rounded-[2px] border px-1.5 py-1 text-[10px] ${
                              step.enabled
                                ? "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
                                : "border-transparent bg-[var(--bg-surface)]/45 text-[var(--text-muted)] line-through"
                            }`}
                          >
                            <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5">
                              <input
                                type="checkbox"
                                checked={step.enabled}
                                aria-label={`${step.labelJa} を有効にする`}
                                onChange={() => handleToggleStep(macro.id, step.id)}
                                className="h-3 w-3 shrink-0 accent-[var(--accent-focus)]"
                              />
                              <span className="shrink-0 text-[10px] text-[var(--text-muted)] tabular-nums">
                                {index + 1}.
                              </span>
                              <span className="shrink-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1 py-0 text-[10px] text-[var(--text-secondary)] no-underline">
                                {formatMacroStepKindLabelJa(step.kind)}
                              </span>
                              <span className="truncate font-medium">{step.labelJa}</span>
                            </label>

                            <div className="flex shrink-0 items-center gap-0.5">
                              <button
                                type="button"
                                disabled={index === 0}
                                title="手順を1つ上へ移動"
                                aria-label={`${step.labelJa} を上へ移動`}
                                onClick={() => handleMoveStep(macro.id, step.id, -1)}
                                className="flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                              >
                                <ArrowUp className="h-2.5 w-2.5" />
                              </button>
                              <button
                                type="button"
                                disabled={index === macro.steps.length - 1}
                                title="手順を1つ下へ移動"
                                aria-label={`${step.labelJa} を下へ移動`}
                                onClick={() => handleMoveStep(macro.id, step.id, 1)}
                                className="flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                              >
                                <ArrowDown className="h-2.5 w-2.5" />
                              </button>
                              <button
                                type="button"
                                disabled={macro.steps.length <= 1}
                                title="この手順を削除"
                                aria-label={`${step.labelJa} を削除`}
                                onClick={() => handleRemoveStep(macro.id, step.id)}
                                className="flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--btn-danger-border)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                              >
                                <X className="h-2.5 w-2.5" />
                              </button>
                            </div>
                          </li>
                        ))}
                      </ol>

                      {isBuiltIn ? (
                        <p className="mt-1.5 text-[10px] text-[var(--text-muted)]">
                          定番アクションは保護されています（右上の複製から編集・手順追加ができます）。
                        </p>
                      ) : (
                        <div className="mt-1.5 flex flex-wrap items-center gap-1 border-t border-[var(--border-subtle)] pt-1.5">
                          <select
                            aria-label="追加する手順を選択"
                            data-testid="actions-append-step-select"
                            value={appendTemplateId}
                            onChange={(e) => setAppendTemplateId(e.target.value)}
                            className="h-[22px] min-w-[120px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                          >
                            {QUICK_MACRO_STEP_TEMPLATES.map((tpl) => (
                              <option key={tpl.templateId} value={tpl.templateId}>
                                [{formatMacroStepKindLabelJa(tpl.kind)}] {tpl.labelJa}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            data-testid="actions-append-step-btn"
                            onClick={() => handleAppendStep(macro)}
                            className="flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                          >
                            <Plus className="h-2.5 w-2.5" />
                            <span>手順を追加</span>
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Share / Export / Import Drawer */}
      {shareDrawerMode !== "closed" && (
        <div
          data-testid="actions-share-drawer"
          className="shrink-0 space-y-1.5 border-t border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-2"
        >
          <div className="flex items-center justify-between gap-2 text-[10px]">
            <span className="font-semibold text-[var(--text-primary)]">
              {shareDrawerMode === "export"
                ? "アクション共有データ（書き出し）"
                : "アクション共有データ（読み込み）"}
            </span>
            <button
              type="button"
              aria-label="共有欄を閉じる"
              onClick={() => setShareDrawerMode("closed")}
              className="flex h-4 w-4 items-center justify-center rounded-[2px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
          <textarea
            aria-label={
              shareDrawerMode === "export" ? "書き出しデータ" : "読み込む共有データを貼り付け"
            }
            data-testid="actions-share-textarea"
            rows={4}
            readOnly={shareDrawerMode === "export"}
            value={shareText}
            onChange={(e) => setShareText(e.target.value)}
            placeholder="書き出したアクションデータをここに貼り付けてください"
            className="w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
          />
          <div className="flex justify-end gap-1.5">
            {shareDrawerMode === "export" ? (
              <button
                type="button"
                data-testid="actions-share-copy-button"
                onClick={handleCopyExport}
                className="flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Copy className="h-2.5 w-2.5" />
                <span>コピー</span>
              </button>
            ) : (
              <button
                type="button"
                data-testid="actions-share-import-submit"
                onClick={handleImportSubmit}
                className="flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Upload className="h-2.5 w-2.5" />
                <span>読み込んで追加</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Compact Footer Row: JSON Share */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 py-1.5">
        <span className="truncate text-[10px] text-[var(--text-muted)]">
          チーム共有・別環境への受け渡し
        </span>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            data-testid="actions-export-button"
            onClick={handleOpenExport}
            className="flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--accent-tint)]"
          >
            <Download className="h-2.5 w-2.5" />
            <span>書き出し</span>
          </button>
          <button
            type="button"
            data-testid="actions-import-button"
            onClick={handleOpenImport}
            className="flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--accent-tint)]"
          >
            <Upload className="h-2.5 w-2.5" />
            <span>読み込み</span>
          </button>
        </div>
      </div>
    </section>
  );
}
