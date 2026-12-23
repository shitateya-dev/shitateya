import {
  BookmarkPlus,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Pencil,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { isImeComposingKeyEvent } from "../../app/useStudioShortcuts";
import type { BlendModeDto, LayerDto_Serialize, LayerTransformDto } from "../../generated/bindings";
import {
  applyLayerCompPlan,
  captureLayerComp,
  countLayerCompDiffs,
  duplicateLayerComp,
  type LayerComp,
  type LayerCompApplyPlan,
  renameLayerComp,
  stepLayerComp,
  suggestNextLayerCompName,
  updateLayerComp,
} from "./layerCompsEngine";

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
  const [statusFeedback, setStatusFeedback] = useState<string | null>(null);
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
  const captureEnabled = captureVisibility || captureOpacity || capturePosition;
  const canSave = Boolean(projectId) && layers.length > 0 && captureEnabled;

  useEffect(() => {
    if (editingCompId && renameInputRef.current) {
      renameInputRef.current.focus();
      renameInputRef.current.select();
    }
  }, [editingCompId]);

  const handleSaveComp = () => {
    if (!canSave) return;
    const resolvedName = draftName.trim() || suggestedName;
    const created = captureLayerComp(resolvedName, layers, {
      captureVisibility,
      captureOpacity,
      capturePosition,
    });
    const nextComps = [...comps, created];
    onChangeComps(nextComps);
    onActiveCompChange(created.id);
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
    onChangeComps(nextComps);
    onActiveCompChange(updated.id);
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
    onChangeComps(nextComps);
    setStatusFeedback(`「${renamed.name}」へ名前を変更しました`);
  };

  const handleDuplicateComp = (comp: LayerComp) => {
    const duplicated = duplicateLayerComp(comp, comps);
    const index = comps.findIndex((item) => item.id === comp.id);
    const nextComps =
      index >= 0
        ? [...comps.slice(0, index + 1), duplicated, ...comps.slice(index + 1)]
        : [...comps, duplicated];
    onChangeComps(nextComps);
    onActiveCompChange(duplicated.id);
    setStatusFeedback(`「${duplicated.name}」を複製しました`);
  };

  const handleDeleteComp = (comp: LayerComp) => {
    const nextComps = comps.filter((item) => item.id !== comp.id);
    onChangeComps(nextComps);
    if (activeCompId === comp.id) {
      onActiveCompChange(null);
    }
    if (editingCompId === comp.id) {
      setEditingCompId(null);
    }
    setStatusFeedback(`「${comp.name}」を削除しました`);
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
            className="h-[24px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--accent-focus)] disabled:opacity-45"
          />
          <button
            type="button"
            disabled={!canSave}
            onClick={handleSaveComp}
            data-testid="layer-comp-save-btn"
            title="現在のレイヤー状態を新しい案として保存"
            className="flex h-[24px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--accent-focus)]/70 bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--accent-focus)]/30 disabled:opacity-40"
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
              className="flex h-[22px] w-[22px] items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-35"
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
              className="flex h-[22px] w-[22px] items-center justify-center border-l border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-35"
            >
              <ChevronRight className="h-3 w-3" />
            </button>
          </div>
        </div>

        {/* Capture Flags */}
        <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-[var(--text-secondary)]">
          <div className="flex items-center gap-2">
            <span className="shrink-0 text-[9px] text-[var(--text-muted)]">記録項目:</span>
            <label className="flex shrink-0 cursor-pointer items-center gap-1">
              <input
                type="checkbox"
                checked={captureVisibility}
                onChange={(e) => setCaptureVisibility(e.target.checked)}
                data-testid="layer-comp-capture-visibility"
                className="h-3 w-3 accent-[var(--accent-focus)]"
              />
              <span>表示</span>
            </label>
            <label className="flex shrink-0 cursor-pointer items-center gap-1">
              <input
                type="checkbox"
                checked={captureOpacity}
                onChange={(e) => setCaptureOpacity(e.target.checked)}
                data-testid="layer-comp-capture-opacity"
                className="h-3 w-3 accent-[var(--accent-focus)]"
              />
              <span>不透明度</span>
            </label>
            <label className="flex shrink-0 cursor-pointer items-center gap-1">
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
        </div>

        {/* Active Comp Summary + Unsaved Diff Indicator */}
        {activeComp && activeDiffCount > 0 && (
          <div
            data-testid="layer-comp-unsaved-banner"
            className="flex items-center justify-between gap-1.5 rounded-[2px] border border-[#e0a84f]/50 bg-[#2b2318] px-2 py-1 text-[10px] text-[#f3cb83]"
          >
            <span className="truncate font-medium">未保存の変更 ({activeDiffCount})</span>
            <button
              type="button"
              onClick={() => handleUpdateComp(activeComp)}
              data-testid="layer-comp-unsaved-update-btn"
              className="shrink-0 rounded-[2px] border border-[#e0a84f]/60 bg-[#3a2f1d] px-1.5 py-0.5 text-[9px] font-semibold text-[#fbe0a8] hover:bg-[#4a3b23]"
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
          className="flex shrink-0 items-center justify-between gap-1 border-b border-[var(--border-subtle)] bg-[var(--accent-tint)]/75 px-2 py-1 text-[10px] text-[var(--text-primary)]"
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
            className="shrink-0 rounded-[3px] border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)]/50 px-3 py-4 text-center"
          >
            <p className="text-[11px] font-medium text-[var(--text-secondary)]">
              保存された案がありません
            </p>
            <p className="mt-1 text-[10px] leading-relaxed text-[var(--text-muted)]">
              現在のレイヤー表示・不透明度・配置を「保存」すると、A案・B案をワンクリックで切り替え比較できます。
            </p>
          </li>
        ) : (
          comps.map((comp) => {
            const isActive = comp.id === activeCompId;
            const isEditing = comp.id === editingCompId;
            const rowDiffCount = isActive ? activeDiffCount : countLayerCompDiffs(comp, layers);
            const showDiffBadge = isActive && rowDiffCount > 0;

            return (
              <li
                key={comp.id}
                data-layer-comp-row={comp.id}
                data-layer-comp-active={isActive ? "true" : "false"}
                className={`shrink-0 rounded-[3px] border transition-colors ${
                  isActive
                    ? "border-[var(--accent-focus)]/75 bg-[var(--accent-tint)]/65"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)]/75 hover:border-[var(--border-default)] hover:bg-[var(--bg-hover)]/70"
                }`}
              >
                <div className="flex items-start gap-1.5 px-2 pt-1.5 pb-1">
                  <span
                    aria-hidden="true"
                    className={`mt-1 h-2 w-2 shrink-0 rounded-full ${
                      isActive
                        ? "bg-[var(--accent-focus)] shadow-[0_0_6px_var(--accent-focus)]"
                        : "border border-[var(--text-muted)]/60 bg-transparent"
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
                    <button
                      type="button"
                      onClick={() => void handleApplyComp(comp)}
                      onDoubleClick={() => beginInlineRename(comp)}
                      data-comp-select-btn={comp.id}
                      title={`「${comp.name}」へ切り替え（ダブルクリックで名前変更）`}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[11px] font-semibold text-[var(--text-primary)]">
                          {comp.name}
                        </span>
                        {showDiffBadge && (
                          <span
                            data-comp-diff-badge={comp.id}
                            className="shrink-0 rounded-[2px] border border-[#e0a84f]/55 bg-[#2b2318] px-1 py-0 text-[9px] font-semibold tabular-nums text-[#f3cb83]"
                          >
                            変更 {rowDiffCount}件
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5 text-[9px] tabular-nums text-[var(--text-muted)]">
                        <span>{formatCompTimestamp(comp.updatedAt)}</span>
                        <span>·</span>
                        <span>{comp.layers.length} レイヤー</span>
                        <span>·</span>
                        <span className="truncate">{formatCaptureScopeSummary(comp)}</span>
                      </div>
                    </button>
                  )}
                </div>

                {/* Action Row */}
                <div className="flex items-center justify-between gap-1 border-t border-[var(--border-subtle)]/70 px-1.5 py-1">
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void handleApplyComp(comp)}
                      data-comp-apply-btn={comp.id}
                      className={`h-[20px] shrink-0 rounded-[2px] border px-2 text-[9px] font-semibold transition-colors ${
                        isActive
                          ? "border-[var(--accent-focus)] bg-[var(--accent-focus)]/25 text-[var(--text-primary)]"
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
                      className="flex h-[20px] shrink-0 items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[9px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
                    >
                      <RefreshCw className="h-2.5 w-2.5" />
                      <span>現在の状態で更新</span>
                    </button>
                  </div>

                  <div className="flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      aria-label={`${comp.name} の名前を変更`}
                      title="名前を変更"
                      data-comp-rename-btn={comp.id}
                      onClick={() => beginInlineRename(comp)}
                      className="flex h-5 w-5 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-active)] hover:text-[var(--text-primary)]"
                    >
                      <Pencil className="h-2.5 w-2.5" />
                    </button>
                    <button
                      type="button"
                      aria-label={`${comp.name} を複製`}
                      title="複製"
                      data-comp-duplicate-btn={comp.id}
                      onClick={() => handleDuplicateComp(comp)}
                      className="flex h-5 w-5 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-active)] hover:text-[var(--text-primary)]"
                    >
                      <Copy className="h-2.5 w-2.5" />
                    </button>
                    <button
                      type="button"
                      aria-label={`${comp.name} を削除`}
                      title="削除"
                      data-comp-delete-btn={comp.id}
                      onClick={() => handleDeleteComp(comp)}
                      className="flex h-5 w-5 items-center justify-center rounded-[2px] text-[var(--text-muted)] hover:bg-[var(--bg-active)] hover:text-[var(--status-danger)]"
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
