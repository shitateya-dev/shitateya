import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ClipboardCopy,
  Clock,
  Download,
  FileSpreadsheet,
  FileText,
  Film,
  GitCompareArrows,
  Search,
  Users,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { CutReviewAnnotation, CutVersionStatus } from "./cutReviewEngine";
import { CUT_VERSION_STATUS_LABELS } from "./cutReviewEngine";
import {
  computeProductionProgressReport,
  exportProductionProgressToCsv,
  exportProductionProgressToMarkdown,
  filterProgressCutRows,
  PRE_DELIVERY_RISK_META,
  PROGRESS_CUT_FILTER_LABELS,
  type PreDeliveryRiskCode,
  type ProgressCutFilterMode,
  parseTargetDurationSeconds,
  STATUS_BREAKDOWN_ORDER,
} from "./productionProgressEngine";
import type { StoryboardCut } from "./storyboardEngine";

export interface ProductionProgressDashboardPanelProps {
  projectId?: string | null;
  cuts: readonly StoryboardCut[];
  annotations: readonly CutReviewAnnotation[];
  fps: number;
  onJumpToCutEditor: (cutId: string) => void;
  onJumpToCutReview: (cutId: string) => void;
}

type ReportFormat = "csv" | "markdown";

const TARGET_DURATION_STORAGE_PREFIX = "shitateya.storyboard.targetDurationSec.v1.";

function getTargetStorageKey(projectId?: string | null): string {
  const normalized = projectId?.trim() || "__default__";
  return `${TARGET_DURATION_STORAGE_PREFIX}${normalized}`;
}

function readStoredTargetDuration(projectId?: string | null): string {
  if (typeof globalThis === "undefined") return "";
  const storage = (globalThis as { localStorage?: Storage }).localStorage;
  if (!storage) return "";
  try {
    const raw = storage.getItem(getTargetStorageKey(projectId));
    return raw ?? "";
  } catch {
    return "";
  }
}

function writeStoredTargetDuration(projectId: string | null | undefined, value: string): void {
  if (typeof globalThis === "undefined") return;
  const storage = (globalThis as { localStorage?: Storage }).localStorage;
  if (!storage) return;
  try {
    const trimmed = value.trim();
    if (!trimmed) {
      storage.removeItem(getTargetStorageKey(projectId));
    } else {
      storage.setItem(getTargetStorageKey(projectId), trimmed);
    }
  } catch {
    // Ignore storage quota / private-mode errors safely.
  }
}

function getStatusBadgeClass(status: CutVersionStatus): string {
  switch (status) {
    case "approved":
      return "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]";
    case "in_review":
      return "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]";
    case "changes_requested":
      return "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]";
    default:
      return "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]";
  }
}

function getStatusBarClass(status: CutVersionStatus): string {
  switch (status) {
    case "approved":
      return "bg-[var(--status-ok)]";
    case "in_review":
      return "bg-[var(--accent-focus)]";
    case "changes_requested":
      return "bg-[var(--status-danger)]";
    default:
      return "bg-[var(--text-muted)]";
  }
}

function getRiskChipClass(code: PreDeliveryRiskCode): string {
  const severity = PRE_DELIVERY_RISK_META[code].severity;
  if (severity === "high") {
    return "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]";
  }
  return "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]";
}

