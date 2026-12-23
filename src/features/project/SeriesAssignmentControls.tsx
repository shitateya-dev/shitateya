import { Clapperboard, Plus, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { isImeComposingStudioKey } from "../../app/studioCanvasPointerGuards";
import type {
  ProductionDeliverableKindDto,
  SeriesEpisodeRecordDto,
  SeriesRecordDto,
} from "../../generated/bindings";
import { SERIES_DELIVERABLE_OPTIONS } from "./seriesProductionModel";

export interface SeriesAssignmentDraft {
  mode: "standalone" | "series";
  seriesId: string | null;
  episodeId: string | null;
  deliverableKind: ProductionDeliverableKindDto;
  shareSeriesSettings: boolean;
}

export interface SeriesAssignmentControlsProps {
  seriesList: readonly SeriesRecordDto[];
  value: SeriesAssignmentDraft;
  onChange: (next: SeriesAssignmentDraft) => void;
  onCreateSeries?: (title: string) => Promise<SeriesRecordDto | null>;
  onAddEpisode?: (seriesId: string, title: string) => Promise<SeriesEpisodeRecordDto | null>;
  compact?: boolean;
  disabled?: boolean;
}

export function SeriesAssignmentControls({
  seriesList,
  value,
  onChange,
  onCreateSeries,
  onAddEpisode,
  compact = false,
  disabled = false,
}: SeriesAssignmentControlsProps) {
  const [creatingSeries, setCreatingSeries] = useState(false);
  const [newSeriesTitle, setNewSeriesTitle] = useState("");
  const [creatingEpisode, setCreatingEpisode] = useState(false);
  const [newEpisodeTitle, setNewEpisodeTitle] = useState("");
  const [inlineBusy, setInlineBusy] = useState(false);

  const selectedSeries =
    value.mode === "series" && value.seriesId
      ? (seriesList.find((s) => s.id === value.seriesId) ?? null)
      : null;
  const sortedEpisodes = selectedSeries
    ? [...selectedSeries.episodes].sort(
        (a, b) => a.episodeOrder - b.episodeOrder || a.episodeNumber - b.episodeNumber,
      )
    : [];

  const handleModeSwitch = (mode: "standalone" | "series") => {
    if (mode === "standalone") {
      onChange({
        mode: "standalone",
        seriesId: null,
        episodeId: null,
        deliverableKind: "standalone",
        shareSeriesSettings: false,
      });
      return;
    }
    const defaultSeries = selectedSeries ?? seriesList[0] ?? null;
    const defaultEp = defaultSeries?.episodes[0] ?? null;
    onChange({
      mode: "series",
      seriesId: defaultSeries?.id ?? null,
      episodeId: defaultEp?.id ?? null,
      deliverableKind: value.deliverableKind === "standalone" ? "main" : value.deliverableKind,
      shareSeriesSettings: true,
    });
  };

  const handleCreateSeriesConfirm = async () => {
    const trimmed = newSeriesTitle.trim();
    if (!trimmed || !onCreateSeries) return;
    setInlineBusy(true);
    try {
      const created = await onCreateSeries(trimmed);
      if (created) {
        setNewSeriesTitle("");
        setCreatingSeries(false);
        onChange({
          mode: "series",
          seriesId: created.id,
          episodeId: null,
          deliverableKind: value.deliverableKind === "standalone" ? "main" : value.deliverableKind,
          shareSeriesSettings: true,
        });
      }
    } finally {
      setInlineBusy(false);
    }
  };

  const handleCreateEpisodeConfirm = async () => {
    const trimmed = newEpisodeTitle.trim();
    if (!trimmed || !selectedSeries || !onAddEpisode) return;
    setInlineBusy(true);
    try {
      const created = await onAddEpisode(selectedSeries.id, trimmed);
      if (created) {
        setNewEpisodeTitle("");
        setCreatingEpisode(false);
        onChange({
          ...value,
          mode: "series",
          seriesId: selectedSeries.id,
          episodeId: created.id,
        });
      }
    } finally {
      setInlineBusy(false);
    }
  };

  return (
    <div
      data-testid="series-assignment-controls"
      className={`rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] ${
        compact ? "space-y-2 p-2.5" : "space-y-2.5 p-3"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Clapperboard className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
          <span className="text-[11px] font-semibold text-[var(--text-primary)]">
            シリーズ・各話の所属（任意）
          </span>
        </div>
        <div className="flex items-center rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5 text-[10px]">
          <button
            type="button"
            data-testid="series-assignment-mode-standalone"
            disabled={disabled || inlineBusy}
            onClick={() => handleModeSwitch("standalone")}
            className={`rounded-[2px] border px-2 py-0.5 font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              value.mode === "standalone"
                ? "border-transparent bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                : "border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            単発作品（未登録）
          </button>
          <button
            type="button"
            data-testid="series-assignment-mode-series"
            disabled={disabled || inlineBusy}
            onClick={() => handleModeSwitch("series")}
            className={`rounded-[2px] border px-2 py-0.5 font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
              value.mode === "series"
                ? "border-transparent bg-[var(--accent-focus)] text-[var(--accent-on-solid)]"
                : "border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            シリーズに紐づける
          </button>
        </div>
      </div>

      {value.mode === "standalone" ? (
        <p className="text-[10px] leading-relaxed text-[var(--text-muted)]">
          単発の動画・広告案件としてそのまま保存します。シリーズ登録は不要で、他シリーズの設定は一切混ざりません。
        </p>
      ) : (
        <div className="space-y-2">
          {/* Series selector + inline create */}
          <div className="flex flex-wrap items-center gap-1.5">
            <select
              data-testid="series-assignment-series-select"
              disabled={disabled || inlineBusy}
              value={value.seriesId ?? ""}
              onChange={(e) => {
                const nextSeriesId = e.target.value || null;
                const nextSeries = seriesList.find((s) => s.id === nextSeriesId);
                onChange({
                  ...value,
                  seriesId: nextSeriesId,
                  episodeId: nextSeries?.episodes[0]?.id ?? null,
                });
              }}
              aria-label="所属シリーズ"
              className="h-[28px] min-w-[160px] flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--select-bg)] px-2 text-[11px] text-[var(--select-fg)]"
            >
              <option value="">シリーズを選択...</option>
              {seriesList.map((series) => (
                <option key={series.id} value={series.id}>
                  {series.title}（全{series.episodes.length}話）
                </option>
              ))}
            </select>
            {onCreateSeries && (
              <button
                type="button"
                data-testid="series-assignment-new-series-btn"
                disabled={disabled || inlineBusy}
                onClick={() => setCreatingSeries((prev) => !prev)}
                className="flex h-[28px] shrink-0 items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                <Plus className="h-3 w-3" />
                <span>新規シリーズ</span>
              </button>
            )}
          </div>

          {creatingSeries && (
            <div className="flex items-center gap-1.5">
              <input
                data-testid="series-assignment-new-series-input"
                type="text"
                value={newSeriesTitle}
                onChange={(e) => setNewSeriesTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (isImeComposingStudioKey(e)) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleCreateSeriesConfirm();
                  }
                }}
                placeholder="新しいシリーズ名（例: 星屑の仕立て屋）"
                className="h-[26px] flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
              <button
                type="button"
                data-testid="series-assignment-new-series-confirm"
                disabled={inlineBusy || !newSeriesTitle.trim()}
                onClick={() => void handleCreateSeriesConfirm()}
                className="h-[26px] rounded-[3px] border border-transparent bg-[var(--accent-focus)] px-2.5 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                作成
              </button>
            </div>
          )}

          {/* Episode selector + Deliverable kind */}
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            <div className="flex items-center gap-1">
              <select
                data-testid="series-assignment-episode-select"
                disabled={disabled || inlineBusy || !selectedSeries}
                value={value.episodeId ?? ""}
                onChange={(e) =>
                  onChange({
                    ...value,
                    episodeId: e.target.value || null,
                  })
                }
                aria-label="所属する話"
                className="h-[28px] min-w-0 flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--select-bg)] px-2 text-[11px] text-[var(--select-fg)]"
              >
                <option value="">話を選択（未指定可）</option>
                {sortedEpisodes.map((ep) => (
                  <option key={ep.id} value={ep.id}>
                    第{ep.episodeNumber}話 · {ep.title}
                  </option>
                ))}
              </select>
              {onAddEpisode && selectedSeries && (
                <button
                  type="button"
                  data-testid="series-assignment-new-episode-btn"
                  disabled={disabled || inlineBusy}
                  onClick={() => setCreatingEpisode((prev) => !prev)}
                  title="このシリーズに新しい話を追加"
                  className="flex h-[28px] shrink-0 items-center gap-0.5 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                >
                  <Plus className="h-3 w-3" />
                  <span>話追加</span>
                </button>
              )}
            </div>

            <select
              data-testid="series-assignment-kind-select"
              disabled={disabled || inlineBusy}
              value={value.deliverableKind === "standalone" ? "main" : value.deliverableKind}
              onChange={(e) =>
                onChange({
                  ...value,
                  deliverableKind: e.target.value as ProductionDeliverableKindDto,
                })
              }
              aria-label="種別（本編・予告など）"
              className="h-[28px] w-full rounded-[3px] border border-[var(--border-default)] bg-[var(--select-bg)] px-2 text-[11px] text-[var(--select-fg)]"
            >
              {SERIES_DELIVERABLE_OPTIONS.map((opt) => (
                <option key={opt.kind} value={opt.kind}>
                  種別: {opt.label}
                </option>
              ))}
            </select>
          </div>

          {creatingEpisode && selectedSeries && (
            <div className="flex items-center gap-1.5">
              <input
                data-testid="series-assignment-new-episode-input"
                type="text"
                value={newEpisodeTitle}
                onChange={(e) => setNewEpisodeTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (isImeComposingStudioKey(e)) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleCreateEpisodeConfirm();
                  }
                }}
                placeholder={`第${sortedEpisodes.length + 1}話の題名（例: 旅立ちの朝）`}
                className="h-[26px] flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
              <button
                type="button"
                data-testid="series-assignment-new-episode-confirm"
                disabled={inlineBusy || !newEpisodeTitle.trim()}
                onClick={() => void handleCreateEpisodeConfirm()}
                className="h-[26px] rounded-[3px] border border-transparent bg-[var(--accent-focus)] px-2.5 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                追加
              </button>
            </div>
          )}

          {/* Explicit shared scope opt-in */}
          <label className="flex cursor-pointer items-center gap-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-[10px] text-[var(--text-secondary)]">
            <input
              data-testid="series-assignment-share-scope-checkbox"
              type="checkbox"
              disabled={disabled || inlineBusy}
              checked={value.shareSeriesSettings}
              onChange={(e) =>
                onChange({
                  ...value,
                  shareSeriesSettings: e.target.checked,
                })
              }
              className="h-3.5 w-3.5 accent-[var(--accent-focus)]"
            />
            <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[var(--badge-main-fg)]" />
            <span>
              このシリーズの共有範囲に含める（別シリーズ・単発案件には設定が混ざりません）
            </span>
          </label>
        </div>
      )}
    </div>
  );
}
