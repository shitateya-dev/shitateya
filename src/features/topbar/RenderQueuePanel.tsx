import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Clock,
  Film,
  Image as ImageIcon,
  Layers,
  Loader2,
  Music,
  Play,
  Plus,
  RotateCcw,
  Square,
  Trash2,
  XCircle,
} from "lucide-react";
import { useMemo } from "react";
import { formatByteSize } from "./exportEstimator";
import {
  clearCompletedJobs,
  computeQueueTotals,
  createPresetRenderJob,
  DELIVER_PRESETS,
  type DeliverPresetId,
  detectDuplicateOutputPaths,
  estimateJobRenderSeconds,
  formatEstimatedRenderDuration,
  isPhotoRenderFormat,
  moveRenderJob,
  type RenderJobStatus,
  type RenderQueueJob,
  removeRenderJob,
  renderFormatLabel,
  retryFailedJobs,
  updateRenderJobOutputPath,
} from "./renderQueueEngine";

export interface RenderQueuePanelProps {
  readonly jobs: readonly RenderQueueJob[];
  readonly projectId: string;
  readonly baseFileName: string;
  readonly durationMs: number;
  readonly layerCount?: number;
  readonly isRunning: boolean;
  readonly onChangeJobs: (nextJobs: RenderQueueJob[]) => void;
  readonly onStartBatch: () => void;
  readonly onCancelBatch: () => void;
  readonly onRetryFailed?: () => void;
  /** Hide internal start/cancel primary CTA when an outer modal footer owns it. */
  readonly hidePrimaryStartButton?: boolean;
  /** Hide internal queue totals summary row when an outer container renders a single summary strip. */
  readonly hideSummary?: boolean;
  /** Hide internal secondary batch actions (retry failed / clear completed) when owned by an outer sticky footer. */
  readonly hideSecondaryControls?: boolean;
}

export interface RenderQueuePanelActions {
  readonly addPreset: (presetId: DeliverPresetId) => RenderQueueJob[];
  readonly moveJob: (jobId: string, direction: "up" | "down") => RenderQueueJob[];
  readonly removeJob: (jobId: string) => RenderQueueJob[];
  readonly renameJobOutput: (jobId: string, outputPath: string) => RenderQueueJob[];
  readonly retryFailed: () => RenderQueueJob[];
  readonly clearCompleted: () => RenderQueueJob[];
}

/**
 * Shared command dispatcher for RenderQueuePanel UI events and scenario tests.
 */
export function createRenderQueuePanelActions(params: {
  readonly jobs: readonly RenderQueueJob[];
  readonly projectId: string;
  readonly baseFileName: string;
  readonly durationMs: number;
  readonly layerCount?: number;
  readonly onChangeJobs: (nextJobs: RenderQueueJob[]) => void;
}): RenderQueuePanelActions {
  return {
    addPreset(presetId: DeliverPresetId): RenderQueueJob[] {
      const nextJob = createPresetRenderJob({
        presetId,
        projectId: params.projectId,
        baseFileName: params.baseFileName,
        durationMs: params.durationMs,
        layerCount: params.layerCount,
      });
      const next = [...params.jobs, nextJob];
      params.onChangeJobs(next);
      return next;
    },
    moveJob(jobId: string, direction: "up" | "down"): RenderQueueJob[] {
      const next = moveRenderJob(params.jobs, jobId, direction);
      params.onChangeJobs(next);
      return next;
    },
    removeJob(jobId: string): RenderQueueJob[] {
      const next = removeRenderJob(params.jobs, jobId);
      params.onChangeJobs(next);
      return next;
    },
    renameJobOutput(jobId: string, outputPath: string): RenderQueueJob[] {
      const next = updateRenderJobOutputPath(params.jobs, jobId, outputPath);
      params.onChangeJobs(next);
      return next;
    },
    retryFailed(): RenderQueueJob[] {
      const next = retryFailedJobs(params.jobs);
      params.onChangeJobs(next);
      return next;
    },
    clearCompleted(): RenderQueueJob[] {
      const next = clearCompletedJobs(params.jobs);
      params.onChangeJobs(next);
      return next;
    },
  };
}

