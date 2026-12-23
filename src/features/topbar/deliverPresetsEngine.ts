import type { ProjectAspectPresetId } from "../../app/studioTypes";
import {
  type AudioSampleRateHz,
  type ExportQualityPresetId,
  type ExportRangeMode,
  formatByteSize,
  getExportQualityPreset,
  type LoudnessTargetId,
  recommendVideoBitrateKbps,
  resolveExportRange,
  type SnsDeliveryPresetId,
  type VideoExportFormat,
} from "./exportEstimator";

export type DeliverSocialPresetId =
  | "youtube_1080p"
  | "shorts_tiktok_reels"
  | "instagram_feed"
  | "x_twitter"
  | "archive_master"
  | "quick_preview";

export const CUSTOM_DELIVER_PRESETS_STORAGE_KEY = "shitateya.deliver.customPresets.v1";

export interface CustomDeliverPreset {
  readonly id: string;
  readonly label: string;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly format: VideoExportFormat;
  readonly qualityPreset: ExportQualityPresetId;
  readonly videoBitrateKbps: number;
  readonly includeSubtitles: boolean;
  readonly loudnessTarget: LoudnessTargetId;
  readonly createdAtIso: string;
  readonly isCustom: true;
}

export interface CustomDeliverPresetStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

let memoryCustomDeliverPresets: CustomDeliverPreset[] = [];

