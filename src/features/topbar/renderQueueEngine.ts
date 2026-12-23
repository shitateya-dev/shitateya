import { useSyncExternalStore } from "react";
import type { PhotoExportFormatOption, ProjectAspectPresetId } from "../../app/studioTypes";
import type { AudioMixPresetDto } from "../../generated/bindings";
import {
  type ExportMediaFormat,
  type ExportQualityPresetId,
  estimateExportSize,
  formatByteSize,
  type LoudnessTargetId,
} from "./exportEstimator";

export const RENDER_QUEUE_STORAGE_KEY = "shitateya:renderQueue:v1";

export type DeliverPresetId =
  | "youtube_1080p"
  | "youtube_4k"
  | "tiktok_shorts_9x16"
  | "client_review_light"
  | "thumbnail_png"
  | "podcast_audio_only";

export type RenderJobPresetId = DeliverPresetId | "custom";

export type RenderQueueFormat = ExportMediaFormat | "audio_aac";

export type RenderJobStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

export interface DeliverPresetSpec {
  readonly id: DeliverPresetId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly format: RenderQueueFormat;
  readonly mediaKind: "video" | "photo" | "audio";
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly aspectPresetId: ProjectAspectPresetId;
  readonly qualityPreset: ExportQualityPresetId;
  readonly videoBitrateKbps: number;
  readonly audioBitrateKbps: number;
  readonly crf: number;
  readonly loudnessLufs: number | null;
  readonly mixPreset: AudioMixPresetDto;
  readonly includeSubtitles: boolean;
  readonly filenameSuffix: string;
  readonly extension: string;
}

export const DELIVER_PRESETS: readonly DeliverPresetSpec[] = [
  {
    id: "youtube_1080p",
    label: "YouTube 16:9 (1080p)",
    shortLabel: "YouTube 16:9",
    description: "1920×1080 · 30fps · MP4 H.264 · -14 LUFS",
    format: "mp4_h264",
    mediaKind: "video",
    width: 1920,
    height: 1080,
    fps: 30,
    aspectPresetId: "landscape_16_9",
    qualityPreset: "sns_standard",
    videoBitrateKbps: 8000,
    audioBitrateKbps: 207,
    crf: 21,
    loudnessLufs: -14,
    mixPreset: "full_mix",
    includeSubtitles: true,
    filenameSuffix: "_youtube_1080p",
    extension: "mp4",
  },
  {
    id: "youtube_4k",
    label: "YouTube 4K UHD",
    shortLabel: "YouTube 4K",
    description: "3840×2160 · 60fps · MP4 H.264 · -14 LUFS",
    format: "mp4_h264",
    mediaKind: "video",
    width: 3840,
    height: 2160,
    fps: 60,
    aspectPresetId: "landscape_16_9",
    qualityPreset: "high",
    videoBitrateKbps: 42000,
    audioBitrateKbps: 276,
    crf: 18,
    loudnessLufs: -14,
    mixPreset: "full_mix",
    includeSubtitles: true,
    filenameSuffix: "_youtube_4k",
    extension: "mp4",
  },
  {
    id: "tiktok_shorts_9x16",
    label: "TikTok / Shorts 9:16",
    shortLabel: "TikTok/Shorts 9:16",
    description: "1080×1920 · 30fps · MP4 H.264 · -14 LUFS",
    format: "mp4_h264",
    mediaKind: "video",
    width: 1080,
    height: 1920,
    fps: 30,
    aspectPresetId: "vertical_9_16",
    qualityPreset: "sns_standard",
    videoBitrateKbps: 8000,
    audioBitrateKbps: 207,
    crf: 21,
    loudnessLufs: -14,
    mixPreset: "full_mix",
    includeSubtitles: true,
    filenameSuffix: "_shorts_9x16",
    extension: "mp4",
  },
  {
    id: "client_review_light",
    label: "確認用軽量 MP4",
    shortLabel: "確認用軽量MP4",
    description: "1280×720 · 30fps · 軽量 CRF26 · -16 LUFS",
    format: "mp4_h264",
    mediaKind: "video",
    width: 1280,
    height: 720,
    fps: 30,
    aspectPresetId: "landscape_16_9",
    qualityPreset: "lightweight",
    videoBitrateKbps: 2600,
    audioBitrateKbps: 128,
    crf: 26,
    loudnessLufs: -16,
    mixPreset: "full_mix",
    includeSubtitles: true,
    filenameSuffix: "_review_light",
    extension: "mp4",
  },
  {
    id: "thumbnail_png",
    label: "サムネイル PNG",
    shortLabel: "サムネイルPNG",
    description: "1920×1080 · 静止画 PNG · 高画質",
    format: "png",
    mediaKind: "photo",
    width: 1920,
    height: 1080,
    fps: 0,
    aspectPresetId: "landscape_16_9",
    qualityPreset: "high",
    videoBitrateKbps: 0,
    audioBitrateKbps: 0,
    crf: 0,
    loudnessLufs: null,
    mixPreset: "full_mix",
    includeSubtitles: false,
    filenameSuffix: "_thumbnail",
    extension: "png",
  },
  {
    id: "podcast_audio_only",
    label: "音声のみ (Podcast / AAC)",
    shortLabel: "音声のみ",
    description: "48kHz · 192kbps AAC · -16 LUFS",
    format: "audio_aac",
    mediaKind: "audio",
    width: 0,
    height: 0,
    fps: 0,
    aspectPresetId: "landscape_16_9",
    qualityPreset: "sns_standard",
    videoBitrateKbps: 0,
    audioBitrateKbps: 192,
    crf: 0,
    loudnessLufs: -16,
    mixPreset: "voice_only",
    includeSubtitles: false,
    filenameSuffix: "_audio",
    extension: "m4a",
  },
];

