import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Clock,
  Copy,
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
  Wand2,
  XCircle,
} from "lucide-react";
import { useMemo, useState } from "react";
import { formatByteSize } from "./exportEstimator";
import {
  type ApplyBulkNamingResult,
  applyBulkNamingTemplate,
  BULK_NAMING_DEFAULT_TEMPLATE,
  BULK_NAMING_TOKENS,
  clearCompletedJobs,
  computeQueueTotals,
  createPresetRenderJob,
  DELIVER_PRESETS,
  type DeliverPresetId,
  detectDuplicateOutputPaths,
  duplicateRenderJob,
  estimateJobRenderSeconds,
  formatEstimatedRenderDuration,
  isPhotoRenderFormat,
  moveRenderJob,
  type RenderJobStatus,
  type RenderQueueFormat,
  type RenderQueueJob,
  removeRenderJob,
  renderFormatLabel,
  retryFailedJobs,
  updateRenderJobFormat,
  updateRenderJobOutputPath,
  updateRenderJobPreset,
} from "./renderQueueEngine";

const INLINE_RENDER_FORMATS: readonly RenderQueueFormat[] = [
  "mp4_h264",
  "webm_vp9",
  "png",
  "jpeg",
  "webp",
  "audio_aac",
];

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
  readonly duplicateJob: (jobId: string) => RenderQueueJob[];
  readonly updateJobPreset: (jobId: string, presetId: DeliverPresetId) => RenderQueueJob[];
  readonly updateJobFormat: (jobId: string, format: RenderQueueFormat) => RenderQueueJob[];
  readonly applyNamingTemplate: (template: string, date?: string | Date) => ApplyBulkNamingResult;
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
    duplicateJob(jobId: string): RenderQueueJob[] {
      const next = duplicateRenderJob(params.jobs, jobId);
      params.onChangeJobs(next);
      return next;
    },
    updateJobPreset(jobId: string, presetId: DeliverPresetId): RenderQueueJob[] {
      const next = updateRenderJobPreset(params.jobs, jobId, presetId, params.layerCount);
      params.onChangeJobs(next);
      return next;
    },
    updateJobFormat(jobId: string, format: RenderQueueFormat): RenderQueueJob[] {
      const next = updateRenderJobFormat(params.jobs, jobId, format, params.layerCount);
      params.onChangeJobs(next);
      return next;
    },
    applyNamingTemplate(template: string, date?: string | Date): ApplyBulkNamingResult {
      const result = applyBulkNamingTemplate(params.jobs, template, {
        projectName: params.baseFileName,
        date,
      });
      if (result.rejectedReason === null) {
        params.onChangeJobs(result.jobs);
      }
      return result;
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
          "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]",
      };
    case "completed":
      return {
        label: "完了",
        className:
          "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]",
      };
    case "failed":
      return {
        label: "失敗",
        className:
          "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]",
      };
    case "cancelled":
      return {
        label: "中止",
        className:
          "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]",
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
  const [namingTemplate, setNamingTemplate] = useState(BULK_NAMING_DEFAULT_TEMPLATE);
  const [namingNotice, setNamingNotice] = useState<{
    tone: "ok" | "warn";
    message: string;
  } | null>(null);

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

  const handleApplyNamingTemplate = () => {
    const result = actions.applyNamingTemplate(namingTemplate);
    if (result.rejectedReason === "empty_template") {
      setNamingNotice({
        tone: "warn",
        message: "命名ルールを入力してから適用してください",
      });
      return;
    }
    if (result.rejectedReason === "no_queued_jobs") {
      setNamingNotice({
        tone: "warn",
        message: "待機中のジョブがありません",
      });
      return;
    }
    setNamingNotice({
      tone: "ok",
      message: `待機ジョブ ${result.appliedCount} 件の出力名を更新しました（重複は自動で連番化）`,
    });
  };

  const handleInsertNamingToken = (token: string) => {
    setNamingNotice(null);
    setNamingTemplate((prev) => {
      const trimmed = prev.trim();
      if (!trimmed) return token;
      return `${trimmed}_${token}`;
    });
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
              className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)]/70 hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Plus className="h-3 w-3 text-[var(--accent-focus)]" />
              <span>{preset.shortLabel}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Bulk naming template toolbar */}
      <div
        data-testid="render-queue-naming-bar"
        className="space-y-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
      >
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <span className="flex items-center gap-1 text-[10.5px] font-medium text-[var(--text-secondary)]">
            <Wand2 className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
            <span>一括命名ルール</span>
          </span>
          <div className="flex flex-wrap items-center gap-1">
            {BULK_NAMING_TOKENS.map((item) => (
              <button
                key={item.token}
                type="button"
                disabled={isRunning}
                data-testid={`render-queue-token-${item.token.replace(/[{}]/g, "")}`}
                title={`${item.label}を末尾に追加`}
                onClick={() => handleInsertNamingToken(item.token)}
                className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <input
            type="text"
            aria-label="一括命名テンプレート"
            data-testid="render-queue-naming-input"
            disabled={isRunning}
            value={namingTemplate}
            onChange={(e) => {
              setNamingNotice(null);
              setNamingTemplate(e.target.value);
            }}
            placeholder="{project}_{preset}_{date}"
            className="h-[26px] min-w-[160px] flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 font-mono text-[10.5px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          />
          <button
            type="button"
            data-testid="render-queue-apply-naming-btn"
            disabled={isRunning || totals.queuedCount === 0}
            onClick={handleApplyNamingTemplate}
            className="inline-flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--accent-focus)]/20 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            <Wand2 className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
            <span>待機ジョブへ一括適用</span>
          </button>
        </div>
        {namingNotice && (
          <p
            data-testid="render-queue-naming-notice"
            className={`m-0 text-[10px] leading-snug ${
              namingNotice.tone === "warn" ? "text-[var(--status-warn)]" : "text-[var(--status-ok)]"
            }`}
          >
            {namingNotice.message}
          </p>
        )}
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
                      className={`inline-flex shrink-0 items-center gap-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold ${badge.className}`}
                    >
                      <StatusIcon status={job.status} />
                      <span>{badge.label}</span>
                    </span>
                  </div>

                  <div className="flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      title="同じ設定で複製"
                      aria-label={`${job.label} を複製`}
                      data-testid={`render-queue-duplicate-${job.id}`}
                      disabled={isRunning}
                      onClick={() => actions.duplicateJob(job.id)}
                      className="flex h-5 items-center gap-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      <Copy className="h-2.5 w-2.5" />
                      <span>複製</span>
                    </button>
                    <button
                      type="button"
                      aria-label={`${job.label} を上へ移動`}
                      data-testid={`render-queue-move-up-${job.id}`}
                      disabled={isRunning || idx === 0}
                      onClick={() => actions.moveJob(job.id, "up")}
                      className="flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      <ArrowUp className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      aria-label={`${job.label} を下へ移動`}
                      data-testid={`render-queue-move-down-${job.id}`}
                      disabled={isRunning || idx === jobs.length - 1}
                      onClick={() => actions.moveJob(job.id, "down")}
                      className="flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      <ArrowDown className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      aria-label={`${job.label} をキューから削除`}
                      data-testid={`render-queue-remove-${job.id}`}
                      disabled={isJobRunning}
                      onClick={() => actions.removeJob(job.id)}
                      className="flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--btn-danger-border)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>

                {/* Row 2: inline preset/format selectors + spec chips */}
                <div className="flex flex-wrap items-center gap-1.5 text-[10px] tabular-nums">
                  <select
                    aria-label={`プリセット (${job.label})`}
                    data-testid={`render-queue-preset-select-${job.id}`}
                    disabled={isRunning || job.status !== "queued"}
                    value={job.presetId}
                    onChange={(e) => {
                      const nextPreset = e.target.value;
                      if (nextPreset === "custom") return;
                      actions.updateJobPreset(job.id, nextPreset as DeliverPresetId);
                    }}
                    className="h-[22px] max-w-[148px] rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
                  >
                    {job.presetId === "custom" && <option value="custom">カスタム</option>}
                    {DELIVER_PRESETS.map((preset) => (
                      <option key={preset.id} value={preset.id}>
                        {preset.shortLabel}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label={`出力形式 (${job.label})`}
                    data-testid={`render-queue-format-select-${job.id}`}
                    disabled={isRunning || job.status !== "queued"}
                    value={job.format}
                    onChange={(e) =>
                      actions.updateJobFormat(job.id, e.target.value as RenderQueueFormat)
                    }
                    className="h-[22px] rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)] outline-none focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:opacity-100"
                  >
                    {INLINE_RENDER_FORMATS.map((fmt) => (
                      <option key={fmt} value={fmt}>
                        {renderFormatLabel(fmt)}
                      </option>
                    ))}
                  </select>
                  <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[var(--text-secondary)]">
                    {resolutionChip}
                  </span>
                  {job.loudnessLufs != null && (
                    <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[var(--text-secondary)]">
                      {job.loudnessLufs} LUFS
                    </span>
                  )}
                  <span
                    data-testid={`render-queue-estimate-${job.id}`}
                    className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[var(--text-primary)]"
                  >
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
                    className={`min-w-0 flex-1 rounded-[2px] border px-2 py-0.5 font-mono text-[10px] text-[var(--text-primary)] outline-none disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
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
                    className="m-0 rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2 py-1 text-[10px] leading-snug text-[var(--btn-danger-fg)]"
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
                      className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--status-warn)]/60 bg-[var(--status-warn)]/15 px-2.5 py-1 text-[10px] font-semibold text-[var(--status-warn)] hover:bg-[var(--status-warn)]/25 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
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
                    className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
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
                      className="inline-flex items-center gap-1 rounded-[3px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2.5 py-1 text-[10px] font-semibold text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)]"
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
                    className="border border-transparent inline-flex items-center gap-1 rounded-[3px] bg-[var(--accent-focus)] px-3 py-1 text-[11px] font-semibold text-[var(--accent-on-solid)] hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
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
