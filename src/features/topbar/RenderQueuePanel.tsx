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
import {
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { isImeComposingKeyEvent, registerModalEscapeHandler } from "../../app/useStudioShortcuts";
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
  DEFAULT_QUEUE_POLICY_STORAGE_KEY,
  DELIVER_PRESET_SHORT_LABELS,
  deleteCustomQueuePolicy,
  exportQueuePolicyPackJson,
  filterAndSortQueuePolicies,
  importQueuePolicyPackJson,
  loadQueuePolicies,
  MAX_CUSTOM_QUEUE_POLICIES,
  MAX_NAMING_TEMPLATE_LENGTH,
  MAX_POLICY_MEMO_LENGTH,
  MAX_POLICY_NAME_LENGTH,
  neutralizeQueueCsv,
  QUEUE_STATUS_FILTER_LABELS,
  type QueuePolicyDuplicatePolicy,
  type RenderQueueCompareSlot,
  type RenderQueuePolicy,
  type RenderQueuePolicyConfig,
  sanitizePolicyConfig,
  sanitizePolicyText,
  saveCustomQueuePolicy,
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

const MAX_JSON_BYTES = 1_048_576;
const MAX_JSON_DEPTH = 64;
const MAX_JSON_NODES = 10_000;
const MAX_OUTPUT_PATH_LENGTH = 200;
const BLOB_REVOKE_DELAY_MS = 1_500;
const FORBIDDEN_PROTO_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const ALLOWED_JSON_MIMES = new Set(["", "application/json", "text/json", "text/plain"]);
const PATH_TRAVERSAL_SEG_REGEX = /(?:^|[/\\])\.\.(?:[/\\]|$)/;
const WINDOWS_ABS_PATH_REGEX = /^[A-Za-z]:[/\\]/;

const DISABLED_CONTROL_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

const utf8Encoder = new TextEncoder();

function utf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).length;
}

function normalizeSearchInput(raw: string): string {
  return raw.replace(/\u3000/g, " ");
}

function hasControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      code <= 0x1f ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x2028 ||
      code === 0x2029 ||
      code === 0xfeff
    ) {
      return true;
    }
  }
  return false;
}

function validateSingleLineText(
  raw: string,
  options: { label: string; required: boolean; maxLen: number },
): string | null {
  if (hasControlChar(raw)) {
    return `${options.label}に制御文字は使用できません`;
  }
  const normalized = raw.replace(/\u3000/g, " ").trim();
  if (options.required && normalized.length === 0) {
    return `${options.label}を入力してください`;
  }
  if (raw.length > options.maxLen) {
    return `${options.label}は ${options.maxLen} 文字以内で入力してください（現在 ${raw.length} 文字）`;
  }
  return null;
}

function validateOutputPathDraft(raw: string): string | null {
  if (hasControlChar(raw)) {
    return "出力ファイル名に制御文字は使用できません";
  }
  const trimmed = raw.replace(/\u3000/g, " ").trim();
  if (trimmed.length === 0) {
    return "出力ファイル名を入力してください";
  }
  if (raw.length > MAX_OUTPUT_PATH_LENGTH) {
    return `出力ファイル名は ${MAX_OUTPUT_PATH_LENGTH} 文字以内で入力してください（現在 ${raw.length} 文字）`;
  }
  if (trimmed.startsWith("/") || trimmed.startsWith("\\") || WINDOWS_ABS_PATH_REGEX.test(trimmed)) {
    return "絶対パスは使用できません。相対ファイル名を入力してください";
  }
  if (PATH_TRAVERSAL_SEG_REGEX.test(trimmed)) {
    return "上位階層参照（..）を含むパスは使用できません";
  }
  return null;
}

function validateJsonFileMeta(file: File): string | null {
  if (!/\.json$/i.test(file.name)) {
    return "拡張子が .json のファイルのみ読み込めます";
  }
  const mime = (file.type || "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (mime && !ALLOWED_JSON_MIMES.has(mime)) {
    return `非対応のファイル形式です（${mime}）。JSON ファイルを選択してください`;
  }
  if (file.size === 0) {
    return "空ファイル（0 バイト）は読み込めません";
  }
  if (file.size > MAX_JSON_BYTES) {
    return `ファイルサイズが上限（1 MiB）を超えています（${file.size} バイト）`;
  }
  return null;
}

function inspectJsonSafety(
  rawText: string,
  kind: "template" | "policy",
):
  | { ok: true; cleanText: string; parsed: unknown; warnings: string[] }
  | { ok: false; error: string } {
  const withoutBom = rawText.startsWith("\uFEFF") ? rawText.slice(1) : rawText;
  if (withoutBom.trim().length === 0) {
    return { ok: false, error: "取り込む JSON データを入力してください" };
  }
  const byteLen = utf8ByteLength(rawText);
  if (byteLen > MAX_JSON_BYTES) {
    return { ok: false, error: `JSON データが上限（1 MiB）を超えています（${byteLen} バイト）` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(withoutBom);
  } catch {
    return { ok: false, error: "JSON の形式が正しくありません" };
  }

  // Iterative stack traversal to guard against deep recursion, excessive nodes,
  // prototype pollution keys, control chars in object keys, and non-finite numbers.
  const stack: Array<{ value: unknown; depth: number }> = [{ value: parsed, depth: 0 }];
  let visited = 0;
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    visited += 1;
    if (visited > MAX_JSON_NODES) {
      return { ok: false, error: `JSON の要素数が上限（${MAX_JSON_NODES} 件）を超えています` };
    }
    if (current.depth > MAX_JSON_DEPTH) {
      return { ok: false, error: `JSON の入れ子が深すぎます（上限 ${MAX_JSON_DEPTH} 階層）` };
    }
    const { value, depth } = current;
    if (typeof value === "number") {
      if (!Number.isFinite(value)) {
        return { ok: false, error: "JSON 内に非有限の数値（Infinity / NaN）が含まれています" };
      }
      continue;
    }
    if (!value || typeof value !== "object") continue;
    if (Array.isArray(value)) {
      for (let i = value.length - 1; i >= 0; i -= 1) {
        stack.push({ value: value[i], depth: depth + 1 });
      }
      continue;
    }
    const keys = Object.keys(value as Record<string, unknown>);
    for (const key of keys) {
      if (FORBIDDEN_PROTO_KEYS.has(key)) {
        return { ok: false, error: `許可されていないキー「${key}」が含まれています` };
      }
      if (hasControlChar(key)) {
        return { ok: false, error: "JSON オブジェクトのキーに制御文字が含まれています" };
      }
      stack.push({ value: (value as Record<string, unknown>)[key], depth: depth + 1 });
    }
  }

  // Detect intra-payload duplicates for warning aggregation.
  const warnings: string[] = [];
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const root = parsed as Record<string, unknown>;
    if (kind === "template" && Array.isArray(root.jobs)) {
      const seenPaths = new Map<string, number>();
      const seenIds = new Map<string, number>();
      for (const item of root.jobs) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const rec = item as Record<string, unknown>;
        if (typeof rec.outputPath === "string") {
          const norm = rec.outputPath.trim().toLowerCase();
          if (norm) {
            const count = (seenPaths.get(norm) ?? 0) + 1;
            seenPaths.set(norm, count);
            if (count === 2) {
              warnings.push(`重複出力名「${rec.outputPath.trim()}」を検出しました`);
            }
          }
        }
        if (typeof rec.id === "string") {
          const normId = rec.id.trim().toLowerCase();
          if (normId) {
            const count = (seenIds.get(normId) ?? 0) + 1;
            seenIds.set(normId, count);
            if (count === 2) {
              warnings.push(`重複ID「${rec.id.trim()}」を検出しました`);
            }
          }
        }
      }
    } else if (kind === "policy" && Array.isArray(root.policies)) {
      const seenNames = new Map<string, number>();
      const seenIds = new Map<string, number>();
      for (const item of root.policies) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const rec = item as Record<string, unknown>;
        if (typeof rec.name === "string") {
          const norm = rec.name.trim().toLowerCase();
          if (norm) {
            const count = (seenNames.get(norm) ?? 0) + 1;
            seenNames.set(norm, count);
            if (count === 2) {
              warnings.push(`重複方針名「${rec.name.trim()}」を検出しました`);
            }
          }
        }
        if (typeof rec.id === "string") {
          const normId = rec.id.trim().toLowerCase();
          if (normId) {
            const count = (seenIds.get(normId) ?? 0) + 1;
            seenIds.set(normId, count);
            if (count === 2) {
              warnings.push(`重複ID「${rec.id.trim()}」を検出しました`);
            }
          }
        }
      }
    }
  }

  return { ok: true, cleanText: withoutBom, parsed, warnings };
}

function createUniqueKeyMaker(): (base: string) => string {
  const counts = new Map<string, number>();
  return (base: string) => {
    const count = (counts.get(base) ?? 0) + 1;
    counts.set(base, count);
    return count === 1 ? base : `${base}__dup_${count}`;
  };
}

function persistQueuePoliciesChecked(
  policies: readonly RenderQueuePolicy[],
): { ok: true } | { ok: false; error: string } {
  let storage: Storage | null = null;
  try {
    storage =
      typeof globalThis !== "undefined"
        ? ((globalThis as { localStorage?: Storage }).localStorage ?? null)
        : null;
  } catch {
    return { ok: false, error: "保存領域へアクセスできないため運用方針を保存できませんでした" };
  }
  if (!storage) return { ok: true };

  const payload = {
    version: 1,
    favoriteIds: policies.filter((p) => p.favorite).map((p) => p.id),
    custom: policies
      .filter((p) => !p.builtin && !p.id.startsWith("rq-builtin-"))
      .slice(0, MAX_CUSTOM_QUEUE_POLICIES)
      .map((p) => ({
        ...p,
        name: sanitizePolicyText(p.name, MAX_POLICY_NAME_LENGTH),
        memo: sanitizePolicyText(p.memo, MAX_POLICY_MEMO_LENGTH),
        config: sanitizePolicyConfig(p.config),
        builtin: false,
      })),
  };

  try {
    storage.setItem(DEFAULT_QUEUE_POLICY_STORAGE_KEY, JSON.stringify(payload));
    return { ok: true };
  } catch {
    return {
      ok: false,
      error: "ブラウザ保存領域への書き込みに失敗したため、直前の運用方針へ戻しました",
    };
  }
}

function isSelectTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && target.tagName === "SELECT";
}