export interface RenderQueueJob {
  readonly id: string;
  readonly projectId: string;
  readonly label: string;
  readonly presetId: RenderJobPresetId;
  readonly format: RenderQueueFormat;
  readonly outputPath: string;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly qualityPreset: ExportQualityPresetId;
  readonly loudnessLufs: number | null;
  readonly durationMs: number;
  readonly estimatedBytes: number;
  readonly status: RenderJobStatus;
  readonly progressPct: number;
  readonly errorMessage?: string;
  readonly createdAt: string;
  readonly completedAt?: string;
  readonly aspectPresetId?: ProjectAspectPresetId;
  readonly mixPreset?: AudioMixPresetDto;
  readonly includeSubtitles?: boolean;
  readonly customBitrateKbps?: number | null;
  readonly imageQuality?: number | null;
  readonly avifSpeed?: number | null;
}

export interface DuplicateOutputPathWarning {
  readonly normalizedPath: string;
  readonly displayPath: string;
  readonly jobIds: readonly string[];
  readonly message: string;
}

export interface RenderQueueTotals {
  readonly totalJobs: number;
  readonly queuedCount: number;
  readonly runningCount: number;
  readonly completedCount: number;
  readonly failedCount: number;
  readonly cancelledCount: number;
  readonly totalEstimatedBytes: number;
  readonly formattedTotalSize: string;
  readonly totalEstimatedRenderSeconds: number;
  readonly overallProgressPct: number;
}

export type RenderJobExecutor = (
  job: RenderQueueJob,
  context: {
    readonly signal?: AbortSignal;
    readonly reportProgress: (progressPct: number) => void;
  },
) => Promise<void>;

export interface RenderQueueRunSummary {
  readonly jobs: RenderQueueJob[];
  readonly completedIds: string[];
  readonly failedIds: string[];
  readonly cancelledIds: string[];
  readonly aborted: boolean;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

let jobIdCounter = 0;

function generateRenderJobId(): string {
  jobIdCounter += 1;
  return `rq_${Date.now().toString(36)}_${jobIdCounter.toString(36)}`;
}

export function getDeliverPreset(presetId: DeliverPresetId): DeliverPresetSpec {
  return DELIVER_PRESETS.find((preset) => preset.id === presetId) ?? DELIVER_PRESETS[0];
}

export function loudnessTargetToLufs(target: LoudnessTargetId): number | null {
  switch (target) {
    case "lufs_14":
      return -14;
    case "lufs_16":
      return -16;
    case "off":
      return null;
  }
}

export function formatExtensionForRenderFormat(format: RenderQueueFormat): string {
  switch (format) {
    case "mp4_h264":
      return "mp4";
    case "webm_vp9":
      return "webm";
    case "png":
      return "png";
    case "jpeg":
      return "jpg";
    case "webp":
      return "webp";
    case "avif":
      return "avif";
    case "psd":
      return "psd";
    case "audio_aac":
      return "m4a";
  }
}

export function renderFormatLabel(format: RenderQueueFormat): string {
  switch (format) {
    case "mp4_h264":
      return "MP4 H.264";
    case "webm_vp9":
      return "WebM VP9";
    case "png":
      return "PNG";
    case "jpeg":
      return "JPEG";
    case "webp":
      return "WebP";
    case "avif":
      return "AVIF";
    case "psd":
      return "PSD";
    case "audio_aac":
      return "AAC 音声";
  }
}

export function isPhotoRenderFormat(format: RenderQueueFormat): format is PhotoExportFormatOption {
  return (
    format === "png" ||
    format === "jpeg" ||
    format === "webp" ||
    format === "avif" ||
    format === "psd"
  );
}

export function stripRenderFileExtension(outputPath: string): string {
  const trimmed = outputPath.trim();
  if (!trimmed) return "shitateya_export";
  return (
    trimmed.replace(/\.(mp4|webm|mov|mkv|png|jpe?g|webp|avif|psd|m4a|aac|wav|mp3)$/i, "") ||
    "shitateya_export"
  );
}

export function inferAspectPresetFromDimensions(
  width: number,
  height: number,
): ProjectAspectPresetId {
  if (height > width) return "vertical_9_16";
  if (Math.abs(width - height) <= 4) return "square_1_1";
  return "landscape_16_9";
}

export function estimateRenderJobBytes(params: {
  readonly format: RenderQueueFormat;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly durationMs: number;
  readonly qualityPreset: ExportQualityPresetId;
  readonly customBitrateKbps?: number | null;
  readonly imageQuality?: number | null;
  readonly avifSpeed?: number | null;
  readonly layerCount?: number;
  readonly audioBitrateKbps?: number;
}): number {
  const safeDurationMs = Math.max(0, Math.round(params.durationMs || 0));
  if (params.format === "audio_aac") {
    const bitrateKbps = Math.max(64, Math.round(params.audioBitrateKbps ?? 192));
    const effectiveSec = Math.max(1, safeDurationMs / 1000);
    return Math.round(((bitrateKbps * 1000) / 8) * effectiveSec * 1.015);
  }
  const result = estimateExportSize({
    format: params.format,
    width: Math.max(16, params.width || 1920),
    height: Math.max(16, params.height || 1080),
    fps: Math.max(1, params.fps || 30),
    durationSec: safeDurationMs / 1000,
    qualityPreset: params.qualityPreset,
    customBitrateKbps: params.customBitrateKbps,
    imageQuality: params.imageQuality,
    layerCount: params.layerCount,
    audioSampleRateHz: 48000,
    includeAudio: true,
  });
  return result.estimatedBytes;
}

export function estimateJobRenderSeconds(
  job: Pick<RenderQueueJob, "format" | "width" | "height" | "fps" | "durationMs" | "qualityPreset">,
): number {
  if (isPhotoRenderFormat(job.format)) {
    return job.format === "psd" ? 2 : 1;
  }
  const durationSec = Math.max(1, (job.durationMs || 0) / 1000);
  if (job.format === "audio_aac") {
    return Math.max(1, Math.round(durationSec * 0.08));
  }
  const pixelScale = (Math.max(1, job.width) * Math.max(1, job.height)) / (1920 * 1080);
  const fpsScale = Math.max(24, job.fps || 30) / 30;
  const qualityScale =
    job.qualityPreset === "master"
      ? 1.5
      : job.qualityPreset === "high"
        ? 1.25
        : job.qualityPreset === "lightweight"
          ? 0.65
          : 1.0;
  const codecScale = job.format === "webm_vp9" ? 1.45 : 1.0;
  return Math.max(
    1,
    Math.round(durationSec * 0.35 * Math.sqrt(pixelScale) * fpsScale * qualityScale * codecScale),
  );
}

export function formatEstimatedRenderDuration(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds));
  if (safe < 60) return `約 ${safe} 秒`;
  const mins = Math.floor(safe / 60);
  const rem = safe % 60;
  return rem > 0 ? `約 ${mins} 分 ${rem} 秒` : `約 ${mins} 分`;
}

