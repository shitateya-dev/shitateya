import type { ProjectAspectPresetId } from "../../app/studioTypes";

export type ExportMediaFormat = "mp4_h264" | "webm_vp9" | "png" | "jpeg" | "webp" | "avif" | "psd";
export type VideoExportFormat = "mp4_h264" | "webm_vp9";
export type ExportQualityPresetId = "sns_standard" | "high" | "master" | "lightweight";
export type AudioSampleRateHz = 44100 | 48000;
export type LoudnessTargetId = "lufs_14" | "lufs_16" | "off";
export type ExportRangeMode = "full" | "io_range";
export type SnsDeliveryPresetId = "youtube_4k" | "youtube_1080p" | "tiktok_reels" | "x_video";
export type ComplianceStatus = "pass" | "warn" | "fail";

export interface ExportQualityPresetSpec {
  id: ExportQualityPresetId;
  label: string;
  description: string;
  bitrateMultiplier: number;
  defaultCrf: number;
  defaultImageQuality: number;
  audioBitrateKbps: number;
}

export const EXPORT_QUALITY_PRESETS: readonly ExportQualityPresetSpec[] = [
  {
    id: "sns_standard",
    label: "SNS 標準",
    description: "画質と容量のバランスが良く主要 SNS 推奨規格に適合",
    bitrateMultiplier: 1.0,
    defaultCrf: 21,
    defaultImageQuality: 85,
    audioBitrateKbps: 192,
  },
  {
    id: "high",
    label: "高画質",
    description: "ディテール重視の配信・納品向け（高ビットレート）",
    bitrateMultiplier: 1.75,
    defaultCrf: 18,
    defaultImageQuality: 92,
    audioBitrateKbps: 256,
  },
  {
    id: "master",
    label: "マスター",
    description: "アーカイブ・再編集用の低圧縮マスター出力",
    bitrateMultiplier: 3.5,
    defaultCrf: 14,
    defaultImageQuality: 98,
    audioBitrateKbps: 320,
  },
  {
    id: "lightweight",
    label: "軽量",
    description: "共有・プレビュー・X 投稿向けの省容量設定",
    bitrateMultiplier: 0.55,
    defaultCrf: 26,
    defaultImageQuality: 72,
    audioBitrateKbps: 128,
  },
];

export interface SnsDeliveryPresetSpec {
  id: SnsDeliveryPresetId;
  label: string;
  shortLabel: string;
  description: string;
  width: number;
  height: number;
  fps: number;
  aspectPresetId: ProjectAspectPresetId;
  format: VideoExportFormat;
  qualityPreset: ExportQualityPresetId;
  loudnessTarget: LoudnessTargetId;
  audioSampleRateHz: AudioSampleRateHz;
}

export const SNS_DELIVERY_PRESETS: readonly SnsDeliveryPresetSpec[] = [
  {
    id: "youtube_4k",
    label: "YouTube 4K (3840×2160)",
    shortLabel: "YouTube 4K",
    description: "16:9 4K 60fps · 高画質 · -14 LUFS",
    width: 3840,
    height: 2160,
    fps: 60,
    aspectPresetId: "landscape_16_9",
    format: "mp4_h264",
    qualityPreset: "high",
    loudnessTarget: "lufs_14",
    audioSampleRateHz: 48000,
  },
  {
    id: "youtube_1080p",
    label: "YouTube 1080p (1920×1080)",
    shortLabel: "YouTube 1080p",
    description: "16:9 フルHD 30fps · SNS標準 · -14 LUFS",
    width: 1920,
    height: 1080,
    fps: 30,
    aspectPresetId: "landscape_16_9",
    format: "mp4_h264",
    qualityPreset: "sns_standard",
    loudnessTarget: "lufs_14",
    audioSampleRateHz: 48000,
  },
  {
    id: "tiktok_reels",
    label: "TikTok / Reels 縦型 (1080×1920)",
    shortLabel: "TikTok / Reels",
    description: "9:16 縦型 30fps · SNS標準 · -14 LUFS",
    width: 1080,
    height: 1920,
    fps: 30,
    aspectPresetId: "vertical_9_16",
    format: "mp4_h264",
    qualityPreset: "sns_standard",
    loudnessTarget: "lufs_14",
    audioSampleRateHz: 48000,
  },
  {
    id: "x_video",
    label: "X 投稿向け (1920×1080 軽量)",
    shortLabel: "X 投稿上限向け",
    description: "16:9 30fps · 512MB上限配慮 · -16 LUFS",
    width: 1920,
    height: 1080,
    fps: 30,
    aspectPresetId: "landscape_16_9",
    format: "mp4_h264",
    qualityPreset: "lightweight",
    loudnessTarget: "lufs_16",
    audioSampleRateHz: 44100,
  },
];

