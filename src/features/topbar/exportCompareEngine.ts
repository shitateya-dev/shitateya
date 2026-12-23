import type {
  CompareCropRectDto,
  ExportCandidateMetricsDto_Deserialize,
  ExportCandidateSpecDto_Deserialize,
  ExportComparisonResultDto_Deserialize,
  ExtractedBundleProjectReportDto_Deserialize,
  ImageExportFormatDto,
  MultiProjectBundleReportDto_Deserialize,
} from "../../generated/bindings";

export const DEFAULT_AVIF_QUALITY = 80;
export const DEFAULT_AVIF_SPEED = 6;
export const BYTES_PER_KB = 1024;
export const COMPARE_ZOOM_LEVELS = [1, 2, 4, 8] as const;
export type CompareZoomLevel = (typeof COMPARE_ZOOM_LEVELS)[number];
export type CompareCheckerTheme = "dark" | "light";
export type CompareCropPresetId =
  "full" | "center" | "top_left" | "top_right" | "bottom_left" | "bottom_right" | "custom";
export type CompareBudgetPresetId = "unlimited" | "google_150kb" | "yahoo_200kb" | "custom";
export type CompareRequireAlphaMode = "auto" | "true" | "false";

export interface CompareBudgetPreset {
  readonly id: CompareBudgetPresetId;
  readonly label: string;
  readonly maxBytes: number | null;
}

export const COMPARE_BUDGET_PRESETS: readonly CompareBudgetPreset[] = [
  { id: "unlimited", label: "制限なし", maxBytes: null },
  { id: "google_150kb", label: "Google 広告 150KB", maxBytes: 150 * BYTES_PER_KB },
  { id: "yahoo_200kb", label: "Yahoo 200KB", maxBytes: 200 * BYTES_PER_KB },
  { id: "custom", label: "カスタム KB", maxBytes: null },
];

export const COMPARE_CROP_PRESETS: readonly {
  readonly id: CompareCropPresetId;
  readonly label: string;
}[] = [
  { id: "full", label: "全体" },
  { id: "center", label: "中央 25%" },
  { id: "top_left", label: "左上 25%" },
  { id: "top_right", label: "右上 25%" },
  { id: "bottom_left", label: "左下 25%" },
  { id: "bottom_right", label: "右下 25%" },
  { id: "custom", label: "任意座標" },
];

export interface CustomCompareCandidateConfig {
  readonly enabled: boolean;
  readonly avifQuality: number;
  readonly avifSpeed: number;
  readonly jpegQuality: number;
}

export interface CustomCropInput {
  readonly x: string;
  readonly y: string;
  readonly width: string;
  readonly height: string;
}

const STRICT_BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const PNG_DATA_URI_PREFIX = "data:image/png;base64,";

function isStrictBase64(raw: string): boolean {
  if (!raw || raw.length % 4 !== 0) return false;
  return STRICT_BASE64_RE.test(raw);
}

/**
 * Rust `compare_image_export_candidates` returns raw standard Base64 without prefix.
 * Accepts either raw strict Base64 or an explicit `data:image/png;base64,...` URI.
 * Rejects URLs, SVG, scripts, and malformed strings.
 */
export function normalizePreviewPngDataUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (
    /^https?:/i.test(trimmed) ||
    /^javascript:/i.test(trimmed) ||
    /^data:image\/svg/i.test(trimmed)
  ) {
    return null;
  }
  if (trimmed.toLowerCase().startsWith("data:")) {
    if (!trimmed.toLowerCase().startsWith(PNG_DATA_URI_PREFIX)) return null;
    const payload = trimmed.slice(PNG_DATA_URI_PREFIX.length).replace(/\s+/g, "");
    return isStrictBase64(payload) ? `${PNG_DATA_URI_PREFIX}${payload}` : null;
  }
  const compact = trimmed.replace(/\s+/g, "");
  return isStrictBase64(compact) ? `${PNG_DATA_URI_PREFIX}${compact}` : null;
}

export function clampAvifQuality(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_AVIF_QUALITY;
  return Math.max(1, Math.min(100, Math.round(value)));
}

export function clampAvifSpeed(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_AVIF_SPEED;
  return Math.max(1, Math.min(10, Math.round(value)));
}