function statusBadgeMeta(status: RenderJobStatus): {
  readonly label: string;
  readonly className: string;
} {
  switch (status) {
    case "queued":
      return {
        label: "待機中",
        className:
          "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]",
      };
    case "running":
      return {
        label: "書き出し中",
        className:
          "border-[var(--accent-focus)]/60 bg-[var(--accent-tint)] text-[var(--accent-focus)]",
      };
    case "completed":
      return {
        label: "完了",
        className: "border-[var(--status-ok)]/50 bg-[var(--status-ok)]/15 text-[var(--status-ok)]",
      };
    case "failed":
      return {
        label: "失敗",
        className:
          "border-[var(--status-danger)]/60 bg-[var(--status-danger)]/15 text-[var(--status-danger)]",
      };
    case "cancelled":
      return {
        label: "中止",
        className:
          "border-[var(--status-warn)]/50 bg-[var(--status-warn)]/15 text-[var(--status-warn)]",
      };
  }
}

function StatusIcon({ status }: { readonly status: RenderJobStatus }) {
  switch (status) {
    case "queued":
      return <Clock className="h-3 w-3 shrink-0" />;
    case "running":
      return <Loader2 className="h-3 w-3 shrink-0 animate-spin" />;
    case "completed":
      return <CheckCircle2 className="h-3 w-3 shrink-0" />;
    case "failed":
      return <XCircle className="h-3 w-3 shrink-0" />;
    case "cancelled":
      return <Square className="h-3 w-3 shrink-0" />;
  }
}

function JobMediaIcon({ job }: { readonly job: RenderQueueJob }) {
  if (job.format === "audio_aac") {
    return <Music className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />;
  }
  if (isPhotoRenderFormat(job.format)) {
    return <ImageIcon className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />;
  }
  return <Film className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />;
}

