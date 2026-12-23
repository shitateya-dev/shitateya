import {
  ArrowDown,
  ArrowUp,
  Check,
  Clapperboard,
  Clock,
  Film,
  FolderGit2,
  HardDrive,
  Layers,
  Pencil,
  Plus,
  ShieldCheck,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { useState } from "react";
import { isImeComposingStudioKey } from "../../app/studioCanvasPointerGuards";
import type {
  DiscoveredProjectFileDto_Serialize,
  ProductionDeliverableKindDto,
  SeriesEpisodeRecordDto,
  SeriesRecordDto,
} from "../../generated/bindings";
import { formatProjectModifiedLabel } from "../topbar/projectHubModel";
import { SeriesAssignmentControls, type SeriesAssignmentDraft } from "./SeriesAssignmentControls";
import {
  getDeliverableBadgeClass,
  getDeliverableKindLabel,
  groupProjectsBySeriesEpisodes,
} from "./seriesProductionModel";

export interface SeriesBoardViewProps {
  series: SeriesRecordDto;
  allSeries: readonly SeriesRecordDto[];
  projects: readonly DiscoveredProjectFileDto_Serialize[];
  busy: boolean;
  onOpenProject: (path: string) => void | Promise<void>;
  onRenameSeries: (seriesId: string, newTitle: string) => void | Promise<void>;
  onAddEpisode: (seriesId: string, title: string) => Promise<SeriesEpisodeRecordDto | null>;
  onRenameEpisode: (seriesId: string, episodeId: string, newTitle: string) => void | Promise<void>;
  onReorderEpisodes: (seriesId: string, orderedIds: string[]) => void | Promise<void>;
  onCreateSeries?: (title: string) => Promise<SeriesRecordDto | null>;
  onAssignFileProduction: (input: {
    path: string;
    seriesId: string | null;
    episodeId: string | null;
    deliverableKind: ProductionDeliverableKindDto;
    shareSeriesSettings: boolean;
  }) => void | Promise<void>;
}

export function SeriesBoardView({
  series,
  allSeries,
  projects,
  busy,
  onOpenProject,
  onRenameSeries,
  onAddEpisode,
  onRenameEpisode,
  onReorderEpisodes,
  onCreateSeries,
  onAssignFileProduction,
}: SeriesBoardViewProps) {
  const [renamingSeries, setRenamingSeries] = useState(false);
  const [seriesTitleDraft, setSeriesTitleDraft] = useState(series.title);
  const [addingEpisode, setAddingEpisode] = useState(false);
  const [newEpisodeTitle, setNewEpisodeTitle] = useState("");
  const [renamingEpisodeId, setRenamingEpisodeId] = useState<string | null>(null);
  const [episodeTitleDraft, setEpisodeTitleDraft] = useState("");
  const [editingWorkPath, setEditingWorkPath] = useState<string | null>(null);
  const [workDraft, setWorkDraft] = useState<SeriesAssignmentDraft | null>(null);

  const board = groupProjectsBySeriesEpisodes(series, projects);
  const orderedIds = board.episodeBuckets.map((b) => b.episode.id);

  const handleMoveEpisode = async (index: number, delta: -1 | 1) => {
    const targetIdx = index + delta;
    if (targetIdx < 0 || targetIdx >= orderedIds.length) return;
    const nextOrder = [...orderedIds];
    const [moved] = nextOrder.splice(index, 1);
    nextOrder.splice(targetIdx, 0, moved);
    await onReorderEpisodes(series.id, nextOrder);
  };

  const handleConfirmSeriesRename = async () => {
    const trimmed = seriesTitleDraft.trim();
    if (!trimmed) return;
    await onRenameSeries(series.id, trimmed);
    setRenamingSeries(false);
  };

  const handleConfirmAddEpisode = async () => {
    const trimmed = newEpisodeTitle.trim();
    if (!trimmed) return;
    const created = await onAddEpisode(series.id, trimmed);
    if (created) {
      setNewEpisodeTitle("");
      setAddingEpisode(false);
    }
  };

  const handleConfirmEpisodeRename = async (episodeId: string) => {
    const trimmed = episodeTitleDraft.trim();
    if (!trimmed) return;
    await onRenameEpisode(series.id, episodeId, trimmed);
    setRenamingEpisodeId(null);
  };

  const openInlineAssignment = (item: DiscoveredProjectFileDto_Serialize) => {
    if (editingWorkPath === item.path) {
      setEditingWorkPath(null);
      setWorkDraft(null);
      return;
    }
    const ctx = item.productionContext;
    setEditingWorkPath(item.path);
    setWorkDraft({
      mode: ctx?.seriesId ? "series" : "standalone",
      seriesId: ctx?.seriesId ?? series.id,
      episodeId: ctx?.episodeId ?? null,
      deliverableKind: ctx?.deliverableKind ?? "main",
      shareSeriesSettings: Boolean(ctx?.sharedScopeId),
    });
  };

  const applyInlineAssignment = async (path: string) => {
    if (!workDraft) return;
    await onAssignFileProduction({
      path,
      seriesId: workDraft.mode === "series" ? workDraft.seriesId : null,
      episodeId: workDraft.mode === "series" ? workDraft.episodeId : null,
      deliverableKind: workDraft.mode === "series" ? workDraft.deliverableKind : "standalone",
      shareSeriesSettings: workDraft.mode === "series" ? workDraft.shareSeriesSettings : false,
    });
    setEditingWorkPath(null);
    setWorkDraft(null);
  };

  const renderWorkRow = (item: DiscoveredProjectFileDto_Serialize) => {
    const ctx = item.productionContext;
    const kind = ctx?.deliverableKind ?? "main";
    const isEditing = editingWorkPath === item.path;
    return (
      <div
        key={item.canonicalPath}
        data-testid="series-board-work-card"
        data-project-path={item.path}
        className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-2 transition-colors hover:border-[var(--accent-focus)]/70"
      >
        <div className="flex items-center justify-between gap-2.5">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span
                data-testid="series-work-deliverable-badge"
                className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold ${getDeliverableBadgeClass(kind)}`}
              >
                {getDeliverableKindLabel(kind)}
              </span>
              <span className="truncate text-[12px] font-semibold text-[var(--text-primary)]">
                {item.title}
              </span>
              <span className="font-mono text-[10px] text-[var(--text-muted)]">
                {item.fileName}
              </span>
              {ctx?.sharedScopeId && (
                <span
                  title={`共有範囲: ${series.title} のみ`}
                  className="inline-flex items-center gap-0.5 rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-0.5 text-[10px] text-[var(--badge-main-fg)]"
                >
                  <ShieldCheck className="h-2.5 w-2.5" />
                  共有範囲内
                </span>
              )}
            </div>

            <div className="mt-1 flex flex-wrap items-center gap-2.5 text-[10px] text-[var(--text-muted)]">
              <span className="inline-flex items-center gap-1 text-[var(--text-secondary)]">
                {item.sourceKind === "registered_folder" ? (
                  <FolderGit2 className="h-3 w-3 text-[var(--badge-main-fg)]" />
                ) : (
                  <HardDrive className="h-3 w-3 text-[var(--badge-folder-def-fg)]" />
                )}
                <span className="font-mono">{item.parentDisplayPath}</span>
              </span>
              <span className="tabular-nums">
                {item.width}×{item.height} · {item.fps}fps
              </span>
              <span className="flex items-center gap-1 tabular-nums">
                <Layers className="h-3 w-3" />
                {item.layerCount}
              </span>
              <span className="flex items-center gap-1 tabular-nums">
                <Film className="h-3 w-3" />
                {item.clipCount}
              </span>
              <span className="flex items-center gap-1 tabular-nums">
                <Clock className="h-3 w-3" />
                {formatProjectModifiedLabel(item.modifiedAt)}
              </span>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              data-testid="series-work-edit-assignment-btn"
              disabled={busy}
              onClick={() => openInlineAssignment(item)}
              title="所属シリーズ・話・本編/予告を変更"
              className="flex h-[26px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <SlidersHorizontal className="h-3 w-3" />
              <span>所属変更</span>
            </button>
            <button
              type="button"
              data-testid="series-work-open-btn"
              disabled={busy}
              onClick={() => void onOpenProject(item.path)}
              className="border border-transparent h-[26px] rounded-[3px] bg-[var(--accent-focus)] px-2.5 text-[11px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              この話を開く
            </button>
          </div>
        </div>

        {isEditing && workDraft && (
          <div className="mt-2.5 space-y-2 border-t border-[var(--border-subtle)] pt-2.5">
            <SeriesAssignmentControls
              seriesList={allSeries}
              value={workDraft}
              onChange={setWorkDraft}
              onCreateSeries={onCreateSeries}
              onAddEpisode={onAddEpisode}
              compact
              disabled={busy}
            />
            <div className="flex items-center justify-end gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setEditingWorkPath(null);
                  setWorkDraft(null);
                }}
                className="h-[24px] rounded-[3px] border border-[var(--border-default)] px-2 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              >
                キャンセル
              </button>
              <button
                type="button"
                data-testid="series-work-assignment-save-btn"
                disabled={busy}
                onClick={() => void applyInlineAssignment(item.path)}
                className="border border-transparent h-[24px] rounded-[3px] bg-[var(--accent-focus)] px-2.5 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                所属を反映
              </button>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div data-testid="series-board-view" className="space-y-3">
      {/* Series Header Banner */}
      <div className="rounded-[4px] border border-[var(--accent-focus)]/40 bg-[var(--accent-tint)] p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <Clapperboard className="h-4 w-4 shrink-0 text-[var(--accent-focus)]" />
            {renamingSeries ? (
              <div className="flex flex-1 items-center gap-1.5">
                <input
                  data-testid="series-rename-input"
                  type="text"
                  value={seriesTitleDraft}
                  onChange={(e) => setSeriesTitleDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (isImeComposingStudioKey(e)) return;
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleConfirmSeriesRename();
                    }
                  }}
                  className="h-[26px] min-w-[160px] flex-1 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--bg-surface)] px-2 text-[12px] font-semibold text-[var(--text-primary)] focus:outline-none"
                />
                <button
                  type="button"
                  data-testid="series-rename-confirm-btn"
                  disabled={busy || !seriesTitleDraft.trim()}
                  onClick={() => void handleConfirmSeriesRename()}
                  className="border border-transparent flex h-[26px] items-center gap-1 rounded-[3px] bg-[var(--accent-focus)] px-2 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <Check className="h-3 w-3" />
                  保存
                </button>
                <button
                  type="button"
                  onClick={() => setRenamingSeries(false)}
                  className="flex h-[26px] w-[26px] items-center justify-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ) : (
              <>
                <h3
                  data-testid="series-board-title"
                  className="truncate text-[13px] font-semibold text-[var(--text-primary)]"
                >
                  {series.title}
                </h3>
                <button
                  type="button"
                  data-testid="series-rename-btn"
                  disabled={busy}
                  onClick={() => {
                    setSeriesTitleDraft(series.title);
                    setRenamingSeries(true);
                  }}
                  title="シリーズ名を変更（各話の紐づけは維持されます）"
                  className="flex h-[22px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <Pencil className="h-2.5 w-2.5" />
                  <span>名前変更</span>
                </button>
              </>
            )}
          </div>

          <button
            type="button"
            data-testid="series-add-episode-btn"
            disabled={busy}
            onClick={() => setAddingEpisode((prev) => !prev)}
            className="border border-transparent flex h-[26px] shrink-0 items-center gap-1 rounded-[3px] bg-[var(--accent-focus)] px-2.5 text-[11px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>話を追加</span>
          </button>
        </div>

        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[10px] text-[var(--text-secondary)]">
          <span className="inline-flex items-center gap-1 rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-0.5 text-[var(--badge-main-fg)]">
            <ShieldCheck className="h-3 w-3" />
            共有範囲: 「{series.title}」のみ（別シリーズ・単発案件とは厳格に分離）
          </span>
          <span className="tabular-nums text-[var(--text-muted)]">
            全 {board.episodeBuckets.length} 話 · 紐づく作品{" "}
            {board.episodeBuckets.reduce((sum, b) => sum + b.projects.length, 0) +
              board.unassignedProjects.length}{" "}
            件
          </span>
        </div>

        {addingEpisode && (
          <div className="mt-2.5 flex items-center gap-1.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2">
            <input
              data-testid="series-new-episode-input"
              type="text"
              value={newEpisodeTitle}
              onChange={(e) => setNewEpisodeTitle(e.target.value)}
              onKeyDown={(e) => {
                if (isImeComposingStudioKey(e)) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  void handleConfirmAddEpisode();
                }
              }}
              placeholder={`第${board.episodeBuckets.length + 1}話の題名（例: 新しい展開）`}
              className="h-[26px] flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
            <button
              type="button"
              data-testid="series-new-episode-confirm-btn"
              disabled={busy || !newEpisodeTitle.trim()}
              onClick={() => void handleConfirmAddEpisode()}
              className="border border-transparent h-[26px] rounded-[3px] bg-[var(--accent-focus)] px-2.5 text-[11px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              追加
            </button>
            <button
              type="button"
              onClick={() => setAddingEpisode(false)}
              className="h-[26px] rounded-[3px] border border-[var(--border-default)] px-2 text-[11px] text-[var(--text-secondary)]"
            >
              キャンセル
            </button>
          </div>
        )}
      </div>

      {/* Ordered Episode Groups */}
      {board.episodeBuckets.length === 0 ? (
        <div className="rounded-[4px] border border-dashed border-[var(--border-default)] p-5 text-center text-[11px] text-[var(--text-muted)]">
          まだ話が登録されていません。「+ 話を追加」から第1話を作成してください。
        </div>
      ) : (
        <div className="space-y-2.5">
          {board.episodeBuckets.map((bucket, idx) => {
            const ep = bucket.episode;
            const isRenaming = renamingEpisodeId === ep.id;
            return (
              <div
                key={ep.id}
                data-testid={`series-episode-group-${ep.id}`}
                data-episode-order={ep.episodeOrder}
                className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5"
              >
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <span
                      data-testid="series-episode-number-badge"
                      className="border border-transparent shrink-0 rounded-[3px] bg-[var(--accent-focus)] px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-[var(--accent-on-solid)]"
                    >
                      第{ep.episodeNumber}話
                    </span>

                    {isRenaming ? (
                      <div className="flex flex-1 items-center gap-1.5">
                        <input
                          data-testid={`series-episode-rename-input-${ep.id}`}
                          type="text"
                          value={episodeTitleDraft}
                          onChange={(e) => setEpisodeTitleDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (isImeComposingStudioKey(e)) return;
                            if (e.key === "Enter") {
                              e.preventDefault();
                              void handleConfirmEpisodeRename(ep.id);
                            }
                          }}
                          className="h-[24px] flex-1 rounded-[3px] border border-[var(--accent-focus)] bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-primary)] focus:outline-none"
                        />
                        <button
                          type="button"
                          data-testid={`series-episode-rename-confirm-${ep.id}`}
                          disabled={busy || !episodeTitleDraft.trim()}
                          onClick={() => void handleConfirmEpisodeRename(ep.id)}
                          className="border border-transparent h-[24px] rounded-[3px] bg-[var(--accent-focus)] px-2 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                        >
                          保存
                        </button>
                        <button
                          type="button"
                          onClick={() => setRenamingEpisodeId(null)}
                          className="h-[24px] rounded-[3px] border border-[var(--border-default)] px-1.5 text-[10px] text-[var(--text-secondary)]"
                        >
                          戻る
                        </button>
                      </div>
                    ) : (
                      <>
                        <span
                          data-testid="series-episode-title"
                          className="truncate text-[12px] font-semibold text-[var(--text-primary)]"
                        >
                          {ep.title}
                        </span>
                        <span className="shrink-0 text-[10px] tabular-nums text-[var(--text-muted)]">
                          （{bucket.projects.length} 件）
                        </span>
                      </>
                    )}
                  </div>

                  {!isRenaming && (
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        data-testid={`series-episode-move-up-${ep.id}`}
                        disabled={busy || idx === 0}
                        onClick={() => void handleMoveEpisode(idx, -1)}
                        title="話順を1つ前へ移動（各話の中身は入れ替わりません）"
                        className="flex h-[22px] w-[22px] items-center justify-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                      >
                        <ArrowUp className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        data-testid={`series-episode-move-down-${ep.id}`}
                        disabled={busy || idx === board.episodeBuckets.length - 1}
                        onClick={() => void handleMoveEpisode(idx, 1)}
                        title="話順を1つ後へ移動（各話の中身は入れ替わりません）"
                        className="flex h-[22px] w-[22px] items-center justify-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                      >
                        <ArrowDown className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        data-testid={`series-episode-rename-btn-${ep.id}`}
                        disabled={busy}
                        onClick={() => {
                          setRenamingEpisodeId(ep.id);
                          setEpisodeTitleDraft(ep.title);
                        }}
                        title="話の題名を変更"
                        className="flex h-[22px] items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                      >
                        <Pencil className="h-2.5 w-2.5" />
                        <span>改名</span>
                      </button>
                    </div>
                  )}
                </div>

                {bucket.projects.length === 0 ? (
                  <p className="rounded-[3px] border border-dashed border-[var(--border-subtle)] px-2.5 py-2 text-[10px] text-[var(--text-muted)]">
                    この話に紐づく作品はまだありません。保存ダイアログや一覧の「所属変更」から本編・予告を紐づけできます。
                  </p>
                ) : (
                  <div className="space-y-1.5">{bucket.projects.map(renderWorkRow)}</div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {board.unassignedProjects.length > 0 && (
        <div className="rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2.5">
          <div className="mb-2 text-[11px] font-semibold text-[var(--text-secondary)]">
            話未指定の作品（{board.unassignedProjects.length} 件）
          </div>
          <div className="space-y-1.5">{board.unassignedProjects.map(renderWorkRow)}</div>
        </div>
      )}
    </div>
  );
}