export function sanitizeBaseFileName(rawName: string): string {
  const cleaned = stripRenderFileExtension(rawName)
    .replace(/[\\/:*?"<>|]/g, "_")
    .trim();
  return cleaned || "shitateya_export";
}

export function createPresetRenderJob(params: {
  readonly presetId: DeliverPresetId;
  readonly projectId: string;
  readonly baseFileName: string;
  readonly durationMs: number;
  readonly layerCount?: number;
  readonly id?: string;
  readonly createdAt?: string;
}): RenderQueueJob {
  const spec = getDeliverPreset(params.presetId);
  const safeBase = sanitizeBaseFileName(params.baseFileName);
  const outputPath = `${safeBase}${spec.filenameSuffix}.${spec.extension}`;
  const effectiveDurationMs =
    spec.mediaKind === "photo" ? 0 : Math.max(1000, Math.round(params.durationMs || 30_000));

  const estimatedBytes = estimateRenderJobBytes({
    format: spec.format,
    width: spec.width,
    height: spec.height,
    fps: spec.fps,
    durationMs: effectiveDurationMs,
    qualityPreset: spec.qualityPreset,
    customBitrateKbps: spec.videoBitrateKbps > 0 ? spec.videoBitrateKbps : null,
    audioBitrateKbps: spec.audioBitrateKbps,
    layerCount: params.layerCount,
  });

  return {
    id: params.id ?? generateRenderJobId(),
    projectId: params.projectId,
    label: spec.label,
    presetId: spec.id,
    format: spec.format,
    outputPath,
    width: spec.width,
    height: spec.height,
    fps: spec.fps,
    qualityPreset: spec.qualityPreset,
    loudnessLufs: spec.loudnessLufs,
    durationMs: effectiveDurationMs,
    estimatedBytes,
    status: "queued",
    progressPct: 0,
    createdAt: params.createdAt ?? new Date().toISOString(),
    aspectPresetId: spec.aspectPresetId,
    mixPreset: spec.mixPreset,
    includeSubtitles: spec.includeSubtitles,
    customBitrateKbps: spec.videoBitrateKbps > 0 ? spec.videoBitrateKbps : null,
  };
}

export function createCustomRenderJob(params: {
  readonly projectId: string;
  readonly label?: string;
  readonly format: RenderQueueFormat;
  readonly outputName: string;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly qualityPreset: ExportQualityPresetId;
  readonly loudnessLufs: number | null;
  readonly durationMs: number;
  readonly estimatedBytes?: number;
  readonly aspectPresetId?: ProjectAspectPresetId;
  readonly mixPreset?: AudioMixPresetDto;
  readonly includeSubtitles?: boolean;
  readonly customBitrateKbps?: number | null;
  readonly imageQuality?: number | null;
  readonly avifSpeed?: number | null;
  readonly layerCount?: number;
  readonly id?: string;
  readonly createdAt?: string;
}): RenderQueueJob {
  const safeBase = sanitizeBaseFileName(params.outputName);
  const ext = formatExtensionForRenderFormat(params.format);
  const outputPath = `${safeBase}.${ext}`;
  const isPhoto = isPhotoRenderFormat(params.format);
  const effectiveDurationMs = isPhoto ? 0 : Math.max(0, Math.round(params.durationMs || 0));

  const estimatedBytes =
    typeof params.estimatedBytes === "number" && Number.isFinite(params.estimatedBytes)
      ? Math.max(0, Math.round(params.estimatedBytes))
      : estimateRenderJobBytes({
          format: params.format,
          width: params.width,
          height: params.height,
          fps: params.fps,
          durationMs: effectiveDurationMs,
          qualityPreset: params.qualityPreset,
          customBitrateKbps: params.customBitrateKbps,
          imageQuality: params.imageQuality,
          layerCount: params.layerCount,
        });

  const defaultLabel = isPhoto
    ? `カスタム静止画 (${renderFormatLabel(params.format)} ${params.width}×${params.height})`
    : params.format === "audio_aac"
      ? "カスタム音声 (AAC)"
      : `カスタム動画 (${renderFormatLabel(params.format)} ${params.width}×${params.height})`;

  return {
    id: params.id ?? generateRenderJobId(),
    projectId: params.projectId,
    label: params.label?.trim() || defaultLabel,
    presetId: "custom",
    format: params.format,
    outputPath,
    width: Math.max(0, Math.round(params.width)),
    height: Math.max(0, Math.round(params.height)),
    fps: isPhoto ? 0 : Math.max(0, Math.round(params.fps)),
    qualityPreset: params.qualityPreset,
    loudnessLufs: params.loudnessLufs,
    durationMs: effectiveDurationMs,
    estimatedBytes,
    status: "queued",
    progressPct: 0,
    createdAt: params.createdAt ?? new Date().toISOString(),
    aspectPresetId:
      params.aspectPresetId ?? inferAspectPresetFromDimensions(params.width, params.height),
    mixPreset: params.mixPreset ?? "full_mix",
    includeSubtitles: params.includeSubtitles ?? true,
    customBitrateKbps: params.customBitrateKbps ?? null,
    ...(typeof params.imageQuality === "number" && Number.isFinite(params.imageQuality)
      ? { imageQuality: Math.max(1, Math.min(100, Math.round(params.imageQuality))) }
      : {}),
    ...(params.format === "avif" &&
    typeof params.avifSpeed === "number" &&
    Number.isFinite(params.avifSpeed)
      ? { avifSpeed: Math.max(1, Math.min(10, Math.round(params.avifSpeed))) }
      : {}),
  };
}

/**
 * Detects duplicate output paths among active jobs so creators never silently overwrite
 * an earlier render with a later job targeting the exact same filename.
 */
export function detectDuplicateOutputPaths(
  jobs: readonly RenderQueueJob[],
): DuplicateOutputPathWarning[] {
  const buckets = new Map<
    string,
    { displayPath: string; jobIds: string[]; hasActiveQueuedOrRunning: boolean }
  >();

  for (const job of jobs) {
    if (job.status === "cancelled") continue;
    const displayPath = job.outputPath.trim();
    if (!displayPath) continue;
    const normalizedPath = displayPath.toLowerCase();
    const existing = buckets.get(normalizedPath);
    const isActive = job.status === "queued" || job.status === "running";
    if (existing) {
      existing.jobIds.push(job.id);
      if (isActive) {
        existing.hasActiveQueuedOrRunning = true;
      }
    } else {
      buckets.set(normalizedPath, {
        displayPath,
        jobIds: [job.id],
        hasActiveQueuedOrRunning: isActive,
      });
    }
  }

  const warnings: DuplicateOutputPathWarning[] = [];
  for (const [normalizedPath, bucket] of buckets.entries()) {
    if (bucket.jobIds.length >= 2 && bucket.hasActiveQueuedOrRunning) {
      warnings.push({
        normalizedPath,
        displayPath: bucket.displayPath,
        jobIds: bucket.jobIds,
        message: `出力ファイル名「${bucket.displayPath}」が ${bucket.jobIds.length} 件のジョブで重複しています。上書きを防ぐためファイル名を変更してください。`,
      });
    }
  }
  return warnings;
}

/**
 * Computes aggregate queue counts, estimated total storage bytes, estimated render time,
 * and overall progress percentage.
 */
export function computeQueueTotals(jobs: readonly RenderQueueJob[]): RenderQueueTotals {
  let queuedCount = 0;
  let runningCount = 0;
  let completedCount = 0;
  let failedCount = 0;
  let cancelledCount = 0;
  let totalEstimatedBytes = 0;
  let totalEstimatedRenderSeconds = 0;
  let progressWeightedSum = 0;
  let progressDenominator = 0;

  for (const job of jobs) {
    switch (job.status) {
      case "queued":
        queuedCount += 1;
        progressDenominator += 1;
        break;
      case "running":
        runningCount += 1;
        progressDenominator += 1;
        progressWeightedSum += Math.max(0, Math.min(100, job.progressPct));
        break;
      case "completed":
        completedCount += 1;
        progressDenominator += 1;
        progressWeightedSum += 100;
        break;
      case "failed":
        failedCount += 1;
        progressDenominator += 1;
        break;
      case "cancelled":
        cancelledCount += 1;
        break;
    }

    if (job.status !== "cancelled") {
      totalEstimatedBytes += Math.max(0, Math.round(job.estimatedBytes || 0));
      totalEstimatedRenderSeconds += estimateJobRenderSeconds(job);
    }
  }

  const overallProgressPct =
    progressDenominator === 0 ? 0 : Math.round(progressWeightedSum / progressDenominator);

  return {
    totalJobs: jobs.length,
    queuedCount,
    runningCount,
    completedCount,
    failedCount,
    cancelledCount,
    totalEstimatedBytes,
    formattedTotalSize: formatByteSize(totalEstimatedBytes),
    totalEstimatedRenderSeconds,
    overallProgressPct,
  };
}

export function moveRenderJob(
  jobs: readonly RenderQueueJob[],
  jobId: string,
  direction: "up" | "down",
): RenderQueueJob[] {
  const index = jobs.findIndex((job) => job.id === jobId);
  if (index === -1) return [...jobs];
  const targetIndex = direction === "up" ? index - 1 : index + 1;
  if (targetIndex < 0 || targetIndex >= jobs.length) return [...jobs];
  const next = [...jobs];
  const [moved] = next.splice(index, 1);
  next.splice(targetIndex, 0, moved);
  return next;
}

export function removeRenderJob(jobs: readonly RenderQueueJob[], jobId: string): RenderQueueJob[] {
  return jobs.filter((job) => job.id !== jobId);
}

export function updateRenderJobOutputPath(
  jobs: readonly RenderQueueJob[],
  jobId: string,
  outputPath: string,
): RenderQueueJob[] {
  return jobs.map((job) => (job.id === jobId ? { ...job, outputPath } : job));
}

export const BULK_NAMING_DEFAULT_TEMPLATE = "{project}_{preset}_{date}";

export const BULK_NAMING_TOKENS: readonly { readonly token: string; readonly label: string }[] = [
  { token: "{project}", label: "作品名" },
  { token: "{preset}", label: "プリセット" },
  { token: "{date}", label: "日付" },
  { token: "{index}", label: "連番" },
];

export interface ApplyBulkNamingResult {
  readonly jobs: RenderQueueJob[];
  readonly appliedCount: number;
  readonly renamedJobIds: string[];
  readonly rejectedReason: "empty_template" | "no_queued_jobs" | null;
}

function sanitizeFilenameSegment(raw: string): string {
  // Strip control characters and replace forbidden Windows/Linux filename chars safely.
  let cleaned = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) continue;
    cleaned += raw[i];
  }
  return cleaned
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/\s+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^[_.]+|[_.]+$/g, "");
}