function guardInteractiveKeyDown(e: ReactKeyboardEvent<HTMLElement>): void {
  if (isImeComposingKeyEvent(e)) {
    if (e.key === "Enter" || e.key === "Escape" || e.key === "Delete" || e.key === "Backspace") {
      e.stopPropagation();
    }
    return;
  }
  if (e.repeat && (e.key === "Enter" || e.key === " " || e.key === "Escape")) {
    e.preventDefault();
    e.stopPropagation();
  }
}

function formatErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim().length > 0) {
    return `${fallback}（${err.message.trim()}）`;
  }
  return fallback;
}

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

interface NoticeState {
  readonly tone: "ok" | "warn";
  readonly message: string;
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
  const uid = useId();
  const idFor = (name: string) => `${uid}-${name}`;

  const [namingTemplate, setNamingTemplate] = useState(BULK_NAMING_DEFAULT_TEMPLATE);
  const [lastValidNamingTemplate, setLastValidNamingTemplate] = useState(
    BULK_NAMING_DEFAULT_TEMPLATE,
  );
  const [namingError, setNamingError] = useState<string | null>(null);
  const [namingNotice, setNamingNotice] = useState<NoticeState | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [searchError, setSearchError] = useState<string | null>(null);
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
  const [importJsonError, setImportJsonError] = useState<string | null>(null);
  const [copiedExchange, setCopiedExchange] = useState(false);

  const [historyPast, setHistoryPast] = useState<RenderQueueJob[][]>([]);
  const [historyFuture, setHistoryFuture] = useState<RenderQueueJob[][]>([]);

  const templateFileInputRef = useRef<HTMLInputElement | null>(null);
  const policyFileInputRef = useRef<HTMLInputElement | null>(null);

  const [policyDrawer, setPolicyDrawer] = useState<"compare" | "policies" | "share" | null>(null);
  const [policies, setPolicies] = useState<RenderQueuePolicy[]>(() => loadQueuePolicies());
  const [policySearch, setPolicySearch] = useState("");
  const [policySearchError, setPolicySearchError] = useState<string | null>(null);
  const [policyName, setPolicyName] = useState("");
  const [policyNameError, setPolicyNameError] = useState<string | null>(null);
  const [policyMemo, setPolicyMemo] = useState("");
  const [policyMemoError, setPolicyMemoError] = useState<string | null>(null);
  const [policyPresetIds, setPolicyPresetIds] = useState<DeliverPresetId[]>(["youtube_1080p"]);
  const [policyNotice, setPolicyNotice] = useState<NoticeState | null>(null);
  const [slotA, setSlotA] = useState<RenderQueueCompareSlot | null>(null);
  const [slotB, setSlotB] = useState<RenderQueueCompareSlot | null>(null);
  const [policyDupPolicy, setPolicyDupPolicy] = useState<QueuePolicyDuplicatePolicy>("skip");
  const [policyImportText, setPolicyImportText] = useState("");
  const [policyImportError, setPolicyImportError] = useState<string | null>(null);
  const [policyPackCopied, setPolicyPackCopied] = useState(false);

  // Per-job raw output path drafts & validation errors
  const [jobPathDrafts, setJobPathDrafts] = useState<Record<string, string>>({});
  const [jobPathErrors, setJobPathErrors] = useState<Record<string, string>>({});

