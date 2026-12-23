import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  BookmarkCheck,
  Check,
  CheckCircle2,
  ClipboardCopy,
  Clock,
  Copy,
  Download,
  FileJson,
  FileSpreadsheet,
  FileText,
  Film,
  GitCompareArrows,
  Image as ImageIcon,
  Layers,
  Loader2,
  Music,
  Play,
  Plus,
  Redo2,
  RotateCcw,
  Search,
  Share2,
  Square,
  Star,
  Trash2,
  Undo2,
  Upload,
  Wand2,
  X,
  XCircle,
} from "lucide-react";
import { type ChangeEvent, useMemo, useRef, useState } from "react";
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
import {
  batchDuplicateJobs,
  batchRemoveJobs,
  batchUpdateJobsFormat,
  batchUpdateJobsPreset,
  computeStatusFilterCounts,
  exportRenderQueueManifestCsv,
  exportRenderQueueManifestMarkdown,
  exportRenderQueueTemplateJson,
  filterRenderQueueJobs,
  parseAndApplyQueueTemplateImport,
  type QueueImportDuplicateMode,
  type RenderQueueStatusFilter,
  restoreQueueSnapshotPreservingRunning,
} from "./renderQueueExchangeEngine";
import {
  ALLOWED_DELIVER_PRESET_IDS,
  ALLOWED_QUEUE_STATUS_FILTERS,
  compareQueueSlots,
  DELIVER_PRESET_SHORT_LABELS,
  deleteCustomQueuePolicy,
  exportQueuePolicyPackJson,
  filterAndSortQueuePolicies,
  importQueuePolicyPackJson,
  loadQueuePolicies,
  neutralizeQueueCsv,
  QUEUE_STATUS_FILTER_LABELS,
  type QueuePolicyDuplicatePolicy,
  type RenderQueueCompareSlot,
  type RenderQueuePolicy,
  type RenderQueuePolicyConfig,
  saveCustomQueuePolicy,
  saveQueuePolicies,
  toggleQueuePolicyFavorite,
} from "./renderQueuePolicyStore";

