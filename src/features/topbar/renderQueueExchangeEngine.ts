import { formatByteSize } from "./exportEstimator";
import {
  computeQueueTotals,
  createPresetRenderJob,
  DELIVER_PRESETS,
  type DeliverPresetId,
  duplicateRenderJob,
  estimateJobRenderSeconds,
  formatEstimatedRenderDuration,
  getDeliverPreset,
  type RenderJobPresetId,
  type RenderJobStatus,
  type RenderQueueFormat,
  type RenderQueueJob,
  renderFormatLabel,
  updateRenderJobFormat,
  updateRenderJobPreset,
} from "./renderQueueEngine";

export const RENDER_QUEUE_TEMPLATE_SCHEMA = "shitateya.render-queue-template.v1" as const;

export type RenderQueueStatusFilter = "all" | "queued" | "completed" | "failed";
export type QueueImportDuplicateMode = "skip" | "overwrite" | "rename";

export interface RenderQueueBatchResult {
  readonly jobs: RenderQueueJob[];
  readonly affectedCount: number;
  readonly protectedCount: number;
}

export interface RenderQueueTemplateItem {
  label: string;
  presetId: RenderJobPresetId;
  format: RenderQueueFormat;
  outputPath: string;
  width: number;
  height: number;
  fps: number;
  qualityPreset: RenderQueueJob["qualityPreset"];
  loudnessLufs: number | null;
  durationMs: number;
  aspectPresetId?: RenderQueueJob["aspectPresetId"];
  mixPreset?: RenderQueueJob["mixPreset"];
  includeSubtitles?: boolean;
  customBitrateKbps?: number | null;
  imageQuality?: number | null;
  avifSpeed?: number | null;
}

export interface RenderQueueTemplateDocument {
  schema: typeof RENDER_QUEUE_TEMPLATE_SCHEMA;
  exportedAtIso: string;
  jobs: RenderQueueTemplateItem[];
}

export interface QueueImportSummary {
  readonly added: number;
  readonly updated: number;
  readonly skipped: number;
  readonly invalid: number;
  readonly protectedCount: number;
}

export interface QueueImportResult {
  readonly ok: boolean;
  readonly errorMessage: string | null;
  readonly jobs: RenderQueueJob[];
  readonly summary: QueueImportSummary;
}

const VALID_PRESET_IDS = new Set<string>(["custom", ...DELIVER_PRESETS.map((preset) => preset.id)]);

const VALID_FORMATS = new Set<RenderQueueFormat>([
  "mp4_h264",
  "webm_vp9",
  "png",
  "jpeg",
  "webp",
  "avif",
  "audio_aac",
]);

const VALID_QUALITY_PRESETS = new Set<string>(["lightweight", "sns_standard", "high"]);

const STATUS_LABELS_JA: Record<RenderJobStatus, string> = {
  queued: "待機中",
  running: "書き出し中",
  completed: "完了",
  failed: "失敗",
  cancelled: "中止",
};

export function sanitizeQueueText(raw: string): string {
  // Replace control characters (including CR/LF/NUL/tabs) safely
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      out += " ";
    } else {
      out += raw[i];
    }
  }
  return out.replace(/\s+/g, " ").trim();
}

export function sanitizeOutputPath(raw: string): string {
  const cleaned = sanitizeQueueText(raw).replaceAll("..", "");
  return cleaned.replace(/^[/\\]+/, "").trim();
}

export function computeStatusFilterCounts(jobs: readonly RenderQueueJob[]): {
  all: number;
  queued: number;
  completed: number;
  failed: number;
} {
  let queued = 0;
  let completed = 0;
  let failed = 0;
  for (const job of jobs) {
    if (job.status === "queued") queued += 1;
    else if (job.status === "completed") completed += 1;
    else if (job.status === "failed") failed += 1;
  }
  return { all: jobs.length, queued, completed, failed };
}

function getPresetDisplayLabel(presetId: RenderJobPresetId): string {
  if (presetId === "custom") return "カスタム";
  return getDeliverPreset(presetId).label;
}

