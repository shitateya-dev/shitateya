import {
  clampCanvasDimension,
  formatCanvasAspectRatio,
  MAX_CANVAS_SIZE_PX,
  MIN_CANVAS_SIZE_PX,
  normalizeCanvasFillHex,
} from "./canvasSizeEngine";

export type SnsFitMode = "cover_crop" | "blur_fill" | "solid_fill";

export type SnsExportImageFormat = "png" | "jpeg" | "webp";

export type SnsBatchDeliveryMode = "zip" | "individual";

export interface SnsRgbaBuffer {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

export interface SnsVariantConfig {
  readonly id: string;
  readonly labelJa: string;
  readonly platformGroup: string;
  readonly width: number;
  readonly height: number;
  readonly filenameSuffix: string;
  readonly enabled: boolean;
  readonly fitMode: SnsFitMode;
  readonly focalX: number;
  readonly focalY: number;
  readonly blurRadiusPx: number;
  readonly backgroundColor: string;
  readonly isCustom?: boolean;
}

export interface SnsFitModeMeta {
  readonly id: SnsFitMode;
  readonly labelJa: string;
  readonly shortLabelJa: string;
  readonly descriptionJa: string;
}

export interface SnsRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface SnsVariantPlacementLayout {
  readonly fitMode: SnsFitMode;
  readonly srcWidth: number;
  readonly srcHeight: number;
  readonly dstWidth: number;
  readonly dstHeight: number;
  /** Region in source pixel coordinates that maps into foregroundDst. */
  readonly foregroundSrc: SnsRect;
  /** Region in destination pixel coordinates where the sharp source is placed. */
  readonly foregroundDst: SnsRect;
  /** Region in source pixel coordinates for blur_fill cover backdrop (null for other modes). */
  readonly backgroundCoverSrc: SnsRect | null;
  readonly isCropped: boolean;
  readonly hasLetterbox: boolean;
  readonly visibleAreaPct: number;
}

export interface ZipArchiveEntry {
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly modifiedAt?: Date;
}

export interface InspectedZipEntry {
  readonly name: string;
  readonly crc32: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly compressionMethod: number;
  readonly bytes: Uint8Array;
}

export interface InspectedZipArchive {
  readonly entryCount: number;
  readonly entries: readonly InspectedZipEntry[];
}

export const DEFAULT_SNS_BLUR_RADIUS_PX = 24;
export const MIN_SNS_BLUR_RADIUS_PX = 8;
export const MAX_SNS_BLUR_RADIUS_PX = 48;
export const DEFAULT_SNS_BACKGROUND_HEX = "#111827";

export const SNS_SOLID_FILL_SWATCHES: readonly string[] = [
  "#111827",
  "#FFFFFF",
  "#000000",
  "#1E293B",
  "#F8FAFC",
] as const;

export const SNS_FIT_MODE_OPTIONS: readonly SnsFitModeMeta[] = [
  {
    id: "cover_crop",
    labelJa: "中央クロップ（余白なし）",
    shortLabelJa: "中央クロップ",
    descriptionJa: "基準位置を中心に枠いっぱいへ自動切り抜き",
  },
  {
    id: "blur_fill",
    labelJa: "ぼかし背景フィット",
    shortLabelJa: "ぼかし背景",
    descriptionJa: "デザイン全体を収め、余白を元画像のぼかしで自然に埋める",
  },
  {
    id: "solid_fill",
    labelJa: "余白カラーフィット",
    shortLabelJa: "余白カラー",
    descriptionJa: "デザイン全体を収め、余白を指定色で塗りつぶす",
  },
] as const;

export const STANDARD_SNS_VARIANT_PRESETS: readonly SnsVariantConfig[] = [
  {
    id: "youtube_thumb",
    labelJa: "YouTube サムネイル",
    platformGroup: "YouTube",
    width: 1280,
    height: 720,
    filenameSuffix: "youtube_1280x720",
    enabled: true,
    fitMode: "cover_crop",
    focalX: 0.5,
    focalY: 0.5,
    blurRadiusPx: DEFAULT_SNS_BLUR_RADIUS_PX,
    backgroundColor: DEFAULT_SNS_BACKGROUND_HEX,
  },
  {
    id: "instagram_feed",
    labelJa: "Instagram フィード",
    platformGroup: "Instagram",
    width: 1080,
    height: 1350,
    filenameSuffix: "instagram_feed_1080x1350",
    enabled: true,
    fitMode: "cover_crop",
    focalX: 0.5,
    focalY: 0.5,
    blurRadiusPx: DEFAULT_SNS_BLUR_RADIUS_PX,
    backgroundColor: DEFAULT_SNS_BACKGROUND_HEX,
  },
  {
    id: "stories_reels",
    labelJa: "ストーリーズ / リール / TikTok",
    platformGroup: "縦型ショート",
    width: 1080,
    height: 1920,
    filenameSuffix: "stories_reels_1080x1920",
    enabled: true,
    fitMode: "cover_crop",
    focalX: 0.5,
    focalY: 0.5,
    blurRadiusPx: DEFAULT_SNS_BLUR_RADIUS_PX,
    backgroundColor: DEFAULT_SNS_BACKGROUND_HEX,
  },
  {
    id: "square_post",
    labelJa: "正方形投稿 / アイコン",
    platformGroup: "正方形",
    width: 1080,
    height: 1080,
    filenameSuffix: "square_1080x1080",
    enabled: true,
    fitMode: "cover_crop",
    focalX: 0.5,
    focalY: 0.5,
    blurRadiusPx: DEFAULT_SNS_BLUR_RADIUS_PX,
    backgroundColor: DEFAULT_SNS_BACKGROUND_HEX,
  },
  {
    id: "x_ogp_card",
    labelJa: "X / OGP カード",
    platformGroup: "X / OGP",
    width: 1200,
    height: 630,
    filenameSuffix: "x_ogp_1200x630",
    enabled: true,
    fitMode: "cover_crop",
    focalX: 0.5,
    focalY: 0.5,
    blurRadiusPx: DEFAULT_SNS_BLUR_RADIUS_PX,
    backgroundColor: DEFAULT_SNS_BACKGROUND_HEX,
  },
  {
    id: "x_post_16_9",
    labelJa: "X タイムライン横長",
    platformGroup: "X",
    width: 1600,
    height: 900,
    filenameSuffix: "x_timeline_1600x900",
    enabled: false,
    fitMode: "cover_crop",
    focalX: 0.5,
    focalY: 0.5,
    blurRadiusPx: DEFAULT_SNS_BLUR_RADIUS_PX,
    backgroundColor: DEFAULT_SNS_BACKGROUND_HEX,
  },
] as const;

export function createDefaultSnsVariants(): SnsVariantConfig[] {
  return STANDARD_SNS_VARIANT_PRESETS.map((preset) => ({ ...preset }));
}

export function clampSnsFocal(value: number, fallback = 0.5): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(1, value));
}

