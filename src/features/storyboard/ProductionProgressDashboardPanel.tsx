import {
  AlertTriangle,
  BookmarkCheck,
  Check,
  CheckCircle2,
  ClipboardCopy,
  Clock,
  Download,
  FileSpreadsheet,
  FileText,
  Film,
  GitCompareArrows,
  Redo2,
  Search,
  Share2,
  Star,
  Trash2,
  Undo2,
  Upload,
  Users,
} from "lucide-react";
import { type ChangeEvent, useEffect, useMemo, useRef, useState } from "react";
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
import {
  ALLOWED_BENCHMARK_FILTER_MODES,
  BENCHMARK_FILTER_LABELS,
  type BenchmarkDuplicatePolicy,
  compareBenchmarks,
  createBenchmarkHistory,
  DEFAULT_BENCHMARK_VALUES,
  deleteCustomBenchmark,
  evaluateBenchmarkAttainment,
  exportBenchmarkPackJson,
  filterAndSortBenchmarks,
  importBenchmarkPackJson,
  loadProgressBenchmarks,
  MAX_BENCHMARK_HISTORY,
  MAX_BENCHMARK_MEMO_LENGTH,
  MAX_BENCHMARK_NAME_LENGTH,
  neutralizeCsvForExport,
  type ProgressBenchmarkCompareSlot,
  type ProgressBenchmarkHistory,
  type ProgressBenchmarkPreset,
  type ProgressBenchmarkValues,
  pushBenchmarkHistory,
  redoBenchmarkHistory,
  sanitizeBenchmarkValues,
  saveCustomBenchmark,
  saveProgressBenchmarks,
  toggleBenchmarkFavorite,
  undoBenchmarkHistory,
} from "./progressBenchmarkPresetStore";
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
      return "bg-[var(--text-secondary)]";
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

  // Benchmark profile / history / compare / share state
  const [benchmarks, setBenchmarks] = useState<ProgressBenchmarkPreset[]>(() =>
    loadProgressBenchmarks(projectId),
  );
  const [benchmarkHistory, setBenchmarkHistory] = useState<ProgressBenchmarkHistory>(() =>
    createBenchmarkHistory({
      ...DEFAULT_BENCHMARK_VALUES,
      targetDurationSeconds: readStoredTargetDuration(projectId),
    }),
  );
  const [compareSlotA, setCompareSlotA] = useState<ProgressBenchmarkCompareSlot | null>(null);
  const [compareSlotB, setCompareSlotB] = useState<ProgressBenchmarkCompareSlot | null>(null);
  const [showCompareDrawer, setShowCompareDrawer] = useState(false);
  const [showPresetsDrawer, setShowPresetsDrawer] = useState(false);
  const [showShareDrawer, setShowShareDrawer] = useState(false);
  const [presetNameInput, setPresetNameInput] = useState("");
  const [presetMemoInput, setPresetMemoInput] = useState("");
  const [presetSearchQuery, setPresetSearchQuery] = useState("");
  const [importPolicy, setImportPolicy] = useState<BenchmarkDuplicatePolicy>("skip");
  const [importJsonText, setImportJsonText] = useState("");
  const [opsNotice, setOpsNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [copiedPack, setCopiedPack] = useState(false);
  const importFileInputRef = useRef<HTMLInputElement | null>(null);

  const activeBenchmark = benchmarkHistory.present;

  useEffect(() => {
    const storedTarget = readStoredTargetDuration(projectId);
    setTargetDurationInput(storedTarget);
    setBenchmarks(loadProgressBenchmarks(projectId));
    setBenchmarkHistory(
      createBenchmarkHistory({
        ...DEFAULT_BENCHMARK_VALUES,
        targetDurationSeconds: storedTarget,
      }),
    );
    setCompareSlotA(null);
    setCompareSlotB(null);
    setOpsNotice(null);
  }, [projectId]);

  const showOpsNotice = (kind: "ok" | "error", text: string) => {
    setOpsNotice({ kind, text });
  };

  const applyBenchmarkValues = (
    nextRaw: ProgressBenchmarkValues,
    recordHistory = true,
    syncFilter = true,
  ) => {
    const next = sanitizeBenchmarkValues(nextRaw, activeBenchmark);
    setTargetDurationInput(next.targetDurationSeconds);
    writeStoredTargetDuration(projectId, next.targetDurationSeconds);
    if (syncFilter) {
      setFilterMode(next.defaultFilterMode);
    }
    if (recordHistory) {
      setBenchmarkHistory((prev) => pushBenchmarkHistory(prev, next));
    }
  };

  const handleTargetDurationChange = (nextValue: string) => {
    setTargetDurationInput(nextValue);
    writeStoredTargetDuration(projectId, nextValue);
    const parsed = parseTargetDurationSeconds(nextValue);
    const normalized =
      nextValue.trim() === ""
        ? ""
        : parsed !== null
          ? String(parsed)
          : activeBenchmark.targetDurationSeconds;
    if (nextValue.trim() === "" || parsed !== null) {
      setBenchmarkHistory((prev) =>
        pushBenchmarkHistory(prev, {
          ...prev.present,
          targetDurationSeconds: normalized,
        }),
      );
    }
  };

  const handleFilterChange = (mode: ProgressCutFilterMode) => {
    setFilterMode(mode);
    setBenchmarkHistory((prev) =>
      pushBenchmarkHistory(prev, {
        ...prev.present,
        defaultFilterMode: mode,
      }),
    );
  };

  const handleUndoBenchmark = () => {
    if (benchmarkHistory.past.length === 0) return;
    const nextHistory = undoBenchmarkHistory(benchmarkHistory);
    setBenchmarkHistory(nextHistory);
    setTargetDurationInput(nextHistory.present.targetDurationSeconds);
    writeStoredTargetDuration(projectId, nextHistory.present.targetDurationSeconds);
    setFilterMode(nextHistory.present.defaultFilterMode);
    showOpsNotice("ok", "基準設定を 1 手戻しました");
  };

  const handleRedoBenchmark = () => {
    if (benchmarkHistory.future.length === 0) return;
    const nextHistory = redoBenchmarkHistory(benchmarkHistory);
    setBenchmarkHistory(nextHistory);
    setTargetDurationInput(nextHistory.present.targetDurationSeconds);
    writeStoredTargetDuration(projectId, nextHistory.present.targetDurationSeconds);
    setFilterMode(nextHistory.present.defaultFilterMode);
    showOpsNotice("ok", "基準設定をやり直しました");
  };

  const persistBenchmarks = (nextList: ProgressBenchmarkPreset[]) => {
    setBenchmarks(nextList);
    saveProgressBenchmarks(projectId, nextList);
  };

  const handleSavePreset = () => {
    const result = saveCustomBenchmark(benchmarks, {
      name: presetNameInput,
      memo: presetMemoInput,
      values: {
        ...activeBenchmark,
        targetDurationSeconds: targetDurationInput.trim()
          ? String(
              parseTargetDurationSeconds(targetDurationInput) ??
                activeBenchmark.targetDurationSeconds,
            )
          : "",
      },
    });
    if (!result.saved) {
      showOpsNotice("error", result.error ?? "プロフィールを保存できませんでした");
      return;
    }
    persistBenchmarks(result.presets);
    setPresetNameInput("");
    setPresetMemoInput("");
    showOpsNotice("ok", `基準プロフィール「${result.saved.name}」を保存しました`);
  };

  const handleDeletePreset = (id: string, name: string) => {
    const result = deleteCustomBenchmark(benchmarks, id);
    if (!result.deleted) {
      showOpsNotice("error", result.error ?? "このプロフィールは削除できません");
      return;
    }
    persistBenchmarks(result.presets);
    showOpsNotice("ok", `基準プロフィール「${name}」を削除しました`);
  };

  const handleToggleFavorite = (id: string) => {
    const nextList = toggleBenchmarkFavorite(benchmarks, id);
    persistBenchmarks(nextList);
  };

  const handleApplyPreset = (preset: ProgressBenchmarkPreset) => {
    applyBenchmarkValues(preset.values, true, true);
    showOpsNotice("ok", `「${preset.name}」の納品基準を適用しました`);
  };

  const handleCaptureSlot = (slot: "A" | "B") => {
    const snapshot: ProgressBenchmarkCompareSlot = {
      values: sanitizeBenchmarkValues(
        {
          ...activeBenchmark,
          targetDurationSeconds: targetDurationInput,
        },
        activeBenchmark,
      ),
      capturedAt: new Date().toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" }),
    };
    if (slot === "A") {
      setCompareSlotA(snapshot);
      showOpsNotice("ok", "現在の基準を案 A に記憶しました");
    } else {
      setCompareSlotB(snapshot);
      showOpsNotice("ok", "現在の基準を案 B に記憶しました");
    }
  };

  const handleRecallSlot = (slot: "A" | "B") => {
    const target = slot === "A" ? compareSlotA : compareSlotB;
    if (!target) return;
    applyBenchmarkValues(target.values, true, true);
    showOpsNotice("ok", `案 ${slot} の基準を呼び出しました`);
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

  const attainment = useMemo(
    () =>
      evaluateBenchmarkAttainment(
        {
          approvalRatePercent: report.approvalRatePercent,
          finalizedRatePercent: report.finalizedRatePercent,
          unresolvedAnnotationCount: report.unresolvedAnnotationCount,
        },
        activeBenchmark,
      ),
    [
      report.approvalRatePercent,
      report.finalizedRatePercent,
      report.unresolvedAnnotationCount,
      activeBenchmark,
    ],
  );

  const filteredBenchmarks = useMemo(
    () => filterAndSortBenchmarks(benchmarks, presetSearchQuery),
    [benchmarks, presetSearchQuery],
  );

  const compareResult = useMemo(
    () =>
      compareSlotA && compareSlotB
        ? compareBenchmarks(compareSlotA.values, compareSlotB.values)
        : null,
    [compareSlotA, compareSlotB],
  );

  const exportedPack = useMemo(() => exportBenchmarkPackJson(benchmarks), [benchmarks]);

  const filteredRows = useMemo(
    () => filterProgressCutRows(report.rows, filterMode, searchQuery),
    [report.rows, filterMode, searchQuery],
  );

  const csvContent = useMemo(
    () => neutralizeCsvForExport(exportProductionProgressToCsv(report)),
    [report],
  );
  const markdownContent = useMemo(() => exportProductionProgressToMarkdown(report), [report]);
  const activePreviewContent = reportFormat === "csv" ? csvContent : markdownContent;

  const handleCopyBenchmarkPack = async () => {
    try {
      await navigator.clipboard.writeText(exportedPack.json);
      setCopiedPack(true);
      showOpsNotice(
        "ok",
        exportedPack.customCount === 0
          ? "空の基準パック JSON をコピーしました（独自プロフィールは 0 件です）"
          : `基準パック JSON（独自 ${exportedPack.customCount} 件）をコピーしました`,
      );
      window.setTimeout(() => setCopiedPack(false), 2000);
    } catch {
      showOpsNotice(
        "error",
        "クリップボードへのコピーに失敗しました。プレビューから選択してください",
      );
    }
  };

  const handleDownloadBenchmarkPack = () => {
    triggerTextDownload(
      "progress-benchmark-pack.json",
      exportedPack.json,
      "application/json;charset=utf-8",
    );
    showOpsNotice(
      "ok",
      exportedPack.customCount === 0
        ? "空の基準パック JSON を書き出しました（独自プロフィールは 0 件です）"
        : `基準パック JSON（独自 ${exportedPack.customCount} 件）を書き出しました`,
    );
  };

  const handleImportPackSubmit = () => {
    const result = importBenchmarkPackJson(importJsonText, benchmarks, importPolicy);
    if (!result.ok) {
      showOpsNotice("error", result.error ?? "基準パックの取り込みに失敗しました");
      return;
    }
    persistBenchmarks(result.presets);
    setImportJsonText("");
    showOpsNotice(
      "ok",
      `取り込み完了（新規 ${result.imported} / 上書き ${result.overwritten} / 別名保存 ${result.renamed} / スキップ ${result.skipped}）`,
    );
  };

  const handleImportFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setImportJsonText(reader.result);
        showOpsNotice("ok", "JSON ファイルを読み込みました。「取り込み実行」を押してください");
      }
    };
    reader.onerror = () => {
      showOpsNotice("error", "JSON ファイルの読み込みに失敗しました");
    };
    reader.readAsText(file, "utf-8");
    event.target.value = "";
  };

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
      {/* Benchmark Operations Toolbar */}
      <div
        data-testid="progress-preset-ops-bar"
        className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-2"
      >
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="progress-undo-btn"
              disabled={benchmarkHistory.past.length === 0}
              onClick={handleUndoBenchmark}
              title="基準設定を元に戻す"
              className="flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-100 disabled:text-[var(--text-secondary)] disabled:bg-[var(--bg-canvas)]"
            >
              <Undo2 className="h-3 w-3" />
              <span>戻す</span>
            </button>
            <button
              type="button"
              data-testid="progress-redo-btn"
              disabled={benchmarkHistory.future.length === 0}
              onClick={handleRedoBenchmark}
              title="基準設定をやり直す"
              className="flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-100 disabled:text-[var(--text-secondary)] disabled:bg-[var(--bg-canvas)]"
            >
              <Redo2 className="h-3 w-3" />
              <span>やり直す</span>
            </button>
            <span
              data-testid="progress-history-badge"
              className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-[var(--text-secondary)]"
            >
              履歴 {benchmarkHistory.past.length}/{MAX_BENCHMARK_HISTORY}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1 text-[10px] tabular-nums text-[var(--text-secondary)]">
            <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5">
              目標承認 {activeBenchmark.targetApprovalPercent.toFixed(0)}%
            </span>
            <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5">
              目標本番 {activeBenchmark.targetFinalizedPercent.toFixed(0)}%
            </span>
            <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5">
              修正上限 {activeBenchmark.maxOpenAnnotations}件
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {compareResult && (
            <span
              data-testid="progress-compare-ops-badge"
              className="rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-[var(--tone-blue-fg)]"
            >
              差分 {compareResult.diffCount}項目
            </span>
          )}
          <button
            type="button"
            data-testid="progress-compare-toggle-btn"
            aria-expanded={showCompareDrawer}
            onClick={() => setShowCompareDrawer((prev) => !prev)}
            className={`flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[2px] border px-2 text-[10px] font-medium transition-colors ${
              showCompareDrawer
                ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <GitCompareArrows className="h-3 w-3" />
            <span>A/B 比較</span>
          </button>
          <button
            type="button"
            data-testid="progress-presets-toggle-btn"
            aria-expanded={showPresetsDrawer}
            onClick={() => setShowPresetsDrawer((prev) => !prev)}
            className={`flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[2px] border px-2 text-[10px] font-medium transition-colors ${
              showPresetsDrawer
                ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <BookmarkCheck className="h-3 w-3" />
            <span>基準プロフィール ({benchmarks.length})</span>
          </button>
          <button
            type="button"
            data-testid="progress-share-toggle-btn"
            aria-expanded={showShareDrawer}
            onClick={() => setShowShareDrawer((prev) => !prev)}
            className={`flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[2px] border px-2 text-[10px] font-medium transition-colors ${
              showShareDrawer
                ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            }`}
          >
            <Share2 className="h-3 w-3" />
            <span>基準共有</span>
          </button>
        </div>
      </div>

      {opsNotice && (
        <div
          data-testid="progress-ops-notice"
          role={opsNotice.kind === "error" ? "alert" : "status"}
          className={`flex items-center justify-between gap-2 rounded-[4px] border px-3 py-1.5 text-[11px] ${
            opsNotice.kind === "error"
              ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
              : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
          }`}
        >
          <span>{opsNotice.text}</span>
          <button
            type="button"
            onClick={() => setOpsNotice(null)}
            className="whitespace-nowrap rounded-[2px] border border-current px-1.5 py-0.5 text-[10px] font-medium hover:bg-[var(--bg-hover)]"
          >
            閉じる
          </button>
        </div>
      )}

      {/* A/B Benchmark Compare Drawer */}
      {showCompareDrawer && (
        <section
          data-testid="progress-compare-drawer"
          className="flex flex-col gap-2.5 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h2 className="text-[12px] font-semibold text-[var(--text-primary)]">
                納品基準 2 案比較（A/B）
              </h2>
              <span
                data-testid="progress-compare-diff-badge"
                className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium tabular-nums ${
                  compareResult && compareResult.diffCount > 0
                    ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                }`}
              >
                {compareResult ? `差分 ${compareResult.diffCount}項目` : "差分 0項目"}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="progress-capture-a-btn"
                onClick={() => handleCaptureSlot("A")}
                className="h-[24px] whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                案 A を記憶
              </button>
              <button
                type="button"
                data-testid="progress-recall-a-btn"
                disabled={!compareSlotA}
                onClick={() => handleRecallSlot("A")}
                className="h-[24px] whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-100 disabled:border-[var(--border-default)] disabled:bg-[var(--bg-canvas)] disabled:text-[var(--text-secondary)]"
              >
                案 A を呼出
              </button>
              <button
                type="button"
                data-testid="progress-capture-b-btn"
                onClick={() => handleCaptureSlot("B")}
                className="h-[24px] whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                案 B を記憶
              </button>
              <button
                type="button"
                data-testid="progress-recall-b-btn"
                disabled={!compareSlotB}
                onClick={() => handleRecallSlot("B")}
                className="h-[24px] whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-100 disabled:border-[var(--border-default)] disabled:bg-[var(--bg-canvas)] disabled:text-[var(--text-secondary)]"
              >
                案 B を呼出
              </button>
            </div>
          </div>

          {compareResult ? (
            <div className="w-full overflow-x-auto rounded-[2px] border border-[var(--border-subtle)]">
              <table className="w-full border-collapse text-left text-[11px]">
                <thead className="bg-[var(--bg-surface)] text-[10px] text-[var(--text-secondary)]">
                  <tr>
                    <th className="px-2.5 py-1.5 font-medium">基準項目</th>
                    <th className="px-2.5 py-1.5 font-medium">
                      案 A {compareSlotA ? `(${compareSlotA.capturedAt})` : ""}
                    </th>
                    <th className="px-2.5 py-1.5 font-medium">
                      案 B {compareSlotB ? `(${compareSlotB.capturedAt})` : ""}
                    </th>
                    <th className="px-2.5 py-1.5 font-medium">状態</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {compareResult.items.map((item) => (
                    <tr
                      key={item.key}
                      className={item.changed ? "bg-[var(--tone-blue-bg)]" : "bg-[var(--bg-panel)]"}
                    >
                      <td className="px-2.5 py-1.5 font-medium text-[var(--text-primary)]">
                        {item.label}
                      </td>
                      <td className="px-2.5 py-1.5 tabular-nums text-[var(--text-primary)]">
                        {item.valueA}
                      </td>
                      <td className="px-2.5 py-1.5 tabular-nums text-[var(--text-primary)]">
                        {item.valueB}
                      </td>
                      <td className="px-2.5 py-1.5 text-[10px] font-medium">
                        {item.changed ? (
                          <span className="text-[var(--tone-blue-fg)]">変更あり</span>
                        ) : (
                          <span className="text-[var(--text-secondary)]">同じ</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-[11px] text-[var(--text-secondary)]">
              現在の基準を「案 A」「案
              B」の両方に記憶すると、目標尺や達成条件の差分が一覧で比較できます。
            </div>
          )}
        </section>
      )}

      {/* Custom Benchmark Profiles Drawer */}
      {showPresetsDrawer && (
        <section
          data-testid="progress-presets-drawer"
          className="flex flex-col gap-3 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-[12px] font-semibold text-[var(--text-primary)]">
              納品基準プロフィール管理
            </h2>
            <div className="relative flex items-center">
              <Search className="pointer-events-none absolute left-2 h-3 w-3 text-[var(--text-secondary)]" />
              <input
                type="search"
                data-testid="progress-preset-search-input"
                aria-label="基準プロフィールを検索"
                placeholder="プロフィール名・メモ検索"
                value={presetSearchQuery}
                onChange={(e) => setPresetSearchQuery(e.target.value)}
                className="h-[24px] w-56 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] pl-6 pr-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
            </div>
          </div>

          {/* Active benchmark editors */}
          <div className="grid grid-cols-1 gap-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 sm:grid-cols-2 lg:grid-cols-4">
            <label className="flex flex-col gap-1 text-[10px] text-[var(--text-secondary)]">
              <span>目標承認率 (%)</span>
              <input
                type="number"
                min={0}
                max={100}
                step={1}
                data-testid="progress-goal-approval-input"
                value={activeBenchmark.targetApprovalPercent}
                onChange={(e) =>
                  applyBenchmarkValues({
                    ...activeBenchmark,
                    targetApprovalPercent: Number(e.target.value),
                  })
                }
                className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
            </label>
            <label className="flex flex-col gap-1 text-[10px] text-[var(--text-secondary)]">
              <span>目標本番率 (%)</span>
              <input
                type="number"
                min={0}
                max={100}
                step={1}
                data-testid="progress-goal-finalized-input"
                value={activeBenchmark.targetFinalizedPercent}
                onChange={(e) =>
                  applyBenchmarkValues({
                    ...activeBenchmark,
                    targetFinalizedPercent: Number(e.target.value),
                  })
                }
                className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
            </label>
            <label className="flex flex-col gap-1 text-[10px] text-[var(--text-secondary)]">
              <span>未完了修正の上限 (件)</span>
              <input
                type="number"
                min={0}
                max={999}
                step={1}
                data-testid="progress-goal-annotations-input"
                value={activeBenchmark.maxOpenAnnotations}
                onChange={(e) =>
                  applyBenchmarkValues({
                    ...activeBenchmark,
                    maxOpenAnnotations: Number(e.target.value),
                  })
                }
                className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] tabular-nums text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
              />
            </label>
            <label className="flex flex-col gap-1 text-[10px] text-[var(--text-secondary)]">
              <span>既定フィルタ</span>
              <select
                data-testid="progress-goal-filter-select"
                value={activeBenchmark.defaultFilterMode}
                onChange={(e) =>
                  applyBenchmarkValues({
                    ...activeBenchmark,
                    defaultFilterMode: e.target.value as ProgressCutFilterMode,
                  })
                }
                className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
              >
                {ALLOWED_BENCHMARK_FILTER_MODES.map((mode) => (
                  <option key={mode} value={mode}>
                    {BENCHMARK_FILTER_LABELS[mode]}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {/* Save current benchmark as custom profile */}
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              maxLength={MAX_BENCHMARK_NAME_LENGTH}
              data-testid="progress-preset-name-input"
              aria-label="新しい基準プロフィール名"
              placeholder="基準名（例: 30秒 Web動画）"
              value={presetNameInput}
              onChange={(e) => setPresetNameInput(e.target.value)}
              className="h-[26px] w-56 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
            <input
              type="text"
              maxLength={MAX_BENCHMARK_MEMO_LENGTH}
              data-testid="progress-preset-memo-input"
              aria-label="基準プロフィールのメモ"
              placeholder="メモ（用途・納品条件など）"
              value={presetMemoInput}
              onChange={(e) => setPresetMemoInput(e.target.value)}
              className="h-[26px] min-w-[200px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[11px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
            <button
              type="button"
              data-testid="progress-preset-save-btn"
              onClick={handleSavePreset}
              className="h-[26px] whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-3 text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              現在の基準を保存
            </button>
          </div>

          {/* Profile cards */}
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
            {filteredBenchmarks.map((preset) => (
              <div
                key={preset.id}
                data-testid={`progress-preset-card-${preset.id}`}
                className="flex flex-col justify-between gap-2 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5"
              >
                <div className="flex flex-col gap-1">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <button
                        type="button"
                        data-testid={`progress-preset-fav-${preset.id}`}
                        aria-label={`${preset.name}をお気に入り切替`}
                        aria-pressed={preset.favorite}
                        onClick={() => handleToggleFavorite(preset.id)}
                        className={`rounded-[2px] border p-0.5 transition-colors ${
                          preset.favorite
                            ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                            : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        <Star
                          className="h-3 w-3"
                          fill={preset.favorite ? "currentColor" : "none"}
                        />
                      </button>
                      <span className="truncate text-[11px] font-semibold text-[var(--text-primary)]">
                        {preset.name}
                      </span>
                    </div>
                    <span
                      className={`shrink-0 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium ${
                        preset.builtin
                          ? "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                          : "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                      }`}
                    >
                      {preset.builtin ? "既定" : "独自"}
                    </span>
                  </div>
                  {preset.memo && (
                    <p className="text-[10px] leading-snug text-[var(--text-secondary)]">
                      {preset.memo}
                    </p>
                  )}
                  <p className="text-[10px] tabular-nums text-[var(--text-secondary)]">
                    目標尺 {preset.values.targetDurationSeconds || "未設定"}
                    {preset.values.targetDurationSeconds ? "秒" : ""} / 承認{" "}
                    {preset.values.targetApprovalPercent}% / 本番{" "}
                    {preset.values.targetFinalizedPercent}% / 修正上限{" "}
                    {preset.values.maxOpenAnnotations}件 /{" "}
                    {BENCHMARK_FILTER_LABELS[preset.values.defaultFilterMode]}
                  </p>
                </div>

                <div className="flex items-center justify-end gap-1.5">
                  <button
                    type="button"
                    data-testid={`progress-preset-apply-${preset.id}`}
                    onClick={() => handleApplyPreset(preset)}
                    className="h-[22px] whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  >
                    適用
                  </button>
                  <button
                    type="button"
                    data-testid={`progress-preset-delete-${preset.id}`}
                    disabled={preset.builtin}
                    title={
                      preset.builtin
                        ? "組み込みの既定プロフィールは削除できません"
                        : `${preset.name}を削除`
                    }
                    onClick={() => handleDeletePreset(preset.id, preset.name)}
                    className="flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 text-[10px] font-medium text-[var(--btn-danger-fg)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-100 disabled:border-[var(--border-default)] disabled:bg-[var(--bg-canvas)] disabled:text-[var(--text-secondary)]"
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>削除</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
          {filteredBenchmarks.length === 0 && (
            <div className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-[11px] text-[var(--text-secondary)]">
              条件に一致する基準プロフィールはありません。
            </div>
          )}
        </section>
      )}

      {/* JSON Benchmark Pack Share / Import Drawer */}
      {showShareDrawer && (
        <section
          data-testid="progress-share-drawer"
          className="grid grid-cols-1 gap-3 rounded-[4px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-3 lg:grid-cols-2"
        >
          {/* Export */}
          <div className="flex min-w-0 flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-[12px] font-semibold text-[var(--text-primary)]">
                基準パック書き出し（JSON）
              </h2>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  data-testid="progress-share-copy-btn"
                  onClick={() => void handleCopyBenchmarkPack()}
                  className="flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  {copiedPack ? (
                    <Check className="h-3 w-3 text-[var(--status-ok)]" />
                  ) : (
                    <ClipboardCopy className="h-3 w-3 text-[var(--accent-focus)]" />
                  )}
                  <span>{copiedPack ? "コピー済み" : "コピー"}</span>
                </button>
                <button
                  type="button"
                  data-testid="progress-share-download-btn"
                  onClick={handleDownloadBenchmarkPack}
                  className="flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Download className="h-3 w-3 text-[var(--accent-focus)]" />
                  <span>JSON 保存</span>
                </button>
              </div>
            </div>
            {exportedPack.warning && (
              <div
                data-testid="progress-share-empty-warning"
                role="status"
                className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1 text-[10px] text-[var(--tone-amber-fg)]"
              >
                {exportedPack.warning}
              </div>
            )}
            <pre
              data-testid="progress-share-export-preview"
              className="max-h-[160px] min-h-[100px] overflow-auto rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 font-mono text-[10px] leading-relaxed text-[var(--text-primary)]"
            >
              {exportedPack.json}
            </pre>
          </div>

          {/* Import */}
          <div className="flex min-w-0 flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-[12px] font-semibold text-[var(--text-primary)]">
                基準パック取り込み（JSON）
              </h2>
              <div className="flex items-center gap-1.5">
                <label
                  htmlFor="progress-import-policy"
                  className="text-[10px] text-[var(--text-secondary)]"
                >
                  重複時の扱い
                </label>
                <select
                  id="progress-import-policy"
                  data-testid="progress-import-policy-select"
                  value={importPolicy}
                  onChange={(e) => setImportPolicy(e.target.value as BenchmarkDuplicatePolicy)}
                  className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] focus:border-[var(--accent-focus)] focus:outline-none"
                >
                  <option value="skip">スキップ</option>
                  <option value="overwrite">上書き（既定は保護）</option>
                  <option value="rename">別名で追加</option>
                </select>
              </div>
            </div>
            <textarea
              data-testid="progress-share-import-textarea"
              aria-label="取り込む基準パック JSON"
              placeholder="ここに基準パック JSON を貼り付けるか、ファイルから読み込みます"
              value={importJsonText}
              onChange={(e) => setImportJsonText(e.target.value)}
              className="max-h-[160px] min-h-[100px] w-full resize-y rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 font-mono text-[10px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              <input
                ref={importFileInputRef}
                type="file"
                accept="application/json,.json"
                onChange={handleImportFileChange}
                className="hidden"
              />
              <button
                type="button"
                data-testid="progress-share-file-btn"
                onClick={() => importFileInputRef.current?.click()}
                className="flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Upload className="h-3 w-3" />
                <span>JSON 選択</span>
              </button>
              <button
                type="button"
                data-testid="progress-share-import-btn"
                onClick={handleImportPackSubmit}
                className="h-[24px] whitespace-nowrap rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-3 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                取り込み実行
              </button>
            </div>
          </div>
        </section>
      )}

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
            <span
              data-testid="progress-approval-goal-badge"
              className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium tabular-nums ${
                attainment.approvalMet
                  ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                  : "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
              }`}
            >
              {attainment.approvalMet
                ? `目標${activeBenchmark.targetApprovalPercent}%達成`
                : `目標比 ${attainment.approvalDiff.toFixed(1)}%`}
            </span>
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
            <span
              data-testid="progress-finalized-goal-badge"
              className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium tabular-nums ${
                attainment.finalizedMet
                  ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                  : "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
              }`}
            >
              {attainment.finalizedMet
                ? `目標${activeBenchmark.targetFinalizedPercent}%達成`
                : `目標比 ${attainment.finalizedDiff.toFixed(1)}%`}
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
            <span
              data-testid="progress-annotations-goal-badge"
              className={`rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium tabular-nums ${
                attainment.annotationsMet
                  ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                  : "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
              }`}
            >
              {attainment.annotationsMet
                ? `上限${activeBenchmark.maxOpenAnnotations}件内`
                : `上限超過 +${attainment.annotationsExcess}件`}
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
                    onClick={() => handleFilterChange(mode)}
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
              <Search className="pointer-events-none absolute left-2 h-3 w-3 text-[var(--text-secondary)]" />
              <input
                type="search"
                data-testid="progress-search-input"
                aria-label="カット一覧を検索"
                placeholder="番号・見出し・リスク検索"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="h-[24px] w-52 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] pl-6 pr-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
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