export function buildCompareCandidates(
  custom: CustomCompareCandidateConfig,
  baseAvifSpeed = DEFAULT_AVIF_SPEED,
): { ok: true; candidates: ExportCandidateSpecDto_Deserialize[] } | { ok: false; error: string } {
  const safeBaseSpeed = clampAvifSpeed(baseAvifSpeed);
  const candidates: ExportCandidateSpecDto_Deserialize[] = [
    { label: "PNG (lossless)", format: "png", quality: null, speed: null },
    { label: "WebP (lossless)", format: "webp", quality: null, speed: null },
    { label: "JPEG q=85", format: "jpeg", quality: 85, speed: null },
    { label: "AVIF q=60", format: "avif", quality: 60, speed: safeBaseSpeed },
    { label: "AVIF q=75", format: "avif", quality: 75, speed: safeBaseSpeed },
    { label: "AVIF q=85", format: "avif", quality: 85, speed: safeBaseSpeed },
  ];

  if (custom.enabled) {
    if (
      !Number.isInteger(custom.avifQuality) ||
      custom.avifQuality < 1 ||
      custom.avifQuality > 100
    ) {
      return { ok: false, error: "カスタム AVIF 品質は 1〜100 の整数で入力してください。" };
    }
    if (!Number.isInteger(custom.avifSpeed) || custom.avifSpeed < 1 || custom.avifSpeed > 10) {
      return { ok: false, error: "カスタム AVIF 速度は 1〜10 の整数で入力してください。" };
    }
    if (
      !Number.isInteger(custom.jpegQuality) ||
      custom.jpegQuality < 1 ||
      custom.jpegQuality > 100
    ) {
      return { ok: false, error: "カスタム JPEG 品質は 1〜100 の整数で入力してください。" };
    }
    candidates.push(
      {
        label: `AVIF q=${custom.avifQuality} (s${custom.avifSpeed})`,
        format: "avif",
        quality: custom.avifQuality,
        speed: custom.avifSpeed,
      },
      {
        label: `JPEG q=${custom.jpegQuality}`,
        format: "jpeg",
        quality: custom.jpegQuality,
        speed: null,
      },
    );
  }

  return { ok: true, candidates };
}

export function resolveCropRect(
  preset: CompareCropPresetId,
  custom: CustomCropInput,
  canvasWidth: number,
  canvasHeight: number,
): { ok: true; crop: CompareCropRectDto | null } | { ok: false; error: string } {
  const safeW = Math.max(1, Math.round(canvasWidth));
  const safeH = Math.max(1, Math.round(canvasHeight));

  if (preset === "full") {
    return { ok: true, crop: null };
  }

  if (preset === "custom") {
    const parseIntField = (raw: string, label: string): number | string => {
      const trimmed = raw.trim();
      if (!trimmed || !/^-?\d+$/.test(trimmed)) {
        return `クロップ領域の${label}は整数で入力してください。`;
      }
      return Number.parseInt(trimmed, 10);
    };
    const x = parseIntField(custom.x, "X 座標");
    if (typeof x === "string") return { ok: false, error: x };
    const y = parseIntField(custom.y, "Y 座標");
    if (typeof y === "string") return { ok: false, error: y };
    const width = parseIntField(custom.width, "幅");
    if (typeof width === "string") return { ok: false, error: width };
    const height = parseIntField(custom.height, "高さ");
    if (typeof height === "string") return { ok: false, error: height };

    if (x < 0 || y < 0) {
      return { ok: false, error: "クロップ座標は 0 以上で指定してください。" };
    }
    if (width <= 0 || height <= 0) {
      return { ok: false, error: "クロップの幅と高さは 1 以上で指定してください。" };
    }
    if (x + width > safeW || y + height > safeH) {
      return {
        ok: false,
        error: `クロップ領域がキャンバス範囲（${safeW}×${safeH} px）を超えています。`,
      };
    }
    return { ok: true, crop: { x, y, width, height } };
  }

  const cropW = Math.max(1, Math.min(safeW, Math.round(safeW * 0.5)));
  const cropH = Math.max(1, Math.min(safeH, Math.round(safeH * 0.5)));
  switch (preset) {
    case "center":
      return {
        ok: true,
        crop: {
          x: Math.floor((safeW - cropW) / 2),
          y: Math.floor((safeH - cropH) / 2),
          width: cropW,
          height: cropH,
        },
      };
    case "top_left":
      return { ok: true, crop: { x: 0, y: 0, width: cropW, height: cropH } };
    case "top_right":
      return { ok: true, crop: { x: safeW - cropW, y: 0, width: cropW, height: cropH } };
    case "bottom_left":
      return { ok: true, crop: { x: 0, y: safeH - cropH, width: cropW, height: cropH } };
    case "bottom_right":
      return {
        ok: true,
        crop: { x: safeW - cropW, y: safeH - cropH, width: cropW, height: cropH },
      };
  }
}

export function parseTargetBudgetBytes(
  presetId: CompareBudgetPresetId,
  customKbText: string,
): { ok: true; targetMaxBytes: number | null } | { ok: false; error: string } {
  if (presetId === "unlimited") return { ok: true, targetMaxBytes: null };
  if (presetId === "google_150kb") return { ok: true, targetMaxBytes: 150 * BYTES_PER_KB };
  if (presetId === "yahoo_200kb") return { ok: true, targetMaxBytes: 200 * BYTES_PER_KB };

  const trimmed = customKbText.trim();
  if (!trimmed) {
    return { ok: false, error: "カスタム容量上限（KB）を入力してください。" };
  }
  const kb = Number(trimmed);
  if (!Number.isFinite(kb) || kb < 0) {
    return { ok: false, error: "容量上限は 0 以上の数値（KB）で入力してください。" };
  }
  const bytes = kb * BYTES_PER_KB;
  if (!Number.isFinite(bytes) || !Number.isInteger(bytes) || bytes < 0) {
    return {
      ok: false,
      error: "容量上限は 1 KB = 1024 B 換算で整数バイトになる値を指定してください。",
    };
  }
  return { ok: true, targetMaxBytes: bytes };
}