export function clampSnsBlurRadius(value: number, fallback = DEFAULT_SNS_BLUR_RADIUS_PX): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(MIN_SNS_BLUR_RADIUS_PX, Math.min(MAX_SNS_BLUR_RADIUS_PX, Math.round(value)));
}

export function formatSnsAspectLabel(width: number, height: number): string {
  const w = clampCanvasDimension(width, 1080);
  const h = clampCanvasDimension(height, 1080);
  if (Math.abs(w / h - 1200 / 630) < 0.015) {
    return "1.91:1";
  }
  return formatCanvasAspectRatio(w, h);
}

export function getSnsFitModeMeta(mode: SnsFitMode): SnsFitModeMeta {
  return SNS_FIT_MODE_OPTIONS.find((item) => item.id === mode) ?? SNS_FIT_MODE_OPTIONS[0];
}

export function sanitizeSnsBaseName(raw: string | null | undefined): string {
  const trimmed = (raw ?? "").trim();
  const stripped = trimmed.replace(/\.(png|jpe?g|webp|psd|zip)$/i, "");
  const cleaned = stripped
    .replace(/[\\/:*?"<>|]+/g, "_")
    .replace(/\s+/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned || "shitateya_sns";
}

export function snsFormatFileExtension(format: SnsExportImageFormat): "png" | "jpg" | "webp" {
  switch (format) {
    case "png":
      return "png";
    case "jpeg":
      return "jpg";
    case "webp":
      return "webp";
  }
}

export function snsFormatMimeType(
  format: SnsExportImageFormat,
): "image/png" | "image/jpeg" | "image/webp" {
  switch (format) {
    case "png":
      return "image/png";
    case "jpeg":
      return "image/jpeg";
    case "webp":
      return "image/webp";
  }
}

export function buildSnsVariantFilename(
  baseName: string,
  variant: Pick<SnsVariantConfig, "filenameSuffix" | "width" | "height">,
  format: SnsExportImageFormat,
): string {
  const safeBase = sanitizeSnsBaseName(baseName);
  const safeSuffix =
    variant.filenameSuffix
      .trim()
      .replace(/[^a-zA-Z0-9_-]+/g, "_")
      .replace(/^_+|_+$/g, "") || `${variant.width}x${variant.height}`;
  return `${safeBase}_${safeSuffix}.${snsFormatFileExtension(format)}`;
}

export function createCustomSnsVariant(
  labelJa: string,
  width: number,
  height: number,
  existingIds: readonly string[],
  options?: {
    fitMode?: SnsFitMode;
    backgroundColor?: string;
    blurRadiusPx?: number;
  },
): SnsVariantConfig {
  const w = clampCanvasDimension(width, 1200);
  const h = clampCanvasDimension(height, 628);
  const safeLabel = labelJa.trim() || `カスタム ${w}×${h}`;
  let idx = 1;
  let candidateId = `custom_${w}x${h}`;
  while (existingIds.includes(candidateId)) {
    idx += 1;
    candidateId = `custom_${w}x${h}_${idx}`;
  }
  return {
    id: candidateId,
    labelJa: safeLabel,
    platformGroup: "カスタム",
    width: w,
    height: h,
    filenameSuffix: candidateId,
    enabled: true,
    fitMode: options?.fitMode ?? "cover_crop",
    focalX: 0.5,
    focalY: 0.5,
    blurRadiusPx: clampSnsBlurRadius(options?.blurRadiusPx ?? DEFAULT_SNS_BLUR_RADIUS_PX),
    backgroundColor: normalizeCanvasFillHex(options?.backgroundColor, DEFAULT_SNS_BACKGROUND_HEX),
    isCustom: true,
  };
}

export const CUSTOM_SNS_VARIANTS_STORAGE_KEY = "shitateya.photo.snsCustomVariants.v1";

export interface SnsPresetStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

let memoryCustomSnsVariants: SnsVariantConfig[] = [];

function resolveSnsStorage(explicit?: SnsPresetStorageLike | null): SnsPresetStorageLike | null {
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

export type ValidateCustomSnsVariantResult =
  { ok: true; variant: SnsVariantConfig } | { ok: false; error: string };

export function validateAndCreateCustomSnsVariant(
  rawLabel: string,
  rawWidth: number,
  rawHeight: number,
  existingVariants: readonly SnsVariantConfig[],
  options?: {
    fitMode?: SnsFitMode;
    backgroundColor?: string;
    blurRadiusPx?: number;
  },
): ValidateCustomSnsVariantResult {
  const label = rawLabel.trim();
  if (label.length === 0) {
    return { ok: false, error: "カスタムサイズの名前を入力してください。" };
  }
  if (!Number.isFinite(rawWidth) || !Number.isFinite(rawHeight)) {
    return { ok: false, error: "幅と高さには有効な数値を入力してください。" };
  }
  const width = Math.round(rawWidth);
  const height = Math.round(rawHeight);
  if (
    width < MIN_CANVAS_SIZE_PX ||
    width > MAX_CANVAS_SIZE_PX ||
    height < MIN_CANVAS_SIZE_PX ||
    height > MAX_CANVAS_SIZE_PX
  ) {
    return {
      ok: false,
      error: `幅・高さは ${MIN_CANVAS_SIZE_PX}px〜${MAX_CANVAS_SIZE_PX}px の範囲で指定してください。`,
    };
  }
  const normalized = label.toLowerCase();
  if (existingVariants.some((v) => v.labelJa.trim().toLowerCase() === normalized)) {
    return { ok: false, error: `「${label}」はすでに登録されています。` };
  }
  const variant = createCustomSnsVariant(
    label,
    width,
    height,
    existingVariants.map((v) => v.id),
    options,
  );
  return { ok: true, variant };
}

export function loadCustomSnsVariants(storage?: SnsPresetStorageLike | null): SnsVariantConfig[] {
  const target = resolveSnsStorage(storage);
  if (!target) {
    return memoryCustomSnsVariants.map((item) => ({ ...item }));
  }
  try {
    const raw = target.getItem(CUSTOM_SNS_VARIANTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    const rawList = Array.isArray(parsed)
      ? parsed
      : parsed &&
          typeof parsed === "object" &&
          Array.isArray((parsed as { variants?: unknown }).variants)
        ? (parsed as { variants: unknown[] }).variants
        : null;
    if (!rawList) return [];
    const seen = new Set<string>();
    const restored: SnsVariantConfig[] = [];
    for (const item of rawList) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      const id = typeof obj.id === "string" ? obj.id.trim() : "";
      const labelJa = typeof obj.labelJa === "string" ? obj.labelJa.trim() : "";
      const width = typeof obj.width === "number" ? Math.round(obj.width) : Number.NaN;
      const height = typeof obj.height === "number" ? Math.round(obj.height) : Number.NaN;
      if (
        !id ||
        !labelJa ||
        !Number.isFinite(width) ||
        !Number.isFinite(height) ||
        width < MIN_CANVAS_SIZE_PX ||
        width > MAX_CANVAS_SIZE_PX ||
        height < MIN_CANVAS_SIZE_PX ||
        height > MAX_CANVAS_SIZE_PX ||
        seen.has(id)
      ) {
        continue;
      }
      seen.add(id);
      const fitMode: SnsFitMode =
        obj.fitMode === "blur_fill" || obj.fitMode === "solid_fill" ? obj.fitMode : "cover_crop";
      restored.push({
        id,
        labelJa,
        platformGroup: "カスタム",
        width,
        height,
        filenameSuffix:
          typeof obj.filenameSuffix === "string" && obj.filenameSuffix.trim()
            ? obj.filenameSuffix.trim()
            : id,
        enabled: obj.enabled !== false,
        fitMode,
        focalX: clampSnsFocal(typeof obj.focalX === "number" ? obj.focalX : 0.5),
        focalY: clampSnsFocal(typeof obj.focalY === "number" ? obj.focalY : 0.5),
        blurRadiusPx: clampSnsBlurRadius(
          typeof obj.blurRadiusPx === "number" ? obj.blurRadiusPx : DEFAULT_SNS_BLUR_RADIUS_PX,
        ),
        backgroundColor: normalizeCanvasFillHex(
          typeof obj.backgroundColor === "string" ? obj.backgroundColor : undefined,
          DEFAULT_SNS_BACKGROUND_HEX,
        ),
        isCustom: true,
      });
    }
    return restored;
  } catch {
    return [];
  }
}

export function saveCustomSnsVariants(
  variants: readonly SnsVariantConfig[],
  storage?: SnsPresetStorageLike | null,
): void {
  const customOnly = variants.filter((item) => item.isCustom).map((item) => ({ ...item }));
  memoryCustomSnsVariants = customOnly;
  const target = resolveSnsStorage(storage);
  if (!target) return;
  try {
    target.setItem(
      CUSTOM_SNS_VARIANTS_STORAGE_KEY,
      JSON.stringify({ version: 1, variants: customOnly }),
    );
  } catch {
    // Ignore storage quota or restricted-mode errors
  }
}

export function clearCustomSnsVariants(storage?: SnsPresetStorageLike | null): void {
  memoryCustomSnsVariants = [];
  const target = resolveSnsStorage(storage);
  if (!target?.removeItem) return;
  try {
    target.removeItem(CUSTOM_SNS_VARIANTS_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function removeCustomSnsVariant(
  variants: readonly SnsVariantConfig[],
  variantId: string,
): SnsVariantConfig[] {
  return variants.filter((item) => !(item.isCustom && item.id === variantId));
}

export function parseHexColorToRgb(hex: string): readonly [number, number, number] {
  const normalized = normalizeCanvasFillHex(hex, DEFAULT_SNS_BACKGROUND_HEX);
  const r = Number.parseInt(normalized.slice(1, 3), 16);
  const g = Number.parseInt(normalized.slice(3, 5), 16);
  const b = Number.parseInt(normalized.slice(5, 7), 16);
  return [r, g, b];
}

export function computeSnsVariantLayout(
  srcWidth: number,
  srcHeight: number,
  dstWidth: number,
  dstHeight: number,
  variant: Pick<SnsVariantConfig, "fitMode" | "focalX" | "focalY">,
): SnsVariantPlacementLayout {
  const sw = Math.max(1, srcWidth);
  const sh = Math.max(1, srcHeight);
  const dw = Math.max(1, Math.round(dstWidth));
  const dh = Math.max(1, Math.round(dstHeight));
  const fx = clampSnsFocal(variant.focalX, 0.5);
  const fy = clampSnsFocal(variant.focalY, 0.5);

  if (variant.fitMode === "cover_crop") {
    const coverScale = Math.max(dw / sw, dh / sh);
    const cropW = Math.min(sw, dw / coverScale);
    const cropH = Math.min(sh, dh / coverScale);
    const slackX = Math.max(0, sw - cropW);
    const slackY = Math.max(0, sh - cropH);
    const srcX = slackX * fx;
    const srcY = slackY * fy;
    const visibleAreaPct = Math.round(((cropW * cropH) / (sw * sh)) * 100);
    return {
      fitMode: "cover_crop",
      srcWidth: sw,
      srcHeight: sh,
      dstWidth: dw,
      dstHeight: dh,
      foregroundSrc: { x: srcX, y: srcY, width: cropW, height: cropH },
      foregroundDst: { x: 0, y: 0, width: dw, height: dh },
      backgroundCoverSrc: null,
      isCropped: slackX > 0.5 || slackY > 0.5,
      hasLetterbox: false,
      visibleAreaPct: Math.max(1, Math.min(100, visibleAreaPct)),
    };
  }

  // Contain placement shared by blur_fill and solid_fill
  const containScale = Math.min(dw / sw, dh / sh);
  const fgW = Math.min(dw, sw * containScale);
  const fgH = Math.min(dh, sh * containScale);
  const padX = Math.max(0, dw - fgW);
  const padY = Math.max(0, dh - fgH);
  const dstX = padX * fx;
  const dstY = padY * fy;

  let backgroundCoverSrc: SnsRect | null = null;
  if (variant.fitMode === "blur_fill") {
    // Slightly overscale background by 1.06x so blur edge sampling stays clean
    const bgScale = Math.max(dw / sw, dh / sh) * 1.06;
    const bgCropW = Math.min(sw, dw / bgScale);
    const bgCropH = Math.min(sh, dh / bgScale);
    backgroundCoverSrc = {
      x: Math.max(0, sw - bgCropW) * fx,
      y: Math.max(0, sh - bgCropH) * fy,
      width: bgCropW,
      height: bgCropH,
    };
  }

  return {
    fitMode: variant.fitMode,
    srcWidth: sw,
    srcHeight: sh,
    dstWidth: dw,
    dstHeight: dh,
    foregroundSrc: { x: 0, y: 0, width: sw, height: sh },
    foregroundDst: { x: dstX, y: dstY, width: fgW, height: fgH },
    backgroundCoverSrc,
    isCropped: false,
    hasLetterbox: padX > 0.5 || padY > 0.5,
    visibleAreaPct: 100,
  };
}

function sampleBilinearIntoRegion(
  src: SnsRgbaBuffer,
  srcRect: SnsRect,
  dstData: Uint8ClampedArray,
  dstWidth: number,
  dstHeight: number,
  dstRect: SnsRect,
  compositeAlpha: boolean,
): void {
  const sw = src.width;
  const sh = src.height;
  const sData = src.data;

  const startX = Math.max(0, Math.floor(dstRect.x));
  const endX = Math.min(dstWidth, Math.ceil(dstRect.x + dstRect.width));
  const startY = Math.max(0, Math.floor(dstRect.y));
  const endY = Math.min(dstHeight, Math.ceil(dstRect.y + dstRect.height));
  if (endX <= startX || endY <= startY) return;

  const invDstW = 1 / Math.max(1e-6, dstRect.width);
  const invDstH = 1 / Math.max(1e-6, dstRect.height);
  const maxSrcX = sw - 1;
  const maxSrcY = sh - 1;

  for (let y = startY; y < endY; y += 1) {
    const v = (y + 0.5 - dstRect.y) * invDstH;
    const sy = Math.max(0, Math.min(maxSrcY, srcRect.y + v * srcRect.height - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(maxSrcY, y0 + 1);
    const fy = sy - y0;
    const fy1 = 1 - fy;
    const row0 = y0 * sw;
    const row1 = y1 * sw;
    const dstRowOffset = y * dstWidth;

    for (let x = startX; x < endX; x += 1) {
      const u = (x + 0.5 - dstRect.x) * invDstW;
      const sx = Math.max(0, Math.min(maxSrcX, srcRect.x + u * srcRect.width - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(maxSrcX, x0 + 1);
      const fx = sx - x0;
      const fx1 = 1 - fx;

      const w00 = fx1 * fy1;
      const w10 = fx * fy1;
      const w01 = fx1 * fy;
      const w11 = fx * fy;

      const i00 = (row0 + x0) * 4;
      const i10 = (row0 + x1) * 4;
      const i01 = (row1 + x0) * 4;
      const i11 = (row1 + x1) * 4;

      const r = sData[i00] * w00 + sData[i10] * w10 + sData[i01] * w01 + sData[i11] * w11;
      const g =
        sData[i00 + 1] * w00 + sData[i10 + 1] * w10 + sData[i01 + 1] * w01 + sData[i11 + 1] * w11;
      const b =
        sData[i00 + 2] * w00 + sData[i10 + 2] * w10 + sData[i01 + 2] * w01 + sData[i11 + 2] * w11;
      const a =
        sData[i00 + 3] * w00 + sData[i10 + 3] * w10 + sData[i01 + 3] * w01 + sData[i11 + 3] * w11;

      const dstIdx = (dstRowOffset + x) * 4;
      if (!compositeAlpha || a >= 254.5) {
        dstData[dstIdx] = Math.round(r);
        dstData[dstIdx + 1] = Math.round(g);
        dstData[dstIdx + 2] = Math.round(b);
        dstData[dstIdx + 3] = Math.round(a);
      } else if (a > 0.5) {
        const alpha = a / 255;
        const invAlpha = 1 - alpha;
        dstData[dstIdx] = Math.round(r * alpha + dstData[dstIdx] * invAlpha);
        dstData[dstIdx + 1] = Math.round(g * alpha + dstData[dstIdx + 1] * invAlpha);
        dstData[dstIdx + 2] = Math.round(b * alpha + dstData[dstIdx + 2] * invAlpha);
        dstData[dstIdx + 3] = Math.min(255, Math.round(a + dstData[dstIdx + 3] * invAlpha));
      }
    }
  }
}

/**
 * Separable O(W*H) sliding-window box blur (3 passes approximate a smooth Gaussian).
 */
function applySeparableBoxBlur(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  radius: number,
  passes = 3,
): void {
  const r = Math.max(1, Math.min(Math.max(width, height), Math.round(radius)));
  const temp = new Uint8ClampedArray(data.length);
  const windowSize = r * 2 + 1;

  for (let pass = 0; pass < passes; pass += 1) {
    // Horizontal pass: data -> temp
    for (let y = 0; y < height; y += 1) {
      const rowStart = y * width;
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumA = 0;

      for (let k = -r; k <= r; k += 1) {
        const sx = Math.max(0, Math.min(width - 1, k));
        const idx = (rowStart + sx) * 4;
        sumR += data[idx];
        sumG += data[idx + 1];
        sumB += data[idx + 2];
        sumA += data[idx + 3];
      }

      for (let x = 0; x < width; x += 1) {
        const outIdx = (rowStart + x) * 4;
        temp[outIdx] = Math.round(sumR / windowSize);
        temp[outIdx + 1] = Math.round(sumG / windowSize);
        temp[outIdx + 2] = Math.round(sumB / windowSize);
        temp[outIdx + 3] = Math.round(sumA / windowSize);

        const removeX = Math.max(0, Math.min(width - 1, x - r));
        const addX = Math.max(0, Math.min(width - 1, x + r + 1));
        const remIdx = (rowStart + removeX) * 4;
        const addIdx = (rowStart + addX) * 4;
        sumR += data[addIdx] - data[remIdx];
        sumG += data[addIdx + 1] - data[remIdx + 1];
        sumB += data[addIdx + 2] - data[remIdx + 2];
        sumA += data[addIdx + 3] - data[remIdx + 3];
      }
    }

    // Vertical pass: temp -> data
    for (let x = 0; x < width; x += 1) {
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumA = 0;

      for (let k = -r; k <= r; k += 1) {
        const sy = Math.max(0, Math.min(height - 1, k));
        const idx = (sy * width + x) * 4;
        sumR += temp[idx];
        sumG += temp[idx + 1];
        sumB += temp[idx + 2];
        sumA += temp[idx + 3];
      }

      for (let y = 0; y < height; y += 1) {
        const outIdx = (y * width + x) * 4;
        data[outIdx] = Math.round(sumR / windowSize);
        data[outIdx + 1] = Math.round(sumG / windowSize);
        data[outIdx + 2] = Math.round(sumB / windowSize);
        data[outIdx + 3] = Math.round(sumA / windowSize);

        const removeY = Math.max(0, Math.min(height - 1, y - r));
        const addY = Math.max(0, Math.min(height - 1, y + r + 1));
        const remIdx = (removeY * width + x) * 4;
        const addIdx = (addY * width + x) * 4;
        sumR += temp[addIdx] - temp[remIdx];
        sumG += temp[addIdx + 1] - temp[remIdx + 1];
        sumB += temp[addIdx + 2] - temp[remIdx + 2];
        sumA += temp[addIdx + 3] - temp[remIdx + 3];
      }
    }
  }
}

function renderBlurBackdropIntoBuffer(
  src: SnsRgbaBuffer,
  bgSrcRect: SnsRect,
  dstData: Uint8ClampedArray,
  dstWidth: number,
  dstHeight: number,
  blurRadiusPx: number,
  nominalWidth: number,
): void {
  // Downsample into a compact working buffer so full 1080x1920 Gaussian-equivalent blur runs in <15ms
  const maxWorkEdge = 160;
  const workScale = Math.min(1, maxWorkEdge / Math.max(dstWidth, dstHeight));
  const workW = Math.max(8, Math.round(dstWidth * workScale));
  const workH = Math.max(8, Math.round(dstHeight * workScale));
  const workData = new Uint8ClampedArray(workW * workH * 4);

  sampleBilinearIntoRegion(
    src,
    bgSrcRect,
    workData,
    workW,
    workH,
    { x: 0, y: 0, width: workW, height: workH },
    false,
  );

  const scaledRadius = Math.max(
    1,
    Math.round(blurRadiusPx * (workW / Math.max(1, nominalWidth)) * 0.85),
  );
  applySeparableBoxBlur(workData, workW, workH, scaledRadius, 3);

  // Apply subtle dark atmospheric veil so foreground design pops clearly against blurred margins
  for (let i = 0; i < workData.length; i += 4) {
    workData[i] = Math.round(workData[i] * 0.78 + 12 * 0.22);
    workData[i + 1] = Math.round(workData[i + 1] * 0.78 + 14 * 0.22);
    workData[i + 2] = Math.round(workData[i + 2] * 0.78 + 18 * 0.22);
    workData[i + 3] = 255;
  }

  sampleBilinearIntoRegion(
    { width: workW, height: workH, data: workData },
    { x: 0, y: 0, width: workW, height: workH },
    dstData,
    dstWidth,
    dstHeight,
    { x: 0, y: 0, width: dstWidth, height: dstHeight },
    false,
  );
}

/**
 * Pure real-pixel renderer for an SNS variant. Produces exact `(width, height)` RGBA pixels
 * used identically for live preview cards and actual PNG/JPEG/WebP exports.
 */
export function renderSnsVariantImageData(
  srcImageData: SnsRgbaBuffer,
  variant: SnsVariantConfig,
  options?: { readonly previewMaxEdge?: number },
): SnsRgbaBuffer {
  const nominalW = clampCanvasDimension(variant.width, 1080);
  const nominalH = clampCanvasDimension(variant.height, 1080);

  let dstW = nominalW;
  let dstH = nominalH;
  if (options?.previewMaxEdge && options.previewMaxEdge > 0) {
    const scale = Math.min(1, options.previewMaxEdge / Math.max(nominalW, nominalH));
    dstW = Math.max(8, Math.round(nominalW * scale));
    dstH = Math.max(8, Math.round(nominalH * scale));
  }

  const outData = new Uint8ClampedArray(dstW * dstH * 4);
  const layout = computeSnsVariantLayout(
    srcImageData.width,
    srcImageData.height,
    dstW,
    dstH,
    variant,
  );

  if (variant.fitMode === "solid_fill") {
    const [bgR, bgG, bgB] = parseHexColorToRgb(variant.backgroundColor);
    for (let i = 0; i < outData.length; i += 4) {
      outData[i] = bgR;
      outData[i + 1] = bgG;
      outData[i + 2] = bgB;
      outData[i + 3] = 255;
    }
    sampleBilinearIntoRegion(
      srcImageData,
      layout.foregroundSrc,
      outData,
      dstW,
      dstH,
      layout.foregroundDst,
      true,
    );
    return { width: dstW, height: dstH, data: outData };
  }

  if (variant.fitMode === "blur_fill" && layout.backgroundCoverSrc) {
    renderBlurBackdropIntoBuffer(
      srcImageData,
      layout.backgroundCoverSrc,
      outData,
      dstW,
      dstH,
      clampSnsBlurRadius(variant.blurRadiusPx),
      nominalW,
    );
    sampleBilinearIntoRegion(
      srcImageData,
      layout.foregroundSrc,
      outData,
      dstW,
      dstH,
      layout.foregroundDst,
      true,
    );
    return { width: dstW, height: dstH, data: outData };
  }

  // cover_crop
  sampleBilinearIntoRegion(
    srcImageData,
    layout.foregroundSrc,
    outData,
    dstW,
    dstH,
    layout.foregroundDst,
    false,
  );
  return { width: dstW, height: dstH, data: outData };
}

/**
 * Renders the exact SNS variant pixel buffer onto an HTMLCanvasElement.
 * Pass `previewMaxEdge` for fast real-pixel card previews, or omit for exact full-resolution export.
 */
export function renderSnsVariantToCanvas(
  canvas: HTMLCanvasElement,
  srcImageData: SnsRgbaBuffer,
  variant: SnsVariantConfig,
  options?: { readonly previewMaxEdge?: number },
): SnsRgbaBuffer | null {
  const rendered = renderSnsVariantImageData(srcImageData, variant, options);
  if (canvas.width !== rendered.width) {
    canvas.width = rendered.width;
  }
  if (canvas.height !== rendered.height) {
    canvas.height = rendered.height;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  if (typeof ImageData !== "undefined") {
    const imgData = new ImageData(
      new Uint8ClampedArray(rendered.data),
      rendered.width,
      rendered.height,
    );
    ctx.putImageData(imgData, 0, 0);
  } else {
    const imgData = ctx.createImageData(rendered.width, rendered.height);
    imgData.data.set(rendered.data);
    ctx.putImageData(imgData, 0, 0);
  }
  return rendered;
}

// ---------------------------------------------------------------------------
// Zero-dependency PKWARE Store-Mode ZIP Archive Builder & Verifier
// ---------------------------------------------------------------------------

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function encodeDosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, Math.min(2107, date.getFullYear()));
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);
  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

/**
 * Builds a valid PKWARE Store-mode (compression=0) ZIP archive with UTF-8 filenames,
 * exact IEEE 802.3 CRC32 checksums, Local File Headers, Central Directory, and EOCD.
 */
export function buildZipArchive(files: readonly ZipArchiveEntry[]): Uint8Array {
  const encoder = new TextEncoder();
  const prepared = files.map((entry) => {
    const cleanName = entry.name.replace(/^\/+/, "") || "image.bin";
    const nameBytes = encoder.encode(cleanName);
    const crc = computeCrc32(entry.bytes);
    const { dosTime, dosDate } = encodeDosDateTime(entry.modifiedAt ?? new Date());
    return {
      nameBytes,
      data: entry.bytes,
      crc,
      dosTime,
      dosDate,
      localHeaderOffset: 0,
    };
  });

  let localSectionSize = 0;
  let centralDirectorySize = 0;
  for (const item of prepared) {
    item.localHeaderOffset = localSectionSize;
    localSectionSize += 30 + item.nameBytes.length + item.data.length;
    centralDirectorySize += 46 + item.nameBytes.length;
  }

  const totalSize = localSectionSize + centralDirectorySize + 22;
  const output = new Uint8Array(totalSize);
  const view = new DataView(output.buffer);

  // 1. Local file headers + file data
  let offset = 0;
  for (const item of prepared) {
    view.setUint32(offset, 0x04034b50, true); // Local file header signature PK\x03\x04
    view.setUint16(offset + 4, 20, true); // Version needed to extract (2.0)
    view.setUint16(offset + 6, 0x0800, true); // General purpose bit flag: UTF-8 filename
    view.setUint16(offset + 8, 0, true); // Compression method: 0 (Store)
    view.setUint16(offset + 10, item.dosTime, true);
    view.setUint16(offset + 12, item.dosDate, true);
    view.setUint32(offset + 14, item.crc, true);
    view.setUint32(offset + 18, item.data.length, true); // Compressed size
    view.setUint32(offset + 22, item.data.length, true); // Uncompressed size
    view.setUint16(offset + 26, item.nameBytes.length, true);
    view.setUint16(offset + 28, 0, true); // Extra field length
    offset += 30;
    output.set(item.nameBytes, offset);
    offset += item.nameBytes.length;
    output.set(item.data, offset);
    offset += item.data.length;
  }

  // 2. Central directory records
  const centralDirOffset = offset;
  for (const item of prepared) {
    view.setUint32(offset, 0x02014b50, true); // Central file header signature PK\x01\x02
    view.setUint16(offset + 4, 20, true); // Version made by
    view.setUint16(offset + 6, 20, true); // Version needed to extract
    view.setUint16(offset + 8, 0x0800, true); // UTF-8 filename flag
    view.setUint16(offset + 10, 0, true); // Compression method: 0 (Store)
    view.setUint16(offset + 12, item.dosTime, true);
    view.setUint16(offset + 14, item.dosDate, true);
    view.setUint32(offset + 16, item.crc, true);
    view.setUint32(offset + 20, item.data.length, true);
    view.setUint32(offset + 24, item.data.length, true);
    view.setUint16(offset + 28, item.nameBytes.length, true);
    view.setUint16(offset + 30, 0, true); // Extra field length
    view.setUint16(offset + 32, 0, true); // File comment length
    view.setUint16(offset + 34, 0, true); // Disk number start
    view.setUint16(offset + 36, 0, true); // Internal file attributes
    view.setUint32(offset + 38, 0, true); // External file attributes
    view.setUint32(offset + 42, item.localHeaderOffset, true);
    offset += 46;
    output.set(item.nameBytes, offset);
    offset += item.nameBytes.length;
  }

  // 3. End of Central Directory Record (EOCD)
  view.setUint32(offset, 0x06054b50, true); // EOCD signature PK\x05\x06
  view.setUint16(offset + 4, 0, true); // Disk number
  view.setUint16(offset + 6, 0, true); // Start disk
  view.setUint16(offset + 8, prepared.length, true); // Entries on this disk
  view.setUint16(offset + 10, prepared.length, true); // Total entries
  view.setUint32(offset + 12, centralDirectorySize, true);
  view.setUint32(offset + 16, centralDirOffset, true);
  view.setUint16(offset + 20, 0, true); // Comment length

  return output;
}

/**
 * Parses and validates a Store-mode ZIP archive produced by `buildZipArchive`.
 */
export function inspectZipArchive(zipBytes: Uint8Array): InspectedZipArchive {
  if (zipBytes.length < 22) {
    throw new Error("ZIP archive is truncated (smaller than EOCD size)");
  }
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  let eocdOffset = -1;
  for (let i = zipBytes.length - 22; i >= Math.max(0, zipBytes.length - 65557); i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error("ZIP EOCD signature not found");
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const centralDirOffset = view.getUint32(eocdOffset + 16, true);
  const decoder = new TextDecoder("utf-8");
  const entries: InspectedZipEntry[] = [];

  let cdOffset = centralDirOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    if (view.getUint32(cdOffset, true) !== 0x02014b50) {
      throw new Error(`Invalid Central Directory signature at entry ${i}`);
    }
    const compressionMethod = view.getUint16(cdOffset + 10, true);
    const crc32 = view.getUint32(cdOffset + 16, true);
    const compressedSize = view.getUint32(cdOffset + 20, true);
    const uncompressedSize = view.getUint32(cdOffset + 24, true);
    const nameLen = view.getUint16(cdOffset + 28, true);
    const extraLen = view.getUint16(cdOffset + 30, true);
    const commentLen = view.getUint16(cdOffset + 32, true);
    const localHeaderOffset = view.getUint32(cdOffset + 42, true);
    const name = decoder.decode(zipBytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen));

    if (view.getUint32(localHeaderOffset, true) !== 0x04034b50) {
      throw new Error(`Invalid Local File Header signature for '${name}'`);
    }
    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const payloadStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const payload = zipBytes.slice(payloadStart, payloadStart + compressedSize);
    const actualCrc = computeCrc32(payload);
    if (actualCrc !== crc32) {
      throw new Error(
        `CRC32 mismatch for '${name}': expected 0x${crc32.toString(16)}, got 0x${actualCrc.toString(16)}`,
      );
    }

    entries.push({
      name,
      crc32,
      compressedSize,
      uncompressedSize,
      compressionMethod,
      bytes: payload,
    });
    cdOffset += 46 + nameLen + extraLen + commentLen;
  }

  return { entryCount: entries.length, entries };
}