function formatCompactDateStamp(date?: string | Date): string {
  if (typeof date === "string" && /^\d{8}$/.test(date.trim())) {
    return date.trim();
  }
  const parsed = date instanceof Date ? date : date ? new Date(date) : new Date();
  if (Number.isNaN(parsed.getTime())) {
    const fallback = new Date();
    return `${fallback.getFullYear()}${String(fallback.getMonth() + 1).padStart(2, "0")}${String(fallback.getDate()).padStart(2, "0")}`;
  }
  const yyyy = parsed.getFullYear();
  const mm = String(parsed.getMonth() + 1).padStart(2, "0");
  const dd = String(parsed.getDate()).padStart(2, "0");
  return `${yyyy}${mm}${dd}`;
}

function ensureUniqueOutputPath(
  baseName: string,
  ext: string,
  usedLowerPaths: Set<string>,
): string {
  const safeBase = sanitizeFilenameSegment(baseName) || "shitateya_export";
  const candidate = `${safeBase}.${ext}`;
  if (!usedLowerPaths.has(candidate.toLowerCase())) {
    usedLowerPaths.add(candidate.toLowerCase());
    return candidate;
  }
  for (let suffix = 2; suffix < 10_000; suffix += 1) {
    const numbered = `${safeBase}_${String(suffix).padStart(2, "0")}.${ext}`;
    if (!usedLowerPaths.has(numbered.toLowerCase())) {
      usedLowerPaths.add(numbered.toLowerCase());
      return numbered;
    }
  }
  const fallback = `${safeBase}_${Date.now().toString(36)}.${ext}`;
  usedLowerPaths.add(fallback.toLowerCase());
  return fallback;
}