export function RenderQueuePanel({
  jobs,
  projectId,
  baseFileName,
  durationMs,
  layerCount,
  isRunning,
  onChangeJobs,
  onStartBatch,
  onCancelBatch,
  onRetryFailed,
  hidePrimaryStartButton = false,
  hideSummary = false,
  hideSecondaryControls = false,
}: RenderQueuePanelProps) {
  const duplicateWarnings = useMemo(() => detectDuplicateOutputPaths(jobs), [jobs]);
  const duplicateJobIds = useMemo(() => {
    const ids = new Set<string>();
    for (const warning of duplicateWarnings) {
      for (const id of warning.jobIds) {
        ids.add(id);
      }
    }
    return ids;
  }, [duplicateWarnings]);

  const totals = useMemo(() => computeQueueTotals(jobs), [jobs]);

  const actions = useMemo(
    () =>
      createRenderQueuePanelActions({
        jobs,
        projectId,
        baseFileName,
        durationMs,
        layerCount,
        onChangeJobs,
      }),
    [baseFileName, durationMs, jobs, layerCount, onChangeJobs, projectId],
  );

  const handleRetryFailedClick = () => {
    if (onRetryFailed) {
      onRetryFailed();
      return;
    }
    actions.retryFailed();
  };

  return (
    <div
      data-testid="render-queue-panel"
      className="space-y-2.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2.5"
    >
      {/* Quick-add studio delivery preset strip */}
      <div className="space-y-1.5" data-testid="render-queue-preset-strip">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-secondary)]">
            <Layers className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
            <span>納品プリセットをキューへ追加</span>
          </span>
          <span className="tabular-nums text-[10px] text-[var(--text-muted)]">
            全 {DELIVER_PRESETS.length} 種
          </span>
        </div>
        <div className="flex flex-wrap gap-1">
          {DELIVER_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              disabled={isRunning}
              data-deliver-preset={preset.id}
              title={preset.description}
              onClick={() => actions.addPreset(preset.id)}
              className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)]/70 hover:bg-[var(--bg-hover)] disabled:opacity-50"
            >
              <Plus className="h-3 w-3 text-[var(--accent-focus)]" />
              <span>{preset.shortLabel}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Duplicate output path warning banner */}
      {duplicateWarnings.length > 0 && (
        <div
          role="alert"
          data-testid="render-queue-duplicate-warning"
          className="space-y-1 rounded-[3px] border border-[var(--status-warn)]/70 bg-[var(--status-warn)]/10 px-2.5 py-2 text-[10px] text-[var(--status-warn)]"
        >
          <div className="flex items-center gap-1.5 font-semibold">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>出力ファイル名の重複を検出しました</span>
          </div>
          <ul className="m-0 list-disc space-y-0.5 pl-4 text-[10px] text-[var(--text-primary)]">
            {duplicateWarnings.map((warning) => (
              <li key={warning.normalizedPath}>{warning.message}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Queue job list */}
      <div className="space-y-1.5" data-testid="render-queue-list">
        {jobs.length === 0 ? (
          <div
            data-testid="render-queue-empty"
            className="rounded-[3px] border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)]/70 px-3 py-5 text-center text-[11px] text-[var(--text-secondary)]"
          >
            <p className="m-0 font-medium text-[var(--text-primary)]">
              レンダーキューにジョブがありません
            </p>
            <p className="mt-1 mb-0 text-[10px] text-[var(--text-muted)]">
              上の納品プリセット、または「静止画」「動画」タブの「キューへ追加」から複数形式を登録して一括書き出しできます。
            </p>
          </div>
        ) : (
          jobs.map((job, idx) => {
            const badge = statusBadgeMeta(job.status);
            const isDuplicate = duplicateJobIds.has(job.id);
            const isJobRunning = job.status === "running";
            const estSeconds = estimateJobRenderSeconds(job);
            const resolutionChip =
              job.format === "audio_aac"
                ? "48 kHz 音声"
                : isPhotoRenderFormat(job.format)
                  ? `${job.width}×${job.height} px`
                  : `${job.width}×${job.height} · ${job.fps}fps`;

            return (
              <div
                key={job.id}
                data-testid={`render-queue-job-${job.id}`}
                data-job-preset={job.presetId}
                data-job-status={job.status}
                className={`space-y-1.5 rounded-[3px] border p-2 ${
                  isDuplicate
                    ? "border-[var(--status-warn)]/70 bg-[var(--bg-surface)]"
                    : job.status === "failed"
                      ? "border-[var(--status-danger)]/60 bg-[var(--bg-surface)]"
                      : job.status === "running"
                        ? "border-[var(--accent-focus)]/70 bg-[var(--bg-surface)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)]"
                }`}
              >
                {/* Row 1: status badge + title + reorder/delete actions */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="tabular-nums text-[10px] text-[var(--text-muted)]">
                      #{idx + 1}
                    </span>
                    <JobMediaIcon job={job} />
                    <span className="truncate text-[11px] font-medium text-[var(--text-primary)]">
                      {job.label}
                    </span>
                    <span
                      data-testid={`render-queue-status-${job.id}`}
                      className={`inline-flex shrink-0 items-center gap-1 rounded-[2px] border px-1.5 py-0.5 text-[9px] font-semibold ${badge.className}`}
                    >
                      <StatusIcon status={job.status} />
                      <span>{badge.label}</span>
                    </span>
                  </div>

                  <div className="flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      aria-label={`${job.label} を上へ移動`}
                      data-testid={`render-queue-move-up-${job.id}`}
                      disabled={isRunning || idx === 0}
                      onClick={() => actions.moveJob(job.id, "up")}
                      className="flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-35"
                    >
                      <ArrowUp className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      aria-label={`${job.label} を下へ移動`}
                      data-testid={`render-queue-move-down-${job.id}`}
                      disabled={isRunning || idx === jobs.length - 1}
                      onClick={() => actions.moveJob(job.id, "down")}
                      className="flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-35"
                    >
                      <ArrowDown className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      aria-label={`${job.label} をキューから削除`}
                      data-testid={`render-queue-remove-${job.id}`}
                      disabled={isJobRunning}
                      onClick={() => actions.removeJob(job.id)}
                      className="flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--status-danger)]/50 hover:bg-[var(--status-danger)]/15 hover:text-[var(--status-danger)] disabled:opacity-35"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>

                {/* Row 2: spec chips */}
                <div className="flex flex-wrap items-center gap-1 text-[10px] tabular-nums">
                  <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[var(--text-primary)]">
                    {renderFormatLabel(job.format)}
                  </span>
                  <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[var(--text-secondary)]">
                    {resolutionChip}
                  </span>
                  {job.loudnessLufs != null && (
                    <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[var(--text-secondary)]">
                      {job.loudnessLufs} LUFS
                    </span>
                  )}
                  <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[var(--text-primary)]">
                    見積もり {formatByteSize(job.estimatedBytes)}
                  </span>
                  <span className="text-[var(--text-muted)]">
                    ({formatEstimatedRenderDuration(estSeconds)})
                  </span>
                </div>

                {/* Row 3: inline output filename editor */}
                <div className="flex items-center gap-1.5">
                  <span className="shrink-0 text-[10px] text-[var(--text-muted)]">出力名</span>
                  <input
                    type="text"
                    aria-label={`出力ファイル名 (${job.label})`}
                    data-testid={`render-queue-path-input-${job.id}`}
                    disabled={isRunning}
                    value={job.outputPath}
                    onChange={(e) => actions.renameJobOutput(job.id, e.target.value)}
                    className={`min-w-0 flex-1 rounded-[2px] border px-2 py-0.5 font-mono text-[10px] text-[var(--text-primary)] outline-none disabled:opacity-60 ${
                      isDuplicate
                        ? "border-[var(--status-warn)] bg-[var(--status-warn)]/10 focus:border-[var(--status-warn)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-panel)] focus:border-[var(--accent-focus)]"
                    }`}
                  />
                </div>

                {/* Row 4: per-job progress bar when active/finished/failed */}
                {(job.status !== "queued" || job.progressPct > 0) && (
                  <div className="flex items-center gap-2">
                    <div
                      role="progressbar"
                      aria-label={`${job.label} の書き出し進行`}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={Math.round(Math.max(0, Math.min(100, job.progressPct)))}
                      className="h-1.5 flex-1 overflow-hidden rounded-[2px] bg-[var(--bg-canvas)]"
                    >
                      <div
                        className={`h-full transition-all ${
                          job.status === "failed"
                            ? "bg-[var(--status-danger)]"
                            : job.status === "completed"
                              ? "bg-[var(--status-ok)]"
                              : job.status === "cancelled"
                                ? "bg-[var(--status-warn)]"
                                : "bg-[var(--accent-focus)]"
                        }`}
                        style={{ width: `${Math.max(0, Math.min(100, job.progressPct))}%` }}
                      />
                    </div>
                    <span className="w-8 text-right tabular-nums text-[10px] text-[var(--text-secondary)]">
                      {Math.round(Math.max(0, Math.min(100, job.progressPct)))}%
                    </span>
                  </div>
                )}

                {/* Row 5: per-job error detail */}
                {job.status === "failed" && job.errorMessage && (
                  <p
                    data-testid={`render-queue-error-${job.id}`}
                    className="m-0 rounded-[2px] border border-[var(--status-danger)]/40 bg-[var(--status-danger)]/10 px-2 py-1 text-[10px] leading-snug text-[#fecaca]"
                  >
                    エラー: {job.errorMessage}
                  </p>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Queue batch summary & action toolbar (standalone mode or selective display) */}
      {(!hideSummary || !hideSecondaryControls || !hidePrimaryStartButton) && (
        <div
          data-testid="render-queue-controls"
          className="space-y-2 border-t border-[var(--border-subtle)] pt-2"
        >
          {!hideSummary && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] tabular-nums">
              <span
                data-testid="render-queue-summary-text"
                className="font-medium text-[var(--text-primary)]"
              >
                計 {totals.totalJobs} 件 · 合計見積もり {totals.formattedTotalSize} · 所要目安{" "}
                {formatEstimatedRenderDuration(totals.totalEstimatedRenderSeconds)}
              </span>
              <span className="text-[var(--text-secondary)]">
                待機 {totals.queuedCount} / 完了 {totals.completedCount} / 失敗 {totals.failedCount}
              </span>
            </div>
          )}

          {(!hideSecondaryControls || !hidePrimaryStartButton) && (
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              {!hideSecondaryControls && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {totals.failedCount > 0 && (
                    <button
                      type="button"
                      data-testid="render-queue-retry-failed-btn"
                      disabled={isRunning}
                      onClick={handleRetryFailedClick}
                      className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--status-warn)]/60 bg-[var(--status-warn)]/15 px-2.5 py-1 text-[10px] font-semibold text-[var(--status-warn)] hover:bg-[var(--status-warn)]/25 disabled:opacity-50"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>失敗分を再実行 ({totals.failedCount})</span>
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="render-queue-clear-completed-btn"
                    disabled={isRunning || totals.completedCount === 0}
                    onClick={() => actions.clearCompleted()}
                    className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>完了を消去</span>
                  </button>
                </div>
              )}

              {!hidePrimaryStartButton && (
                <div className="flex items-center gap-1.5">
                  {isRunning && (
                    <button
                      type="button"
                      data-testid="render-queue-cancel-btn"
                      onClick={onCancelBatch}
                      className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--status-danger)]/60 bg-[var(--status-danger)]/15 px-2.5 py-1 text-[10px] font-semibold text-[var(--status-danger)] hover:bg-[var(--status-danger)]/25"
                    >
                      <Square className="h-3 w-3" />
                      <span>中止</span>
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="render-queue-start-btn"
                    disabled={isRunning || totals.queuedCount === 0}
                    onClick={onStartBatch}
                    className="inline-flex items-center gap-1 rounded-[3px] bg-[var(--accent-focus)] px-3 py-1 text-[11px] font-semibold text-[var(--accent-on-solid)] hover:brightness-110 disabled:opacity-45"
                  >
                    <Play className="h-3 w-3 fill-current" />
                    <span>{isRunning ? "バッチ書き出し中..." : "すべて書き出し開始"}</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