function resolveDeliverStorage(
  explicit?: CustomDeliverPresetStorageLike | null,
): CustomDeliverPresetStorageLike | null {
  if (explicit !== undefined) return explicit;
  try {
    if (typeof globalThis.localStorage !== "undefined" && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Fallback to memory
  }
  return null;
}

export function isValidCustomDeliverPresetRecord(raw: unknown): raw is CustomDeliverPreset {
  if (!raw || typeof raw !== "object") return false;
  const o = raw as Record<string, unknown>;
  const label = typeof o.label === "string" ? o.label.trim() : "";
  const w = typeof o.width === "number" ? o.width : Number.NaN;
  const h = typeof o.height === "number" ? o.height : Number.NaN;
  const fps = typeof o.fps === "number" ? o.fps : Number.NaN;
  const br = typeof o.videoBitrateKbps === "number" ? o.videoBitrateKbps : Number.NaN;
  return (
    label.length > 0 &&
    Number.isFinite(w) &&
    w >= 64 &&
    w <= 8192 &&
    Number.isFinite(h) &&
    h >= 64 &&
    h <= 8192 &&
    Number.isFinite(fps) &&
    fps >= 1 &&
    fps <= 240 &&
    Number.isFinite(br) &&
    br >= 100 &&
    br <= 500_000 &&
    typeof o.format === "string" &&
    typeof o.qualityPreset === "string" &&
    typeof o.includeSubtitles === "boolean"
  );
}

export function loadCustomDeliverPresets(
  storage?: CustomDeliverPresetStorageLike | null,
): CustomDeliverPreset[] {
  const target = resolveDeliverStorage(storage);
  if (!target) return memoryCustomDeliverPresets.map((item) => ({ ...item }));
  try {
    const raw = target.getItem(CUSTOM_DELIVER_PRESETS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    const rawList = Array.isArray(parsed)
      ? parsed
      : parsed &&
          typeof parsed === "object" &&
          Array.isArray((parsed as { presets?: unknown }).presets)
        ? (parsed as { presets: unknown[] }).presets
        : null;
    if (!rawList) return [];
    const seenIds = new Set<string>();
    const out: CustomDeliverPreset[] = [];
    for (const item of rawList) {
      if (!isValidCustomDeliverPresetRecord(item)) continue;
      const cleanId =
        typeof item.id === "string" && item.id.trim().length > 0
          ? item.id.trim()
          : `custom_deliver_${out.length + 1}`;
      if (seenIds.has(cleanId)) continue;
      seenIds.add(cleanId);
      out.push({
        ...item,
        id: cleanId,
        label: item.label.trim(),
        width: Math.round(item.width),
        height: Math.round(item.height),
        fps: Math.round(item.fps * 1000) / 1000,
        videoBitrateKbps: Math.round(item.videoBitrateKbps),
        loudnessTarget: item.loudnessTarget ?? "lufs_14",
        createdAtIso:
          typeof item.createdAtIso === "string" ? item.createdAtIso : new Date().toISOString(),
        isCustom: true,
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function saveCustomDeliverPresets(
  presets: readonly CustomDeliverPreset[],
  storage?: CustomDeliverPresetStorageLike | null,
): void {
  memoryCustomDeliverPresets = presets.map((item) => ({ ...item }));
  const target = resolveDeliverStorage(storage);
  if (!target) return;
  try {
    target.setItem(CUSTOM_DELIVER_PRESETS_STORAGE_KEY, JSON.stringify({ version: 1, presets }));
  } catch {
    // Ignore storage quota errors
  }
}

export function clearCustomDeliverPresets(storage?: CustomDeliverPresetStorageLike | null): void {
  memoryCustomDeliverPresets = [];
  const target = resolveDeliverStorage(storage);
  if (!target?.removeItem) return;
  try {
    target.removeItem(CUSTOM_DELIVER_PRESETS_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export interface CreateCustomDeliverPresetInput {
  readonly label: string;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly format: VideoExportFormat;
  readonly qualityPreset: ExportQualityPresetId;
  readonly videoBitrateKbps: number;
  readonly includeSubtitles: boolean;
  readonly loudnessTarget: LoudnessTargetId;
  readonly nowIso?: string;
}

export type CreateCustomDeliverPresetResult =
  | { ok: true; preset: CustomDeliverPreset; nextPresets: CustomDeliverPreset[] }
  | { ok: false; error: string };

export function validateAndCreateCustomDeliverPreset(
  input: CreateCustomDeliverPresetInput,
  existingCustom: readonly CustomDeliverPreset[],
): CreateCustomDeliverPresetResult {
  const label = input.label.trim();
  if (!label) {
    return { ok: false, error: "プリセット名を入力してください。" };
  }
  if (!Number.isFinite(input.width) || input.width < 64 || input.width > 8192) {
    return { ok: false, error: "幅は 64px〜8192px の範囲で指定してください。" };
  }
  if (!Number.isFinite(input.height) || input.height < 64 || input.height > 8192) {
    return { ok: false, error: "高さは 64px〜8192px の範囲で指定してください。" };
  }
  if (!Number.isFinite(input.fps) || input.fps < 1 || input.fps > 240) {
    return { ok: false, error: "フレームレートは 1〜240 fps の範囲で指定してください。" };
  }
  if (
    !Number.isFinite(input.videoBitrateKbps) ||
    input.videoBitrateKbps < 100 ||
    input.videoBitrateKbps > 500_000
  ) {
    return { ok: false, error: "ビットレートは 100〜500,000 kbps の範囲で指定してください。" };
  }
  const normalized = label.toLowerCase();
  const isDuplicate =
    DELIVER_SOCIAL_PRESETS.some((p) => p.label.trim().toLowerCase() === normalized) ||
    DELIVER_SOCIAL_PRESETS.some((p) => p.shortLabel.trim().toLowerCase() === normalized) ||
    existingCustom.some((p) => p.label.trim().toLowerCase() === normalized);
  if (isDuplicate) {
    return { ok: false, error: `「${label}」はすでに登録されています。` };
  }
  const id = `custom_deliver_${Math.round(input.width)}x${Math.round(input.height)}_${existingCustom.length + 1}_${Date.now().toString(36)}`;
  const preset: CustomDeliverPreset = {
    id,
    label,
    width: Math.round(input.width),
    height: Math.round(input.height),
    fps: Math.round(input.fps * 1000) / 1000,
    format: input.format,
    qualityPreset: input.qualityPreset,
    videoBitrateKbps: Math.round(input.videoBitrateKbps),
    includeSubtitles: Boolean(input.includeSubtitles),
    loudnessTarget: input.loudnessTarget,
    createdAtIso: input.nowIso ?? new Date().toISOString(),
    isCustom: true,
  };
  return { ok: true, preset, nextPresets: [...existingCustom, preset] };
}

/**
 * 標準の配信プリセットは削除対象外として保護し、自作プリセットのみ削除する。
 */
export function removeCustomDeliverPreset(
  existingCustom: readonly CustomDeliverPreset[],
  presetId: string,
): CustomDeliverPreset[] {
  if (DELIVER_SOCIAL_PRESETS.some((p) => (p.id as string) === presetId)) {
    return [...existingCustom];
  }
  return existingCustom.filter((p) => p.id !== presetId);
}

export function exportCustomDeliverPresetsJson(presets: readonly CustomDeliverPreset[]): string {
  return JSON.stringify(
    {
      version: 1,
      presets: presets.map((p) => ({
        id: p.id,
        label: p.label,
        width: p.width,
        height: p.height,
        fps: p.fps,
        format: p.format,
        qualityPreset: p.qualityPreset,
        videoBitrateKbps: p.videoBitrateKbps,
        includeSubtitles: p.includeSubtitles,
        loudnessTarget: p.loudnessTarget,
        createdAtIso: p.createdAtIso,
        isCustom: true,
      })),
    },
    null,
    2,
  );
}

export type ImportCustomDeliverPresetsResult =
  | {
      ok: true;
      addedCount: number;
      skippedCount: number;
      nextPresets: CustomDeliverPreset[];
    }
  | { ok: false; error: string };

/**
 * 共有 JSON を検証してインポートする。同名重複は上書きせずスキップして件数を返す。
 * 破損 JSON または不正要素のみの場合は既存プリセットを変更せずエラーを返す。
 */
export function importCustomDeliverPresetsJson(
  rawJson: string,
  existingCustom: readonly CustomDeliverPreset[],
): ImportCustomDeliverPresetsResult {
  const trimmed = rawJson.trim();
  if (!trimmed) {
    return { ok: false, error: "JSON テキストを入力してください。" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      error: "JSON の形式が正しくありません。既存のプリセットは変更されませんでした。",
    };
  }
  const rawList = Array.isArray(parsed)
    ? parsed
    : parsed &&
        typeof parsed === "object" &&
        Array.isArray((parsed as { presets?: unknown }).presets)
      ? (parsed as { presets: unknown[] }).presets
      : null;
  if (!rawList) {
    return { ok: false, error: "プリセット一覧（presets 配列）が見つかりません。" };
  }
  const next = [...existingCustom];
  let addedCount = 0;
  let skippedCount = 0;
  for (const item of rawList) {
    if (!isValidCustomDeliverPresetRecord(item)) {
      skippedCount += 1;
      continue;
    }
    const created = validateAndCreateCustomDeliverPreset(
      {
        label: item.label,
        width: item.width,
        height: item.height,
        fps: item.fps,
        format: item.format,
        qualityPreset: item.qualityPreset,
        videoBitrateKbps: item.videoBitrateKbps,
        includeSubtitles: item.includeSubtitles,
        loudnessTarget: item.loudnessTarget ?? "lufs_14",
        nowIso: item.createdAtIso,
      },
      next,
    );
    if (created.ok) {
      next.push(created.preset);
      addedCount += 1;
    } else {
      skippedCount += 1;
    }
  }
  if (addedCount === 0 && rawList.length > 0 && skippedCount === rawList.length) {
    return {
      ok: true,
      addedCount: 0,
      skippedCount,
      nextPresets: next,
    };
  }
  return { ok: true, addedCount, skippedCount, nextPresets: next };
}

export type DeliverResolutionOptionId =
  | "uhd_4k"
  | "landscape_16_9"
  | "vertical_9_16"
  | "square_1_1"
  | "instagram_4_5"
  | "hd_720p"
  | "vertical_720p"
  | "project_current";

export type DeliverComplianceStatus = "ok" | "warn";

export type DeliverComplianceCheckId = "aspect" | "duration" | "loudness" | "resolution";

export interface DeliverCanvasDimensions {
  readonly width: number;
  readonly height: number;
  readonly fps?: number;
}

export interface DeliverSocialPresetSpec {
  readonly id: DeliverSocialPresetId;
  readonly label: string;
  readonly shortLabel: string;
  readonly badge: string;
  readonly description: string;
  /** Target output width in pixels, or null when inheriting native project canvas. */
  readonly width: number | null;
  /** Target output height in pixels, or null when inheriting native project canvas. */
  readonly height: number | null;
  /** When true, flips target width/height to match portrait project canvases (e.g. 720p preview). */
  readonly adaptOrientationToCanvas?: boolean;
  /** Default output FPS, or null when inheriting project timeline FPS. */
  readonly fps: number | null;
  readonly recommendedFps: readonly number[];
  readonly aspectPresetId: ProjectAspectPresetId;
  readonly resolutionOptionId: DeliverResolutionOptionId;
  readonly format: VideoExportFormat;
  readonly qualityPreset: ExportQualityPresetId;
  readonly targetVideoBitrateKbps: number;
  readonly audioBitrateKbps: 192 | 320;
  readonly loudnessTarget: LoudnessTargetId;
  readonly audioSampleRateHz: AudioSampleRateHz;
  /** Platform maximum duration in milliseconds, or null when unrestricted. */
  readonly maxDurationMs: number | null;
  /** Optional highlight recommendation duration (e.g. 60s for Shorts). */
  readonly highlightDurationMs?: number | null;
  readonly durationLimitLabel?: string | null;
  /** Optional mapping to legacy SNS_DELIVERY_PRESETS id for backward compatibility. */
  readonly legacySnsPresetId?: SnsDeliveryPresetId;
}

export const DELIVER_SOCIAL_PRESETS: readonly DeliverSocialPresetSpec[] = [
  {
    id: "youtube_1080p",
    label: "YouTube 横型 1080p",
    shortLabel: "YouTube 横型 1080p",
    badge: "1920×1080 · 12Mbps",
    description: "16:9 フルHD 30/60fps · 高画質SNS · -14 LUFS",
    width: 1920,
    height: 1080,
    fps: 30,
    recommendedFps: [30, 60],
    aspectPresetId: "landscape_16_9",
    resolutionOptionId: "landscape_16_9",
    format: "mp4_h264",
    qualityPreset: "high",
    targetVideoBitrateKbps: 12000,
    audioBitrateKbps: 192,
    loudnessTarget: "lufs_14",
    audioSampleRateHz: 48000,
    maxDurationMs: null,
    legacySnsPresetId: "youtube_1080p",
  },
  {
    id: "shorts_tiktok_reels",
    label: "Shorts / TikTok / Reels 縦型",
    shortLabel: "Shorts / TikTok / Reels",
    badge: "1080×1920 · 10Mbps",
    description: "9:16 縦型 30fps · SNS標準 · -14 LUFS · 最大3分",
    width: 1080,
    height: 1920,
    fps: 30,
    recommendedFps: [30, 60],
    aspectPresetId: "vertical_9_16",
    resolutionOptionId: "vertical_9_16",
    format: "mp4_h264",
    qualityPreset: "sns_standard",
    targetVideoBitrateKbps: 10000,
    audioBitrateKbps: 192,
    loudnessTarget: "lufs_14",
    audioSampleRateHz: 48000,
    maxDurationMs: 180_000,
    highlightDurationMs: 60_000,
    durationLimitLabel: "3分（60秒以内推奨）",
    legacySnsPresetId: "tiktok_reels",
  },
  {
    id: "instagram_feed",
    label: "Instagram フィード 4:5",
    shortLabel: "Instagram 4:5",
    badge: "1080×1350 · 8Mbps",
    description: "4:5 縦長 30fps · SNS標準 · -14 LUFS",
    width: 1080,
    height: 1350,
    fps: 30,
    recommendedFps: [30],
    aspectPresetId: "vertical_9_16",
    resolutionOptionId: "instagram_4_5",
    format: "mp4_h264",
    qualityPreset: "sns_standard",
    targetVideoBitrateKbps: 8000,
    audioBitrateKbps: 192,
    loudnessTarget: "lufs_14",
    audioSampleRateHz: 48000,
    maxDurationMs: null,
  },
  {
    id: "x_twitter",
    label: "X（旧Twitter）最適",
    shortLabel: "X（旧Twitter）最適",
    badge: "1920×1080 · 6Mbps",
    description: "16:9 30fps · バランス圧縮 · -14 LUFS · 上限2分20秒",
    width: 1920,
    height: 1080,
    fps: 30,
    recommendedFps: [30, 60],
    aspectPresetId: "landscape_16_9",
    resolutionOptionId: "landscape_16_9",
    format: "mp4_h264",
    qualityPreset: "sns_standard",
    targetVideoBitrateKbps: 6000,
    audioBitrateKbps: 192,
    loudnessTarget: "lufs_14",
    audioSampleRateHz: 48000,
    maxDurationMs: 140_000,
    durationLimitLabel: "2分20秒",
    legacySnsPresetId: "x_video",
  },
  {
    id: "archive_master",
    label: "マスター高画質保存",
    shortLabel: "マスター高画質保存",
    badge: "作品原寸 · 24Mbps",
    description: "原寸解像度 · マスター品質 · 320kbps音声 · -16 LUFS",
    width: null,
    height: null,
    fps: null,
    recommendedFps: [24, 30, 60],
    aspectPresetId: "landscape_16_9",
    resolutionOptionId: "project_current",
    format: "mp4_h264",
    qualityPreset: "master",
    targetVideoBitrateKbps: 24000,
    audioBitrateKbps: 320,
    loudnessTarget: "lufs_16",
    audioSampleRateHz: 48000,
    maxDurationMs: null,
  },
  {
    id: "quick_preview",
    label: "軽量確認共有",
    shortLabel: "軽量確認共有",
    badge: "720p · 3.5Mbps",
    description: "1280×720 / 720×1280 · 軽量高速 · -14 LUFS",
    width: 1280,
    height: 720,
    adaptOrientationToCanvas: true,
    fps: 30,
    recommendedFps: [24, 30],
    aspectPresetId: "landscape_16_9",
    resolutionOptionId: "hd_720p",
    format: "mp4_h264",
    qualityPreset: "lightweight",
    targetVideoBitrateKbps: 3500,
    audioBitrateKbps: 192,
    loudnessTarget: "lufs_14",
    audioSampleRateHz: 48000,
    maxDurationMs: null,
  },
];

export interface ResolvedDeliverPresetSettings {
  readonly preset: DeliverSocialPresetSpec;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly aspectPresetId: ProjectAspectPresetId;
  readonly resolutionOptionId: DeliverResolutionOptionId;
  readonly format: VideoExportFormat;
  readonly qualityPreset: ExportQualityPresetId;
  readonly targetVideoBitrateKbps: number;
  readonly audioBitrateKbps: 192 | 320;
  readonly loudnessTarget: LoudnessTargetId;
  readonly audioSampleRateHz: AudioSampleRateHz;
}

export interface ExportFileSizeEstimateInput {
  readonly width: number;
  readonly height: number;
  readonly fps?: number;
  readonly format?: VideoExportFormat;
  readonly qualityPreset: ExportQualityPresetId;
  /** Optional explicit video bitrate target (e.g., from preset or user override). */
  readonly targetVideoBitrateKbps?: number | null;
  /** Stereo audio bitrate override (192 or 320 kbps). Defaults to 320 for master, else 192. */
  readonly audioBitrateKbps?: 192 | 320 | number | null;
  readonly includeAudio?: boolean;
  /** Full timeline duration in ms (paired with rangeMode & I/O range). */
  readonly totalDurationMs?: number;
  readonly rangeMode?: ExportRangeMode;
  readonly inPointMs?: number | null;
  readonly outPointMs?: number | null;
  /** Direct duration in ms when totalDurationMs is omitted. */
  readonly durationMs?: number;
}

export interface ExportFileSizeEstimateResult {
  readonly estimatedBytes: number;
  readonly formattedSize: string;
  readonly videoMbps: number;
  readonly videoBitrateKbps: number;
  readonly audioKbps: number;
  readonly totalBitrateKbps: number;
  readonly effectiveDurationSec: number;
  readonly rangeStartMs: number;
  readonly rangeEndMs: number;
  readonly isIoRangeApplied: boolean;
}

export interface DeliverComplianceSuggestedAction {
  readonly type:
    | "open_project_settings"
    | "match_canvas_resolution"
    | "match_preset_resolution"
    | "apply_loudness"
    | "trim_to_limit";
  readonly label: string;
  readonly targetLoudness?: LoudnessTargetId;
  readonly targetWidth?: number;
  readonly targetHeight?: number;
  readonly targetMaxDurationMs?: number;
}

export interface DeliverComplianceCheck {
  readonly id: DeliverComplianceCheckId;
  readonly label: string;
  readonly status: DeliverComplianceStatus;
  readonly message: string;
  readonly suggestedAction?: DeliverComplianceSuggestedAction;
}

export interface DeliverComplianceReport {
  readonly presetId: DeliverSocialPresetId;
  readonly presetLabel: string;
  readonly overallStatus: DeliverComplianceStatus;
  readonly warningCount: number;
  readonly okCount: number;
  readonly checks: readonly DeliverComplianceCheck[];
}

export function getDeliverSocialPreset(id: DeliverSocialPresetId): DeliverSocialPresetSpec {
  return DELIVER_SOCIAL_PRESETS.find((preset) => preset.id === id) ?? DELIVER_SOCIAL_PRESETS[0];
}

export type DeliverSummaryPlatformId = "youtube_4k" | "youtube_1080p" | "tiktok_reels" | "x_post";

/**
 * Maps a delivery social preset to the legacy platform compliance badge ID it supersedes,
 * preventing duplicate or contradictory badges for the same platform in the summary bar.
 */
export function mapDeliverPresetToSummaryPlatformId(
  presetId: DeliverSocialPresetId,
): DeliverSummaryPlatformId | null {
  switch (presetId) {
    case "youtube_1080p":
      return "youtube_1080p";
    case "shorts_tiktok_reels":
      return "tiktok_reels";
    case "x_twitter":
      return "x_post";
    default:
      return null;
  }
}

export function mapLegacySnsToDeliverPreset(
  legacyId: SnsDeliveryPresetId | null | undefined,
): DeliverSocialPresetId | null {
  switch (legacyId) {
    case "youtube_1080p":
      return "youtube_1080p";
    case "tiktok_reels":
      return "shorts_tiktok_reels";
    case "x_video":
      return "x_twitter";
    default:
      return null;
  }
}

function inferAspectId(width: number, height: number): ProjectAspectPresetId {
  if (height > width) return "vertical_9_16";
  if (Math.abs(width - height) <= 16) return "square_1_1";
  return "landscape_16_9";
}

function resolveCanvasResolutionId(width: number, height: number): DeliverResolutionOptionId {
  if (width === 3840 && height === 2160) return "uhd_4k";
  if (width === 1920 && height === 1080) return "landscape_16_9";
  if (width === 1080 && height === 1920) return "vertical_9_16";
  if (width === 1080 && height === 1080) return "square_1_1";
  if (width === 1080 && height === 1350) return "instagram_4_5";
  if (width === 1280 && height === 720) return "hd_720p";
  if (width === 720 && height === 1280) return "vertical_720p";
  return "project_current";
}

/**
 * Resolves a curated delivery preset against the current project canvas dimensions and FPS.
 */
export function resolveDeliverPresetForCanvas(
  presetOrId: DeliverSocialPresetSpec | DeliverSocialPresetId,
  projectCanvas: DeliverCanvasDimensions,
): ResolvedDeliverPresetSettings {
  const preset = typeof presetOrId === "string" ? getDeliverSocialPreset(presetOrId) : presetOrId;
  const canvasWidth = Math.max(16, Math.round(projectCanvas.width || 1920));
  const canvasHeight = Math.max(16, Math.round(projectCanvas.height || 1080));
  const canvasFps = Math.max(1, Math.min(240, Math.round(projectCanvas.fps || 30)));
  const isPortraitCanvas = canvasHeight > canvasWidth;

  let width = preset.width ?? canvasWidth;
  let height = preset.height ?? canvasHeight;
  let resolutionOptionId: DeliverResolutionOptionId = preset.resolutionOptionId;

  if (preset.width == null || preset.height == null) {
    width = canvasWidth;
    height = canvasHeight;
    resolutionOptionId = resolveCanvasResolutionId(canvasWidth, canvasHeight);
  } else if (preset.adaptOrientationToCanvas && isPortraitCanvas && width > height) {
    width = preset.height;
    height = preset.width;
    resolutionOptionId = "vertical_720p";
  }

  return {
    preset,
    width,
    height,
    fps: preset.fps ?? canvasFps,
    aspectPresetId: inferAspectId(width, height),
    resolutionOptionId,
    format: preset.format,
    qualityPreset: preset.qualityPreset,
    targetVideoBitrateKbps: preset.targetVideoBitrateKbps,
    audioBitrateKbps: preset.audioBitrateKbps,
    loudnessTarget: preset.loudnessTarget,
    audioSampleRateHz: preset.audioSampleRateHz,
  };
}

/**
 * Live video file size & bitrate estimator honoring I/O range, resolution, FPS, quality,
 * explicit preset/manual target bitrate, and stereo 192 / 320 kbps audio.
 */
export function estimateExportFileSize(
  input: ExportFileSizeEstimateInput,
): ExportFileSizeEstimateResult {
  const safeWidth = Math.max(16, Math.round(input.width || 1920));
  const safeHeight = Math.max(16, Math.round(input.height || 1080));
  const safeFps = Math.max(1, Math.min(240, input.fps ?? 30));
  const format: VideoExportFormat = input.format ?? "mp4_h264";

  let rangeStartMs = 0;
  let rangeEndMs = 0;
  let isIoRangeApplied = false;
  let effectiveDurationSec = 0;

  if (typeof input.totalDurationMs === "number" && Number.isFinite(input.totalDurationMs)) {
    const resolved = resolveExportRange({
      totalDurationMs: input.totalDurationMs,
      rangeMode: input.rangeMode ?? "full",
      inPointMs: input.inPointMs,
      outPointMs: input.outPointMs,
    });
    rangeStartMs = resolved.startMs;
    rangeEndMs = resolved.endMs;
    isIoRangeApplied = resolved.isIoActive;
    effectiveDurationSec = resolved.durationSec;
  } else {
    const safeDurationMs = Math.max(0, Math.round(input.durationMs ?? 0));
    effectiveDurationSec = safeDurationMs / 1000;
    rangeEndMs = safeDurationMs;
  }

  const videoBitrateKbps =
    typeof input.targetVideoBitrateKbps === "number" &&
    Number.isFinite(input.targetVideoBitrateKbps) &&
    input.targetVideoBitrateKbps > 0
      ? Math.max(300, Math.round(input.targetVideoBitrateKbps))
      : recommendVideoBitrateKbps({
          width: safeWidth,
          height: safeHeight,
          fps: safeFps,
          format,
          qualityPreset: input.qualityPreset,
        });

  const defaultAudioKbps = input.qualityPreset === "master" ? 320 : 192;
  const audioKbps =
    input.includeAudio === false
      ? 0
      : typeof input.audioBitrateKbps === "number" &&
          Number.isFinite(input.audioBitrateKbps) &&
          input.audioBitrateKbps > 0
        ? Math.round(input.audioBitrateKbps)
        : defaultAudioKbps;

  const totalBitrateKbps = videoBitrateKbps + audioKbps;
  // 1.5% MP4/WebM container overhead
  const estimatedBytes = Math.round(((totalBitrateKbps * 1000) / 8) * effectiveDurationSec * 1.015);
  const videoMbps = Number((videoBitrateKbps / 1000).toFixed(1));

  return {
    estimatedBytes,
    formattedSize: formatByteSize(estimatedBytes),
    videoMbps,
    videoBitrateKbps,
    audioKbps,
    totalBitrateKbps,
    effectiveDurationSec,
    rangeStartMs,
    rangeEndMs,
    isIoRangeApplied,
  };
}

function formatDurationJa(durationMs: number): string {
  const totalSec = Math.max(0, Math.round(durationMs / 1000));
  if (totalSec < 60) {
    return `${totalSec}秒`;
  }
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return secs > 0 ? `${mins}分${secs}秒` : `${mins}分`;
}

function formatLoudnessLabel(mode: LoudnessTargetId): string {
  switch (mode) {
    case "lufs_14":
      return "-14 LUFS";
    case "lufs_16":
      return "-16 LUFS";
    case "off":
      return "オフ";
  }
}

function describeAspect(width: number, height: number): string {
  const ratio = width / Math.max(1, height);
  if (Math.abs(ratio - 16 / 9) < 0.04) return "16:9 横型";
  if (Math.abs(ratio - 9 / 16) < 0.04) return "9:16 縦型";
  if (Math.abs(ratio - 4 / 5) < 0.04) return "4:5 縦長";
  if (Math.abs(ratio - 1) < 0.04) return "1:1 正方形";
  return `${width}×${height}`;
}

/**
 * Evaluates pre-flight platform compliance for a delivery preset against the current
 * project canvas, effective export duration, and selected loudness target.
 */
export function evaluateDeliverCompliance(
  presetOrId: DeliverSocialPresetSpec | DeliverSocialPresetId,
  projectCanvas: DeliverCanvasDimensions,
  exportDurationMs: number,
  loudnessMode: LoudnessTargetId,
  outputOverride?: { readonly width?: number; readonly height?: number },
): DeliverComplianceReport {
  const resolved = resolveDeliverPresetForCanvas(presetOrId, projectCanvas);
  const preset = resolved.preset;
  const canvasWidth = Math.max(16, Math.round(projectCanvas.width || 1920));
  const canvasHeight = Math.max(16, Math.round(projectCanvas.height || 1080));
  const targetWidth = Math.max(16, Math.round(outputOverride?.width ?? resolved.width));
  const targetHeight = Math.max(16, Math.round(outputOverride?.height ?? resolved.height));
  const safeDurationMs = Math.max(0, Math.round(exportDurationMs || 0));

  const checks: DeliverComplianceCheck[] = [];

  // 1. Aspect ratio match against BOTH platform preset requirement and project canvas
  const canvasRatio = canvasWidth / canvasHeight;
  const targetRatio = targetWidth / targetHeight;
  const hasFixedPresetAspect =
    preset.width != null && preset.height != null && !preset.adaptOrientationToCanvas;
  const presetRatio = resolved.width / resolved.height;
  const presetTargetDiffRatio = hasFixedPresetAspect
    ? Math.abs(presetRatio - targetRatio) / Math.max(presetRatio, targetRatio)
    : 0;
  const canvasTargetDiffRatio =
    Math.abs(canvasRatio - targetRatio) / Math.max(canvasRatio, targetRatio);

  if (presetTargetDiffRatio > 0.06) {
    const presetDesc = describeAspect(resolved.width, resolved.height);
    const targetDesc = describeAspect(targetWidth, targetHeight);
    checks.push({
      id: "aspect",
      label: "縦横比",
      status: "warn",
      message: `出力比率（${targetDesc} ${targetWidth}×${targetHeight}）は ${preset.shortLabel} 推奨比率（${presetDesc} ${resolved.width}×${resolved.height}）と異なります。推奨比率で配信するにはプリセット解像度へ合わせるか、作品比率に合うプリセットへ切り替えてください`,
      suggestedAction: {
        type: "match_preset_resolution",
        label: `${presetDesc}に合わせる`,
        targetWidth: resolved.width,
        targetHeight: resolved.height,
      },
    });
  } else if (canvasTargetDiffRatio > 0.06) {
    const canvasDesc = describeAspect(canvasWidth, canvasHeight);
    const targetDesc = describeAspect(targetWidth, targetHeight);
    checks.push({
      id: "aspect",
      label: "縦横比",
      status: "warn",
      message: `作品キャンバス（${canvasDesc} ${canvasWidth}×${canvasHeight}）と配信比率（${targetDesc}）が異なります。黒帯やトリミングを避けるにはキャンバス変更または作品比率への切替を検討してください`,
      suggestedAction: {
        type: "open_project_settings",
        label: "キャンバス比率を変更",
        targetWidth,
        targetHeight,
      },
    });
  } else {
    checks.push({
      id: "aspect",
      label: "縦横比",
      status: "ok",
      message: `作品キャンバス（${describeAspect(canvasWidth, canvasHeight)}）と配信プリセットの比率が一致しています`,
    });
  }

  // 2. Platform duration limit check
  if (preset.maxDurationMs != null && safeDurationMs > preset.maxDurationMs) {
    const limitText = preset.durationLimitLabel ?? formatDurationJa(preset.maxDurationMs);
    checks.push({
      id: "duration",
      label: "尺上限",
      status: "warn",
      message: `書き出し尺（${formatDurationJa(safeDurationMs)}）が ${preset.shortLabel} の上限（${limitText}）を超過しています`,
      suggestedAction: {
        type: "trim_to_limit",
        label: `I/O を${formatDurationJa(preset.maxDurationMs)}に収める`,
        targetMaxDurationMs: preset.maxDurationMs,
      },
    });
  } else if (safeDurationMs === 0) {
    checks.push({
      id: "duration",
      label: "尺上限",
      status: "warn",
      message: "書き出し対象の長さが 0 秒です。タイムラインへクリップを配置してください",
    });
  } else if (
    preset.highlightDurationMs != null &&
    safeDurationMs > preset.highlightDurationMs &&
    preset.maxDurationMs != null
  ) {
    checks.push({
      id: "duration",
      label: "尺上限",
      status: "ok",
      message: `上限 ${formatDurationJa(preset.maxDurationMs)} 以内です（Shorts 完走率重視なら 60 秒以内もおすすめ）`,
    });
  } else {
    checks.push({
      id: "duration",
      label: "尺上限",
      status: "ok",
      message:
        preset.maxDurationMs != null
          ? `${preset.shortLabel} 上限（${formatDurationJa(preset.maxDurationMs)}）以内に収まっています（現在 ${formatDurationJa(safeDurationMs)}）`
          : `尺の制限に問題ありません（現在 ${formatDurationJa(safeDurationMs)}）`,
    });
  }

  // 3. Loudness target check
  if (loudnessMode === "off") {
    const recLabel = formatLoudnessLabel(preset.loudnessTarget);
    checks.push({
      id: "loudness",
      label: "音量基準",
      status: "warn",
      message: `ラウドネス正規化がオフです。${preset.shortLabel} 推奨の ${recLabel}（SNS 最適化）を有効にすると音量差を抑えられます`,
      suggestedAction: {
        type: "apply_loudness",
        label: `${recLabel} に合わせる`,
        targetLoudness: preset.loudnessTarget,
      },
    });
  } else if (loudnessMode !== preset.loudnessTarget) {
    const recLabel = formatLoudnessLabel(preset.loudnessTarget);
    checks.push({
      id: "loudness",
      label: "音量基準",
      status: "warn",
      message: `現在の音量基準（${formatLoudnessLabel(loudnessMode)}）が ${preset.shortLabel} 推奨値（${recLabel}）と異なります`,
      suggestedAction: {
        type: "apply_loudness",
        label: `${recLabel} に合わせる`,
        targetLoudness: preset.loudnessTarget,
      },
    });
  } else {
    checks.push({
      id: "loudness",
      label: "音量基準",
      status: "ok",
      message: `${formatLoudnessLabel(preset.loudnessTarget)} 基準に適合しています`,
    });
  }

  // 4. Resolution upscaling check
  if (targetWidth > canvasWidth || targetHeight > canvasHeight) {
    checks.push({
      id: "resolution",
      label: "解像度",
      status: "warn",
      message: `出力サイズ（${targetWidth}×${targetHeight}）が作品キャンバス（${canvasWidth}×${canvasHeight}）より大きく拡大書き出しになります`,
      suggestedAction: {
        type: "match_canvas_resolution",
        label: "作品解像度に合わせる",
        targetWidth: canvasWidth,
        targetHeight: canvasHeight,
      },
    });
  } else {
    checks.push({
      id: "resolution",
      label: "解像度",
      status: "ok",
      message: `出力サイズ（${targetWidth}×${targetHeight}）は作品キャンバス内で鮮明に書き出せます`,
    });
  }

  const warningCount = checks.filter((item) => item.status === "warn").length;
  const okCount = checks.length - warningCount;

  return {
    presetId: preset.id,
    presetLabel: preset.label,
    overallStatus: warningCount > 0 ? "warn" : "ok",
    warningCount,
    okCount,
    checks,
  };
}

/**
 * Resolves the preset quality label for compact UI display.
 */
export function formatDeliverQualityLabel(qualityPreset: ExportQualityPresetId): string {
  return getExportQualityPreset(qualityPreset).label;
}