export const LOUDNESS_TARGET_OPTIONS: readonly {
  id: LoudnessTargetId;
  label: string;
  shortLabel: string;
}[] = [
  { id: "lufs_14", label: "-14 LUFS（YouTube / TikTok 標準）", shortLabel: "-14 LUFS" },
  { id: "lufs_16", label: "-16 LUFS（X / Podcast 向け）", shortLabel: "-16 LUFS" },
  { id: "off", label: "オフ（正規化なし）", shortLabel: "オフ" },
];

export interface ResolvedExportRange {
  startMs: number;
  endMs: number;
  durationSec: number;
  isIoActive: boolean;
}

export interface PlatformComplianceCheck {
  platformId: "youtube_4k" | "youtube_1080p" | "tiktok_reels" | "x_post";
  label: string;
  status: ComplianceStatus;
  reason: string;
}

export interface ExportEstimateInput {
  format: ExportMediaFormat;
  width: number;
  height: number;
  fps?: number;
  /** Direct duration in seconds (takes precedence when totalDurationMs is omitted). */
  durationSec?: number;
  /** Full timeline duration in milliseconds (used with rangeMode & I/O markers). */
  totalDurationMs?: number;
  rangeMode?: ExportRangeMode;
  inPointMs?: number | null;
  outPointMs?: number | null;
  qualityPreset: ExportQualityPresetId;
  /** Manual video bitrate override in kbps. */
  customBitrateKbps?: number | null;
  /** CRF value (14..38) when customBitrateKbps is not specified. */
  crf?: number | null;
  /** Image compression quality (1..100) for JPEG / WebP. */
  imageQuality?: number | null;
  audioSampleRateHz?: AudioSampleRateHz;
  includeAudio?: boolean;
  /** Layer count used to estimate PSD file size. */
  layerCount?: number;
}

export interface ExportEstimateResult {
  estimatedBytes: number;
  formattedSize: string;
  effectiveDurationSec: number;
  rangeStartMs: number;
  rangeEndMs: number;
  isIoRangeApplied: boolean;
  recommendedVideoBitrateKbps: number;
  effectiveVideoBitrateKbps: number;
  audioBitrateKbps: number;
  totalBitrateKbps: number;
  isVideo: boolean;
  platformChecks: PlatformComplianceCheck[];
}

export function getExportQualityPreset(id: ExportQualityPresetId): ExportQualityPresetSpec {
  return EXPORT_QUALITY_PRESETS.find((item) => item.id === id) ?? EXPORT_QUALITY_PRESETS[0];
}

export function getSnsDeliveryPreset(id: SnsDeliveryPresetId): SnsDeliveryPresetSpec {
  return SNS_DELIVERY_PRESETS.find((item) => item.id === id) ?? SNS_DELIVERY_PRESETS[1];
}

export function isVideoExportFormat(format: ExportMediaFormat): format is VideoExportFormat {
  return format === "mp4_h264" || format === "webm_vp9";
}

/**
 * Formats byte count into human-readable B / KB / MB / GB text.
 */