function presetSlugForJob(job: RenderQueueJob): string {
  if (job.presetId !== "custom") {
    const spec = DELIVER_PRESETS.find((preset) => preset.id === job.presetId);
    if (spec) {
      return sanitizeFilenameSegment(spec.filenameSuffix.replace(/^_+/, "")) || spec.id;
    }
  }
  return sanitizeFilenameSegment(job.format);
}

/**
 * Duplicates a render queue job right below the original, generating a unique output
 * filename and resetting execution state back to "queued".
 */
export function duplicateRenderJob(
  jobs: readonly RenderQueueJob[],
  jobId: string,
  options?: { readonly id?: string; readonly createdAt?: string },
): RenderQueueJob[] {
  const index = jobs.findIndex((job) => job.id === jobId);
  if (index === -1) return [...jobs];
  const original = jobs[index];
  const usedLower = new Set(jobs.map((job) => job.outputPath.trim().toLowerCase()).filter(Boolean));
  const ext = formatExtensionForRenderFormat(original.format);
  const rawBase = stripRenderFileExtension(original.outputPath).replace(/_copy(?:_\d+)?$/i, "");
  const safeBase = sanitizeFilenameSegment(rawBase) || "shitateya_export";
  const uniquePath = ensureUniqueOutputPath(`${safeBase}_copy`, ext, usedLower);

  const cloned: RenderQueueJob = {
    ...original,
    id: options?.id ?? generateRenderJobId(),
    outputPath: uniquePath,
    status: "queued",
    progressPct: 0,
    errorMessage: undefined,
    completedAt: undefined,
    createdAt: options?.createdAt ?? new Date().toISOString(),
  };

  const next = [...jobs];
  next.splice(index + 1, 0, cloned);
  return next;
}

/**
 * Switches a job's delivery preset inline, preserving a sensible duration and recalculating
 * extension, dimensions, fps, and estimated output size immediately.
 */