function triggerTextDownload(filename: string, content: string, mimeType: string): void {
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

const FILTER_ORDER: readonly ProgressCutFilterMode[] = [
  "all",
  "has_risk",
  "rough_board",
  "in_review",
  "changes_requested",
  "approved",
  "draft",
];

export function ProductionProgressDashboardPanel({
  projectId,
  cuts,
  annotations,
  fps,
  onJumpToCutEditor,
  onJumpToCutReview,
}: ProductionProgressDashboardPanelProps) {
  const [targetDurationInput, setTargetDurationInput] = useState<string>(() =>
    readStoredTargetDuration(projectId),
  );
  const [filterMode, setFilterMode] = useState<ProgressCutFilterMode>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [reportFormat, setReportFormat] = useState<ReportFormat>("csv");
  const [copiedFormat, setCopiedFormat] = useState<ReportFormat | null>(null);
  const [feedbackMessage, setFeedbackMessage] = useState<string | null>(null);

  useEffect(() => {
    setTargetDurationInput(readStoredTargetDuration(projectId));
  }, [projectId]);

  const handleTargetDurationChange = (nextValue: string) => {
    setTargetDurationInput(nextValue);
    writeStoredTargetDuration(projectId, nextValue);
  };

  const hasInvalidTargetInput =
    targetDurationInput.trim().length > 0 &&
    parseTargetDurationSeconds(targetDurationInput) === null;

  const report = useMemo(
    () =>
      computeProductionProgressReport({
        cuts,
        annotations,
        fps,
        targetDurationSeconds: targetDurationInput,
      }),
    [cuts, annotations, fps, targetDurationInput],
  );

  const filteredRows = useMemo(
    () => filterProgressCutRows(report.rows, filterMode, searchQuery),
    [report.rows, filterMode, searchQuery],
  );

  const csvContent = useMemo(() => exportProductionProgressToCsv(report), [report]);
  const markdownContent = useMemo(() => exportProductionProgressToMarkdown(report), [report]);
  const activePreviewContent = reportFormat === "csv" ? csvContent : markdownContent;

  const maxAssigneeLoad = useMemo(
    () => Math.max(1, ...report.assigneeWorkloads.map((item) => item.totalUnresolved)),
    [report.assigneeWorkloads],
  );

  const showFeedback = (msg: string) => {
    setFeedbackMessage(msg);
    window.setTimeout(() => {
      setFeedbackMessage((prev) => (prev === msg ? null : prev));
    }, 2600);
  };

  const handleCopyReport = async () => {
    try {
      await navigator.clipboard.writeText(activePreviewContent);
      setCopiedFormat(reportFormat);
      showFeedback(
        reportFormat === "csv"
          ? "CSV レポートをクリップボードへコピーしました"
          : "Markdown チェックシートをクリップボードへコピーしました",
      );
      window.setTimeout(() => {
        setCopiedFormat((prev) => (prev === reportFormat ? null : prev));
      }, 2000);
    } catch {
      showFeedback("クリップボードへのコピーに失敗しました。プレビューから選択してください");
    }
  };

  const handleDownloadReport = () => {
    if (reportFormat === "csv") {
      // Prepend UTF-8 BOM for clean spreadsheet import while keeping RFC4180 body intact.
      triggerTextDownload(
        "production-progress-report.csv",
        `\uFEFF${csvContent}`,
        "text/csv;charset=utf-8",
      );
      showFeedback("CSV ファイルを書き出しました");
    } else {
      triggerTextDownload(
        "production-progress-checklist.md",
        markdownContent,
        "text/markdown;charset=utf-8",
      );
      showFeedback("Markdown チェックシートを書き出しました");
    }
  };

  const targetBadgeClass =
    report.targetComparison.status === "match"
      ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
      : report.targetComparison.status === "over"
        ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
        : report.targetComparison.status === "under"
          ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
          : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]";

  return (
    <div
      data-testid="production-progress-dashboard"
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overflow-x-hidden bg-[var(--bg-canvas)] p-3 text-[var(--text-primary)]"
    >
      {/* Top KPI Summary Cards */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
        <div
          data-testid="progress-kpi-approval"
          className="flex min-w-0 flex-col gap-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3"
        >
          <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-[var(--text-secondary)]">
            <span className="flex items-center gap-1.5">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--status-ok)]" />
              <span>承認率</span>
            </span>
            <span className="tabular-nums text-[var(--text-primary)]">
              {report.approvedCount}/{report.totalCuts} カット
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span
              data-testid="progress-approval-rate-value"
              className="text-[22px] font-bold leading-none tabular-nums text-[var(--text-primary)]"
            >
              {report.approvalRatePercent.toFixed(1)}%
            </span>
            <span className="text-[10px] text-[var(--text-secondary)]">採用済みカット比率</span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-[2px] bg-[var(--bg-surface)]">
            <div
              className="h-full bg-[var(--status-ok)] transition-all"
              style={{ width: `${Math.min(100, Math.max(0, report.approvalRatePercent))}%` }}
            />
          </div>
        </div>

        <div
          data-testid="progress-kpi-finalized"
          className="flex min-w-0 flex-col gap-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3"
        >
          <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-[var(--text-secondary)]">
            <span className="flex items-center gap-1.5">
              <Film className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
              <span>本番素材差し替え</span>
            </span>
            <span className="tabular-nums text-[var(--text-primary)]">
              {report.finalizedCount}/{report.totalCuts} カット
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span
              data-testid="progress-finalized-rate-value"
              className="text-[22px] font-bold leading-none tabular-nums text-[var(--text-primary)]"
            >
              {report.finalizedRatePercent.toFixed(1)}%
            </span>
            <span className="text-[10px] text-[var(--text-secondary)]">
              仮絵残存 {Math.max(0, report.totalCuts - report.finalizedCount)} カット
            </span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-[2px] bg-[var(--bg-surface)]">
            <div
              className="h-full bg-[var(--accent-focus)] transition-all"
              style={{ width: `${Math.min(100, Math.max(0, report.finalizedRatePercent))}%` }}
            />
          </div>
        </div>

        <div
          data-testid="progress-kpi-annotations"
          className="flex min-w-0 flex-col gap-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3"
        >
          <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-[var(--text-secondary)]">
            <span className="flex items-center gap-1.5">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--status-warn)]" />
              <span>未完了の修正指示</span>
            </span>
            <span className="tabular-nums text-[var(--text-secondary)]">
              リスクあり {report.riskCutCount} カット
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span
              data-testid="progress-open-annotations-value"
              className="text-[22px] font-bold leading-none tabular-nums text-[var(--text-primary)]"
            >
              {report.unresolvedAnnotationCount} 件
            </span>
            <span className="text-[10px] text-[var(--text-secondary)]">
              確認済み {report.annotationStatusCounts.resolved} 件
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
            <span className="rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-1.5 py-0.5 tabular-nums text-[var(--btn-danger-fg)]">
              未対応 {report.annotationStatusCounts.open}
            </span>
            <span className="rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 py-0.5 tabular-nums text-[var(--tone-blue-fg)]">
              対応中 {report.annotationStatusCounts.in_progress}
            </span>
            <span className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-0.5 tabular-nums text-[var(--tone-amber-fg)]">
              要確認 {report.annotationStatusCounts.needs_attention}
            </span>
          </div>
        </div>

        <div
          data-testid="progress-kpi-duration"
          className="flex min-w-0 flex-col gap-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3"
        >
          <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-[var(--text-secondary)]">
            <span className="flex items-center gap-1.5">
              <Clock className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
              <span>総尺 / 目標尺</span>
            </span>
            <span className="tabular-nums text-[var(--text-secondary)]">
              {report.totalDurationFrames}f ({report.fps}fps)
            </span>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span
              data-testid="progress-total-duration-value"
              className="text-[22px] font-bold leading-none tabular-nums text-[var(--text-primary)]"
            >
              {report.totalDurationSeconds.toFixed(1)}秒
            </span>
            <label className="flex items-center gap-1 text-[10px] text-[var(--text-secondary)]">
              <span>目標</span>
              <input
                type="number"
                min="0.1"
                step="0.5"
                inputMode="decimal"
                data-testid="progress-target-duration-input"
                aria-label="目標尺（秒）"
                placeholder="例: 15"
                value={targetDurationInput}
                onChange={(e) => handleTargetDurationChange(e.target.value)}
                className="h-[22px] w-16 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-right text-[11px] tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
              <span>秒</span>
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              data-testid="progress-target-diff-badge"
              className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium tabular-nums ${targetBadgeClass}`}
            >
              {hasInvalidTargetInput
                ? "正の秒数を入力してください"
                : report.targetComparison.summaryText}
            </span>
          </div>
        </div>
      </div>

      {/* Status Distribution Bar */}
      <div
        data-testid="progress-status-breakdown"
        className="flex flex-col gap-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] font-semibold text-[var(--text-primary)]">
            ステータス別内訳
          </span>
          <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
            {STATUS_BREAKDOWN_ORDER.map((status) => (
              <span
                key={status}
                className={`rounded-[2px] border px-1.5 py-0.5 tabular-nums ${getStatusBadgeClass(status)}`}
              >
                {CUT_VERSION_STATUS_LABELS[status]} {report.statusCounts[status]}
              </span>
            ))}
          </div>
        </div>
        <div className="flex h-2.5 w-full overflow-hidden rounded-[2px] bg-[var(--bg-surface)]">
          {report.totalCuts > 0 ? (
            STATUS_BREAKDOWN_ORDER.map((status) => {
              const count = report.statusCounts[status];
              if (count <= 0) return null;
              const pct = (count / report.totalCuts) * 100;
              return (
                <div
                  key={status}
                  className={`${getStatusBarClass(status)} h-full transition-all`}
                  style={{ width: `${pct}%` }}
                  title={`${CUT_VERSION_STATUS_LABELS[status]}: ${count} カット`}
                />
              );
            })
          ) : (
            <div className="h-full w-full bg-[var(--bg-surface)]" />
          )}
        </div>
      </div>

      {/* Middle Row: Assignee Workload + Export Panel */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
        {/* Assignee Workload */}
        <section
          data-testid="progress-assignee-workload-panel"
          className="flex min-w-0 flex-col gap-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3 lg:col-span-5"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
              <Users className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
              <span>担当者別の未完了修正指示負荷</span>
            </h2>
            <span className="text-[10px] tabular-nums text-[var(--text-secondary)]">
              {report.assigneeWorkloads.length} 名
            </span>
          </div>

          {report.assigneeWorkloads.length === 0 ? (
            <div
              data-testid="progress-assignee-empty"
              className="flex min-h-[112px] items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-center text-[11px] text-[var(--text-secondary)]"
            >
              未完了の修正指示はありません。
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {report.assigneeWorkloads.map((item) => {
                const ratio = Math.min(100, (item.totalUnresolved / maxAssigneeLoad) * 100);
                return (
                  <div
                    key={item.assignee}
                    data-testid="progress-assignee-row"
                    className="flex flex-col gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2"
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="truncate font-medium text-[var(--text-primary)]">
                        {item.assignee}
                      </span>
                      <span className="shrink-0 font-semibold tabular-nums text-[var(--text-primary)]">
                        {item.totalUnresolved} 件
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-[2px] bg-[var(--bg-panel)]">
                      <div
                        className="h-full bg-[var(--accent-focus)] transition-all"
                        style={{ width: `${ratio}%` }}
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-[10px] tabular-nums text-[var(--text-secondary)]">
                      <span>未対応 {item.openCount}</span>
                      <span>対応中 {item.inProgressCount}</span>
                      <span>要確認 {item.needsAttentionCount}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Export Panel */}
        <section
          data-testid="progress-export-panel"
          className="flex min-w-0 flex-col gap-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3 lg:col-span-7"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h2 className="text-[12px] font-semibold text-[var(--text-primary)]">
                進捗チェックシート書き出し
              </h2>
              <div
                role="tablist"
                aria-label="書き出し形式切替"
                className="flex items-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-0.5"
              >
                <button
                  type="button"
                  role="tab"
                  data-testid="progress-export-tab-csv"
                  aria-selected={reportFormat === "csv"}
                  onClick={() => setReportFormat("csv")}
                  className={`flex h-[20px] items-center gap-1 rounded-[2px] px-2 text-[10px] font-semibold transition-colors ${
                    reportFormat === "csv"
                      ? "bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <FileSpreadsheet className="h-3 w-3" />
                  <span>CSV プレビュー</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  data-testid="progress-export-tab-markdown"
                  aria-selected={reportFormat === "markdown"}
                  onClick={() => setReportFormat("markdown")}
                  className={`flex h-[20px] items-center gap-1 rounded-[2px] px-2 text-[10px] font-semibold transition-colors ${
                    reportFormat === "markdown"
                      ? "bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <FileText className="h-3 w-3" />
                  <span>Markdown プレビュー</span>
                </button>
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                data-testid="progress-export-copy-btn"
                onClick={() => void handleCopyReport()}
                className="flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                {copiedFormat === reportFormat ? (
                  <Check className="h-3 w-3 text-[var(--status-ok)]" />
                ) : (
                  <ClipboardCopy className="h-3 w-3 text-[var(--accent-focus)]" />
                )}
                <span>{copiedFormat === reportFormat ? "コピー済み" : "コピー"}</span>
              </button>
              <button
                type="button"
                data-testid="progress-export-download-btn"
                onClick={handleDownloadReport}
                className="flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Download className="h-3 w-3 text-[var(--accent-focus)]" />
                <span>{reportFormat === "csv" ? "CSV 保存" : "Markdown 保存"}</span>
              </button>
            </div>
          </div>

          {feedbackMessage && (
            <div
              data-testid="progress-export-feedback"
              role="status"
              className="rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-2 py-1 text-[10px] text-[var(--tone-emerald-fg)]"
            >
              {feedbackMessage}
            </div>
          )}

          <pre
            data-testid="progress-export-preview"
            className="max-h-[180px] min-h-[112px] w-full overflow-auto rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 font-mono text-[10px] leading-relaxed text-[var(--text-primary)]"
          >
            {activePreviewContent}
          </pre>
        </section>
      </div>

      {/* Cut & Pre-Delivery Risk Checklist */}
      <section
        data-testid="progress-risk-table-panel"
        className="flex min-w-0 flex-col gap-2.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[12px] font-semibold text-[var(--text-primary)]">
              納品前リスクチェックリスト & カット一覧
            </h2>
            <span className="text-[10px] tabular-nums text-[var(--text-secondary)]">
              表示 {filteredRows.length} / {report.totalCuts} カット
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap items-center gap-1">
              {FILTER_ORDER.map((mode) => {
                const isSelected = filterMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    data-testid={`progress-filter-${mode}`}
                    aria-pressed={isSelected}
                    onClick={() => setFilterMode(mode)}
                    className={`h-[22px] whitespace-nowrap rounded-[2px] border px-2 text-[10px] font-medium transition-colors ${
                      isSelected
                        ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                        : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {PROGRESS_CUT_FILTER_LABELS[mode]}
                  </button>
                );
              })}
            </div>

            <div className="relative flex items-center">
              <Search className="pointer-events-none absolute left-2 h-3 w-3 text-[var(--text-muted)]" />
              <input
                type="search"
                data-testid="progress-search-input"
                aria-label="カット一覧を検索"
                placeholder="番号・見出し・リスク検索"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="h-[24px] w-52 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] pl-6 pr-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
            </div>
          </div>
        </div>

        {report.totalCuts === 0 ? (
          <div
            data-testid="progress-cuts-empty"
            className="flex min-h-[100px] items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-center text-[11px] text-[var(--text-secondary)]"
          >
            登録されているカットがありません。上部の「カット追加」からカットを作成してください。
          </div>
        ) : filteredRows.length === 0 ? (
          <div
            data-testid="progress-filter-empty"
            className="flex min-h-[84px] items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-center text-[11px] text-[var(--text-secondary)]"
          >
            条件に一致するカットはありません。
          </div>
        ) : (
          <div className="w-full overflow-x-auto rounded-[2px] border border-[var(--border-subtle)]">
            <table className="w-full min-w-[780px] border-collapse text-left text-[11px]">
              <thead className="border-b border-[var(--border-default)] bg-[var(--bg-surface)] text-[10px] font-semibold text-[var(--text-secondary)]">
                <tr>
                  <th className="px-2.5 py-2">カット</th>
                  <th className="px-2.5 py-2">見出し</th>
                  <th className="px-2.5 py-2 text-right">尺</th>
                  <th className="px-2.5 py-2">ステータス</th>
                  <th className="px-2.5 py-2">素材状態</th>
                  <th className="px-2.5 py-2 text-right">未解決指示</th>
                  <th className="px-2.5 py-2">納品前リスク</th>
                  <th className="px-2.5 py-2 text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)] bg-[var(--bg-panel)]">
                {filteredRows.map((row) => (
                  <tr
                    key={row.cutId}
                    data-testid={`progress-cut-row-${row.cutCode}`}
                    className="hover:bg-[var(--bg-hover)]"
                  >
                    <td className="whitespace-nowrap px-2.5 py-2 font-semibold tabular-nums text-[var(--text-primary)]">
                      {row.cutCode}
                    </td>
                    <td className="max-w-[240px] px-2.5 py-2">
                      <div className="truncate font-medium text-[var(--text-primary)]">
                        {row.title}
                      </div>
                      {row.location && (
                        <div className="truncate text-[10px] text-[var(--text-secondary)]">
                          {row.location}
                        </div>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-2.5 py-2 text-right tabular-nums text-[var(--text-primary)]">
                      {row.durationSeconds.toFixed(1)}秒
                      <span className="ml-1 text-[10px] text-[var(--text-secondary)]">
                        ({row.durationFrames}f)
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-2.5 py-2">
                      <span
                        className={`inline-flex rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${getStatusBadgeClass(row.status)}`}
                      >
                        {row.statusLabel}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-2.5 py-2">
                      <span
                        className={`inline-flex rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${
                          row.isFinalMedia
                            ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                            : "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                        }`}
                      >
                        {row.finalMediaLabel}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-2.5 py-2 text-right tabular-nums text-[var(--text-primary)]">
                      {row.openAnnotationCount} 件
                    </td>
                    <td className="px-2.5 py-2">
                      {row.risks.length === 0 ? (
                        <span className="text-[10px] text-[var(--status-ok)]">リスクなし</span>
                      ) : (
                        <div className="flex flex-wrap gap-1">
                          {row.risks.map((risk) => (
                            <span
                              key={risk.code}
                              className={`inline-flex whitespace-nowrap rounded-[2px] border px-1.5 py-0.5 text-[10px] ${getRiskChipClass(risk.code)}`}
                            >
                              {risk.label}
                            </span>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-2.5 py-2 text-right">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          data-testid={`progress-jump-editor-${row.cutCode}`}
                          onClick={() => onJumpToCutEditor(row.cutId)}
                          className="inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-active)]"
                        >
                          <Film className="h-3 w-3 text-[var(--accent-focus)]" />
                          <span>編集へ移動</span>
                        </button>
                        <button
                          type="button"
                          data-testid={`progress-jump-review-${row.cutCode}`}
                          onClick={() => onJumpToCutReview(row.cutId)}
                          className="inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-2 text-[10px] font-medium text-[var(--tone-blue-fg)] hover:bg-[var(--bg-active)]"
                        >
                          <GitCompareArrows className="h-3 w-3" />
                          <span>版比較へ移動</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