const INLINE_RENDER_FORMATS: readonly RenderQueueFormat[] = [
  "mp4_h264",
  "webm_vp9",
  "png",
  "jpeg",
  "webp",
  "avif",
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
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<RenderQueueStatusFilter>("all");
  const [selectedJobIds, setSelectedJobIds] = useState<string[]>([]);
  const [bulkPresetId, setBulkPresetId] = useState<DeliverPresetId>("youtube_1080p");
  const [bulkFormat, setBulkFormat] = useState<RenderQueueFormat>("mp4_h264");
  const [exchangeOpen, setExchangeOpen] = useState(false);
  const [exchangeTab, setExchangeTab] = useState<"export" | "import">("export");
  const [exportFormat, setExportFormat] = useState<"markdown" | "csv" | "json">("markdown");
  const [exportScope, setExportScope] = useState<"visible" | "all">("all");
  const [importMode, setImportMode] = useState<QueueImportDuplicateMode>("skip");
  const [importJsonText, setImportJsonText] = useState("");
  const [copiedExchange, setCopiedExchange] = useState(false);
  const [historyPast, setHistoryPast] = useState<RenderQueueJob[][]>([]);
  const [historyFuture, setHistoryFuture] = useState<RenderQueueJob[][]>([]);
  const templateFileInputRef = useRef<HTMLInputElement | null>(null);
  const policyFileInputRef = useRef<HTMLInputElement | null>(null);
  const [policyDrawer, setPolicyDrawer] = useState<"compare" | "policies" | "share" | null>(null);
  const [policies, setPolicies] = useState<RenderQueuePolicy[]>(() => loadQueuePolicies());
  const [policySearch, setPolicySearch] = useState("");
  const [policyName, setPolicyName] = useState("");
  const [policyMemo, setPolicyMemo] = useState("");
  const [policyPresetIds, setPolicyPresetIds] = useState<DeliverPresetId[]>(["youtube_1080p"]);
  const [policyNotice, setPolicyNotice] = useState<{
    tone: "ok" | "warn";
    message: string;
  } | null>(null);
  const [slotA, setSlotA] = useState<RenderQueueCompareSlot | null>(null);
  const [slotB, setSlotB] = useState<RenderQueueCompareSlot | null>(null);
  const [policyDupPolicy, setPolicyDupPolicy] = useState<QueuePolicyDuplicatePolicy>("skip");
  const [policyImportText, setPolicyImportText] = useState("");
  const [policyPackCopied, setPolicyPackCopied] = useState(false);

  const visiblePolicies = useMemo(
    () => filterAndSortQueuePolicies(policies, policySearch),
    [policies, policySearch],
  );
  const policyPackExport = useMemo(() => exportQueuePolicyPackJson(policies), [policies]);
  const slotDiff = useMemo(
    () => (slotA && slotB ? compareQueueSlots(slotA, slotB) : null),
    [slotA, slotB],
  );
  const currentPresetIds = useMemo<DeliverPresetId[]>(() => {
    const unique: DeliverPresetId[] = [];
    for (const j of jobs) {
      if (
        ALLOWED_DELIVER_PRESET_IDS.includes(j.presetId as DeliverPresetId) &&
        !unique.includes(j.presetId as DeliverPresetId)
      ) {
        unique.push(j.presetId as DeliverPresetId);
      }
    }
    return unique.length > 0 ? unique : policyPresetIds;
  }, [jobs, policyPresetIds]);

  const statusCounts = useMemo(() => computeStatusFilterCounts(jobs), [jobs]);
  const visibleJobs = useMemo(
    () => filterRenderQueueJobs(jobs, statusFilter, searchQuery),
    [jobs, statusFilter, searchQuery],
  );
  const validJobIdSet = useMemo(() => new Set(jobs.map((j) => j.id)), [jobs]);
  const activeSelectedIds = useMemo(
    () => selectedJobIds.filter((id) => validJobIdSet.has(id)),
    [selectedJobIds, validJobIdSet],
  );
  const activeSelectedIdSet = useMemo(() => new Set(activeSelectedIds), [activeSelectedIds]);

  const exportTargetJobs = exportScope === "visible" ? visibleJobs : jobs;
  const exchangePreviewText = useMemo(() => {
    if (exportFormat === "markdown") return exportRenderQueueManifestMarkdown(exportTargetJobs);
    if (exportFormat === "csv") {
      return neutralizeQueueCsv(
        exportRenderQueueManifestCsv(exportTargetJobs, { includeBom: false }),
      );
    }
    return exportRenderQueueTemplateJson(exportTargetJobs);
  }, [exportFormat, exportTargetJobs]);

  const commitWithHistory = (nextJobs: RenderQueueJob[]) => {
    const snapshot = jobs.map((j) => ({ ...j }));
    setHistoryPast((prev) => [...prev.slice(-29), snapshot]);
    setHistoryFuture([]);
    onChangeJobs(nextJobs);
  };

  const handleUndo = () => {
    if (historyPast.length === 0) return;
    const prevSnapshot = historyPast[historyPast.length - 1];
    const currentSnapshot = jobs.map((j) => ({ ...j }));
    const restored = restoreQueueSnapshotPreservingRunning(jobs, prevSnapshot);
    setHistoryPast((prev) => prev.slice(0, -1));
    setHistoryFuture((prev) => [currentSnapshot, ...prev]);
    onChangeJobs(restored);
    setNamingNotice({ tone: "ok", message: "待機一覧を直前の状態へ戻しました" });
  };

  const handleRedo = () => {
    if (historyFuture.length === 0) return;
    const nextSnapshot = historyFuture[0];
    const currentSnapshot = jobs.map((j) => ({ ...j }));
    const restored = restoreQueueSnapshotPreservingRunning(jobs, nextSnapshot);
    setHistoryFuture((prev) => prev.slice(1));
    setHistoryPast((prev) => [...prev.slice(-29), currentSnapshot]);
    onChangeJobs(restored);
    setNamingNotice({ tone: "ok", message: "待機一覧の操作をやり直しました" });
  };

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
        onChangeJobs: (nextJobs) => {
          const snapshot = jobs.map((j) => ({ ...j }));
          setHistoryPast((prev) => [...prev.slice(-29), snapshot]);
          setHistoryFuture([]);
          onChangeJobs(nextJobs);
        },
      }),
    [baseFileName, durationMs, jobs, layerCount, onChangeJobs, projectId],
  );

  const toggleSelectJob = (jobId: string) => {
    setSelectedJobIds((prev) => {
      const cleaned = prev.filter((id) => validJobIdSet.has(id));
      return cleaned.includes(jobId) ? cleaned.filter((id) => id !== jobId) : [...cleaned, jobId];
    });
  };

  const handleSelectAllVisible = () => {
    setSelectedJobIds(visibleJobs.map((j) => j.id));
  };

  const handleBulkPresetApply = () => {
    if (activeSelectedIds.length === 0) return;
    const res = batchUpdateJobsPreset(jobs, activeSelectedIds, bulkPresetId, layerCount);
    if (res.affectedCount > 0) commitWithHistory(res.jobs);
    setNamingNotice({
      tone: res.affectedCount > 0 ? "ok" : "warn",
      message: `プリセット一括変更: 更新 ${res.affectedCount} 件${res.protectedCount > 0 ? `（実行中・非待機 ${res.protectedCount} 件を保護）` : ""}`,
    });
  };

  const handleBulkFormatApply = () => {
    if (activeSelectedIds.length === 0) return;
    const res = batchUpdateJobsFormat(jobs, activeSelectedIds, bulkFormat, layerCount);
    if (res.affectedCount > 0) commitWithHistory(res.jobs);
    setNamingNotice({
      tone: res.affectedCount > 0 ? "ok" : "warn",
      message: `形式一括変更: 更新 ${res.affectedCount} 件${res.protectedCount > 0 ? `（実行中・非待機 ${res.protectedCount} 件を保護）` : ""}`,
    });
  };

  const handleBulkDuplicate = () => {
    if (activeSelectedIds.length === 0) return;
    const res = batchDuplicateJobs(jobs, activeSelectedIds);
    if (res.affectedCount > 0) commitWithHistory(res.jobs);
    setNamingNotice({ tone: "ok", message: `選択ジョブを ${res.affectedCount} 件複製しました` });
  };

  const handleBulkRemove = () => {
    if (activeSelectedIds.length === 0) return;
    const res = batchRemoveJobs(jobs, activeSelectedIds);
    if (res.affectedCount > 0) commitWithHistory(res.jobs);
    setSelectedJobIds([]);
    setNamingNotice({
      tone: res.affectedCount > 0 ? "ok" : "warn",
      message: `選択ジョブを削除: ${res.affectedCount} 件${res.protectedCount > 0 ? `（実行中 ${res.protectedCount} 件を保護）` : ""}（「元に戻す」で復帰可能）`,
    });
  };

  const handleCopyExchange = async () => {
    try {
      await navigator.clipboard.writeText(exchangePreviewText);
      setCopiedExchange(true);
      setNamingNotice({ tone: "ok", message: "出力内容をクリップボードへコピーしました" });
      window.setTimeout(() => setCopiedExchange(false), 1800);
    } catch {
      setNamingNotice({ tone: "warn", message: "クリップボードへのコピーに失敗しました" });
    }
  };

  const handleDownloadExchange = () => {
    const filename =
      exportFormat === "markdown"
        ? "delivery-manifest.md"
        : exportFormat === "csv"
          ? "delivery-manifest.csv"
          : "render-queue-template.json";
    const mime =
      exportFormat === "markdown"
        ? "text/markdown;charset=utf-8"
        : exportFormat === "csv"
          ? "text/csv;charset=utf-8"
          : "application/json;charset=utf-8";
    const content =
      exportFormat === "csv"
        ? neutralizeQueueCsv(exportRenderQueueManifestCsv(exportTargetJobs, { includeBom: true }))
        : exchangePreviewText;
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    setNamingNotice({ tone: "ok", message: `${filename} を保存しました` });
  };

  const handleTemplateFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      setImportJsonText(text);
      setNamingNotice({ tone: "ok", message: `「${file.name}」を読み込みました` });
    } catch {
      setNamingNotice({ tone: "warn", message: "ファイルの読み込みに失敗しました" });
    }
  };

  const handleImportTemplateJson = () => {
    const res = parseAndApplyQueueTemplateImport(importJsonText, jobs, {
      duplicateMode: importMode,
      projectId,
      durationMs,
      layerCount,
    });
    if (!res.ok) {
      setNamingNotice({
        tone: "warn",
        message: res.errorMessage ?? "構成テンプレートの取り込みに失敗しました",
      });
      return;
    }
    if (res.summary.added > 0 || res.summary.updated > 0) {
      commitWithHistory(res.jobs);
    }
    const { added, updated, skipped, invalid, protectedCount } = res.summary;
    setNamingNotice({
      tone: added > 0 || updated > 0 ? "ok" : "warn",
      message: `構成取込完了: 追加 ${added} 件 / 更新 ${updated} 件 / スキップ ${skipped} 件 / 無効 ${invalid} 件${protectedCount > 0 ? `（保護 ${protectedCount} 件）` : ""}`,
    });
  };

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

  const commitPolicies = (next: RenderQueuePolicy[]) => {
    setPolicies(next);
    saveQueuePolicies(next);
  };

  const captureCurrentSlot = (): RenderQueueCompareSlot => {
    const queueTotals = computeQueueTotals(jobs);
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, "0");
    const mm = String(now.getMinutes()).padStart(2, "0");
    return {
      config: {
        namingTemplate: namingTemplate.trim() || BULK_NAMING_DEFAULT_TEMPLATE,
        statusFilter,
        presetIds: [...currentPresetIds],
      },
      jobCount: jobs.length,
      estimatedBytes: queueTotals.totalEstimatedBytes,
      capturedAt: `${hh}:${mm}`,
    };
  };

  const applyPolicyConfig = (config: RenderQueuePolicyConfig, label: string) => {
    setNamingTemplate(config.namingTemplate);
    if (ALLOWED_QUEUE_STATUS_FILTERS.includes(config.statusFilter)) {
      setStatusFilter(config.statusFilter);
    }
    setPolicyPresetIds([...config.presetIds]);
    setPolicyNotice({ tone: "ok", message: `「${label}」の条件を適用しました` });
  };

  const handleSavePolicy = () => {
    const result = saveCustomQueuePolicy(policies, {
      name: policyName,
      memo: policyMemo,
      config: {
        namingTemplate: namingTemplate.trim() || BULK_NAMING_DEFAULT_TEMPLATE,
        statusFilter,
        presetIds: currentPresetIds,
      },
    });
    if (!result.saved) {
      setPolicyNotice({ tone: "warn", message: result.error ?? "運用方針を保存できませんでした" });
      return;
    }
    commitPolicies(result.policies);
    setPolicyName("");
    setPolicyMemo("");
    setPolicyNotice({ tone: "ok", message: `運用方針「${result.saved.name}」を保存しました` });
  };

  const handleTogglePolicyFavorite = (id: string) => {
    const next = toggleQueuePolicyFavorite(policies, id);
    commitPolicies(next);
  };

  const handleDeletePolicy = (id: string, name: string) => {
    const result = deleteCustomQueuePolicy(policies, id);
    if (!result.deleted) {
      setPolicyNotice({ tone: "warn", message: result.error ?? "削除できませんでした" });
      return;
    }
    commitPolicies(result.policies);
    setPolicyNotice({ tone: "ok", message: `「${name}」を削除しました` });
  };

  const handleExpandPolicyPresets = (policy: RenderQueuePolicy) => {
    if (isRunning) return;
    const added = policy.config.presetIds.map((presetId) =>
      createPresetRenderJob({
        presetId,
        projectId,
        baseFileName,
        durationMs,
        layerCount,
      }),
    );
    commitWithHistory([...jobs, ...added]);
    applyPolicyConfig(policy.config, policy.name);
    setPolicyNotice({
      tone: "ok",
      message: `「${policy.name}」を適用し ${added.length} 件のジョブを追加しました`,
    });
  };

  const handleCopyPolicyPack = async () => {
    try {
      await navigator.clipboard.writeText(policyPackExport.json);
      setPolicyPackCopied(true);
      setPolicyNotice({ tone: "ok", message: "運用方針パック JSON をコピーしました" });
      setTimeout(() => setPolicyPackCopied(false), 1800);
    } catch {
      setPolicyNotice({ tone: "warn", message: "クリップボードへのコピーに失敗しました" });
    }
  };

  const handleDownloadPolicyPack = () => {
    const blob = new Blob([policyPackExport.json], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "render-queue-policies.json";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    setPolicyNotice({
      tone: policyPackExport.warning ? "warn" : "ok",
      message: policyPackExport.warning ?? "render-queue-policies.json を保存しました",
    });
  };

  const handleImportPolicyPack = () => {
    const result = importQueuePolicyPackJson(policyImportText, policies, policyDupPolicy);
    if (!result.ok) {
      setPolicyNotice({ tone: "warn", message: result.error ?? "取り込みに失敗しました" });
      return;
    }
    commitPolicies(result.policies);
    setPolicyNotice({
      tone: "ok",
      message: `取込完了: 追加 ${result.imported} / 上書 ${result.overwritten} / 改名 ${result.renamed} / 省略 ${result.skipped}`,
    });
  };

  const handlePolicyPackFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      setPolicyImportText(text);
      setPolicyNotice({ tone: "ok", message: `「${file.name}」を読み込みました` });
    } catch {
      setPolicyNotice({ tone: "warn", message: "ファイルの読み込みに失敗しました" });
    }
  };

  return (
    <div
      data-testid="render-queue-panel"
      className="space-y-2.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2.5"
    >
      {/* Compact Policy / Compare / Share Toolbar */}
      <div
        data-testid="rq-policy-ops-bar"
        className="flex flex-wrap items-center justify-between gap-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5"
      >
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            data-testid="rq-drawer-compare-btn"
            onClick={() => setPolicyDrawer((prev) => (prev === "compare" ? null : "compare"))}
            className={`inline-flex h-[24px] items-center gap-1 rounded-[2px] border px-2 text-[10px] font-medium ${
              policyDrawer === "compare"
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
            }`}
          >
            <GitCompareArrows className="h-3 w-3 text-[var(--accent-focus)]" />
            <span>2案比較</span>
          </button>
          <button
            type="button"
            data-testid="rq-drawer-policies-btn"
            onClick={() => setPolicyDrawer((prev) => (prev === "policies" ? null : "policies"))}
            className={`inline-flex h-[24px] items-center gap-1 rounded-[2px] border px-2 text-[10px] font-medium ${
              policyDrawer === "policies"
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
            }`}
          >
            <BookmarkCheck className="h-3 w-3 text-[var(--accent-focus)]" />
            <span>運用方針 ({policies.length})</span>
          </button>
          <button
            type="button"
            data-testid="rq-drawer-share-btn"
            onClick={() => setPolicyDrawer((prev) => (prev === "share" ? null : "share"))}
            className={`inline-flex h-[24px] items-center gap-1 rounded-[2px] border px-2 text-[10px] font-medium ${
              policyDrawer === "share"
                ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Share2 className="h-3 w-3 text-[var(--accent-focus)]" />
            <span>パック共有</span>
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-[10px] tabular-nums text-[var(--text-secondary)]">
          {slotDiff && (
            <span
              data-testid="rq-compare-diff-badge"
              className="rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-1.5 py-0.5 font-semibold text-[var(--text-primary)]"
            >
              差分 {slotDiff.diffCount}項目
            </span>
          )}
          <span>独自 {policyPackExport.customCount} 件</span>
        </div>
      </div>

      {policyNotice && (
        <p
          data-testid="rq-policy-notice"
          className={`m-0 text-[10px] leading-snug ${
            policyNotice.tone === "warn" ? "text-[var(--status-warn)]" : "text-[var(--status-ok)]"
          }`}
        >
          {policyNotice.message}
        </p>
      )}

      {policyDrawer === "compare" && (
        <div
          data-testid="rq-compare-drawer"
          className="space-y-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="text-[11px] font-semibold text-[var(--text-primary)]">
              2案 A/B キュー構成比較
            </span>
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                data-testid="rq-capture-a-btn"
                onClick={() => {
                  setSlotA(captureCurrentSlot());
                  setPolicyNotice({ tone: "ok", message: "現在の構成を A案 に記録しました" });
                }}
                className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
              >
                A案に記録
              </button>
              <button
                type="button"
                data-testid="rq-capture-b-btn"
                onClick={() => {
                  setSlotB(captureCurrentSlot());
                  setPolicyNotice({ tone: "ok", message: "現在の構成を B案 に記録しました" });
                }}
                className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
              >
                B案に記録
              </button>
              {slotA && (
                <button
                  type="button"
                  data-testid="rq-recall-a-btn"
                  onClick={() => applyPolicyConfig(slotA.config, "A案")}
                  className="h-[24px] rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  A案を適用
                </button>
              )}
              {slotB && (
                <button
                  type="button"
                  data-testid="rq-recall-b-btn"
                  onClick={() => applyPolicyConfig(slotB.config, "B案")}
                  className="h-[24px] rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  B案を適用
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {(
              [
                ["A案", slotA],
                ["B案", slotB],
              ] as const
            ).map(([label, slot]) => (
              <div
                key={label}
                className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1.5 text-[10px]"
              >
                <div className="flex items-center justify-between font-semibold text-[var(--text-primary)]">
                  <span>{label}</span>
                  <span className="tabular-nums text-[var(--text-secondary)]">
                    {slot ? `${slot.capturedAt} 記録` : "未記録"}
                  </span>
                </div>
                {slot ? (
                  <p className="mt-1 mb-0 tabular-nums text-[var(--text-secondary)]">
                    {slot.jobCount}件 / {formatByteSize(slot.estimatedBytes)} /{" "}
                    {QUEUE_STATUS_FILTER_LABELS[slot.config.statusFilter]}
                  </p>
                ) : (
                  <p className="mt-1 mb-0 text-[var(--text-secondary)]">
                    「{label}に記録」で現在の構成を保存できます
                  </p>
                )}
              </div>
            ))}
          </div>

          {slotDiff && (
            <div className="overflow-x-auto rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)]">
              <table className="w-full border-collapse text-left text-[10px] tabular-nums">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] text-[var(--text-secondary)]">
                    <th className="px-2 py-1 font-medium">比較項目</th>
                    <th className="px-2 py-1 font-medium">A案</th>
                    <th className="px-2 py-1 font-medium">B案</th>
                  </tr>
                </thead>
                <tbody>
                  {slotDiff.items.map((item) => (
                    <tr
                      key={item.key}
                      className={`border-b border-[var(--border-subtle)] last:border-b-0 ${
                        item.changed ? "bg-[var(--accent-tint)]" : ""
                      }`}
                    >
                      <td className="px-2 py-1 font-medium text-[var(--text-primary)]">
                        {item.label}
                      </td>
                      <td className="px-2 py-1 text-[var(--text-secondary)]">{item.valueA}</td>
                      <td className="px-2 py-1 font-medium text-[var(--text-primary)]">
                        {item.valueB}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {policyDrawer === "policies" && (
        <div
          data-testid="rq-policies-drawer"
          className="space-y-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5"
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <input
              type="text"
              aria-label="運用方針名"
              data-testid="rq-policy-name-input"
              placeholder="運用方針名（例: 春キャンペーン納品）"
              value={policyName}
              onChange={(e) => setPolicyName(e.target.value)}
              className="h-[26px] min-w-[150px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
            <input
              type="text"
              aria-label="運用方針メモ"
              data-testid="rq-policy-memo-input"
              placeholder="メモ（任意）"
              value={policyMemo}
              onChange={(e) => setPolicyMemo(e.target.value)}
              className="h-[26px] min-w-[130px] flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
            <button
              type="button"
              data-testid="rq-policy-save-btn"
              onClick={handleSavePolicy}
              className="h-[26px] shrink-0 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              現在設定を保存
            </button>
          </div>

          <div className="relative">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--text-secondary)]" />
            <input
              type="search"
              aria-label="運用方針を検索"
              data-testid="rq-policy-search-input"
              placeholder="運用方針名・メモで検索"
              value={policySearch}
              onChange={(e) => setPolicySearch(e.target.value)}
              className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] pl-6 pr-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
          </div>

          <div className="max-h-[210px] space-y-1 overflow-y-auto pr-0.5">
            {visiblePolicies.length === 0 ? (
              <p className="m-0 rounded-[2px] border border-dashed border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-3 text-center text-[10px] text-[var(--text-secondary)]">
                該当する運用方針はありません
              </p>
            ) : (
              visiblePolicies.map((policy) => (
                <div
                  key={policy.id}
                  data-testid={`rq-policy-item-${policy.name}`}
                  className="flex flex-wrap items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1.5"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1">
                      <button
                        type="button"
                        aria-label={`${policy.name} をお気に入り切替`}
                        data-testid={`rq-policy-star-${policy.name}`}
                        onClick={() => handleTogglePolicyFavorite(policy.id)}
                        className={`inline-flex h-4 w-4 items-center justify-center rounded-[2px] ${
                          policy.favorite
                            ? "text-[var(--status-warn)]"
                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        <Star className={`h-3 w-3 ${policy.favorite ? "fill-current" : ""}`} />
                      </button>
                      <span className="truncate text-[10.5px] font-semibold text-[var(--text-primary)]">
                        {policy.name}
                      </span>
                      {policy.builtin && (
                        <span className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0.5 text-[10px] text-[var(--text-secondary)]">
                          既定
                        </span>
                      )}
                    </div>
                    <p className="m-0 truncate text-[10px] text-[var(--text-secondary)]">
                      {policy.memo ||
                        policy.config.presetIds
                          .map((id) => DELIVER_PRESET_SHORT_LABELS[id])
                          .join("・")}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => applyPolicyConfig(policy.config, policy.name)}
                      className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
                    >
                      条件適用
                    </button>
                    <button
                      type="button"
                      disabled={isRunning}
                      onClick={() => handleExpandPolicyPresets(policy)}
                      className="h-[22px] rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                    >
                      キュー展開
                    </button>
                    {!policy.builtin && (
                      <button
                        type="button"
                        aria-label={`${policy.name} を削除`}
                        onClick={() => handleDeletePolicy(policy.id, policy.name)}
                        className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--btn-danger-border)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)]"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {policyDrawer === "share" && (
        <div
          data-testid="rq-policy-share-drawer"
          className="space-y-2 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2.5"
        >
          {policyPackExport.warning && (
            <p
              data-testid="rq-policy-share-warning"
              className="m-0 rounded-[2px] border border-[var(--status-warn)]/60 bg-[var(--status-warn)]/10 px-2 py-1 text-[10px] text-[var(--status-warn)]"
            >
              {policyPackExport.warning}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="text-[11px] font-semibold text-[var(--text-primary)]">
              運用方針パック共有 (JSON)
            </span>
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                data-testid="rq-policy-copy-json-btn"
                onClick={() => void handleCopyPolicyPack()}
                className="inline-flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
              >
                {policyPackCopied ? (
                  <Check className="h-3 w-3 text-[var(--status-ok)]" />
                ) : (
                  <ClipboardCopy className="h-3 w-3" />
                )}
                <span>{policyPackCopied ? "コピー済み" : "JSONコピー"}</span>
              </button>
              <button
                type="button"
                data-testid="rq-policy-download-json-btn"
                onClick={handleDownloadPolicyPack}
                className="inline-flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
              >
                <Download className="h-3 w-3" />
                <span>JSON保存</span>
              </button>
            </div>
          </div>

          <pre
            data-testid="rq-policy-export-json"
            className="m-0 max-h-[96px] overflow-auto rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2 font-mono text-[10px] leading-relaxed text-[var(--text-primary)]"
          >
            {policyPackExport.json}
          </pre>

          <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <select
                aria-label="方針重複時の扱い"
                data-testid="rq-policy-dup-select"
                value={policyDupPolicy}
                onChange={(e) => setPolicyDupPolicy(e.target.value as QueuePolicyDuplicatePolicy)}
                className="h-[24px] rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-2 text-[10px] text-[var(--select-fg)]"
              >
                <option value="skip">同名あり: スキップ</option>
                <option value="overwrite">同名あり: 上書き（既定保護）</option>
                <option value="rename">同名あり: 改名して追加</option>
              </select>
              <div className="flex flex-wrap items-center gap-1">
                <input
                  ref={policyFileInputRef}
                  type="file"
                  accept="application/json,.json"
                  className="hidden"
                  onChange={(e) => void handlePolicyPackFile(e)}
                />
                <button
                  type="button"
                  onClick={() => policyFileInputRef.current?.click()}
                  className="inline-flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
                >
                  <Upload className="h-3 w-3" />
                  <span>ファイル読込</span>
                </button>
                <button
                  type="button"
                  data-testid="rq-policy-import-btn"
                  onClick={handleImportPolicyPack}
                  className="h-[24px] rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  パック取込
                </button>
              </div>
            </div>
            <textarea
              aria-label="取り込む運用方針パック JSON"
              data-testid="rq-policy-import-textarea"
              value={policyImportText}
              onChange={(e) => setPolicyImportText(e.target.value)}
              placeholder="共有された運用方針パック JSON を貼り付けてください"
              className="h-[60px] w-full resize-none rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-2 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
          </div>
        </div>
      )}

      {/* Quick-add studio delivery preset strip */}
      <div className="space-y-1.5" data-testid="render-queue-preset-strip">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-secondary)]">
            <Layers className="h-3.5 w-3.5 text-[var(--accent-focus)]" />
            <span>納品プリセットをキューへ追加</span>
          </span>
          <span className="tabular-nums text-[10px] text-[var(--text-secondary)]">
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
            className="h-[26px] min-w-[160px] flex-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 font-mono text-[10.5px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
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

      {/* Search, Status Filter, Undo/Redo & Manifest/Template Exchange Bar */}
      <div
        data-testid="render-queue-filter-bar"
        className="space-y-1.5 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="relative min-w-[160px] flex-1">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--text-secondary)]" />
            <input
              type="search"
              data-testid="render-queue-search-input"
              aria-label="書き出し予定を検索"
              placeholder="出力名・プリセット・形式で検索"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="h-[24px] w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] pl-6 pr-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1">
            {(
              [
                ["all", `すべて ${statusCounts.all}`],
                ["queued", `待機中 ${statusCounts.queued}`],
                ["completed", `完了 ${statusCounts.completed}`],
                ["failed", `失敗 ${statusCounts.failed}`],
              ] as const
            ).map(([key, label]) => {
              const active = statusFilter === key;
              return (
                <button
                  key={key}
                  type="button"
                  data-testid={`render-queue-status-filter-${key}`}
                  aria-pressed={active}
                  onClick={() => setStatusFilter(key)}
                  className={`h-[24px] whitespace-nowrap rounded-[2px] border px-2 text-[10px] font-medium tabular-nums transition-colors ${
                    active
                      ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-1">
            {visibleJobs.length > 0 && (
              <button
                type="button"
                data-testid="render-queue-select-all-btn"
                onClick={handleSelectAllVisible}
                className="h-[24px] whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                表示中を全選択
              </button>
            )}
            <button
              type="button"
              data-testid="render-queue-undo-btn"
              disabled={historyPast.length === 0}
              onClick={handleUndo}
              aria-label="待機一覧を元に戻す"
              title="待機一覧を元に戻す"
              className="flex h-[24px] w-[24px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Undo2 className="h-3 w-3" />
            </button>
            <button
              type="button"
              data-testid="render-queue-redo-btn"
              disabled={historyFuture.length === 0}
              onClick={handleRedo}
              aria-label="待機一覧をやり直す"
              title="待機一覧をやり直す"
              className="flex h-[24px] w-[24px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Redo2 className="h-3 w-3" />
            </button>
            <button
              type="button"
              data-testid="render-queue-exchange-toggle-btn"
              aria-pressed={exchangeOpen}
              onClick={() => setExchangeOpen((v) => !v)}
              className={`inline-flex h-[24px] items-center gap-1 whitespace-nowrap rounded-[2px] border px-2 text-[10px] font-medium transition-colors ${
                exchangeOpen
                  ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                  : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              <FileSpreadsheet className="h-3 w-3" />
              <span>納品表・構成交換</span>
            </button>
          </div>
        </div>

        {/* Collapsible Delivery Manifest & Template JSON Exchange Panel */}
        {exchangeOpen && (
          <div
            data-testid="render-queue-exchange-panel"
            className="space-y-1.5 border-t border-[var(--border-subtle)] pt-1.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  data-testid="render-queue-exchange-tab-export"
                  aria-pressed={exchangeTab === "export"}
                  onClick={() => setExchangeTab("export")}
                  className={`h-[22px] rounded-[2px] border px-2 text-[10px] font-medium ${
                    exchangeTab === "export"
                      ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                  }`}
                >
                  書き出し
                </button>
                <button
                  type="button"
                  data-testid="render-queue-exchange-tab-import"
                  aria-pressed={exchangeTab === "import"}
                  onClick={() => setExchangeTab("import")}
                  className={`h-[22px] rounded-[2px] border px-2 text-[10px] font-medium ${
                    exchangeTab === "import"
                      ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                  }`}
                >
                  構成 JSON 取込
                </button>

                {exchangeTab === "export" && (
                  <>
                    <span className="mx-0.5 h-3.5 w-[1px] bg-[var(--border-default)]" />
                    <button
                      type="button"
                      data-testid="render-queue-export-format-markdown"
                      aria-pressed={exportFormat === "markdown"}
                      onClick={() => setExportFormat("markdown")}
                      className={`inline-flex h-[22px] items-center gap-1 rounded-[2px] border px-1.5 text-[10px] ${
                        exportFormat === "markdown"
                          ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                      }`}
                    >
                      <FileText className="h-3 w-3" />
                      <span>Markdown</span>
                    </button>
                    <button
                      type="button"
                      data-testid="render-queue-export-format-csv"
                      aria-pressed={exportFormat === "csv"}
                      onClick={() => setExportFormat("csv")}
                      className={`inline-flex h-[22px] items-center gap-1 rounded-[2px] border px-1.5 text-[10px] ${
                        exportFormat === "csv"
                          ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                      }`}
                    >
                      <FileSpreadsheet className="h-3 w-3" />
                      <span>CSV</span>
                    </button>
                    <button
                      type="button"
                      data-testid="render-queue-export-format-json"
                      aria-pressed={exportFormat === "json"}
                      onClick={() => setExportFormat("json")}
                      className={`inline-flex h-[22px] items-center gap-1 rounded-[2px] border px-1.5 text-[10px] ${
                        exportFormat === "json"
                          ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
                      }`}
                    >
                      <FileJson className="h-3 w-3" />
                      <span>構成 JSON</span>
                    </button>
                    <select
                      aria-label="書き出し範囲"
                      data-testid="render-queue-export-scope"
                      value={exportScope}
                      onChange={(e) => setExportScope(e.target.value as "visible" | "all")}
                      className="h-[22px] rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)]"
                    >
                      <option value="all">全件 ({jobs.length})</option>
                      <option value="visible">表示中 ({visibleJobs.length})</option>
                    </select>
                  </>
                )}
              </div>

              <div className="flex items-center gap-1">
                {exchangeTab === "export" && (
                  <>
                    <button
                      type="button"
                      data-testid="render-queue-exchange-copy-btn"
                      onClick={() => void handleCopyExchange()}
                      className="inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      {copiedExchange ? (
                        <Check className="h-3 w-3 text-[var(--status-ok)]" />
                      ) : (
                        <ClipboardCopy className="h-3 w-3 text-[var(--accent-focus)]" />
                      )}
                      <span>{copiedExchange ? "コピー済み" : "コピー"}</span>
                    </button>
                    <button
                      type="button"
                      data-testid="render-queue-exchange-download-btn"
                      onClick={handleDownloadExchange}
                      className="inline-flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <Download className="h-3 w-3 text-[var(--accent-focus)]" />
                      <span>保存</span>
                    </button>
                  </>
                )}
                <button
                  type="button"
                  aria-label="納品表・構成交換パネルを閉じる"
                  onClick={() => setExchangeOpen(false)}
                  className="flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            </div>

            {exchangeTab === "export" ? (
              <pre
                data-testid="render-queue-exchange-preview"
                className="max-h-[110px] w-full overflow-auto rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 font-mono text-[10px] leading-snug text-[var(--text-primary)]"
              >
                {exchangePreviewText}
              </pre>
            ) : (
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <select
                      aria-label="重複出力名の扱い"
                      data-testid="render-queue-import-mode"
                      value={importMode}
                      onChange={(e) => setImportMode(e.target.value as QueueImportDuplicateMode)}
                      className="h-[24px] rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-2 text-[10px] text-[var(--select-fg)]"
                    >
                      <option value="skip">重複: スキップ（既存保持）</option>
                      <option value="overwrite">重複: 上書き（待機中のみ）</option>
                      <option value="rename">重複: 連番リネーム追加</option>
                    </select>
                    <input
                      ref={templateFileInputRef}
                      type="file"
                      accept=".json,application/json"
                      onChange={(e) => void handleTemplateFileChange(e)}
                      className="sr-only"
                    />
                    <button
                      type="button"
                      data-testid="render-queue-import-file-btn"
                      onClick={() => templateFileInputRef.current?.click()}
                      className="inline-flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                      <FileJson className="h-3 w-3 text-[var(--accent-focus)]" />
                      <span>JSON ファイル選択</span>
                    </button>
                  </div>
                  <button
                    type="button"
                    data-testid="render-queue-import-submit-btn"
                    disabled={importJsonText.trim().length === 0}
                    onClick={handleImportTemplateJson}
                    className="inline-flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
                  >
                    <Upload className="h-3 w-3 text-[var(--accent-focus)]" />
                    <span>構成を取り込む</span>
                  </button>
                </div>
                <textarea
                  data-testid="render-queue-import-textarea"
                  value={importJsonText}
                  onChange={(e) => setImportJsonText(e.target.value)}
                  placeholder="書き出した構成テンプレート JSON を貼り付けるか、「JSON ファイル選択」から読み込んでください"
                  className="h-[68px] w-full resize-none rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:border-[var(--accent-focus)] focus:outline-none"
                />
              </div>
            )}
          </div>
        )}

        {/* Multi-Selection Bulk Action Bar */}
        {activeSelectedIds.length > 0 && (
          <div
            data-testid="render-queue-bulk-bar"
            className="flex flex-wrap items-center justify-between gap-1.5 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 py-1.5"
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <span
                data-testid="render-queue-selected-count"
                className="text-[10px] font-semibold tabular-nums text-[var(--text-primary)]"
              >
                {activeSelectedIds.length} 件選択中
              </span>
              <select
                aria-label="一括適用プリセット"
                data-testid="render-queue-bulk-preset-select"
                value={bulkPresetId}
                onChange={(e) => setBulkPresetId(e.target.value as DeliverPresetId)}
                className="h-[22px] rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)]"
              >
                {DELIVER_PRESETS.map((preset) => (
                  <option key={preset.id} value={preset.id}>
                    {preset.shortLabel}
                  </option>
                ))}
              </select>
              <button
                type="button"
                data-testid="render-queue-bulk-preset-apply-btn"
                onClick={handleBulkPresetApply}
                className="h-[22px] whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                プリセット変更
              </button>
              <select
                aria-label="一括適用形式"
                data-testid="render-queue-bulk-format-select"
                value={bulkFormat}
                onChange={(e) => setBulkFormat(e.target.value as RenderQueueFormat)}
                className="h-[22px] rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)]"
              >
                {INLINE_RENDER_FORMATS.map((fmt) => (
                  <option key={fmt} value={fmt}>
                    {renderFormatLabel(fmt)}
                  </option>
                ))}
              </select>
              <button
                type="button"
                data-testid="render-queue-bulk-format-apply-btn"
                onClick={handleBulkFormatApply}
                className="h-[22px] whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                形式変更
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                data-testid="render-queue-bulk-duplicate-btn"
                onClick={handleBulkDuplicate}
                className="inline-flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Copy className="h-3 w-3" />
                <span>一括複製</span>
              </button>
              <button
                type="button"
                data-testid="render-queue-bulk-delete-btn"
                onClick={handleBulkRemove}
                className="inline-flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 text-[10px] font-medium text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)]"
              >
                <Trash2 className="h-3 w-3" />
                <span>一括削除</span>
              </button>
              <button
                type="button"
                data-testid="render-queue-clear-selection-btn"
                onClick={() => setSelectedJobIds([])}
                className="h-[22px] whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
              >
                解除
              </button>
            </div>
          </div>
        )}
      </div>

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
            <p className="mt-1 mb-0 text-[10px] text-[var(--text-secondary)]">
              上の納品プリセット、または「静止画」「動画」タブの「キューへ追加」から複数形式を登録して一括書き出しできます。
            </p>
          </div>
        ) : visibleJobs.length === 0 ? (
          <div
            data-testid="render-queue-filter-empty"
            className="rounded-[3px] border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)]/70 px-3 py-4 text-center text-[11px] text-[var(--text-secondary)]"
          >
            検索条件または状態フィルターに一致する書き出し予定はありません。
          </div>
        ) : (
          visibleJobs.map((job, idx) => {
            const badge = statusBadgeMeta(job.status);
            const isDuplicate = duplicateJobIds.has(job.id);
            const isSelected = activeSelectedIdSet.has(job.id);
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
                  isSelected
                    ? "border-[var(--accent-focus)] bg-[var(--bg-surface)]"
                    : isDuplicate
                      ? "border-[var(--status-warn)]/70 bg-[var(--bg-surface)]"
                      : job.status === "failed"
                        ? "border-[var(--status-danger)]/60 bg-[var(--bg-surface)]"
                        : job.status === "running"
                          ? "border-[var(--accent-focus)]/70 bg-[var(--bg-surface)]"
                          : "border-[var(--border-default)] bg-[var(--bg-surface)]"
                }`}
              >
                {/* Row 1: checkbox + status badge + title + reorder/delete actions */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <input
                      type="checkbox"
                      aria-label={`${job.label} を選択`}
                      data-testid={`render-queue-select-${job.id}`}
                      checked={isSelected}
                      onChange={() => toggleSelectJob(job.id)}
                      className="h-3.5 w-3.5 shrink-0 accent-[var(--accent-focus)]"
                    />
                    <span className="tabular-nums text-[10px] text-[var(--text-secondary)]">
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
                  <span className="text-[var(--text-secondary)]">
                    ({formatEstimatedRenderDuration(estSeconds)})
                  </span>
                </div>

                {/* Row 3: inline output filename editor */}
                <div className="flex items-center gap-1.5">
                  <span className="shrink-0 text-[10px] text-[var(--text-secondary)]">出力名</span>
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
                    className="border border-transparent inline-flex items-center gap-1 rounded-[3px] bg-[var(--accent-focus)] px-3 py-1 text-[11px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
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