export function updateRenderJobPreset(
  jobs: readonly RenderQueueJob[],
  jobId: string,
  presetId: DeliverPresetId,
  layerCount?: number,
): RenderQueueJob[] {
  const spec = DELIVER_PRESETS.find((preset) => preset.id === presetId);
  if (!spec) return [...jobs];

  return jobs.map((job) => {
    if (job.id !== jobId) return job;
    const base = sanitizeFilenameSegment(stripRenderFileExtension(job.outputPath)) || "shitateya";
    const effectiveDurationMs =
      spec.mediaKind === "photo" ? 0 : job.durationMs >= 1000 ? job.durationMs : 30_000;
    const estimatedBytes = estimateRenderJobBytes({
      format: spec.format,
      width: spec.width,
      height: spec.height,
      fps: spec.fps,
      durationMs: effectiveDurationMs,
      qualityPreset: spec.qualityPreset,
      customBitrateKbps: spec.videoBitrateKbps > 0 ? spec.videoBitrateKbps : null,
      audioBitrateKbps: spec.audioBitrateKbps,
      layerCount,
    });
    return {
      ...job,
      label: spec.label,
      presetId: spec.id,
      format: spec.format,
      outputPath: `${base}.${spec.extension}`,
      width: spec.width,
      height: spec.height,
      fps: spec.fps,
      qualityPreset: spec.qualityPreset,
      loudnessLufs: spec.loudnessLufs,
      durationMs: effectiveDurationMs,
      estimatedBytes,
      aspectPresetId: spec.aspectPresetId,
      mixPreset: spec.mixPreset,
      includeSubtitles: spec.includeSubtitles,
      customBitrateKbps: spec.videoBitrateKbps > 0 ? spec.videoBitrateKbps : null,
    };
  });
}

/**
 * Switches a job's output format inline and adjusts incompatible media properties
 * (photo fps=0/duration=0, audio dimensions=0, video safe resolution/fps) with immediate
 * estimate recalculation.
 */
export function updateRenderJobFormat(
  jobs: readonly RenderQueueJob[],
  jobId: string,
  format: RenderQueueFormat,
  layerCount?: number,
): RenderQueueJob[] {
  return jobs.map((job) => {
    if (job.id !== jobId) return job;
    const isPhoto = isPhotoRenderFormat(format);
    const isAudio = format === "audio_aac";
    const nextWidth = isAudio ? 0 : job.width >= 16 ? job.width : 1920;
    const nextHeight = isAudio ? 0 : job.height >= 16 ? job.height : 1080;
    const nextFps = isPhoto || isAudio ? 0 : job.fps >= 1 ? job.fps : 30;
    const nextDurationMs = isPhoto ? 0 : job.durationMs >= 1000 ? job.durationMs : 30_000;
    const nextLoudnessLufs = isPhoto
      ? null
      : isAudio
        ? (job.loudnessLufs ?? -16)
        : job.loudnessLufs;
    const ext = formatExtensionForRenderFormat(format);
    const base = sanitizeFilenameSegment(stripRenderFileExtension(job.outputPath)) || "shitateya";
    const matchedPreset = DELIVER_PRESETS.find((preset) => preset.id === job.presetId);
    const nextPresetId: RenderJobPresetId =
      matchedPreset && matchedPreset.format === format ? matchedPreset.id : "custom";
    const nextEstimatedBytes = estimateRenderJobBytes({
      format,
      width: nextWidth,
      height: nextHeight,
      fps: nextFps,
      durationMs: nextDurationMs,
      qualityPreset: job.qualityPreset,
      customBitrateKbps: isPhoto || isAudio ? null : job.customBitrateKbps,
      audioBitrateKbps: isAudio ? 192 : undefined,
      layerCount,
    });
    return {
      ...job,
      presetId: nextPresetId,
      format,
      outputPath: `${base}.${ext}`,
      width: nextWidth,
      height: nextHeight,
      fps: nextFps,
      durationMs: nextDurationMs,
      loudnessLufs: nextLoudnessLufs,
      estimatedBytes: nextEstimatedBytes,
      customBitrateKbps: isPhoto || isAudio ? null : job.customBitrateKbps,
    };
  });
}

/**
 * Applies a batch filename template to all `queued` jobs while preserving non-queued
 * jobs untouched. Forbidden characters are sanitized and duplicate paths receive automatic
 * numeric suffixes so silent overwrites never occur.
 */
export function applyBulkNamingTemplate(
  jobs: readonly RenderQueueJob[],
  template: string,
  options: { readonly projectName: string; readonly date?: string | Date },
): ApplyBulkNamingResult {
  const trimmedTemplate = template.trim();
  if (!trimmedTemplate) {
    return {
      jobs: [...jobs],
      appliedCount: 0,
      renamedJobIds: [],
      rejectedReason: "empty_template",
    };
  }

  const queuedCount = jobs.filter((job) => job.status === "queued").length;
  if (queuedCount === 0) {
    return {
      jobs: [...jobs],
      appliedCount: 0,
      renamedJobIds: [],
      rejectedReason: "no_queued_jobs",
    };
  }

  const projectSlug = sanitizeFilenameSegment(options.projectName) || "shitateya_project";
  const dateStamp = formatCompactDateStamp(options.date);
  const usedLowerPaths = new Set<string>();
  for (const job of jobs) {
    if (job.status !== "queued") {
      const preserved = job.outputPath.trim().toLowerCase();
      if (preserved) usedLowerPaths.add(preserved);
    }
  }

  const renamedJobIds: string[] = [];
  let queuedIndex = 0;

  const nextJobs = jobs.map((job) => {
    if (job.status !== "queued") {
      return job;
    }
    queuedIndex += 1;
    const indexLabel = String(queuedIndex).padStart(2, "0");
    const resLabel =
      job.format === "audio_aac"
        ? "audio"
        : job.width > 0 && job.height > 0
          ? `${job.width}x${job.height}`
          : "default";
    const rawExpanded = trimmedTemplate
      .replaceAll("{project}", projectSlug)
      .replaceAll("{preset}", presetSlugForJob(job))
      .replaceAll("{date}", dateStamp)
      .replaceAll("{index}", indexLabel)
      .replaceAll("{format}", sanitizeFilenameSegment(job.format))
      .replaceAll("{res}", resLabel);

    const ext = formatExtensionForRenderFormat(job.format);
    const uniquePath = ensureUniqueOutputPath(rawExpanded, ext, usedLowerPaths);
    renamedJobIds.push(job.id);
    return {
      ...job,
      outputPath: uniquePath,
    };
  });

  return {
    jobs: nextJobs,
    appliedCount: renamedJobIds.length,
    renamedJobIds,
    rejectedReason: null,
  };
}