export function formatExactBytes(bytes: number | null | undefined): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) return "-";
  const intBytes = Math.round(bytes);
  if (intBytes >= BYTES_PER_KB * BYTES_PER_KB) {
    return `${(intBytes / (BYTES_PER_KB * BYTES_PER_KB)).toFixed(2)} MB (${intBytes.toLocaleString("en-US")} B)`;
  }
  if (intBytes >= BYTES_PER_KB) {
    return `${(intBytes / BYTES_PER_KB).toFixed(1)} KB (${intBytes.toLocaleString("en-US")} B)`;
  }
  return `${intBytes.toLocaleString("en-US")} B`;
}

export function formatSavingsPercent(percent: number | null | undefined): string {
  if (typeof percent !== "number" || !Number.isFinite(percent)) return "-";
  // Keep negative values honest when a candidate is larger than baseline PNG
  if (percent > 0) return `-${percent.toFixed(1)}%`;
  if (percent < 0) return `+${Math.abs(percent).toFixed(1)}%（肥大）`;
  return "0.0%";
}

export function formatPsnrDb(psnrDb: number | null | undefined): string {
  if (typeof psnrDb !== "number" || !Number.isFinite(psnrDb)) return "-";
  if (psnrDb >= 99.0) return "完全一致 (99.0 dB)";
  return `${psnrDb.toFixed(2)} dB`;
}

export function formatSsim(ssim: number | null | undefined): string {
  if (typeof ssim !== "number" || !Number.isFinite(ssim)) return "-";
  return ssim.toFixed(4);
}

export function formatAlphaMatchRate(rate: number | null | undefined): string {
  if (typeof rate !== "number" || !Number.isFinite(rate)) return "-";
  return `${(rate * 100).toFixed(2)}%`;
}

export function isCandidateWithinBudget(
  candidate: ExportCandidateMetricsDto_Deserialize,
  activeTargetMaxBytes: number | null,
): boolean {
  if (activeTargetMaxBytes === null) return candidate.withinTargetBudget;
  if (typeof candidate.byteSize !== "number" || !Number.isFinite(candidate.byteSize)) return false;
  return candidate.byteSize <= activeTargetMaxBytes;
}

export function isRecommendedCandidate(
  candidate: ExportCandidateMetricsDto_Deserialize,
  result: ExportComparisonResultDto_Deserialize,
): boolean {
  return result.recommendedIndex != null && candidate.index === result.recommendedIndex;
}

export interface AdoptedCandidatePatch {
  readonly format: ImageExportFormatDto;
  readonly quality: number | null;
  readonly speed: number | null;
  readonly label: string;
  readonly alphaLost: boolean;
}

/**
 * Only apply `quality` when `qualityApplied === true && quality != null`,
 * and only apply `speed` when `speedApplied === true && speed != null`.
 */
export function buildCandidateAdoptPatch(
  candidate: ExportCandidateMetricsDto_Deserialize,
): AdoptedCandidatePatch {
  return {
    format: candidate.format,
    quality:
      candidate.qualityApplied === true &&
      typeof candidate.quality === "number" &&
      Number.isFinite(candidate.quality)
        ? clampAvifQuality(candidate.quality)
        : null,
    speed:
      candidate.speedApplied === true &&
      typeof candidate.speed === "number" &&
      Number.isFinite(candidate.speed)
        ? clampAvifSpeed(candidate.speed)
        : null,
    label: candidate.label,
    alphaLost: Boolean(candidate.alphaLost),
  };
}

export function sanitizeSinglePath(raw: string): string {
  let cleaned = raw.trim();
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  return cleaned;
}

export function parsePathInputList(raw: string): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const line of raw.split(/\r?\n/)) {
    const cleaned = sanitizeSinglePath(line);
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    result.push(cleaned);
  }
  return result;
}

export function mergeUniquePaths(
  existing: readonly string[],
  incoming: readonly string[],
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of [...existing, ...incoming]) {
    const cleaned = sanitizeSinglePath(item);
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
  }
  return out;
}

export function resolveSavingsKindLabel(savingsKind: string | null | undefined): string {
  if (savingsKind === "lossless_deduplication") {
    return "無劣化の重複排除削減（画質劣化なし）";
  }
  if (!savingsKind?.trim()) {
    return "削減種別未指定";
  }
  return savingsKind;
}

export function hasBundleReportWarnings(report: MultiProjectBundleReportDto_Deserialize): boolean {
  return report.excludedNonRedistributable.length > 0 || report.missing.length > 0;
}

export function hasExtractReportWarnings(
  report: ExtractedBundleProjectReportDto_Deserialize,
): boolean {
  return report.excludedNonRedistributable.length > 0 || report.missing.length > 0;
}