  // Operation locks, async file/copy generation tokens, Blob URL tracking, LIFO order
  const opLocksRef = useRef<Set<string>>(new Set());
  const templateReadGenRef = useRef(0);
  const policyReadGenRef = useRef(0);
  const exchangeCopyGenRef = useRef(0);
  const policyCopyGenRef = useRef(0);
  const exchangeCopyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const policyCopyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const blobTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const skipBlurResetRef = useRef<Set<string>>(new Set());
  const drawerOrderRef = useRef<Array<"policy" | "exchange">>([]);
  const noticeOrderRef = useRef<Array<"policy" | "naming">>([]);
  const panelRef = useRef<HTMLElement | null>(null);
  const prevProjectIdRef = useRef(projectId);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      templateReadGenRef.current += 1;
      policyReadGenRef.current += 1;
      exchangeCopyGenRef.current += 1;
      policyCopyGenRef.current += 1;
      if (exchangeCopyTimerRef.current) {
        clearTimeout(exchangeCopyTimerRef.current);
        exchangeCopyTimerRef.current = null;
      }
      if (policyCopyTimerRef.current) {
        clearTimeout(policyCopyTimerRef.current);
        policyCopyTimerRef.current = null;
      }
      for (const [url, timer] of blobTimersRef.current.entries()) {
        clearTimeout(timer);
        try {
          URL.revokeObjectURL(url);
        } catch {
          // Ignore revoke errors during unmount cleanup.
        }
      }
      blobTimersRef.current.clear();
    };
  }, []);

  const trackDrawerOrder = (layer: "policy" | "exchange", open: boolean) => {
    drawerOrderRef.current = drawerOrderRef.current.filter((item) => item !== layer);
    if (open) drawerOrderRef.current.push(layer);
  };

  const setNamingNoticeTracked = (next: NoticeState | null) => {
    noticeOrderRef.current = noticeOrderRef.current.filter((item) => item !== "naming");
    if (next) noticeOrderRef.current.push("naming");
    setNamingNotice(next);
  };

  const setPolicyNoticeTracked = (next: NoticeState | null) => {
    noticeOrderRef.current = noticeOrderRef.current.filter((item) => item !== "policy");
    if (next) noticeOrderRef.current.push("policy");
    setPolicyNotice(next);
  };

  // Reset all project-scoped state on projectId change
  useEffect(() => {
    if (prevProjectIdRef.current === projectId) return;
    prevProjectIdRef.current = projectId;
    templateReadGenRef.current += 1;
    policyReadGenRef.current += 1;
    exchangeCopyGenRef.current += 1;
    policyCopyGenRef.current += 1;
    if (exchangeCopyTimerRef.current) {
      clearTimeout(exchangeCopyTimerRef.current);
      exchangeCopyTimerRef.current = null;
    }
    if (policyCopyTimerRef.current) {
      clearTimeout(policyCopyTimerRef.current);
      policyCopyTimerRef.current = null;
    }
    setCopiedExchange(false);
    setPolicyPackCopied(false);
    skipBlurResetRef.current.clear();
    drawerOrderRef.current = [];
    noticeOrderRef.current = [];
    setNamingTemplate(BULK_NAMING_DEFAULT_TEMPLATE);
    setLastValidNamingTemplate(BULK_NAMING_DEFAULT_TEMPLATE);
    setNamingError(null);
    setNamingNotice(null);
    setSearchQuery("");
    setSearchError(null);
    setStatusFilter("all");
    setSelectedJobIds([]);
    setExchangeOpen(false);
    setImportJsonText("");
    setImportJsonError(null);
    setHistoryPast([]);
    setHistoryFuture([]);
    setPolicyDrawer(null);
    setPolicySearch("");
    setPolicySearchError(null);
    setPolicyName("");
    setPolicyNameError(null);
    setPolicyMemo("");
    setPolicyMemoError(null);
    setPolicyNotice(null);
    setSlotA(null);
    setSlotB(null);
    setPolicyImportText("");
    setPolicyImportError(null);
    setJobPathDrafts({});
    setJobPathErrors({});
  }, [projectId]);

  const validJobIdSet = useMemo(() => new Set(jobs.map((j) => j.id)), [jobs]);

  // Discard drafts/errors only for jobs removed externally; keep active drafts intact.
  useEffect(() => {
    setJobPathDrafts((prev) => {
      const keys = Object.keys(prev);
      if (keys.every((k) => validJobIdSet.has(k))) return prev;
      const next: Record<string, string> = {};
      for (const k of keys) {
        if (validJobIdSet.has(k)) next[k] = prev[k];
      }
      return next;
    });
    setJobPathErrors((prev) => {
      const keys = Object.keys(prev);
      if (keys.every((k) => validJobIdSet.has(k))) return prev;
      const next: Record<string, string> = {};
      for (const k of keys) {
        if (validJobIdSet.has(k)) next[k] = prev[k];
      }
      return next;
    });
  }, [validJobIdSet]);

  const runLocked = (op: string, targetId: string, fn: () => void): boolean => {
    const lockKey = `${op}::${targetId}`;
    if (opLocksRef.current.has(lockKey)) return false;
    opLocksRef.current.add(lockKey);
    let threw = false;
    try {
      fn();
    } catch (err) {
      threw = true;
      opLocksRef.current.delete(lockKey);
      throw err;
    } finally {
      if (!threw) {
        queueMicrotask(() => {
          opLocksRef.current.delete(lockKey);
        });
      }
    }
    return true;
  };

  const commitWithHistory = (nextJobs: RenderQueueJob[]): boolean => {
    const prevPast = historyPast;
    const prevFuture = historyFuture;
    const snapshot = jobs.map((j) => ({ ...j }));
    const nextPast = [...prevPast.slice(-29), snapshot];
    setHistoryPast(nextPast);
    setHistoryFuture([]);
    try {
      onChangeJobs(nextJobs);
      return true;
    } catch (err) {
      setHistoryPast(prevPast);
      setHistoryFuture(prevFuture);
      setNamingNoticeTracked({
        tone: "warn",
        message: formatErrorMessage(err, "キュー更新に失敗したため直前の履歴へ戻しました"),
      });
      return false;
    }
  };

  const handleUndo = () => {
    runLocked("undo", "queue", () => {
      if (historyPast.length === 0) return;
      const prevPast = historyPast;
      const prevFuture = historyFuture;
      const prevSnapshot = prevPast[prevPast.length - 1];
      if (!Array.isArray(prevSnapshot)) {
        setNamingNoticeTracked({ tone: "warn", message: "取り消し履歴が破損しています" });
        return;
      }
      const currentSnapshot = jobs.map((j) => ({ ...j }));
      const restored = restoreQueueSnapshotPreservingRunning(jobs, prevSnapshot);
      setHistoryPast(prevPast.slice(0, -1));
      setHistoryFuture([currentSnapshot, ...prevFuture]);
      try {
        onChangeJobs(restored);
        setJobPathDrafts({});
        setJobPathErrors({});
        setNamingNoticeTracked({ tone: "ok", message: "待機一覧を直前の状態へ戻しました" });
      } catch (err) {
        setHistoryPast(prevPast);
        setHistoryFuture(prevFuture);
        setNamingNoticeTracked({
          tone: "warn",
          message: formatErrorMessage(err, "元に戻す処理に失敗したため履歴を維持しました"),
        });
      }
    });
  };

  const handleRedo = () => {
    runLocked("redo", "queue", () => {
      if (historyFuture.length === 0) return;
      const prevPast = historyPast;
      const prevFuture = historyFuture;
      const nextSnapshot = prevFuture[0];
      if (!Array.isArray(nextSnapshot)) {
        setNamingNoticeTracked({ tone: "warn", message: "やり直し履歴が破損しています" });
        return;
      }
      const currentSnapshot = jobs.map((j) => ({ ...j }));
      const restored = restoreQueueSnapshotPreservingRunning(jobs, nextSnapshot);
      setHistoryFuture(prevFuture.slice(1));
      setHistoryPast([...prevPast.slice(-29), currentSnapshot]);
      try {
        onChangeJobs(restored);
        setJobPathDrafts({});
        setJobPathErrors({});
        setNamingNoticeTracked({ tone: "ok", message: "待機一覧の操作をやり直しました" });
      } catch (err) {
        setHistoryPast(prevPast);
        setHistoryFuture(prevFuture);
        setNamingNoticeTracked({
          tone: "warn",
          message: formatErrorMessage(err, "やり直し処理に失敗したため履歴を維持しました"),
        });
      }
    });
  };

  const hasOpenLayer = Boolean(policyNotice || namingNotice || policyDrawer || exchangeOpen);

  const dismissTopLayerRef = useRef<() => boolean>(() => false);
  dismissTopLayerRef.current = () => {
    if (noticeOrderRef.current.length > 0) {
      const latestNotice = noticeOrderRef.current[noticeOrderRef.current.length - 1];
      if (latestNotice === "policy" && policyNotice) {
        setPolicyNoticeTracked(null);
        return true;
      }
      if (latestNotice === "naming" && namingNotice) {
        setNamingNoticeTracked(null);
        return true;
      }
    }
    if (policyNotice) {
      setPolicyNoticeTracked(null);
      return true;
    }
    if (namingNotice) {
      setNamingNoticeTracked(null);
      return true;
    }
    if (drawerOrderRef.current.length > 0) {
      const latestDrawer = drawerOrderRef.current[drawerOrderRef.current.length - 1];
      if (latestDrawer === "policy" && policyDrawer) {
        trackDrawerOrder("policy", false);
        setPolicyDrawer(null);
        return true;
      }
      if (latestDrawer === "exchange" && exchangeOpen) {
        trackDrawerOrder("exchange", false);
        setExchangeOpen(false);
        return true;
      }
    }
    if (policyDrawer) {
      trackDrawerOrder("policy", false);
      setPolicyDrawer(null);
      return true;
    }
    if (exchangeOpen) {
      trackDrawerOrder("exchange", false);
      setExchangeOpen(false);
      return true;
    }
    return false;
  };

  // Register only while a drawer or notice is open so closed state never consumes Escape.
  const revertActiveDraftRef = useRef<() => boolean>(() => false);
  revertActiveDraftRef.current = () => {
    if (typeof document === "undefined") return false;
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) return false;
    if (panelRef.current && !panelRef.current.contains(active)) return false;
    const testId = active.getAttribute("data-testid") ?? "";
    if (testId === "rq-policy-name-input" && (policyName.length > 0 || policyNameError)) {
      skipBlurResetRef.current.add("policyName");
      setPolicyName("");
      setPolicyNameError(null);
      return true;
    }
    if (testId === "rq-policy-memo-input" && (policyMemo.length > 0 || policyMemoError)) {
      skipBlurResetRef.current.add("policyMemo");
      setPolicyMemo("");
      setPolicyMemoError(null);
      return true;
    }
    if (testId === "rq-policy-search-input" && (policySearch.length > 0 || policySearchError)) {
      setPolicySearch("");
      setPolicySearchError(null);
      return true;
    }
    if (
      testId === "rq-policy-import-textarea" &&
      (policyImportText.length > 0 || policyImportError)
    ) {
      setPolicyImportText("");
      setPolicyImportError(null);
      return true;
    }
    if (testId === "render-queue-search-input" && (searchQuery.length > 0 || searchError)) {
      setSearchQuery("");
      setSearchError(null);
      return true;
    }
    if (
      testId === "render-queue-import-textarea" &&
      (importJsonText.length > 0 || importJsonError)
    ) {
      setImportJsonText("");
      setImportJsonError(null);
      return true;
    }
    if (
      testId === "render-queue-naming-input" &&
      (namingTemplate !== lastValidNamingTemplate || namingError)
    ) {
      skipBlurResetRef.current.add("namingTemplate");
      setNamingTemplate(lastValidNamingTemplate);
      setNamingError(null);
      return true;
    }
    if (testId.startsWith("render-queue-path-input-")) {
      const jobId = testId.slice("render-queue-path-input-".length);
      if (jobId in jobPathDrafts || jobId in jobPathErrors) {
        skipBlurResetRef.current.add(`jobPath:${jobId}`);
        revertJobPathDraft(jobId);
        return true;
      }
    }
    return false;
  };

  useEffect(() => {
    if (!hasOpenLayer) return;
    return registerModalEscapeHandler(() => {
      const activeEvent =
        typeof window !== "undefined"
          ? (window as { event?: { repeat?: boolean } }).event
          : undefined;
      if (activeEvent?.repeat) return;
      if (typeof document !== "undefined" && isSelectTarget(document.activeElement)) return;
      if (revertActiveDraftRef.current()) return;
      dismissTopLayerRef.current();
    });
  }, [hasOpenLayer]);

  const handlePanelKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (isImeComposingKeyEvent(e)) {
      if (e.key === "Escape") e.stopPropagation();
      return;
    }
    if (e.key !== "Escape") return;
    if (e.repeat) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (isSelectTarget(e.target)) return;
    if (!hasOpenLayer) return;
    if (dismissTopLayerRef.current()) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const visiblePolicies = useMemo(
    () => filterAndSortQueuePolicies(policies, normalizeSearchInput(policySearch)),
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
    () => filterRenderQueueJobs(jobs, statusFilter, normalizeSearchInput(searchQuery)),
    [jobs, statusFilter, searchQuery],
  );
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

  const commitWithHistoryRef = useRef<(nextJobs: RenderQueueJob[]) => boolean>(() => false);
  commitWithHistoryRef.current = commitWithHistory;

  const actions = useMemo(
    () =>
      createRenderQueuePanelActions({
        jobs,
        projectId,
        baseFileName,
        durationMs,
        layerCount,
        onChangeJobs: (nextJobs) => {
          commitWithHistoryRef.current(nextJobs);
        },
      }),
    [baseFileName, durationMs, jobs, layerCount, projectId],
  );

  const toggleSelectJob = (jobId: string) => {
    setSelectedJobIds((prev) => {
      const cleaned = prev.filter((id) => validJobIdSet.has(id));
      return cleaned.includes(jobId) ? cleaned.filter((id) => id !== jobId) : [...cleaned, jobId];
    });
  };

  const handleSelectAllVisible = () => {
    runLocked("selectAll", "queue", () => {
      setSelectedJobIds(visibleJobs.map((j) => j.id));
    });
  };

  const handleBulkPresetApply = () => {
    runLocked("bulkPreset", "queue", () => {
      if (activeSelectedIds.length === 0) return;
      const res = batchUpdateJobsPreset(jobs, activeSelectedIds, bulkPresetId, layerCount);
      if (res.affectedCount > 0 && !commitWithHistory(res.jobs)) return;
      setNamingNoticeTracked({
        tone: res.affectedCount > 0 ? "ok" : "warn",
        message: `プリセット一括変更: 更新 ${res.affectedCount} 件${res.protectedCount > 0 ? `（実行中・非待機 ${res.protectedCount} 件を保護）` : ""}`,
      });
    });
  };

  const handleBulkFormatApply = () => {
    runLocked("bulkFormat", "queue", () => {
      if (activeSelectedIds.length === 0) return;
      const res = batchUpdateJobsFormat(jobs, activeSelectedIds, bulkFormat, layerCount);
      if (res.affectedCount > 0 && !commitWithHistory(res.jobs)) return;
      setNamingNoticeTracked({
        tone: res.affectedCount > 0 ? "ok" : "warn",
        message: `形式一括変更: 更新 ${res.affectedCount} 件${res.protectedCount > 0 ? `（実行中・非待機 ${res.protectedCount} 件を保護）` : ""}`,
      });
    });
  };

  const handleBulkDuplicate = () => {
    runLocked("bulkDuplicate", "queue", () => {
      if (activeSelectedIds.length === 0) return;
      const res = batchDuplicateJobs(jobs, activeSelectedIds);
      if (res.affectedCount > 0 && !commitWithHistory(res.jobs)) return;
      setNamingNoticeTracked({
        tone: "ok",
        message: `選択ジョブを ${res.affectedCount} 件複製しました`,
      });
    });
  };

  const handleBulkRemove = () => {
    runLocked("bulkRemove", "queue", () => {
      if (activeSelectedIds.length === 0) return;
      const res = batchRemoveJobs(jobs, activeSelectedIds);
      if (res.affectedCount > 0 && !commitWithHistory(res.jobs)) return;
      setSelectedJobIds([]);
      setNamingNoticeTracked({
        tone: res.affectedCount > 0 ? "ok" : "warn",
        message: `選択ジョブを削除: ${res.affectedCount} 件${res.protectedCount > 0 ? `（実行中 ${res.protectedCount} 件を保護）` : ""}（「元に戻す」で復帰可能）`,
      });
    });
  };

  const performClipboardCopy = (
    kind: "exchange" | "policy",
    text: string,
    successMsg: string,
    setCopied: (v: boolean) => void,
    notify: (n: NoticeState) => void,
    genRef: React.MutableRefObject<number>,
    timerRef: React.MutableRefObject<ReturnType<typeof setTimeout> | null>,
  ) => {
    runLocked("copy", kind, () => {
      genRef.current += 1;
      const gen = genRef.current;
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      setCopied(false);

      const fail = (err?: unknown) => {
        if (!mountedRef.current || genRef.current !== gen) return;
        if (timerRef.current) {
          clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        setCopied(false);
        notify({
          tone: "warn",
          message: formatErrorMessage(err, "クリップボードへのコピーに失敗しました"),
        });
      };

      const clipboard = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
      if (!clipboard || typeof clipboard.writeText !== "function") {
        fail(new Error("この環境ではクリップボード操作に対応していません"));
        return;
      }

      let promise: Promise<void>;
      try {
        promise = Promise.resolve(clipboard.writeText(text));
      } catch (err) {
        fail(err);
        return;
      }

      void promise.then(
        () => {
          if (!mountedRef.current || genRef.current !== gen) return;
          setCopied(true);
          notify({ tone: "ok", message: successMsg });
          timerRef.current = setTimeout(() => {
            if (!mountedRef.current || genRef.current !== gen) return;
            setCopied(false);
            timerRef.current = null;
          }, 1800);
        },
        (err) => {
          fail(err);
        },
      );
    });
  };

  const handleCopyExchange = () => {
    performClipboardCopy(
      "exchange",
      exchangePreviewText,
      "出力内容をクリップボードへコピーしました",
      setCopiedExchange,
      setNamingNoticeTracked,
      exchangeCopyGenRef,
      exchangeCopyTimerRef,
    );
  };

  const handleCopyPolicyPack = () => {
    performClipboardCopy(
      "policy",
      policyPackExport.json,
      "運用方針パック JSON をコピーしました",
      setPolicyPackCopied,
      setPolicyNoticeTracked,
      policyCopyGenRef,
      policyCopyTimerRef,
    );
  };

  const triggerBlobDownload = (
    content: string,
    mime: string,
    filename: string,
    onSuccess: () => void,
    onFail: (msg: string) => void,
  ) => {
    let url: string | null = null;
    let link: HTMLAnchorElement | null = null;
    let downloaded = false;
    try {
      const blob = new Blob([content], { type: mime });
      url = URL.createObjectURL(blob);
      link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      downloaded = true;
    } catch (err) {
      if (url) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // Ignore revoke failure on error path.
        }
        url = null;
      }
      onFail(formatErrorMessage(err, `${filename} の保存に失敗しました`));
    } finally {
      if (link) {
        try {
          link.remove();
        } catch {
          link.parentNode?.removeChild(link);
        }
      }
    }
    if (downloaded && url) {
      const targetUrl = url;
      const timer = setTimeout(() => {
        blobTimersRef.current.delete(targetUrl);
        try {
          URL.revokeObjectURL(targetUrl);
        } catch {
          // Ignore delayed revoke error.
        }
      }, BLOB_REVOKE_DELAY_MS);
      blobTimersRef.current.set(targetUrl, timer);
      onSuccess();
    }
  };

  const handleDownloadExchange = () => {
    runLocked("download", "exchange", () => {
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
      triggerBlobDownload(
        content,
        mime,
        filename,
        () => setNamingNoticeTracked({ tone: "ok", message: `${filename} を保存しました` }),
        (msg) => setNamingNoticeTracked({ tone: "warn", message: msg }),
      );
    });
  };

  const handleDownloadPolicyPack = () => {
    runLocked("download", "policy", () => {
      triggerBlobDownload(
        policyPackExport.json,
        "application/json;charset=utf-8",
        "render-queue-policies.json",
        () =>
          setPolicyNoticeTracked({
            tone: policyPackExport.warning ? "warn" : "ok",
            message: policyPackExport.warning ?? "render-queue-policies.json を保存しました",
          }),
        (msg) => setPolicyNoticeTracked({ tone: "warn", message: msg }),
      );
    });
  };

  // File imports use generation tokens (not microtask locks) to discard stale async reads.
  const handleTemplateFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    const gen = templateReadGenRef.current + 1;
    templateReadGenRef.current = gen;
    const metaErr = validateJsonFileMeta(file);
    if (metaErr) {
      setImportJsonError(metaErr);
      setNamingNoticeTracked({ tone: "warn", message: metaErr });
      return;
    }
    try {
      const text = await file.text();
      if (!mountedRef.current || templateReadGenRef.current !== gen) return;
      if (utf8ByteLength(text) > MAX_JSON_BYTES) {
        const msg = "ファイル内容が上限（1 MiB）を超えています";
        setImportJsonError(msg);
        setNamingNoticeTracked({ tone: "warn", message: msg });
        return;
      }
      setImportJsonError(null);
      setImportJsonText(text);
      setNamingNoticeTracked({ tone: "ok", message: `「${file.name}」を読み込みました` });
    } catch {
      if (!mountedRef.current || templateReadGenRef.current !== gen) return;
      const msg = "ファイルの読み込みに失敗しました";
      setImportJsonError(msg);
      setNamingNoticeTracked({ tone: "warn", message: msg });
    }
  };

  const handlePolicyPackFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    const gen = policyReadGenRef.current + 1;
    policyReadGenRef.current = gen;
    const metaErr = validateJsonFileMeta(file);
    if (metaErr) {
      setPolicyImportError(metaErr);
      setPolicyNoticeTracked({ tone: "warn", message: metaErr });
      return;
    }
    try {
      const text = await file.text();
      if (!mountedRef.current || policyReadGenRef.current !== gen) return;
      if (utf8ByteLength(text) > MAX_JSON_BYTES) {
        const msg = "ファイル内容が上限（1 MiB）を超えています";
        setPolicyImportError(msg);
        setPolicyNoticeTracked({ tone: "warn", message: msg });
        return;
      }
      setPolicyImportError(null);
      setPolicyImportText(text);
      setPolicyNoticeTracked({ tone: "ok", message: `「${file.name}」を読み込みました` });
    } catch {
      if (!mountedRef.current || policyReadGenRef.current !== gen) return;
      const msg = "ファイルの読み込みに失敗しました";
      setPolicyImportError(msg);
      setPolicyNoticeTracked({ tone: "warn", message: msg });
    }
  };

  const handleImportTemplateJson = () => {
    templateReadGenRef.current += 1;
    runLocked("import", "template", () => {
      const safety = inspectJsonSafety(importJsonText, "template");
      if (!safety.ok) {
        setImportJsonError(safety.error);
        setNamingNoticeTracked({ tone: "warn", message: safety.error });
        return;
      }
      const res = parseAndApplyQueueTemplateImport(safety.cleanText, jobs, {
        duplicateMode: importMode,
        projectId,
        durationMs,
        layerCount,
      });
      if (!res.ok) {
        const msg = res.errorMessage ?? "構成テンプレートの取り込みに失敗しました";
        setImportJsonError(msg);
        setNamingNoticeTracked({ tone: "warn", message: msg });
        return;
      }
      const { added, updated, skipped, invalid, protectedCount } = res.summary;
      const warnParts = [...safety.warnings];
      if (added + updated === 0) {
        warnParts.push(
          `取り込める有効な構成が 0 件でした（スキップ ${skipped} / 無効 ${invalid}${protectedCount > 0 ? ` / 保護 ${protectedCount}` : ""}）`,
        );
        const msg = warnParts.join(" ／ ");
        setImportJsonError(msg);
        setNamingNoticeTracked({ tone: "warn", message: msg });
        return;
      }
      if (!commitWithHistory(res.jobs)) return;
      setJobPathDrafts({});
      setJobPathErrors({});
      setImportJsonError(null);
      setImportJsonText("");
      const summary = `構成取込完了: 追加 ${added} 件 / 更新 ${updated} 件 / スキップ ${skipped} 件 / 無効 ${invalid} 件${protectedCount > 0 ? `（保護 ${protectedCount} 件）` : ""}`;
      setNamingNoticeTracked({
        tone: warnParts.length > 0 ? "warn" : "ok",
        message: warnParts.length > 0 ? `${summary} ／ 警告: ${warnParts.join(" ／ ")}` : summary,
      });
    });
  };

  const handleRetryFailedClick = () => {
    runLocked("retryFailed", "queue", () => {
      try {
        if (onRetryFailed) {
          onRetryFailed();
          return;
        }
        actions.retryFailed();
      } catch (err) {
        setNamingNoticeTracked({
          tone: "warn",
          message: formatErrorMessage(err, "失敗ジョブの再実行に失敗しました"),
        });
      }
    });
  };

  const handleStartBatchClick = () => {
    runLocked("startBatch", "queue", () => {
      try {
        onStartBatch();
      } catch (err) {
        setNamingNoticeTracked({
          tone: "warn",
          message: formatErrorMessage(err, "バッチ書き出しの開始に失敗しました"),
        });
      }
    });
  };

  const handleCancelBatchClick = () => {
    runLocked("cancelBatch", "queue", () => {
      try {
        onCancelBatch();
      } catch (err) {
        setNamingNoticeTracked({
          tone: "warn",
          message: formatErrorMessage(err, "バッチ書き出しの中止に失敗しました"),
        });
      }
    });
  };

  const handleApplyNamingTemplate = () => {
    runLocked("applyNaming", "queue", () => {
      const err = validateSingleLineText(namingTemplate, {
        label: "一括命名ルール",
        required: true,
        maxLen: MAX_NAMING_TEMPLATE_LENGTH,
      });
      if (err) {
        setNamingError(err);
        setNamingNoticeTracked({ tone: "warn", message: err });
        return;
      }
      const result = applyBulkNamingTemplate(jobs, namingTemplate.replace(/\u3000/g, " ").trim(), {
        projectName: baseFileName,
      });
      if (result.rejectedReason === "empty_template") {
        const msg = "命名ルールを入力してから適用してください";
        setNamingError(msg);
        setNamingNoticeTracked({ tone: "warn", message: msg });
        return;
      }
      if (result.rejectedReason === "no_queued_jobs") {
        setNamingNoticeTracked({
          tone: "warn",
          message: "待機中のジョブがありません",
        });
        return;
      }
      if (!commitWithHistory(result.jobs)) return;
      setJobPathDrafts({});
      setJobPathErrors({});
      setNamingError(null);
      setLastValidNamingTemplate(namingTemplate);
      setNamingNoticeTracked({
        tone: "ok",
        message: `待機ジョブ ${result.appliedCount} 件の出力名を更新しました（重複は自動で連番化）`,
      });
    });
  };

  const handleInsertNamingToken = (token: string) => {
    runLocked("insertToken", token, () => {
      const trimmed = namingTemplate.trim();
      const candidate = trimmed ? `${trimmed}_${token}` : token;
      const err = validateSingleLineText(candidate, {
        label: "一括命名ルール",
        required: true,
        maxLen: MAX_NAMING_TEMPLATE_LENGTH,
      });
      if (err) {
        const msg =
          candidate.length > MAX_NAMING_TEMPLATE_LENGTH
            ? `一括命名ルールは ${MAX_NAMING_TEMPLATE_LENGTH} 文字以内のため「${token}」を追加できません（予定 ${candidate.length} 文字）`
            : err;
        setNamingError(msg);
        setNamingNoticeTracked({ tone: "warn", message: msg });
        return;
      }
      setNamingError(null);
      setNamingNoticeTracked(null);
      setNamingTemplate(candidate);
    });
  };

  const commitPoliciesChecked = (next: RenderQueuePolicy[]): boolean => {
    const prev = policies;
    setPolicies(next);
    const persisted = persistQueuePoliciesChecked(next);
    if (!persisted.ok) {
      setPolicies(prev);
      setPolicyNoticeTracked({ tone: "warn", message: persisted.error });
      return false;
    }
    return true;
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
    setLastValidNamingTemplate(config.namingTemplate);
    setNamingError(null);
    if (ALLOWED_QUEUE_STATUS_FILTERS.includes(config.statusFilter)) {
      setStatusFilter(config.statusFilter);
    }
    setPolicyPresetIds([...config.presetIds]);
    setPolicyNoticeTracked({ tone: "ok", message: `「${label}」の条件を適用しました` });
  };

  const handleSavePolicy = () => {
    runLocked("savePolicy", "policy", () => {
      const nameErr = validateSingleLineText(policyName, {
        label: "運用方針名",
        required: true,
        maxLen: MAX_POLICY_NAME_LENGTH,
      });
      const memoErr = validateSingleLineText(policyMemo, {
        label: "運用方針メモ",
        required: false,
        maxLen: MAX_POLICY_MEMO_LENGTH,
      });
      setPolicyNameError(nameErr);
      setPolicyMemoError(memoErr);
      if (nameErr || memoErr) {
        setPolicyNoticeTracked({
          tone: "warn",
          message: [nameErr, memoErr].filter(Boolean).join(" ／ "),
        });
        return;
      }

      const tplErr = validateSingleLineText(namingTemplate, {
        label: "一括命名ルール",
        required: false,
        maxLen: MAX_NAMING_TEMPLATE_LENGTH,
      });
      if (tplErr) {
        setNamingError(tplErr);
        setPolicyNoticeTracked({ tone: "warn", message: tplErr });
        return;
      }

      const result = saveCustomQueuePolicy(policies, {
        name: policyName.replace(/\u3000/g, " "),
        memo: policyMemo.replace(/\u3000/g, " "),
        config: {
          namingTemplate: namingTemplate.trim() || BULK_NAMING_DEFAULT_TEMPLATE,
          statusFilter,
          presetIds: currentPresetIds,
        },
      });
      if (!result.saved) {
        const msg = result.error ?? "運用方針を保存できませんでした";
        setPolicyNameError(msg);
        setPolicyNoticeTracked({ tone: "warn", message: msg });
        return;
      }
      if (!commitPoliciesChecked(result.policies)) {
        // Keep policyName/policyMemo drafts intact on persistence failure.
        return;
      }
      setPolicyName("");
      setPolicyMemo("");
      setPolicyNameError(null);
      setPolicyMemoError(null);
      setPolicyNoticeTracked({
        tone: "ok",
        message: `運用方針「${result.saved.name}」を保存しました`,
      });
    });
  };

  const handleTogglePolicyFavorite = (id: string) => {
    runLocked("toggleFavorite", id, () => {
      const next = toggleQueuePolicyFavorite(policies, id);
      commitPoliciesChecked(next);
    });
  };

  const handleDeletePolicy = (id: string, name: string) => {
    runLocked("deletePolicy", id, () => {
      const result = deleteCustomQueuePolicy(policies, id);
      if (!result.deleted) {
        setPolicyNoticeTracked({ tone: "warn", message: result.error ?? "削除できませんでした" });
        return;
      }
      if (!commitPoliciesChecked(result.policies)) return;
      setPolicyNoticeTracked({ tone: "ok", message: `「${name}」を削除しました` });
    });
  };

  const handleExpandPolicyPresets = (policy: RenderQueuePolicy) => {
    runLocked("expandPolicy", policy.id, () => {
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
      if (!commitWithHistory([...jobs, ...added])) return;
      applyPolicyConfig(policy.config, policy.name);
      setPolicyNoticeTracked({
        tone: "ok",
        message: `「${policy.name}」を適用し ${added.length} 件のジョブを追加しました`,
      });
    });
  };

  const handleImportPolicyPack = () => {
    policyReadGenRef.current += 1;
    runLocked("import", "policy", () => {
      const safety = inspectJsonSafety(policyImportText, "policy");
      if (!safety.ok) {
        setPolicyImportError(safety.error);
        setPolicyNoticeTracked({ tone: "warn", message: safety.error });
        return;
      }
      const result = importQueuePolicyPackJson(safety.cleanText, policies, policyDupPolicy);
      if (!result.ok) {
        const msg = result.error ?? "取り込みに失敗しました";
        setPolicyImportError(msg);
        setPolicyNoticeTracked({ tone: "warn", message: msg });
        return;
      }
      const warnParts = [...safety.warnings];
      if (result.imported + result.overwritten + result.renamed === 0) {
        warnParts.push(`取り込める運用方針が 0 件でした（省略 ${result.skipped} 件）`);
        const msg = warnParts.join(" ／ ");
        setPolicyImportError(msg);
        setPolicyNoticeTracked({ tone: "warn", message: msg });
        return;
      }
      if (!commitPoliciesChecked(result.policies)) return;
      setPolicyImportError(null);
      setPolicyImportText("");
      const summary = `取込完了: 追加 ${result.imported} / 上書 ${result.overwritten} / 改名 ${result.renamed} / 省略 ${result.skipped}`;
      setPolicyNoticeTracked({
        tone: warnParts.length > 0 ? "warn" : "ok",
        message: warnParts.length > 0 ? `${summary} ／ 警告: ${warnParts.join(" ／ ")}` : summary,
      });
    });
  };

  const handleTogglePolicyDrawer = (next: "compare" | "policies" | "share") => {
    runLocked("toggleDrawer", next, () => {
      const willOpen = policyDrawer !== next;
      trackDrawerOrder("policy", willOpen);
      setPolicyDrawer(willOpen ? next : null);
    });
  };

  const handleToggleExchange = () => {
    runLocked("toggleExchange", "queue", () => {
      const willOpen = !exchangeOpen;
      trackDrawerOrder("exchange", willOpen);
      setExchangeOpen(willOpen);
    });
  };

  const handleJobPathChange = (jobId: string, raw: string) => {
    skipBlurResetRef.current.delete(`jobPath:${jobId}`);
    const err = validateOutputPathDraft(raw);
    if (err) {
      setJobPathDrafts((prev) => ({ ...prev, [jobId]: raw }));
      setJobPathErrors((prev) => ({ ...prev, [jobId]: err }));
      return;
    }
    const next = updateRenderJobOutputPath(jobs, jobId, raw);
    if (!commitWithHistory(next)) {
      setJobPathDrafts((prev) => ({ ...prev, [jobId]: raw }));
      return;
    }
    // Clear draft on valid commit so Undo/Redo, bulk rename, and import remain visible.
    setJobPathDrafts((prev) => {
      if (!(jobId in prev)) return prev;
      const copy = { ...prev };
      delete copy[jobId];
      return copy;
    });
    setJobPathErrors((prev) => {
      if (!(jobId in prev)) return prev;
      const copy = { ...prev };
      delete copy[jobId];
      return copy;
    });
  };

  const revertJobPathDraft = (jobId: string) => {
    setJobPathDrafts((prev) => {
      if (!(jobId in prev)) return prev;
      const next = { ...prev };
      delete next[jobId];
      return next;
    });
    setJobPathErrors((prev) => {
      if (!(jobId in prev)) return prev;
      const next = { ...prev };
      delete next[jobId];
      return next;
    });
  };

  const makeDupKey = createUniqueKeyMaker();
  const makeWarnKey = createUniqueKeyMaker();
  const makePolicyKey = createUniqueKeyMaker();
  const makeDiffKey = createUniqueKeyMaker();
  const makeJobKey = createUniqueKeyMaker();

  const policyNameErrId = idFor("policy-name-err");
  const policyMemoErrId = idFor("policy-memo-err");
  const policySearchErrId = idFor("policy-search-err");
  const policyImportErrId = idFor("policy-import-err");
  const namingErrId = idFor("naming-err");
  const searchErrId = idFor("search-err");
  const importJsonErrId = idFor("import-json-err");

  return (
    <section
      ref={panelRef}
      aria-label="レンダーキュー管理"
      data-testid="render-queue-panel"
      onKeyDown={handlePanelKeyDown}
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
            aria-expanded={policyDrawer === "compare"}
            onKeyDown={guardInteractiveKeyDown}
            onClick={() => handleTogglePolicyDrawer("compare")}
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
            aria-expanded={policyDrawer === "policies"}
            onKeyDown={guardInteractiveKeyDown}
            onClick={() => handleTogglePolicyDrawer("policies")}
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
            aria-expanded={policyDrawer === "share"}
            onKeyDown={guardInteractiveKeyDown}
            onClick={() => handleTogglePolicyDrawer("share")}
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
          role={policyNotice.tone === "warn" ? "alert" : "status"}
          aria-live={policyNotice.tone === "warn" ? "assertive" : "polite"}
          data-testid="rq-policy-notice"
          className={`m-0 break-words text-[10px] leading-snug ${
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
                onKeyDown={guardInteractiveKeyDown}
                onClick={() =>
                  runLocked("captureSlot", "A", () => {
                    setSlotA(captureCurrentSlot());
                    setPolicyNoticeTracked({
                      tone: "ok",
                      message: "現在の構成を A案 に記録しました",
                    });
                  })
                }
                className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
              >
                A案に記録
              </button>
              <button
                type="button"
                data-testid="rq-capture-b-btn"
                onKeyDown={guardInteractiveKeyDown}
                onClick={() =>
                  runLocked("captureSlot", "B", () => {
                    setSlotB(captureCurrentSlot());
                    setPolicyNoticeTracked({
                      tone: "ok",
                      message: "現在の構成を B案 に記録しました",
                    });
                  })
                }
                className="h-[24px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
              >
                B案に記録
              </button>
              {slotA && (
                <button
                  type="button"
                  data-testid="rq-recall-a-btn"
                  onKeyDown={guardInteractiveKeyDown}
                  onClick={() =>
                    runLocked("recallSlot", "A", () => applyPolicyConfig(slotA.config, "A案"))
                  }
                  className="h-[24px] rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  A案を適用
                </button>
              )}
              {slotB && (
                <button
                  type="button"
                  data-testid="rq-recall-b-btn"
                  onKeyDown={guardInteractiveKeyDown}
                  onClick={() =>
                    runLocked("recallSlot", "B", () => applyPolicyConfig(slotB.config, "B案"))
                  }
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
                className="min-w-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1.5 text-[10px]"
              >
                <div className="flex flex-wrap items-center justify-between gap-1 font-semibold text-[var(--text-primary)]">
                  <span>{label}</span>
                  <span className="tabular-nums text-[var(--text-secondary)]">
                    {slot ? `${slot.capturedAt} 記録` : "未記録"}
                  </span>
                </div>
                {slot ? (
                  <p className="mt-1 mb-0 break-words tabular-nums text-[var(--text-secondary)]">
                    {slot.jobCount}件 / {formatByteSize(slot.estimatedBytes)} /{" "}
                    {QUEUE_STATUS_FILTER_LABELS[slot.config.statusFilter]}
                  </p>
                ) : (
                  <p className="mt-1 mb-0 break-words text-[var(--text-secondary)]">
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
                      key={makeDiffKey(item.key)}
                      className={`border-b border-[var(--border-subtle)] last:border-b-0 ${
                        item.changed ? "bg-[var(--accent-tint)]" : ""
                      }`}
                    >
                      <td className="break-words px-2 py-1 font-medium text-[var(--text-primary)]">
                        {item.label}
                      </td>
                      <td className="break-words px-2 py-1 text-[var(--text-secondary)]">
                        {item.valueA}
                      </td>
                      <td className="break-words px-2 py-1 font-medium text-[var(--text-primary)]">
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
              aria-invalid={policyNameError ? "true" : undefined}
              aria-describedby={policyNameError ? policyNameErrId : undefined}
              data-testid="rq-policy-name-input"
              placeholder="運用方針名（例: 春キャンペーン納品）"
              value={policyName}
              onChange={(e) => {
                skipBlurResetRef.current.delete("policyName");
                const val = e.target.value;
                setPolicyName(val);
                if (policyNameError) {
                  setPolicyNameError(
                    validateSingleLineText(val, {
                      label: "運用方針名",
                      required: true,
                      maxLen: MAX_POLICY_NAME_LENGTH,
                    }),
                  );
                }
              }}
              onKeyDown={(e) => {
                if (isImeComposingKeyEvent(e)) {
                  if (
                    e.key === "Enter" ||
                    e.key === "Escape" ||
                    e.key === "Delete" ||
                    e.key === "Backspace"
                  ) {
                    e.stopPropagation();
                  }
                  return;
                }
                if (e.repeat) {
                  if (e.key === "Enter" || e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                  }
                  return;
                }
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleSavePolicy();
                } else if (e.key === "Escape") {
                  if (policyName.length > 0 || policyNameError) {
                    e.preventDefault();
                    e.stopPropagation();
                    skipBlurResetRef.current.add("policyName");
                    setPolicyName("");
                    setPolicyNameError(null);
                  }
                }
              }}
              onBlur={() => {
                if (skipBlurResetRef.current.delete("policyName")) return;
                if (policyName.length > 0) {
                  setPolicyNameError(
                    validateSingleLineText(policyName, {
                      label: "運用方針名",
                      required: true,
                      maxLen: MAX_POLICY_NAME_LENGTH,
                    }),
                  );
                }
              }}
              className={`h-[26px] min-w-[140px] flex-1 rounded-[2px] border bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:outline-none ${
                policyNameError
                  ? "border-[var(--btn-danger-border)] focus:border-[var(--btn-danger-border)]"
                  : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
              }`}
            />
            <input
              type="text"
              aria-label="運用方針メモ"
              aria-invalid={policyMemoError ? "true" : undefined}
              aria-describedby={policyMemoError ? policyMemoErrId : undefined}
              data-testid="rq-policy-memo-input"
              placeholder="メモ（任意）"
              value={policyMemo}
              onChange={(e) => {
                skipBlurResetRef.current.delete("policyMemo");
                const val = e.target.value;
                setPolicyMemo(val);
                if (policyMemoError) {
                  setPolicyMemoError(
                    validateSingleLineText(val, {
                      label: "運用方針メモ",
                      required: false,
                      maxLen: MAX_POLICY_MEMO_LENGTH,
                    }),
                  );
                }
              }}
              onKeyDown={(e) => {
                if (isImeComposingKeyEvent(e)) {
                  if (
                    e.key === "Enter" ||
                    e.key === "Escape" ||
                    e.key === "Delete" ||
                    e.key === "Backspace"
                  ) {
                    e.stopPropagation();
                  }
                  return;
                }
                if (e.repeat) {
                  if (e.key === "Enter" || e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                  }
                  return;
                }
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleSavePolicy();
                } else if (e.key === "Escape") {
                  if (policyMemo.length > 0 || policyMemoError) {
                    e.preventDefault();
                    e.stopPropagation();
                    skipBlurResetRef.current.add("policyMemo");
                    setPolicyMemo("");
                    setPolicyMemoError(null);
                  }
                }
              }}
              onBlur={() => {
                if (skipBlurResetRef.current.delete("policyMemo")) return;
                setPolicyMemoError(
                  validateSingleLineText(policyMemo, {
                    label: "運用方針メモ",
                    required: false,
                    maxLen: MAX_POLICY_MEMO_LENGTH,
                  }),
                );
              }}
              className={`h-[26px] min-w-[120px] flex-1 rounded-[2px] border bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:outline-none ${
                policyMemoError
                  ? "border-[var(--btn-danger-border)] focus:border-[var(--btn-danger-border)]"
                  : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
              }`}
            />
            <button
              type="button"
              data-testid="rq-policy-save-btn"
              onKeyDown={guardInteractiveKeyDown}
              onClick={handleSavePolicy}
              className="h-[26px] shrink-0 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              現在設定を保存
            </button>
          </div>
          {policyNameError && (
            <p
              id={policyNameErrId}
              role="alert"
              aria-live="assertive"
              className="m-0 break-words text-[10px] text-[var(--btn-danger-fg)]"
            >
              {policyNameError}
            </p>
          )}
          {policyMemoError && (
            <p
              id={policyMemoErrId}
              role="alert"
              aria-live="assertive"
              className="m-0 break-words text-[10px] text-[var(--btn-danger-fg)]"
            >
              {policyMemoError}
            </p>
          )}

          <div className="relative">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--text-secondary)]" />
            <input
              type="search"
              aria-label="運用方針を検索"
              aria-invalid={policySearchError ? "true" : undefined}
              aria-describedby={policySearchError ? policySearchErrId : undefined}
              data-testid="rq-policy-search-input"
              placeholder="運用方針名・メモで検索"
              value={policySearch}
              onChange={(e) => {
                const val = e.target.value;
                setPolicySearch(val);
                setPolicySearchError(
                  hasControlChar(val) ? "検索語に制御文字は使用できません" : null,
                );
              }}
              onKeyDown={(e) => {
                if (isImeComposingKeyEvent(e)) {
                  if (
                    e.key === "Enter" ||
                    e.key === "Escape" ||
                    e.key === "Delete" ||
                    e.key === "Backspace"
                  ) {
                    e.stopPropagation();
                  }
                  return;
                }
                if (e.repeat && (e.key === "Enter" || e.key === "Escape")) {
                  e.preventDefault();
                  e.stopPropagation();
                  return;
                }
                if (e.key === "Escape" && (policySearch.length > 0 || policySearchError)) {
                  e.preventDefault();
                  e.stopPropagation();
                  setPolicySearch("");
                  setPolicySearchError(null);
                }
              }}
              className={`h-[24px] w-full rounded-[2px] border bg-[var(--bg-panel)] pl-6 pr-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:outline-none ${
                policySearchError
                  ? "border-[var(--btn-danger-border)] focus:border-[var(--btn-danger-border)]"
                  : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
              }`}
            />
          </div>
          {policySearchError && (
            <p
              id={policySearchErrId}
              role="alert"
              aria-live="assertive"
              className="m-0 break-words text-[10px] text-[var(--btn-danger-fg)]"
            >
              {policySearchError}
            </p>
          )}

          <div className="max-h-[210px] space-y-1 overflow-y-auto pr-0.5">
            {visiblePolicies.length === 0 ? (
              <p className="m-0 rounded-[2px] border border-dashed border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-3 text-center text-[10px] text-[var(--text-secondary)]">
                該当する運用方針はありません
              </p>
            ) : (
              visiblePolicies.map((policy) => (
                <div
                  key={makePolicyKey(policy.id)}
                  data-testid={`rq-policy-item-${policy.name}`}
                  className="flex flex-wrap items-center justify-between gap-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1.5"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1">
                      <button
                        type="button"
                        aria-label={`${policy.name} をお気に入り切替`}
                        data-testid={`rq-policy-star-${policy.name}`}
                        onKeyDown={guardInteractiveKeyDown}
                        onClick={() => handleTogglePolicyFavorite(policy.id)}
                        className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] ${
                          policy.favorite
                            ? "text-[var(--status-warn)]"
                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        <Star className={`h-3 w-3 ${policy.favorite ? "fill-current" : ""}`} />
                      </button>
                      <span className="min-w-0 break-words text-[11px] font-semibold text-[var(--text-primary)]">
                        {policy.name}
                      </span>
                      {policy.builtin && (
                        <span className="shrink-0 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0.5 text-[10px] text-[var(--text-secondary)]">
                          既定
                        </span>
                      )}
                    </div>
                    <p className="m-0 break-words text-[10px] leading-snug text-[var(--text-secondary)]">
                      {policy.memo ||
                        policy.config.presetIds
                          .map((id) => DELIVER_PRESET_SHORT_LABELS[id])
                          .join("・")}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-1">
                    <button
                      type="button"
                      onKeyDown={guardInteractiveKeyDown}
                      onClick={() =>
                        runLocked("applyPolicy", policy.id, () =>
                          applyPolicyConfig(policy.config, policy.name),
                        )
                      }
                      className="h-[22px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
                    >
                      条件適用
                    </button>
                    <button
                      type="button"
                      disabled={isRunning}
                      onKeyDown={guardInteractiveKeyDown}
                      onClick={() => handleExpandPolicyPresets(policy)}
                      className={`h-[22px] rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLASS}`}
                    >
                      キュー展開
                    </button>
                    {!policy.builtin && (
                      <button
                        type="button"
                        aria-label={`${policy.name} を削除`}
                        onKeyDown={guardInteractiveKeyDown}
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
              className="m-0 break-words rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2 py-1 text-[10px] text-[var(--tone-amber-fg)]"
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
                onKeyDown={guardInteractiveKeyDown}
                onClick={handleCopyPolicyPack}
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
                onKeyDown={guardInteractiveKeyDown}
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
            className="m-0 max-h-[96px] overflow-auto whitespace-pre-wrap break-words rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-2 font-mono text-[10px] leading-relaxed text-[var(--text-primary)]"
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
                  onKeyDown={guardInteractiveKeyDown}
                  onClick={() => policyFileInputRef.current?.click()}
                  className="inline-flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] hover:border-[var(--accent-focus)]"
                >
                  <Upload className="h-3 w-3" />
                  <span>ファイル読込</span>
                </button>
                <button
                  type="button"
                  data-testid="rq-policy-import-btn"
                  onKeyDown={guardInteractiveKeyDown}
                  onClick={handleImportPolicyPack}
                  className="h-[24px] rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  パック取込
                </button>
              </div>
            </div>
            <textarea
              aria-label="取り込む運用方針パック JSON"
              aria-invalid={policyImportError ? "true" : undefined}
              aria-describedby={policyImportError ? policyImportErrId : undefined}
              data-testid="rq-policy-import-textarea"
              value={policyImportText}
              onChange={(e) => {
                policyReadGenRef.current += 1;
                setPolicyImportText(e.target.value);
                if (policyImportError) setPolicyImportError(null);
              }}
              onKeyDown={(e) => {
                if (isImeComposingKeyEvent(e)) {
                  if (
                    e.key === "Enter" ||
                    e.key === "Escape" ||
                    e.key === "Delete" ||
                    e.key === "Backspace"
                  ) {
                    e.stopPropagation();
                  }
                  return;
                }
                if (e.repeat && e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  return;
                }
                if (e.key === "Escape" && (policyImportText.length > 0 || policyImportError)) {
                  e.preventDefault();
                  e.stopPropagation();
                  setPolicyImportText("");
                  setPolicyImportError(null);
                }
              }}
              placeholder="共有された運用方針パック JSON を貼り付けてください"
              className={`h-[60px] w-full resize-none rounded-[2px] border bg-[var(--bg-panel)] p-2 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:outline-none ${
                policyImportError
                  ? "border-[var(--btn-danger-border)] focus:border-[var(--btn-danger-border)]"
                  : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
              }`}
            />
            {policyImportError && (
              <p
                id={policyImportErrId}
                role="alert"
                aria-live="assertive"
                className="m-0 break-words text-[10px] text-[var(--btn-danger-fg)]"
              >
                {policyImportError}
              </p>
            )}
          </div>
        </div>
      )}

      {/* Quick-add studio delivery preset strip */}
      <div className="space-y-1.5" data-testid="render-queue-preset-strip">
        <div className="flex flex-wrap items-center justify-between gap-1">
          <span className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-secondary)]">
            <Layers className="h-3.5 w-3.5 shrink-0 text-[var(--accent-focus)]" />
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
              onKeyDown={guardInteractiveKeyDown}
              onClick={() => runLocked("addPreset", preset.id, () => actions.addPreset(preset.id))}
              className={`inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLASS}`}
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
          <span className="flex items-center gap-1 text-[11px] font-medium text-[var(--text-secondary)]">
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
                onKeyDown={guardInteractiveKeyDown}
                onClick={() => handleInsertNamingToken(item.token)}
                className={`rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLASS}`}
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
            aria-invalid={namingError ? "true" : undefined}
            aria-describedby={namingError ? namingErrId : undefined}
            data-testid="render-queue-naming-input"
            disabled={isRunning}
            value={namingTemplate}
            onChange={(e) => {
              skipBlurResetRef.current.delete("namingTemplate");
              const val = e.target.value;
              setNamingNoticeTracked(null);
              setNamingTemplate(val);
              setNamingError(
                validateSingleLineText(val, {
                  label: "一括命名ルール",
                  required: true,
                  maxLen: MAX_NAMING_TEMPLATE_LENGTH,
                }),
              );
            }}
            onKeyDown={(e) => {
              if (isImeComposingKeyEvent(e)) {
                if (
                  e.key === "Enter" ||
                  e.key === "Escape" ||
                  e.key === "Delete" ||
                  e.key === "Backspace"
                ) {
                  e.stopPropagation();
                }
                return;
              }
              if (e.repeat) {
                if (e.key === "Enter" || e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                }
                return;
              }
              if (e.key === "Enter") {
                e.preventDefault();
                handleApplyNamingTemplate();
              } else if (e.key === "Escape") {
                if (namingTemplate !== lastValidNamingTemplate || namingError) {
                  e.preventDefault();
                  e.stopPropagation();
                  skipBlurResetRef.current.add("namingTemplate");
                  setNamingTemplate(lastValidNamingTemplate);
                  setNamingError(null);
                }
              }
            }}
            onBlur={() => {
              if (skipBlurResetRef.current.delete("namingTemplate")) return;
              const err = validateSingleLineText(namingTemplate, {
                label: "一括命名ルール",
                required: true,
                maxLen: MAX_NAMING_TEMPLATE_LENGTH,
              });
              if (err) {
                setNamingError(err);
              } else {
                setLastValidNamingTemplate(namingTemplate);
              }
            }}
            placeholder="{project}_{preset}_{date}"
            className={`h-[26px] min-w-[140px] flex-1 rounded-[3px] border bg-[var(--bg-panel)] px-2 font-mono text-[11px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-secondary)] ${DISABLED_CONTROL_CLASS} ${
              namingError
                ? "border-[var(--btn-danger-border)] focus:border-[var(--btn-danger-border)]"
                : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
            }`}
          />
          <button
            type="button"
            data-testid="render-queue-apply-naming-btn"
            disabled={isRunning || totals.queuedCount === 0}
            onKeyDown={guardInteractiveKeyDown}
            onClick={handleApplyNamingTemplate}
            className={`inline-flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[3px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLASS}`}
          >
            <Wand2 className="h-3 w-3 shrink-0 text-[var(--accent-focus)]" />
            <span>待機ジョブへ一括適用</span>
          </button>
        </div>
        {namingError && (
          <p
            id={namingErrId}
            role="alert"
            aria-live="assertive"
            className="m-0 break-words text-[10px] text-[var(--btn-danger-fg)]"
          >
            {namingError}
          </p>
        )}
        {namingNotice && (
          <p
            role={namingNotice.tone === "warn" ? "alert" : "status"}
            aria-live={namingNotice.tone === "warn" ? "assertive" : "polite"}
            data-testid="render-queue-naming-notice"
            className={`m-0 break-words text-[10px] leading-snug ${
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
          aria-live="assertive"
          data-testid="render-queue-duplicate-warning"
          className="space-y-1 rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2.5 py-2 text-[10px] text-[var(--tone-amber-fg)]"
        >
          <div className="flex items-center gap-1.5 font-semibold">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>出力ファイル名の重複を検出しました</span>
          </div>
          <ul className="m-0 list-disc space-y-0.5 pl-4 text-[10px] text-[var(--text-primary)]">
            {duplicateWarnings.map((warning) => (
              <li key={makeWarnKey(warning.normalizedPath)} className="break-words">
                {warning.message}
              </li>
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
          <div className="relative min-w-[140px] flex-1">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-[var(--text-secondary)]" />
            <input
              type="search"
              data-testid="render-queue-search-input"
              aria-label="書き出し予定を検索"
              aria-invalid={searchError ? "true" : undefined}
              aria-describedby={searchError ? searchErrId : undefined}
              placeholder="出力名・プリセット・形式で検索"
              value={searchQuery}
              onChange={(e) => {
                const val = e.target.value;
                setSearchQuery(val);
                setSearchError(hasControlChar(val) ? "検索語に制御文字は使用できません" : null);
              }}
              onKeyDown={(e) => {
                if (isImeComposingKeyEvent(e)) {
                  if (
                    e.key === "Enter" ||
                    e.key === "Escape" ||
                    e.key === "Delete" ||
                    e.key === "Backspace"
                  ) {
                    e.stopPropagation();
                  }
                  return;
                }
                if (e.repeat && (e.key === "Enter" || e.key === "Escape")) {
                  e.preventDefault();
                  e.stopPropagation();
                  return;
                }
                if (e.key === "Escape" && (searchQuery.length > 0 || searchError)) {
                  e.preventDefault();
                  e.stopPropagation();
                  setSearchQuery("");
                  setSearchError(null);
                }
              }}
              className={`h-[24px] w-full rounded-[2px] border bg-[var(--bg-panel)] pl-6 pr-2 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:outline-none ${
                searchError
                  ? "border-[var(--btn-danger-border)] focus:border-[var(--btn-danger-border)]"
                  : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
              }`}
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
                  onKeyDown={guardInteractiveKeyDown}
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

          <div className="flex flex-wrap items-center gap-1">
            {visibleJobs.length > 0 && (
              <button
                type="button"
                data-testid="render-queue-select-all-btn"
                onKeyDown={guardInteractiveKeyDown}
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
              onKeyDown={guardInteractiveKeyDown}
              onClick={handleUndo}
              aria-label="待機一覧を元に戻す"
              title="待機一覧を元に戻す"
              className={`flex h-[24px] w-[24px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLASS}`}
            >
              <Undo2 className="h-3 w-3" />
            </button>
            <button
              type="button"
              data-testid="render-queue-redo-btn"
              disabled={historyFuture.length === 0}
              onKeyDown={guardInteractiveKeyDown}
              onClick={handleRedo}
              aria-label="待機一覧をやり直す"
              title="待機一覧をやり直す"
              className={`flex h-[24px] w-[24px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLASS}`}
            >
              <Redo2 className="h-3 w-3" />
            </button>
            <button
              type="button"
              data-testid="render-queue-exchange-toggle-btn"
              aria-pressed={exchangeOpen}
              onKeyDown={guardInteractiveKeyDown}
              onClick={handleToggleExchange}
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
        {searchError && (
          <p
            id={searchErrId}
            role="alert"
            aria-live="assertive"
            className="m-0 break-words text-[10px] text-[var(--btn-danger-fg)]"
          >
            {searchError}
          </p>
        )}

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
                  onKeyDown={guardInteractiveKeyDown}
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
                  onKeyDown={guardInteractiveKeyDown}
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
                      onKeyDown={guardInteractiveKeyDown}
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
                      onKeyDown={guardInteractiveKeyDown}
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
                      onKeyDown={guardInteractiveKeyDown}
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
                      onKeyDown={guardInteractiveKeyDown}
                      onClick={handleCopyExchange}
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
                      onKeyDown={guardInteractiveKeyDown}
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
                  onKeyDown={guardInteractiveKeyDown}
                  onClick={() => {
                    trackDrawerOrder("exchange", false);
                    setExchangeOpen(false);
                  }}
                  className="flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            </div>

            {exchangeTab === "export" ? (
              <pre
                data-testid="render-queue-exchange-preview"
                className="max-h-[110px] w-full overflow-auto whitespace-pre-wrap break-words rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 font-mono text-[10px] leading-snug text-[var(--text-primary)]"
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
                      onKeyDown={guardInteractiveKeyDown}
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
                    onKeyDown={guardInteractiveKeyDown}
                    onClick={handleImportTemplateJson}
                    className={`inline-flex h-[24px] items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2.5 text-[10px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${DISABLED_CONTROL_CLASS}`}
                  >
                    <Upload className="h-3 w-3 text-[var(--accent-focus)]" />
                    <span>構成を取り込む</span>
                  </button>
                </div>
                <textarea
                  aria-label="取り込む構成テンプレート JSON"
                  aria-invalid={importJsonError ? "true" : undefined}
                  aria-describedby={importJsonError ? importJsonErrId : undefined}
                  data-testid="render-queue-import-textarea"
                  value={importJsonText}
                  onChange={(e) => {
                    templateReadGenRef.current += 1;
                    setImportJsonText(e.target.value);
                    if (importJsonError) setImportJsonError(null);
                  }}
                  onKeyDown={(e) => {
                    if (isImeComposingKeyEvent(e)) {
                      if (
                        e.key === "Enter" ||
                        e.key === "Escape" ||
                        e.key === "Delete" ||
                        e.key === "Backspace"
                      ) {
                        e.stopPropagation();
                      }
                      return;
                    }
                    if (e.repeat && e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      return;
                    }
                    if (e.key === "Escape" && (importJsonText.length > 0 || importJsonError)) {
                      e.preventDefault();
                      e.stopPropagation();
                      setImportJsonText("");
                      setImportJsonError(null);
                    }
                  }}
                  placeholder="書き出した構成テンプレート JSON を貼り付けるか、「JSON ファイル選択」から読み込んでください"
                  className={`h-[68px] w-full resize-none rounded-[2px] border bg-[var(--bg-canvas)] p-2 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:outline-none ${
                    importJsonError
                      ? "border-[var(--btn-danger-border)] focus:border-[var(--btn-danger-border)]"
                      : "border-[var(--border-default)] focus:border-[var(--accent-focus)]"
                  }`}
                />
                {importJsonError && (
                  <p
                    id={importJsonErrId}
                    role="alert"
                    aria-live="assertive"
                    className="m-0 break-words text-[10px] text-[var(--btn-danger-fg)]"
                  >
                    {importJsonError}
                  </p>
                )}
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
                onKeyDown={guardInteractiveKeyDown}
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
                onKeyDown={guardInteractiveKeyDown}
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
                onKeyDown={guardInteractiveKeyDown}
                onClick={handleBulkDuplicate}
                className="inline-flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 text-[10px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Copy className="h-3 w-3" />
                <span>一括複製</span>
              </button>
              <button
                type="button"
                data-testid="render-queue-bulk-delete-btn"
                onKeyDown={guardInteractiveKeyDown}
                onClick={handleBulkRemove}
                className="inline-flex h-[22px] items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] px-2 text-[10px] font-medium text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)]"
              >
                <Trash2 className="h-3 w-3" />
                <span>一括削除</span>
              </button>
              <button
                type="button"
                data-testid="render-queue-clear-selection-btn"
                onKeyDown={guardInteractiveKeyDown}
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
            className="rounded-[3px] border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-5 text-center text-[11px] text-[var(--text-secondary)]"
          >
            <p className="m-0 font-medium text-[var(--text-primary)]">
              レンダーキューにジョブがありません
            </p>
            <p className="mt-1 mb-0 break-words text-[10px] text-[var(--text-secondary)]">
              上の納品プリセット、または「静止画」「動画」タブの「キューへ追加」から複数形式を登録して一括書き出しできます。
            </p>
          </div>
        ) : visibleJobs.length === 0 ? (
          <div
            data-testid="render-queue-filter-empty"
            className="rounded-[3px] border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)] px-3 py-4 text-center text-[11px] text-[var(--text-secondary)]"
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
            const pathDraft = job.id in jobPathDrafts ? jobPathDrafts[job.id] : job.outputPath;
            const pathErr = jobPathErrors[job.id] ?? null;
            const pathErrId = idFor(`job-path-err-${makeDupKey(job.id)}`);

            return (
              <div
                key={makeJobKey(job.id)}
                data-testid={`render-queue-job-${job.id}`}
                data-job-preset={job.presetId}
                data-job-status={job.status}
                className={`space-y-1.5 rounded-[3px] border p-2 ${
                  isSelected
                    ? "border-[var(--accent-focus)] bg-[var(--bg-surface)]"
                    : isDuplicate
                      ? "border-[var(--tone-amber-border)] bg-[var(--bg-surface)]"
                      : job.status === "failed"
                        ? "border-[var(--btn-danger-border)] bg-[var(--bg-surface)]"
                        : job.status === "running"
                          ? "border-[var(--accent-focus)] bg-[var(--bg-surface)]"
                          : "border-[var(--border-default)] bg-[var(--bg-surface)]"
                }`}
              >
                {/* Row 1: checkbox + status badge + title + reorder/delete actions */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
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
                    <span className="min-w-0 break-words text-[11px] font-medium text-[var(--text-primary)]">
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
                      onKeyDown={guardInteractiveKeyDown}
                      onClick={() =>
                        runLocked("duplicateJob", job.id, () => actions.duplicateJob(job.id))
                      }
                      className={`flex h-5 items-center gap-0.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLASS}`}
                    >
                      <Copy className="h-2.5 w-2.5" />
                      <span>複製</span>
                    </button>
                    <button
                      type="button"
                      aria-label={`${job.label} を上へ移動`}
                      data-testid={`render-queue-move-up-${job.id}`}
                      disabled={isRunning || idx === 0}
                      onKeyDown={guardInteractiveKeyDown}
                      onClick={() =>
                        runLocked("moveUp", job.id, () => actions.moveJob(job.id, "up"))
                      }
                      className={`flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLASS}`}
                    >
                      <ArrowUp className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      aria-label={`${job.label} を下へ移動`}
                      data-testid={`render-queue-move-down-${job.id}`}
                      disabled={isRunning || idx === jobs.length - 1}
                      onKeyDown={guardInteractiveKeyDown}
                      onClick={() =>
                        runLocked("moveDown", job.id, () => actions.moveJob(job.id, "down"))
                      }
                      className={`flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLASS}`}
                    >
                      <ArrowDown className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      aria-label={`${job.label} をキューから削除`}
                      data-testid={`render-queue-remove-${job.id}`}
                      disabled={isJobRunning}
                      onKeyDown={guardInteractiveKeyDown}
                      onClick={() =>
                        runLocked("removeJob", job.id, () => actions.removeJob(job.id))
                      }
                      className={`flex h-5 w-5 items-center justify-center rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--btn-danger-border)] hover:bg-[var(--btn-danger-bg)] hover:text-[var(--btn-danger-fg)] ${DISABLED_CONTROL_CLASS}`}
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
                    className={`h-[22px] max-w-[148px] rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)] outline-none focus:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLASS}`}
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
                    className={`h-[22px] rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1.5 text-[10px] text-[var(--select-fg)] outline-none focus:border-[var(--accent-focus)] ${DISABLED_CONTROL_CLASS}`}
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
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="shrink-0 text-[10px] text-[var(--text-secondary)]">
                      出力名
                    </span>
                    <input
                      type="text"
                      aria-label={`出力ファイル名 (${job.label})`}
                      aria-invalid={pathErr ? "true" : undefined}
                      aria-describedby={pathErr ? pathErrId : undefined}
                      data-testid={`render-queue-path-input-${job.id}`}
                      disabled={isRunning}
                      value={pathDraft}
                      onChange={(e) => handleJobPathChange(job.id, e.target.value)}
                      onKeyDown={(e) => {
                        if (isImeComposingKeyEvent(e)) {
                          if (
                            e.key === "Enter" ||
                            e.key === "Escape" ||
                            e.key === "Delete" ||
                            e.key === "Backspace"
                          ) {
                            e.stopPropagation();
                          }
                          return;
                        }
                        if (e.repeat && (e.key === "Enter" || e.key === "Escape")) {
                          e.preventDefault();
                          e.stopPropagation();
                          return;
                        }
                        if (e.key === "Escape") {
                          if (job.id in jobPathDrafts || job.id in jobPathErrors) {
                            e.preventDefault();
                            e.stopPropagation();
                            skipBlurResetRef.current.add(`jobPath:${job.id}`);
                            revertJobPathDraft(job.id);
                          }
                        }
                      }}
                      onBlur={() => {
                        if (skipBlurResetRef.current.delete(`jobPath:${job.id}`)) return;
                        if (jobPathErrors[job.id]) {
                          revertJobPathDraft(job.id);
                        }
                      }}
                      className={`min-w-[140px] flex-1 rounded-[2px] border px-2 py-0.5 font-mono text-[10px] text-[var(--text-primary)] outline-none ${DISABLED_CONTROL_CLASS} ${
                        pathErr
                          ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] focus:border-[var(--btn-danger-border)]"
                          : isDuplicate
                            ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] focus:border-[var(--tone-amber-border)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-panel)] focus:border-[var(--accent-focus)]"
                      }`}
                    />
                  </div>
                  {pathErr && (
                    <p
                      id={pathErrId}
                      role="alert"
                      aria-live="assertive"
                      className="m-0 break-words text-[10px] text-[var(--btn-danger-fg)]"
                    >
                      {pathErr}
                    </p>
                  )}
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
                    role="alert"
                    data-testid={`render-queue-error-${job.id}`}
                    className="m-0 break-words rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--toast-error-bg)] px-2 py-1 text-[10px] leading-snug text-[var(--btn-danger-fg)]"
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
                      onKeyDown={guardInteractiveKeyDown}
                      onClick={handleRetryFailedClick}
                      className={`inline-flex items-center gap-1 rounded-[3px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-2.5 py-1 text-[10px] font-semibold text-[var(--tone-amber-fg)] hover:bg-[var(--tone-amber-bg-hover)] ${DISABLED_CONTROL_CLASS}`}
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>失敗分を再実行 ({totals.failedCount})</span>
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="render-queue-clear-completed-btn"
                    disabled={isRunning || totals.completedCount === 0}
                    onKeyDown={guardInteractiveKeyDown}
                    onClick={() =>
                      runLocked("clearCompleted", "queue", () => actions.clearCompleted())
                    }
                    className={`inline-flex items-center gap-1 rounded-[3px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_CONTROL_CLASS}`}
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>完了を消去</span>
                  </button>
                </div>
              )}

              {!hidePrimaryStartButton && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {isRunning && (
                    <button
                      type="button"
                      data-testid="render-queue-cancel-btn"
                      onKeyDown={guardInteractiveKeyDown}
                      onClick={handleCancelBatchClick}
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
                    onKeyDown={guardInteractiveKeyDown}
                    onClick={handleStartBatchClick}
                    className={`inline-flex items-center gap-1 rounded-[3px] border border-transparent bg-[var(--accent-focus)] px-3 py-1 text-[11px] font-semibold text-[var(--accent-on-solid)] enabled:hover:ring-1 enabled:hover:ring-inset enabled:hover:ring-[var(--text-primary)] ${DISABLED_CONTROL_CLASS}`}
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
    </section>
  );
}