/**
 * Re-queues ONLY failed jobs so already completed renders are preserved untouched.
 */
export function retryFailedJobs(jobs: readonly RenderQueueJob[]): RenderQueueJob[] {
  return jobs.map((job) =>
    job.status === "failed"
      ? {
          ...job,
          status: "queued",
          progressPct: 0,
          errorMessage: undefined,
          completedAt: undefined,
        }
      : job,
  );
}

export function clearCompletedJobs(jobs: readonly RenderQueueJob[]): RenderQueueJob[] {
  return jobs.filter((job) => job.status !== "completed");
}

function isAbortLikeError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

/**
 * Executes all `queued` jobs strictly sequentially.
 * Per-job failures are captured cleanly on the failed job without crashing or halting
 * subsequent queued jobs, unless the caller aborts via `signal`.
 */
export async function runRenderQueueSequential(
  jobs: readonly RenderQueueJob[],
  executorFn: RenderJobExecutor,
  onJobUpdate?: (updatedJob: RenderQueueJob, allJobs: RenderQueueJob[]) => void,
  signal?: AbortSignal,
): Promise<RenderQueueRunSummary> {
  const workingJobs: RenderQueueJob[] = jobs.map((job) => ({ ...job }));
  const completedIds: string[] = [];
  const failedIds: string[] = [];
  const cancelledIds: string[] = [];
  let aborted = false;

  const commitJob = (index: number, nextJob: RenderQueueJob): void => {
    workingJobs[index] = nextJob;
    onJobUpdate?.(
      nextJob,
      workingJobs.map((item) => ({ ...item })),
    );
  };

  for (let i = 0; i < workingJobs.length; i += 1) {
    const current = workingJobs[i];
    if (current.status !== "queued") {
      continue;
    }

    if (signal?.aborted) {
      aborted = true;
      const cancelledJob: RenderQueueJob = {
        ...current,
        status: "cancelled",
        errorMessage: undefined,
      };
      cancelledIds.push(cancelledJob.id);
      commitJob(i, cancelledJob);
      continue;
    }

    let lastReportedProgress = 10;
    const runningJob: RenderQueueJob = {
      ...current,
      status: "running",
      progressPct: lastReportedProgress,
      errorMessage: undefined,
      completedAt: undefined,
    };
    commitJob(i, runningJob);

    const reportProgress = (pct: number): void => {
      if (signal?.aborted) return;
      const clamped = Math.max(0, Math.min(99, Math.round(pct)));
      lastReportedProgress = clamped;
      const progressedJob: RenderQueueJob = {
        ...workingJobs[i],
        status: "running",
        progressPct: clamped,
      };
      commitJob(i, progressedJob);
    };

    try {
      await executorFn(workingJobs[i], { signal, reportProgress });
      if (signal?.aborted) {
        aborted = true;
        const cancelledJob: RenderQueueJob = {
          ...workingJobs[i],
          status: "cancelled",
          progressPct: lastReportedProgress,
          errorMessage: undefined,
        };
        cancelledIds.push(cancelledJob.id);
        commitJob(i, cancelledJob);
        continue;
      }

      const completedJob: RenderQueueJob = {
        ...workingJobs[i],
        status: "completed",
        progressPct: 100,
        errorMessage: undefined,
        completedAt: new Date().toISOString(),
      };
      completedIds.push(completedJob.id);
      commitJob(i, completedJob);
    } catch (err) {
      if (signal?.aborted || isAbortLikeError(err)) {
        aborted = true;
        const cancelledJob: RenderQueueJob = {
          ...workingJobs[i],
          status: "cancelled",
          progressPct: lastReportedProgress,
          errorMessage: undefined,
        };
        cancelledIds.push(cancelledJob.id);
        commitJob(i, cancelledJob);
        continue;
      }

      const errorMessage =
        err instanceof Error && err.message.trim().length > 0
          ? err.message
          : typeof err === "string" && err.trim().length > 0
            ? err
            : "書き出し処理中に予期しないエラーが発生しました";
      const failedJob: RenderQueueJob = {
        ...workingJobs[i],
        status: "failed",
        progressPct: lastReportedProgress,
        errorMessage,
        completedAt: undefined,
      };
      failedIds.push(failedJob.id);
      commitJob(i, failedJob);
    }
  }

  return {
    jobs: workingJobs,
    completedIds,
    failedIds,
    cancelledIds,
    aborted,
  };
}

// ---------------------------------------------------------------------------
// localStorage-backed reactive store (shitateya:renderQueue:v1)
// ---------------------------------------------------------------------------

function resolveDefaultStorage(): StorageLike | null {
  try {
    if (
      typeof globalThis !== "undefined" &&
      "localStorage" in globalThis &&
      globalThis.localStorage
    ) {
      return globalThis.localStorage;
    }
  } catch {
    // Ignore restricted storage access in sandboxed or SSR environments.
  }
  return null;
}