export function formatByteSize(bytes: number): string {
  const safeBytes = Number.isFinite(bytes) ? Math.max(0, bytes) : 0;
  if (safeBytes < 1024) {
    return `${Math.round(safeBytes)} B`;
  }
  const kb = safeBytes / 1024;
  if (kb < 1024) {
    return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  }
  const mb = kb / 1024;
  if (mb < 1024) {
    return `${mb.toFixed(mb >= 100 ? 1 : 2)} MB`;
  }
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

/**
 * Resolves the effective export time window from full timeline duration and optional I/O markers.
 */
export function resolveExportRange(params: {
  totalDurationMs: number;
  rangeMode: ExportRangeMode;
  inPointMs?: number | null;
  outPointMs?: number | null;
}): ResolvedExportRange {
  const totalMs = Math.max(0, Math.round(params.totalDurationMs || 0));
  if (params.rangeMode !== "io_range" || totalMs === 0) {
    return {
      startMs: 0,
      endMs: totalMs,
      durationSec: totalMs / 1000,
      isIoActive: false,
    };
  }

  const rawIn =
    params.inPointMs != null && Number.isFinite(params.inPointMs) ? params.inPointMs : 0;
  const rawOut =
    params.outPointMs != null && Number.isFinite(params.outPointMs) ? params.outPointMs : totalMs;

  const clampedIn = Math.max(0, Math.min(totalMs, Math.round(rawIn)));
  const clampedOut = Math.max(0, Math.min(totalMs, Math.round(rawOut)));

  if (clampedOut <= clampedIn) {
    return {
      startMs: 0,
      endMs: totalMs,
      durationSec: totalMs / 1000,
      isIoActive: false,
    };
  }

  return {
    startMs: clampedIn,
    endMs: clampedOut,
    durationSec: (clampedOut - clampedIn) / 1000,
    isIoActive: true,
  };
}

/**
 * Computes recommended video bitrate (kbps) based on resolution, FPS, codec, and quality preset.
 */
export function recommendVideoBitrateKbps(params: {
  width: number;
  height: number;
  fps: number;
  format: VideoExportFormat;
  qualityPreset: ExportQualityPresetId;
}): number {
  const safeWidth = Math.max(16, Math.round(params.width || 1920));
  const safeHeight = Math.max(16, Math.round(params.height || 1080));
  const safeFps = Math.max(1, Math.min(240, params.fps || 30));
  const preset = getExportQualityPreset(params.qualityPreset);

  // Baseline: 1920x1080 @ 30fps H.264 SNS standard = 8,000 kbps
  const pixelRatio = (safeWidth * safeHeight) / (1920 * 1080);
  const resolutionFactor = pixelRatio ** 0.85;
  const fpsFactor = (safeFps / 30) ** 0.58;
  const codecFactor = params.format === "webm_vp9" ? 0.72 : 1.0;

  const rawKbps = 8000 * resolutionFactor * fpsFactor * codecFactor * preset.bitrateMultiplier;
  return Math.max(500, Math.round(rawKbps / 100) * 100);
}

/**
 * Evaluates compliance against major SNS / distribution platform limits.
 */
export function evaluatePlatformCompliance(params: {
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  format: ExportMediaFormat;
  estimatedBytes: number;
  videoBitrateKbps: number;
}): PlatformComplianceCheck[] {
  const { width, height, fps, durationSec, format, estimatedBytes, videoBitrateKbps } = params;
  const isVideo = isVideoExportFormat(format);
  const aspect = width / Math.max(1, height);
  const sizeMb = estimatedBytes / (1024 * 1024);

  // 1. YouTube 4K
  let yt4k: PlatformComplianceCheck;
  if (!isVideo) {
    yt4k = {
      platformId: "youtube_4k",
      label: "YouTube 4K",
      status: "warn",
      reason: "動画形式（MP4 / WebM）ではありません",
    };
  } else if (width < 3840 || height < 2160) {
    yt4k = {
      platformId: "youtube_4k",
      label: "YouTube 4K",
      status: "warn",
      reason: `解像度が 4K (3840×2160) 未満です（現在 ${width}×${height}）`,
    };
  } else if (fps > 60) {
    yt4k = {
      platformId: "youtube_4k",
      label: "YouTube 4K",
      status: "fail",
      reason: `フレームレート上限 60fps を超過しています（${fps}fps）`,
    };
  } else if (videoBitrateKbps < 20000) {
    yt4k = {
      platformId: "youtube_4k",
      label: "YouTube 4K",
      status: "warn",
      reason: `4K 推奨ビットレート（20 Mbps 以上）を下回っています`,
    };
  } else {
    yt4k = {
      platformId: "youtube_4k",
      label: "YouTube 4K",
      status: "pass",
      reason: "4K 配信規格（解像度・FPS・ビットレート）に適合",
    };
  }

  // 2. YouTube 1080p
  let yt1080: PlatformComplianceCheck;
  if (!isVideo) {
    yt1080 = {
      platformId: "youtube_1080p",
      label: "YouTube 1080p",
      status: "warn",
      reason: "動画形式（MP4 / WebM）ではありません",
    };
  } else if (width < 1920 || height < 1080) {
    yt1080 = {
      platformId: "youtube_1080p",
      label: "YouTube 1080p",
      status: "warn",
      reason: `1080p 横型基準 (1920×1080) 未満です（現在 ${width}×${height}）`,
    };
  } else if (Math.abs(aspect - 16 / 9) > 0.12) {
    yt1080 = {
      platformId: "youtube_1080p",
      label: "YouTube 1080p",
      status: "warn",
      reason: "16:9 横長ではないため黒帯が付く場合があります",
    };
  } else if (fps > 60) {
    yt1080 = {
      platformId: "youtube_1080p",
      label: "YouTube 1080p",
      status: "fail",
      reason: `フレームレート上限 60fps を超過しています（${fps}fps）`,
    };
  } else if (videoBitrateKbps < 4000) {
    yt1080 = {
      platformId: "youtube_1080p",
      label: "YouTube 1080p",
      status: "warn",
      reason: "1080p 推奨ビットレート（4 Mbps 以上）を下回っています",
    };
  } else {
    yt1080 = {
      platformId: "youtube_1080p",
      label: "YouTube 1080p",
      status: "pass",
      reason: "YouTube 1080p 推奨規格に適合",
    };
  }

  // 3. TikTok / Reels 縦型
  let tiktok: PlatformComplianceCheck;
  if (!isVideo) {
    tiktok = {
      platformId: "tiktok_reels",
      label: "TikTok・Reels 縦型",
      status: "warn",
      reason: "動画形式（MP4 H.264 推奨）ではありません",
    };
  } else if (height <= width || Math.abs(aspect - 9 / 16) > 0.12) {
    tiktok = {
      platformId: "tiktok_reels",
      label: "TikTok・Reels 縦型",
      status: "fail",
      reason: `9:16 縦型（1080×1920 推奨）ではありません（現在 ${width}×${height}）`,
    };
  } else if (sizeMb > 500) {
    tiktok = {
      platformId: "tiktok_reels",
      label: "TikTok・Reels 縦型",
      status: "fail",
      reason: `推定容量 ${sizeMb.toFixed(1)} MB が投稿上限（500 MB）を超過しています`,
    };
  } else if (format === "webm_vp9") {
    tiktok = {
      platformId: "tiktok_reels",
      label: "TikTok・Reels 縦型",
      status: "warn",
      reason: "MP4 (H.264) の方がスマホ投稿の互換性が高いです",
    };
  } else if (sizeMb > 287 || durationSec > 180) {
    tiktok = {
      platformId: "tiktok_reels",
      label: "TikTok・Reels 縦型",
      status: "warn",
      reason:
        sizeMb > 287
          ? `推定容量 ${sizeMb.toFixed(1)} MB（iOS 投稿目安 287 MB 超）`
          : `尺 ${Math.round(durationSec)} 秒（Reels 推奨 180 秒超）`,
    };
  } else {
    tiktok = {
      platformId: "tiktok_reels",
      label: "TikTok・Reels 縦型",
      status: "pass",
      reason: "9:16 縦型・MP4・容量目安に適合",
    };
  }

  // 4. X 投稿上限
  let xPost: PlatformComplianceCheck;
  if (format === "psd") {
    xPost = {
      platformId: "x_post",
      label: "X 投稿上限",
      status: "fail",
      reason: "PSD は直接投稿できません（PNG / JPEG / WebP を選択）",
    };
  } else if (!isVideo) {
    if (sizeMb > 5) {
      xPost = {
        platformId: "x_post",
        label: "X 投稿上限",
        status: "fail",
        reason: `静止画の推定容量 ${sizeMb.toFixed(2)} MB が 5 MB 上限を超過しています`,
      };
    } else {
      xPost = {
        platformId: "x_post",
        label: "X 投稿上限",
        status: "pass",
        reason: `静止画上限 5 MB 以内（推定 ${formatByteSize(estimatedBytes)}）`,
      };
    }
  } else if (sizeMb > 512) {
    xPost = {
      platformId: "x_post",
      label: "X 投稿上限",
      status: "fail",
      reason: `推定容量 ${sizeMb.toFixed(1)} MB が X 動画上限 512 MB を超過しています`,
    };
  } else if (durationSec > 140) {
    xPost = {
      platformId: "x_post",
      label: "X 投稿上限",
      status: "fail",
      reason: `長さ ${Math.round(durationSec)} 秒が通常アカウント上限（140 秒）を超過しています`,
    };
  } else if (format === "webm_vp9") {
    xPost = {
      platformId: "x_post",
      label: "X 投稿上限",
      status: "warn",
      reason: "X 投稿は MP4 (H.264) 形式を推奨します",
    };
  } else if (Math.max(width, height) > 1920 || fps > 60) {
    xPost = {
      platformId: "x_post",
      label: "X 投稿上限",
      status: "warn",
      reason: "X 投稿推奨上限（1920×1200 / 60fps）を超えています",
    };
  } else {
    xPost = {
      platformId: "x_post",
      label: "X 投稿上限",
      status: "pass",
      reason: `512 MB・140 秒以内の投稿上限に適合（推定 ${formatByteSize(estimatedBytes)}）`,
    };
  }

  return [yt4k, yt1080, tiktok, xPost];
}

/**
 * Pure estimator for video and still image export size, recommended bitrate, and SNS compliance.
 */
export function estimateExportSize(input: ExportEstimateInput): ExportEstimateResult {
  const safeWidth = Math.max(16, Math.round(input.width || 1920));
  const safeHeight = Math.max(16, Math.round(input.height || 1080));
  const safeFps = Math.max(1, Math.min(240, input.fps ?? 30));
  const preset = getExportQualityPreset(input.qualityPreset);
  const sampleRateHz: AudioSampleRateHz = input.audioSampleRateHz ?? 48000;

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
    effectiveDurationSec = Math.max(0, input.durationSec ?? 0);
    rangeEndMs = Math.round(effectiveDurationSec * 1000);
  }

  if (isVideoExportFormat(input.format)) {
    const recommendedVideoBitrateKbps = recommendVideoBitrateKbps({
      width: safeWidth,
      height: safeHeight,
      fps: safeFps,
      format: input.format,
      qualityPreset: input.qualityPreset,
    });

    let effectiveVideoBitrateKbps = recommendedVideoBitrateKbps;
    if (
      typeof input.customBitrateKbps === "number" &&
      Number.isFinite(input.customBitrateKbps) &&
      input.customBitrateKbps > 0
    ) {
      effectiveVideoBitrateKbps = Math.max(300, Math.round(input.customBitrateKbps));
    } else if (typeof input.crf === "number" && Number.isFinite(input.crf)) {
      const clampedCrf = Math.max(10, Math.min(40, input.crf));
      const crfFactor = 2 ** ((preset.defaultCrf - clampedCrf) / 6);
      effectiveVideoBitrateKbps = Math.max(
        400,
        Math.round((recommendedVideoBitrateKbps * crfFactor) / 100) * 100,
      );
    }

    const sampleRateFactor = sampleRateHz === 48000 ? 1.08 : 1.0;
    const audioBitrateKbps =
      input.includeAudio === false ? 0 : Math.round(preset.audioBitrateKbps * sampleRateFactor);
    const totalBitrateKbps = effectiveVideoBitrateKbps + audioBitrateKbps;

    // 1.5% container muxing overhead (MP4 moov / WebM cluster headers)
    const estimatedBytes = Math.round(
      ((totalBitrateKbps * 1000) / 8) * effectiveDurationSec * 1.015,
    );

    const platformChecks = evaluatePlatformCompliance({
      width: safeWidth,
      height: safeHeight,
      fps: safeFps,
      durationSec: effectiveDurationSec,
      format: input.format,
      estimatedBytes,
      videoBitrateKbps: effectiveVideoBitrateKbps,
    });

    return {
      estimatedBytes,
      formattedSize: formatByteSize(estimatedBytes),
      effectiveDurationSec,
      rangeStartMs,
      rangeEndMs,
      isIoRangeApplied,
      recommendedVideoBitrateKbps,
      effectiveVideoBitrateKbps,
      audioBitrateKbps,
      totalBitrateKbps,
      isVideo: true,
      platformChecks,
    };
  }

  // Still image estimation
  const pixels = safeWidth * safeHeight;
  const imageQuality = Math.max(
    1,
    Math.min(100, Math.round(input.imageQuality ?? preset.defaultImageQuality)),
  );
  let estimatedBytes: number;

  switch (input.format) {
    case "png": {
      const pngBytesPerPixel =
        input.qualityPreset === "master"
          ? 2.2
          : input.qualityPreset === "high"
            ? 1.95
            : input.qualityPreset === "lightweight"
              ? 1.45
              : 1.75;
      estimatedBytes = Math.round(pixels * pngBytesPerPixel + 4096);
      break;
    }
    case "jpeg": {
      const bpp = 0.28 + 2.75 * (imageQuality / 100) ** 2.15;
      estimatedBytes = Math.round((pixels * bpp) / 8 + 2048);
      break;
    }
    case "webp": {
      const jpegBpp = 0.28 + 2.75 * (imageQuality / 100) ** 2.15;
      estimatedBytes = Math.round(((pixels * jpegBpp) / 8) * 0.72 + 1536);
      break;
    }
    case "avif": {
      const jpegBpp = 0.28 + 2.75 * (imageQuality / 100) ** 2.15;
      estimatedBytes = Math.round(((pixels * jpegBpp) / 8) * 0.52 + 1024);
      break;
    }
    case "psd": {
      const layers = Math.max(1, Math.round(input.layerCount ?? 1));
      // Composite RGBA preview + PackBits RLE compressed per-layer channels
      estimatedBytes = Math.round(pixels * 4 * (0.65 + layers * 0.58) + 16384);
      break;
    }
  }

  const platformChecks = evaluatePlatformCompliance({
    width: safeWidth,
    height: safeHeight,
    fps: safeFps,
    durationSec: 0,
    format: input.format,
    estimatedBytes,
    videoBitrateKbps: 0,
  });

  return {
    estimatedBytes,
    formattedSize: formatByteSize(estimatedBytes),
    effectiveDurationSec: 0,
    rangeStartMs: 0,
    rangeEndMs: 0,
    isIoRangeApplied: false,
    recommendedVideoBitrateKbps: 0,
    effectiveVideoBitrateKbps: 0,
    audioBitrateKbps: 0,
    totalBitrateKbps: 0,
    isVideo: false,
    platformChecks,
  };
}