export function filterRenderQueueJobs(
  jobs: readonly RenderQueueJob[],
  statusFilter: RenderQueueStatusFilter,
  searchQuery = "",
): RenderQueueJob[] {
  const query = searchQuery.trim().toLowerCase();

  return jobs.filter((job) => {
    if (statusFilter !== "all" && job.status !== statusFilter) return false;
    if (!query) return true;
    const presetMeta = job.presetId === "custom" ? null : getDeliverPreset(job.presetId);
    const haystack = [
      job.outputPath,
      job.label,
      presetMeta?.label ?? "カスタム",
      presetMeta?.shortLabel ?? "カスタム",
      renderFormatLabel(job.format),
      STATUS_LABELS_JA[job.status],
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(query);
  });
}

export function batchUpdateJobsPreset(
  jobs: readonly RenderQueueJob[],
  targetIds: readonly string[],
  presetId: DeliverPresetId,
  layerCount?: number,
): RenderQueueBatchResult {
  const targetSet = new Set(targetIds);
  let next = [...jobs];
  let affectedCount = 0;
  let protectedCount = 0;

  for (const job of jobs) {
    if (!targetSet.has(job.id)) continue;
    if (job.status !== "queued") {
      protectedCount += 1;
      continue;
    }
    next = updateRenderJobPreset(next, job.id, presetId, layerCount);
    affectedCount += 1;
  }

  return { jobs: next, affectedCount, protectedCount };
}

export function batchUpdateJobsFormat(
  jobs: readonly RenderQueueJob[],
  targetIds: readonly string[],
  format: RenderQueueFormat,
  layerCount?: number,
): RenderQueueBatchResult {
  const targetSet = new Set(targetIds);
  let next = [...jobs];
  let affectedCount = 0;
  let protectedCount = 0;

  for (const job of jobs) {
    if (!targetSet.has(job.id)) continue;
    if (job.status !== "queued") {
      protectedCount += 1;
      continue;
    }
    next = updateRenderJobFormat(next, job.id, format, layerCount);
    affectedCount += 1;
  }

  return { jobs: next, affectedCount, protectedCount };
}

export function batchDuplicateJobs(
  jobs: readonly RenderQueueJob[],
  targetIds: readonly string[],
): RenderQueueBatchResult {
  const targetSet = new Set(targetIds);
  const snapshotIds = jobs.filter((j) => targetSet.has(j.id)).map((j) => j.id);
  let next = [...jobs];
  let affectedCount = 0;

  for (const id of snapshotIds) {
    const beforeLen = next.length;
    next = duplicateRenderJob(next, id);
    if (next.length > beforeLen) affectedCount += 1;
  }

  return { jobs: next, affectedCount, protectedCount: 0 };
}

export function batchRemoveJobs(
  jobs: readonly RenderQueueJob[],
  targetIds: readonly string[],
): RenderQueueBatchResult {
  const targetSet = new Set(targetIds);
  let affectedCount = 0;
  let protectedCount = 0;

  const next = jobs.filter((job) => {
    if (!targetSet.has(job.id)) return true;
    if (job.status === "running") {
      protectedCount += 1;
      return true;
    }
    affectedCount += 1;
    return false;
  });

  return { jobs: next, affectedCount, protectedCount };
}

/**
 * Restores a queue history snapshot while strictly protecting any job that is
 * currently executing (`status === "running"`).
 */
export function restoreQueueSnapshotPreservingRunning(
  currentJobs: readonly RenderQueueJob[],
  snapshotJobs: readonly RenderQueueJob[],
): RenderQueueJob[] {
  const runningById = new Map<string, RenderQueueJob>();
  for (const job of currentJobs) {
    if (job.status === "running") {
      runningById.set(job.id, job);
    }
  }

  if (runningById.size === 0) {
    return snapshotJobs.map((job) => ({ ...job }));
  }

  const seenIds = new Set<string>();
  const restored = snapshotJobs.map((job) => {
    seenIds.add(job.id);
    const liveRunning = runningById.get(job.id);
    return liveRunning ? { ...liveRunning } : { ...job };
  });

  for (const [id, liveRunning] of runningById.entries()) {
    if (!seenIds.has(id)) {
      restored.push({ ...liveRunning });
    }
  }

  return restored;
}

export function escapeCsvCell(raw: string | number): string {
  const text = String(raw);
  if (/[",\r\n]/.test(text)) {
    return `"${text.replaceAll('"', '""')}"`;
  }
  return text;
}

export function escapeMarkdownTableCell(raw: string | number): string {
  return String(raw)
    .replaceAll("\r\n", " ")
    .replaceAll("\n", " ")
    .replaceAll("\r", " ")
    .replaceAll("|", "\\|")
    .trim();
}

export function exportRenderQueueManifestCsv(
  jobs: readonly RenderQueueJob[],
  options: { includeBom?: boolean } = {},
): string {
  const headers = [
    "順序",
    "出力名",
    "ラベル",
    "納品プリセット",
    "形式",
    "解像度",
    "FPS",
    "目標ラウドネス",
    "見積もり容量",
    "所要目安",
    "状態",
    "備考",
  ];
  const lines: string[] = [headers.map(escapeCsvCell).join(",")];

  jobs.forEach((job, index) => {
    const estSeconds = estimateJobRenderSeconds(job);
    const row: (string | number)[] = [
      index + 1,
      job.outputPath,
      job.label,
      getPresetDisplayLabel(job.presetId),
      renderFormatLabel(job.format),
      `${job.width}x${job.height}`,
      job.fps > 0 ? `${job.fps}fps` : "静止画",
      job.loudnessLufs !== null ? `${job.loudnessLufs} LUFS` : "—",
      formatByteSize(job.estimatedBytes),
      formatEstimatedRenderDuration(estSeconds),
      STATUS_LABELS_JA[job.status],
      job.errorMessage ?? "",
    ];
    lines.push(row.map(escapeCsvCell).join(","));
  });

  const body = lines.join("\r\n");
  return options.includeBom ? `\uFEFF${body}` : body;
}

export function exportRenderQueueManifestMarkdown(jobs: readonly RenderQueueJob[]): string {
  const totals = computeQueueTotals(jobs);
  const lines: string[] = [
    "# 書き出し納品マニフェスト",
    "",
    "## キューサマリー",
    "",
    "| 項目 | 値 |",
    "| --- | --- |",
    `| 総ジョブ数 | ${totals.totalJobs} 件 |`,
    `| 状態内訳 | 待機 ${totals.queuedCount} / 完了 ${totals.completedCount} / 失敗 ${totals.failedCount} |`,
    `| 合計見積もり容量 | ${totals.formattedTotalSize} |`,
    `| 合計所要目安 | ${formatEstimatedRenderDuration(totals.totalEstimatedRenderSeconds)} |`,
    "",
    "## 納品予定一覧",
    "",
  ];

  if (jobs.length === 0) {
    lines.push("登録されている書き出し予定はありません。");
  } else {
    lines.push(
      "| No. | 出力名 | プリセット | 形式 | 解像度 / FPS | 目標音圧 | 見積もり容量 | 状態 | 備考 |",
      "| ---: | --- | --- | --- | --- | --- | ---: | --- | --- |",
    );
    jobs.forEach((job, index) => {
      const resLabel =
        job.fps > 0 ? `${job.width}x${job.height} / ${job.fps}fps` : `${job.width}x${job.height}`;
      const lufsLabel = job.loudnessLufs !== null ? `${job.loudnessLufs} LUFS` : "—";
      lines.push(
        `| ${index + 1} | ${escapeMarkdownTableCell(job.outputPath)} | ${escapeMarkdownTableCell(getPresetDisplayLabel(job.presetId))} | ${escapeMarkdownTableCell(renderFormatLabel(job.format))} | ${escapeMarkdownTableCell(resLabel)} | ${escapeMarkdownTableCell(lufsLabel)} | ${escapeMarkdownTableCell(formatByteSize(job.estimatedBytes))} | ${escapeMarkdownTableCell(STATUS_LABELS_JA[job.status])} | ${escapeMarkdownTableCell(job.errorMessage ?? "")} |`,
      );
    });
  }

  return lines.join("\n");
}

export function exportRenderQueueTemplateJson(
  jobs: readonly RenderQueueJob[],
  exportedAtIso = new Date().toISOString(),
): string {
  const doc: RenderQueueTemplateDocument = {
    schema: RENDER_QUEUE_TEMPLATE_SCHEMA,
    exportedAtIso,
    jobs: jobs.map((job) => ({
      label: job.label,
      presetId: job.presetId,
      format: job.format,
      outputPath: job.outputPath,
      width: job.width,
      height: job.height,
      fps: job.fps,
      qualityPreset: job.qualityPreset,
      loudnessLufs: job.loudnessLufs,
      durationMs: job.durationMs,
      aspectPresetId: job.aspectPresetId,
      mixPreset: job.mixPreset,
      includeSubtitles: job.includeSubtitles,
      customBitrateKbps: job.customBitrateKbps ?? null,
      ...(typeof job.imageQuality === "number" && Number.isFinite(job.imageQuality)
        ? { imageQuality: Math.max(1, Math.min(100, Math.round(job.imageQuality))) }
        : {}),
      ...(job.format === "avif" &&
      typeof job.avifSpeed === "number" &&
      Number.isFinite(job.avifSpeed)
        ? { avifSpeed: Math.max(1, Math.min(10, Math.round(job.avifSpeed))) }
        : {}),
    })),
  };
  return JSON.stringify(doc, null, 2);
}

function appendUniqueNumberSuffix(outputPath: string, takenLower: Set<string>): string {
  const dotIdx = outputPath.lastIndexOf(".");
  const stem = dotIdx > 0 ? outputPath.slice(0, dotIdx) : outputPath;
  const ext = dotIdx > 0 ? outputPath.slice(dotIdx) : "";
  let counter = 2;
  let candidate = `${stem}_${counter}${ext}`;
  while (takenLower.has(candidate.toLowerCase())) {
    counter += 1;
    candidate = `${stem}_${counter}${ext}`;
  }
  return candidate;
}

export function parseAndApplyQueueTemplateImport(
  rawJson: string,
  existingJobs: readonly RenderQueueJob[],
  options: {
    duplicateMode: QueueImportDuplicateMode;
    projectId: string;
    durationMs: number;
    layerCount?: number;
  },
): QueueImportResult {
  const trimmed = rawJson.trim();
  if (!trimmed) {
    return {
      ok: false,
      errorMessage: "取り込む JSON データが空です。",
      jobs: [...existingJobs],
      summary: { added: 0, updated: 0, skipped: 0, invalid: 0, protectedCount: 0 },
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      errorMessage: "JSON の形式が正しくありません。括弧や引用符を確認してください。",
      jobs: [...existingJobs],
      summary: { added: 0, updated: 0, skipped: 0, invalid: 0, protectedCount: 0 },
    };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      errorMessage: "構成テンプレート JSON の形式が正しくありません。",
      jobs: [...existingJobs],
      summary: { added: 0, updated: 0, skipped: 0, invalid: 0, protectedCount: 0 },
    };
  }

  const doc = parsed as Record<string, unknown>;
  if (doc.schema !== RENDER_QUEUE_TEMPLATE_SCHEMA) {
    return {
      ok: false,
      errorMessage:
        "対応していない構成テンプレート形式です。書き出し待機一覧から保存した JSON を使用してください。",
      jobs: [...existingJobs],
      summary: { added: 0, updated: 0, skipped: 0, invalid: 0, protectedCount: 0 },
    };
  }

  if (!Array.isArray(doc.jobs) || doc.jobs.length === 0) {
    return {
      ok: false,
      errorMessage: "取り込み対象の書き出し予定が 0 件です。",
      jobs: [...existingJobs],
      summary: { added: 0, updated: 0, skipped: 0, invalid: 0, protectedCount: 0 },
    };
  }

  const nextJobs = existingJobs.map((job) => ({ ...job }));
  const indexByPath = new Map<string, number>();
  const takenLower = new Set<string>();
  nextJobs.forEach((job, idx) => {
    const key = job.outputPath.trim().toLowerCase();
    indexByPath.set(key, idx);
    takenLower.add(key);
  });

  let added = 0;
  let updated = 0;
  let skipped = 0;
  let invalid = 0;
  let protectedCount = 0;

  for (const rawItem of doc.jobs) {
    if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
      invalid += 1;
      continue;
    }
    const rec = rawItem as Record<string, unknown>;
    const rawPreset = typeof rec.presetId === "string" ? rec.presetId.trim() : "";
    const rawFormat = typeof rec.format === "string" ? rec.format.trim() : "";
    const outputPath = typeof rec.outputPath === "string" ? sanitizeOutputPath(rec.outputPath) : "";
    const label = typeof rec.label === "string" ? sanitizeQueueText(rec.label) : "";

    if (
      !VALID_PRESET_IDS.has(rawPreset) ||
      !VALID_FORMATS.has(rawFormat as RenderQueueFormat) ||
      !outputPath
    ) {
      invalid += 1;
      continue;
    }

    const presetId = rawPreset as RenderJobPresetId;
    const format = rawFormat as RenderQueueFormat;
    const basePresetId: DeliverPresetId = presetId === "custom" ? "youtube_1080p" : presetId;
    const baseJob = createPresetRenderJob({
      presetId: basePresetId,
      projectId: options.projectId,
      baseFileName: outputPath.replace(/\.[^.]+$/, "") || "export",
      durationMs:
        typeof rec.durationMs === "number" && Number.isFinite(rec.durationMs) && rec.durationMs > 0
          ? Math.round(rec.durationMs)
          : options.durationMs,
      layerCount: options.layerCount,
    });

    const sanitizedWidth =
      typeof rec.width === "number" && Number.isFinite(rec.width) && rec.width > 0
        ? Math.max(16, Math.min(16_384, Math.round(rec.width)))
        : baseJob.width;
    const sanitizedHeight =
      typeof rec.height === "number" && Number.isFinite(rec.height) && rec.height > 0
        ? Math.max(16, Math.min(16_384, Math.round(rec.height)))
        : baseJob.height;
    const sanitizedFps =
      typeof rec.fps === "number" && Number.isFinite(rec.fps) && rec.fps >= 0
        ? Math.min(240, Math.round(rec.fps * 100) / 100)
        : baseJob.fps;
    const sanitizedQuality =
      typeof rec.qualityPreset === "string" && VALID_QUALITY_PRESETS.has(rec.qualityPreset)
        ? (rec.qualityPreset as RenderQueueJob["qualityPreset"])
        : baseJob.qualityPreset;
    const sanitizedLoudness =
      rec.loudnessLufs === null
        ? null
        : typeof rec.loudnessLufs === "number" && Number.isFinite(rec.loudnessLufs)
          ? Math.max(-70, Math.min(0, Math.round(rec.loudnessLufs * 10) / 10))
          : baseJob.loudnessLufs;

    const sanitizedImageQuality =
      typeof rec.imageQuality === "number" && Number.isFinite(rec.imageQuality)
        ? Math.max(1, Math.min(100, Math.round(rec.imageQuality)))
        : undefined;
    const sanitizedAvifSpeed =
      format === "avif" && typeof rec.avifSpeed === "number" && Number.isFinite(rec.avifSpeed)
        ? Math.max(1, Math.min(10, Math.round(rec.avifSpeed)))
        : undefined;

    const preparedJob: RenderQueueJob = {
      ...baseJob,
      presetId,
      format,
      label: label || baseJob.label,
      outputPath,
      width: sanitizedWidth,
      height: sanitizedHeight,
      fps: sanitizedFps,
      qualityPreset: sanitizedQuality,
      loudnessLufs: sanitizedLoudness,
      status: "queued",
      progressPct: 0,
      errorMessage: undefined,
      includeSubtitles:
        typeof rec.includeSubtitles === "boolean" ? rec.includeSubtitles : baseJob.includeSubtitles,
      ...(sanitizedImageQuality !== undefined ? { imageQuality: sanitizedImageQuality } : {}),
      ...(sanitizedAvifSpeed !== undefined ? { avifSpeed: sanitizedAvifSpeed } : {}),
    };

    const key = outputPath.toLowerCase();
    const existingIdx = indexByPath.get(key);

    if (existingIdx === undefined) {
      indexByPath.set(key, nextJobs.length);
      takenLower.add(key);
      nextJobs.push(preparedJob);
      added += 1;
      continue;
    }

    if (options.duplicateMode === "skip") {
      skipped += 1;
      continue;
    }

    if (options.duplicateMode === "overwrite") {
      const existing = nextJobs[existingIdx];
      // Protect non-queued jobs (running / completed / failed) from silent overwrite
      if (existing.status !== "queued") {
        protectedCount += 1;
        skipped += 1;
        continue;
      }
      nextJobs[existingIdx] = {
        ...preparedJob,
        id: existing.id,
        createdAt: existing.createdAt,
      };
      updated += 1;
      continue;
    }

    const renamedPath = appendUniqueNumberSuffix(outputPath, takenLower);
    const renamedKey = renamedPath.toLowerCase();
    takenLower.add(renamedKey);
    indexByPath.set(renamedKey, nextJobs.length);
    nextJobs.push({ ...preparedJob, outputPath: renamedPath });
    added += 1;
  }

  if (added === 0 && updated === 0 && skipped === 0) {
    return {
      ok: false,
      errorMessage: `有効な書き出し予定がありませんでした（無効 ${invalid} 件）。`,
      jobs: [...existingJobs],
      summary: { added, updated, skipped, invalid, protectedCount },
    };
  }

  return {
    ok: true,
    errorMessage: null,
    jobs: nextJobs,
    summary: { added, updated, skipped, invalid, protectedCount },
  };
}