function isValidRenderQueueJob(value: unknown): value is RenderQueueJob {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<RenderQueueJob>;
  return (
    typeof candidate.id === "string" &&
    candidate.id.length > 0 &&
    typeof candidate.projectId === "string" &&
    typeof candidate.label === "string" &&
    typeof candidate.presetId === "string" &&
    typeof candidate.format === "string" &&
    typeof candidate.outputPath === "string" &&
    typeof candidate.width === "number" &&
    typeof candidate.height === "number" &&
    typeof candidate.fps === "number" &&
    typeof candidate.qualityPreset === "string" &&
    typeof candidate.durationMs === "number" &&
    typeof candidate.estimatedBytes === "number" &&
    typeof candidate.status === "string" &&
    typeof candidate.progressPct === "number" &&
    typeof candidate.createdAt === "string"
  );
}

export function loadRenderQueueFromStorage(storage?: StorageLike | null): RenderQueueJob[] {
  const targetStorage = storage === undefined ? resolveDefaultStorage() : storage;
  if (!targetStorage) return [];
  try {
    const raw = targetStorage.getItem(RENDER_QUEUE_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidRenderQueueJob).map((job) =>
      // Any job left "running" across a page reload is safely restored to "queued".
      job.status === "running" ? { ...job, status: "queued" as const, progressPct: 0 } : job,
    );
  } catch {
    return [];
  }
}

export function saveRenderQueueToStorage(
  jobs: readonly RenderQueueJob[],
  storage?: StorageLike | null,
): void {
  const targetStorage = storage === undefined ? resolveDefaultStorage() : storage;
  if (!targetStorage) return;
  try {
    targetStorage.setItem(RENDER_QUEUE_STORAGE_KEY, JSON.stringify(jobs));
  } catch {
    // Ignore storage quota errors cleanly.
  }
}

let queueState: RenderQueueJob[] = loadRenderQueueFromStorage();
const listeners = new Set<() => void>();

function emitQueueChange(nextJobs: RenderQueueJob[]): void {
  queueState = nextJobs;
  saveRenderQueueToStorage(queueState);
  for (const listener of listeners) {
    listener();
  }
}

export function getRenderQueueJobs(): readonly RenderQueueJob[] {
  return queueState;
}

export function subscribeRenderQueue(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useRenderQueueJobs(): readonly RenderQueueJob[] {
  return useSyncExternalStore(subscribeRenderQueue, getRenderQueueJobs, getRenderQueueJobs);
}

export const renderQueueActions = {
  setJobs(nextJobs: readonly RenderQueueJob[]): RenderQueueJob[] {
    const cloned = nextJobs.map((job) => ({ ...job }));
    emitQueueChange(cloned);
    return cloned;
  },
  enqueue(job: RenderQueueJob): RenderQueueJob {
    emitQueueChange([...queueState, job]);
    return job;
  },
  enqueuePreset(params: Parameters<typeof createPresetRenderJob>[0]): RenderQueueJob {
    const job = createPresetRenderJob(params);
    emitQueueChange([...queueState, job]);
    return job;
  },
  enqueueCustom(params: Parameters<typeof createCustomRenderJob>[0]): RenderQueueJob {
    const job = createCustomRenderJob(params);
    emitQueueChange([...queueState, job]);
    return job;
  },
  move(jobId: string, direction: "up" | "down"): RenderQueueJob[] {
    const next = moveRenderJob(queueState, jobId, direction);
    emitQueueChange(next);
    return next;
  },
  remove(jobId: string): RenderQueueJob[] {
    const next = removeRenderJob(queueState, jobId);
    emitQueueChange(next);
    return next;
  },
  updateOutputPath(jobId: string, outputPath: string): RenderQueueJob[] {
    const next = updateRenderJobOutputPath(queueState, jobId, outputPath);
    emitQueueChange(next);
    return next;
  },
  duplicate(jobId: string): RenderQueueJob[] {
    const next = duplicateRenderJob(queueState, jobId);
    emitQueueChange(next);
    return next;
  },
  updatePreset(jobId: string, presetId: DeliverPresetId, layerCount?: number): RenderQueueJob[] {
    const next = updateRenderJobPreset(queueState, jobId, presetId, layerCount);
    emitQueueChange(next);
    return next;
  },
  updateFormat(jobId: string, format: RenderQueueFormat, layerCount?: number): RenderQueueJob[] {
    const next = updateRenderJobFormat(queueState, jobId, format, layerCount);
    emitQueueChange(next);
    return next;
  },
  applyNamingTemplate(
    template: string,
    options: { readonly projectName: string; readonly date?: string | Date },
  ): ApplyBulkNamingResult {
    const result = applyBulkNamingTemplate(queueState, template, options);
    if (result.rejectedReason === null) {
      emitQueueChange(result.jobs);
    }
    return result;
  },
  retryFailed(): RenderQueueJob[] {
    const next = retryFailedJobs(queueState);
    emitQueueChange(next);
    return next;
  },
  clearCompleted(): RenderQueueJob[] {
    const next = clearCompletedJobs(queueState);
    emitQueueChange(next);
    return next;
  },
  reloadFromStorage(storage?: StorageLike | null): RenderQueueJob[] {
    const loaded = loadRenderQueueFromStorage(storage);
    queueState = loaded;
    for (const listener of listeners) {
      listener();
    }
    return loaded;
  },
  reset(): void {
    emitQueueChange([]);
  },
};
