/**
 * Pure Photo Export Preflight Engine (Issue #1383).
 *
 * Covers:
 * - 4 output profiles (web_screen_72ppi / social_sns_compressed / print_glossy_300ppi / print_matte_300ppi)
 * - Resize scaling, aspect drift, upscaling, and Nyquist aliasing evaluation
 * - Physical Gaussian 1D step-edge (0.25 -> 0.75, 21 samples) Unsharp Mask (USM) response,
 *   halo overshoot (strictly monotonic with amount at threshold=0), and highlight clip risk
 * - Color space / ICC embed / GPS & device serial metadata / copyright audit
 * - 4-format (PNG / JPEG / WebP / AVIF) estimated file size comparison (avif < webp < jpeg < png,
 *   strictly monotonic with qualityPct and bitDepth)
 * - 6 deterministic pro export samples (4 pass / 1 warn / 1 fail)
 * - 2 real-time resolved-HEX SVG renderers (sharpening edge profile & format size + gamut chart)
 * - 4 export formats (JSON / CSV / Markdown / SVG) with multi-layer sanitization
 * - Non-recursive strict JSON raw-text scanner & atomic pack validator
 */

export const PHOTO_EXPORT_FORMAT = "shitateya.photo_export_preflight";
export const PHOTO_EXPORT_SCHEMA_VERSION = 1;

export const PACK_MAX_UTF8_BYTES = 1_048_576; // 1 MiB
export const PACK_MAX_NODES = 10_000;
export const STORAGE_MAX_UTF8_BYTES = 4_194_304; // 4 MiB aggregate
export const STORAGE_MAX_NODES = 100_000;
export const MAX_JSON_DEPTH = 16;

export const POLLUTED_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "valueOf",
  "hasOwnProperty",
]);

export type ExportProfileId =
  "web_screen_72ppi" | "social_sns_compressed" | "print_glossy_300ppi" | "print_matte_300ppi";

export type ExportColorSpace = "srgb" | "display_p3" | "adobe_rgb";
export type ExportFileFormat = "png" | "jpeg" | "webp" | "avif";
export type ExportBitDepth = 8 | 16;
export type PreflightStatus = "pass" | "warn" | "fail";

export type ExportSampleId =
  | "web_hero_avif_pass"
  | "sns_portrait_webp_pass"
  | "print_glossy_p3_pass"
  | "print_matte_adobe_pass"
  | "oversharpen_upscale_warn"
  | "gps_leak_adobe_web_fail";

export interface PhotoExportPreflightConfig {
  readonly profileId: ExportProfileId;
  readonly sampleId: ExportSampleId | "custom";
  readonly jobLabel: string;
  readonly sourceWidthPx: number;
  readonly sourceHeightPx: number;
  readonly targetWidthPx: number;
  readonly targetHeightPx: number;
  readonly usmAmountPct: number;
  readonly usmRadiusPx: number;
  readonly usmThreshold: number;
  readonly targetColorSpace: ExportColorSpace;
  readonly embedIccProfile: boolean;
  readonly stripGps: boolean;
  readonly stripDeviceSerial: boolean;
  readonly keepCopyright: boolean;
  readonly exportFormat: ExportFileFormat;
  readonly qualityPct: number;
  readonly bitDepth: ExportBitDepth;
}

export interface ExportProfileMeta {
  readonly id: ExportProfileId;
  readonly label: string;
  readonly ppi: number;
  readonly description: string;
  readonly haloWarnPct: number;
  readonly haloFailPct: number;
  readonly isPublicWeb: boolean;
  readonly isPrint: boolean;
}

export const EXPORT_PROFILES: readonly ExportProfileMeta[] = [
  {
    id: "web_screen_72ppi",
    label: "Web 公開 (72ppi)",
    ppi: 72,
    description: "Web 掲載用。sRGB/Display P3 推奨・GPS 除去必須・シリアル除去推奨。",
    haloWarnPct: 18.0,
    haloFailPct: 32.0,
    isPublicWeb: true,
    isPrint: false,
  },
  {
    id: "social_sns_compressed",
    label: "SNS 投稿 (軽量)",
    ppi: 72,
    description: "SNS 向け。sRGB 推奨・長辺 2048px 推奨・GPS/シリアル除去必須。",
    haloWarnPct: 18.0,
    haloFailPct: 32.0,
    isPublicWeb: true,
    isPrint: false,
  },
  {
    id: "print_glossy_300ppi",
    label: "光沢商業印刷 (300ppi)",
    ppi: 300,
    description: "光沢紙オフセット・インクジェット。300ppi・P3/Adobe RGB 推奨。",
    haloWarnPct: 18.0,
    haloFailPct: 32.0,
    isPublicWeb: false,
    isPrint: true,
  },
  {
    id: "print_matte_300ppi",
    label: "マット紙印刷 (300ppi)",
    ppi: 300,
    description: "マット紙・アート紙。インク滲み補正のため強めシャープ許容。",
    haloWarnPct: 28.0,
    haloFailPct: 45.0,
    isPublicWeb: false,
    isPrint: true,
  },
] as const;

export const EXPORT_COLOR_SPACES: readonly {
  readonly id: ExportColorSpace;
  readonly label: string;
  readonly gamutCoveragePct: number; // relative to CIE 1931 xy visible gamut / sRGB reference
}[] = [
  { id: "srgb", label: "sRGB IEC61966-2.1", gamutCoveragePct: 35.9 },
  { id: "display_p3", label: "Display P3", gamutCoveragePct: 45.5 },
  { id: "adobe_rgb", label: "Adobe RGB (1998)", gamutCoveragePct: 52.1 },
] as const;

export const EXPORT_FORMATS: readonly {
  readonly id: ExportFileFormat;
  readonly label: string;
  readonly extension: string;
  readonly baseEfficiency: number;
  readonly note: string;
}[] = [
  {
    id: "avif",
    label: "AVIF",
    extension: "avif",
    baseEfficiency: 0.082,
    note: "次世代高圧縮（Web 最軽量）",
  },
  {
    id: "webp",
    label: "WebP",
    extension: "webp",
    baseEfficiency: 0.145,
    note: "Web/SNS 標準軽量形式",
  },
  {
    id: "jpeg",
    label: "JPEG",
    extension: "jpg",
    baseEfficiency: 0.215,
    note: "高互換非可逆（8-bit のみ）",
  },
  {
    id: "png",
    label: "PNG",
    extension: "png",
    baseEfficiency: 0.62,
    note: "可逆（容量は圧縮レベル擬似評価）",
  },
] as const;

export const EXPORT_SAMPLE_PRESETS: readonly {
  readonly id: ExportSampleId;
  readonly label: string;
  readonly expectedStatus: PreflightStatus;
  readonly summary: string;
  readonly config: PhotoExportPreflightConfig;
}[] = [
  {
    id: "web_hero_avif_pass",
    label: "Web AVIF (合格)",
    expectedStatus: "pass",
    summary: "Web 1920×1080 AVIF・sRGB・ICC 埋込・個人情報除去済",
    config: {
      profileId: "web_screen_72ppi",
      sampleId: "web_hero_avif_pass",
      jobLabel: "Web ヒーロー画像",
      sourceWidthPx: 3840,
      sourceHeightPx: 2160,
      targetWidthPx: 1920,
      targetHeightPx: 1080,
      usmAmountPct: 45,
      usmRadiusPx: 0.8,
      usmThreshold: 4,
      targetColorSpace: "srgb",
      embedIccProfile: true,
      stripGps: true,
      stripDeviceSerial: true,
      keepCopyright: true,
      exportFormat: "avif",
      qualityPct: 80,
      bitDepth: 8,
    },
  },
  {
    id: "sns_portrait_webp_pass",
    label: "SNS WebP (合格)",
    expectedStatus: "pass",
    summary: "SNS 1638×2048 WebP・sRGB・GPS/シリアル除去済",
    config: {
      profileId: "social_sns_compressed",
      sampleId: "sns_portrait_webp_pass",
      jobLabel: "SNS 縦ポートレート",
      sourceWidthPx: 4000,
      sourceHeightPx: 5000,
      targetWidthPx: 1638,
      targetHeightPx: 2048,
      usmAmountPct: 55,
      usmRadiusPx: 0.9,
      usmThreshold: 3,
      targetColorSpace: "srgb",
      embedIccProfile: true,
      stripGps: true,
      stripDeviceSerial: true,
      keepCopyright: true,
      exportFormat: "webp",
      qualityPct: 82,
      bitDepth: 8,
    },
  },
  {
    id: "print_glossy_p3_pass",
    label: "光沢印刷 P3 (合格)",
    expectedStatus: "pass",
    summary: "光沢印刷 300ppi A4・Display P3・ICC 埋込・16-bit PNG",
    config: {
      profileId: "print_glossy_300ppi",
      sampleId: "print_glossy_p3_pass",
      jobLabel: "光沢紙カタログ表紙",
      sourceWidthPx: 4200,
      sourceHeightPx: 2970,
      targetWidthPx: 3508,
      targetHeightPx: 2480,
      usmAmountPct: 65,
      usmRadiusPx: 1.1,
      usmThreshold: 3,
      targetColorSpace: "display_p3",
      embedIccProfile: true,
      stripGps: true,
      stripDeviceSerial: true,
      keepCopyright: true,
      exportFormat: "png",
      qualityPct: 92,
      bitDepth: 16,
    },
  },
  {
    id: "print_matte_adobe_pass",
    label: "マット印刷 Adobe RGB (合格)",
    expectedStatus: "pass",
    summary: "マット紙 300ppi A4・Adobe RGB・ICC 埋込・強めシャープ許容",
    config: {
      profileId: "print_matte_300ppi",
      sampleId: "print_matte_adobe_pass",
      jobLabel: "マット紙アート作品集",
      sourceWidthPx: 4200,
      sourceHeightPx: 2970,
      targetWidthPx: 3508,
      targetHeightPx: 2480,
      usmAmountPct: 120,
      usmRadiusPx: 1.4,
      usmThreshold: 2,
      targetColorSpace: "adobe_rgb",
      embedIccProfile: true,
      stripGps: true,
      stripDeviceSerial: true,
      keepCopyright: true,
      exportFormat: "avif",
      qualityPct: 90,
      bitDepth: 16,
    },
  },
  {
    id: "oversharpen_upscale_warn",
    label: "軽度拡大+強シャープ (警告)",
    expectedStatus: "warn",
    summary: "1.5倍拡大＋USM 110% ハロ警告域テスト",
    config: {
      profileId: "web_screen_72ppi",
      sampleId: "oversharpen_upscale_warn",
      jobLabel: "拡大シャープ警告検証",
      sourceWidthPx: 1200,
      sourceHeightPx: 800,
      targetWidthPx: 1800,
      targetHeightPx: 1200,
      usmAmountPct: 110,
      usmRadiusPx: 1.6,
      usmThreshold: 0,
      targetColorSpace: "srgb",
      embedIccProfile: true,
      stripGps: true,
      stripDeviceSerial: true,
      keepCopyright: true,
      exportFormat: "jpeg",
      qualityPct: 85,
      bitDepth: 8,
    },
  },
  {
    id: "gps_leak_adobe_web_fail",
    label: "GPS残存+Adobe+過拡大 (不合格)",
    expectedStatus: "fail",
    summary: "SNS 向け Adobe RGB 未変換＋ICC なし＋GPS 残存＋2.5 倍過拡大",
    config: {
      profileId: "social_sns_compressed",
      sampleId: "gps_leak_adobe_web_fail",
      jobLabel: "事故再現 SNS 書き出し",
      sourceWidthPx: 1200,
      sourceHeightPx: 800,
      targetWidthPx: 3000,
      targetHeightPx: 2000,
      usmAmountPct: 240,
      usmRadiusPx: 2.0,
      usmThreshold: 0,
      targetColorSpace: "adobe_rgb",
      embedIccProfile: false,
      stripGps: false,
      stripDeviceSerial: false,
      keepCopyright: false,
      exportFormat: "jpeg",
      qualityPct: 75,
      bitDepth: 8,
    },
  },
] as const;

export const ALLOWED_PROFILE_IDS = new Set<string>(EXPORT_PROFILES.map((p) => p.id));
export const ALLOWED_COLOR_SPACES = new Set<string>(EXPORT_COLOR_SPACES.map((c) => c.id));
export const ALLOWED_FORMATS = new Set<string>(EXPORT_FORMATS.map((f) => f.id));
export const ALLOWED_SAMPLE_IDS = new Set<string>([
  "custom",
  ...EXPORT_SAMPLE_PRESETS.map((s) => s.id),
]);

const CONFIG_KEYS = new Set<string>([
  "profileId",
  "sampleId",
  "jobLabel",
  "sourceWidthPx",
  "sourceHeightPx",
  "targetWidthPx",
  "targetHeightPx",
  "usmAmountPct",
  "usmRadiusPx",
  "usmThreshold",
  "targetColorSpace",
  "embedIccProfile",
  "stripGps",
  "stripDeviceSerial",
  "keepCopyright",
  "exportFormat",
  "qualityPct",
  "bitDepth",
]);

const EPS = 1e-9;

export function createDefaultPreflightConfig(): PhotoExportPreflightConfig {
  return { ...EXPORT_SAMPLE_PRESETS[0].config };
}

export function clonePreflightConfig(c: PhotoExportPreflightConfig): PhotoExportPreflightConfig {
  return { ...c };
}

export function arePreflightConfigsEqual(
  a: PhotoExportPreflightConfig,
  b: PhotoExportPreflightConfig,
): boolean {
  return (
    a.profileId === b.profileId &&
    a.sampleId === b.sampleId &&
    a.jobLabel === b.jobLabel &&
    a.sourceWidthPx === b.sourceWidthPx &&
    a.sourceHeightPx === b.sourceHeightPx &&
    a.targetWidthPx === b.targetWidthPx &&
    a.targetHeightPx === b.targetHeightPx &&
    a.usmAmountPct === b.usmAmountPct &&
    a.usmRadiusPx === b.usmRadiusPx &&
    a.usmThreshold === b.usmThreshold &&
    a.targetColorSpace === b.targetColorSpace &&
    a.embedIccProfile === b.embedIccProfile &&
    a.stripGps === b.stripGps &&
    a.stripDeviceSerial === b.stripDeviceSerial &&
    a.keepCopyright === b.keepCopyright &&
    a.exportFormat === b.exportFormat &&
    a.qualityPct === b.qualityPct &&
    a.bitDepth === b.bitDepth
  );
}

export function isPollutedKey(key: string): boolean {
  return POLLUTED_KEYS.has(key);
}

export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function hasLoneSurrogate(str: string): boolean {
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 >= str.length) return true;
      const next = str.charCodeAt(i + 1);
      if (next < 0xdc00 || next > 0xdfff) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function hasControlChars(str: string): boolean {
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function checkFiniteIntRange(
  val: unknown,
  label: string,
  min: number,
  max: number,
): { ok: true; value: number } | { ok: false; error: string } {
  if (typeof val !== "number" || !Number.isFinite(val) || !Number.isInteger(val)) {
    return { ok: false, error: `${label}は整数（${min}..${max}）で指定してください。` };
  }
  if (Object.is(val, -0)) {
    return { ok: false, error: `${label}に -0 は使用できません。` };
  }
  if (val < min || val > max) {
    return { ok: false, error: `${label}は ${min}..${max} の範囲で指定してください。` };
  }
  return { ok: true, value: val };
}

function checkFiniteNumRange(
  val: unknown,
  label: string,
  min: number,
  max: number,
): { ok: true; value: number } | { ok: false; error: string } {
  if (typeof val !== "number" || !Number.isFinite(val)) {
    return { ok: false, error: `${label}は有限数値（${min}..${max}）で指定してください。` };
  }
  if (val < min || val > max) {
    return { ok: false, error: `${label}は ${min}..${max} の範囲で指定してください。` };
  }
  return { ok: true, value: Object.is(val, -0) ? 0 : val };
}

export function validatePreflightConfigStrict(
  raw: unknown,
): { ok: true; config: PhotoExportPreflightConfig } | { ok: false; error: string } {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: "書き出し設定がオブジェクトではありません。" };
  }
  const keys = Object.keys(raw);
  for (const k of keys) {
    if (isPollutedKey(k)) {
      return { ok: false, error: `禁止キー「${k}」が含まれています。` };
    }
    if (!CONFIG_KEYS.has(k)) {
      return { ok: false, error: `未知の設定項目「${k}」が含まれています。` };
    }
  }
  for (const req of CONFIG_KEYS) {
    if (!Object.hasOwn(raw, req)) {
      return { ok: false, error: `必須項目「${req}」が欠落しています。` };
    }
  }

  if (typeof raw.profileId !== "string" || !ALLOWED_PROFILE_IDS.has(raw.profileId)) {
    return { ok: false, error: "出力用途プロファイルが不正です。" };
  }
  if (typeof raw.sampleId !== "string" || !ALLOWED_SAMPLE_IDS.has(raw.sampleId)) {
    return { ok: false, error: "見本 ID が不正です。" };
  }
  if (typeof raw.jobLabel !== "string") {
    return { ok: false, error: "出力ジョブラベルは文字列で指定してください。" };
  }
  if (raw.jobLabel.length > 120) {
    return { ok: false, error: "出力ジョブラベルは 120 文字以内で指定してください。" };
  }
  if (hasControlChars(raw.jobLabel) || hasLoneSurrogate(raw.jobLabel)) {
    return { ok: false, error: "出力ジョブラベルに制御文字または不正文字が含まれています。" };
  }

  const srcW = checkFiniteIntRange(raw.sourceWidthPx, "元画像幅", 64, 20000);
  if (!srcW.ok) return srcW;
  const srcH = checkFiniteIntRange(raw.sourceHeightPx, "元画像高さ", 64, 20000);
  if (!srcH.ok) return srcH;
  const dstW = checkFiniteIntRange(raw.targetWidthPx, "出力幅", 16, 20000);
  if (!dstW.ok) return dstW;
  const dstH = checkFiniteIntRange(raw.targetHeightPx, "出力高さ", 16, 20000);
  if (!dstH.ok) return dstH;

  const amount = checkFiniteNumRange(raw.usmAmountPct, "シャープ適用量", 0, 500);
  if (!amount.ok) return amount;
  const radius = checkFiniteNumRange(raw.usmRadiusPx, "シャープ半径", 0.1, 10.0);
  if (!radius.ok) return radius;
  const threshold = checkFiniteNumRange(raw.usmThreshold, "シャープしきい値", 0, 64);
  if (!threshold.ok) return threshold;

  if (typeof raw.targetColorSpace !== "string" || !ALLOWED_COLOR_SPACES.has(raw.targetColorSpace)) {
    return { ok: false, error: "ターゲット色空間が不正です。" };
  }
  for (const [k, label] of [
    ["embedIccProfile", "ICC 埋込"],
    ["stripGps", "GPS 除去"],
    ["stripDeviceSerial", "機材シリアル除去"],
    ["keepCopyright", "著作権保持"],
  ] as const) {
    if (typeof raw[k] !== "boolean") {
      return { ok: false, error: `${label}は真偽値で指定してください。` };
    }
  }
  if (typeof raw.exportFormat !== "string" || !ALLOWED_FORMATS.has(raw.exportFormat)) {
    return { ok: false, error: "書き出し形式が不正です。" };
  }
  const quality = checkFiniteNumRange(raw.qualityPct, "品質", 10, 100);
  if (!quality.ok) return quality;
  if (raw.bitDepth !== 8 && raw.bitDepth !== 16) {
    return { ok: false, error: "ビット深度は 8 または 16 を指定してください。" };
  }

  return {
    ok: true,
    config: {
      profileId: raw.profileId as ExportProfileId,
      sampleId: raw.sampleId as ExportSampleId | "custom",
      jobLabel: raw.jobLabel,
      sourceWidthPx: srcW.value,
      sourceHeightPx: srcH.value,
      targetWidthPx: dstW.value,
      targetHeightPx: dstH.value,
      usmAmountPct: amount.value,
      usmRadiusPx: radius.value,
      usmThreshold: threshold.value,
      targetColorSpace: raw.targetColorSpace as ExportColorSpace,
      embedIccProfile: raw.embedIccProfile as boolean,
      stripGps: raw.stripGps as boolean,
      stripDeviceSerial: raw.stripDeviceSerial as boolean,
      keepCopyright: raw.keepCopyright as boolean,
      exportFormat: raw.exportFormat as ExportFileFormat,
      qualityPct: quality.value,
      bitDepth: raw.bitDepth,
    },
  };
}

// ---------------------------------------------------------------------------
// Quantitative Evaluation (Resize / USM 1D Edge / Color & Metadata / Format Sizes)
// ---------------------------------------------------------------------------

export interface PreflightFinding {
  readonly code: string;
  readonly severity: PreflightStatus | "info";
  readonly category: "resize" | "sharpen" | "color" | "metadata" | "format";
  readonly message: string;
}

export interface UsmEdgeSamplePoint {
  readonly x: number; // -10..+10
  readonly input: number;
  readonly blurred: number;
  readonly rawOutput: number;
  readonly displayOutput: number; // clamped [0, 1]
}

export interface FormatSizeEstimate {
  readonly format: ExportFileFormat;
  readonly label: string;
  readonly extension: string;
  readonly estimatedBytes: number;
  readonly estimatedKiB: number;
  readonly reductionPct: number; // vs uncompressed RGB bytes
  readonly selected: boolean;
  readonly note: string;
}

export interface PhotoExportPreflightResult {
  readonly config: PhotoExportPreflightConfig;
  readonly profile: ExportProfileMeta;
  readonly status: PreflightStatus;
  readonly widthScale: number;
  readonly heightScale: number;
  readonly scaleRatio: number;
  readonly minScaleRatio: number;
  readonly aspectDriftPct: number;
  readonly nyquistAliasRisk: boolean;
  readonly targetLongEdgePx: number;
  readonly edgeProfile: readonly UsmEdgeSamplePoint[];
  readonly haloOvershootPct: number;
  readonly highlightClipPct: number;
  readonly uncompressedBytes: number;
  readonly formatEstimates: readonly FormatSizeEstimate[];
  readonly selectedFormatEstimate: FormatSizeEstimate;
  readonly gamutCoveragePct: number;
  readonly findings: readonly PreflightFinding[];
}

function worstStatus(a: PreflightStatus, b: PreflightStatus): PreflightStatus {
  if (a === "fail" || b === "fail") return "fail";
  if (a === "warn" || b === "warn") return "warn";
  return "pass";
}

function computeUsm1DEdgeProfile(
  usmAmountPct: number,
  usmRadiusPx: number,
  usmThreshold: number,
): {
  readonly edgeProfile: readonly UsmEdgeSamplePoint[];
  readonly haloOvershootPct: number;
  readonly highlightClipPct: number;
} {
  const sigma = Math.max(0.35, usmRadiusPx * 0.85);
  const t = usmThreshold / 255;
  const stepAt = (x: number): number => (x < 0 ? 0.25 : x === 0 ? 0.5 : 0.75);

  const weights: number[] = [];
  let weightSum = 0;
  for (let k = -10; k <= 10; k += 1) {
    const w = Math.exp(-(k * k) / (2 * sigma * sigma));
    weights.push(w);
    weightSum += w;
  }

  const edgeProfile: UsmEdgeSamplePoint[] = [];
  let maxOvershoot = 0;
  let maxRaw = 0;

  for (let x = -10; x <= 10; x += 1) {
    const input = stepAt(x);
    let blurred = 0;
    for (let k = -10; k <= 10; k += 1) {
      // Replicate padding prevents edge discontinuity even at radius=10
      const xi = Math.max(-10, Math.min(10, x + k));
      blurred += stepAt(xi) * (weights[k + 10] / weightSum);
    }
    const diff = input - blurred;
    const absDiff = Math.abs(diff);
    const effDiff = absDiff <= t ? 0 : Math.sign(diff) * (absDiff - t);
    const rawOutput = input + (usmAmountPct / 100) * effDiff;
    const displayOutput = Math.max(0, Math.min(1, rawOutput));

    maxOvershoot = Math.max(maxOvershoot, rawOutput - 0.75, 0.25 - rawOutput);
    maxRaw = Math.max(maxRaw, rawOutput);
    edgeProfile.push({ x, input, blurred, rawOutput, displayOutput });
  }

  const haloOvershootPct = usmAmountPct === 0 ? 0 : (maxOvershoot / 0.5) * 100;
  const highlightClipPct = Math.max(0, Math.min(100, (maxRaw - 1.0) * 100));
  return { edgeProfile, haloOvershootPct, highlightClipPct };
}

function computeFormatEstimates(config: PhotoExportPreflightConfig): {
  readonly uncompressedBytes: number;
  readonly formatEstimates: readonly FormatSizeEstimate[];
} {
  const bytesPerChannel = config.bitDepth === 16 ? 2 : 1;
  const uncompressedBytes = config.targetWidthPx * config.targetHeightPx * 3 * bytesPerChannel;
  const qNorm = (config.qualityPct - 10) / 90; // 0..1 for qualityPct 10..100
  const qFactor = 0.24 + 0.76 * qNorm ** 1.35; // strictly increasing on [10, 100]
  const iccOverhead = config.embedIccProfile ? 560 : 0;
  const exifOverhead = (config.stripGps ? 0 : 1240) + (config.stripDeviceSerial ? 0 : 480);
  const copyrightOverhead = config.keepCopyright ? 180 : 0;

  // Ordered avif < webp < jpeg < png strictly at every pixel/quality/bitDepth
  const order: readonly ExportFileFormat[] = ["png", "jpeg", "webp", "avif"];
  const formatEstimates: FormatSizeEstimate[] = order.map((fmtId) => {
    const meta = EXPORT_FORMATS.find((f) => f.id === fmtId) as (typeof EXPORT_FORMATS)[number];
    const headerOverhead = fmtId === "png" ? 96 : fmtId === "jpeg" ? 64 : 48;
    const rawPayload = uncompressedBytes * meta.baseEfficiency * qFactor;
    const estimatedBytes =
      rawPayload + headerOverhead + iccOverhead + exifOverhead + copyrightOverhead;
    const estimatedKiB = estimatedBytes / 1024;
    const reductionPct = ((uncompressedBytes - estimatedBytes) / uncompressedBytes) * 100;
    return {
      format: meta.id,
      label: meta.label,
      extension: meta.extension,
      estimatedBytes,
      estimatedKiB,
      reductionPct,
      selected: config.exportFormat === meta.id,
      note: meta.note,
    };
  });

  return { uncompressedBytes, formatEstimates };
}

export function evaluatePhotoExportPreflight(
  rawConfig: PhotoExportPreflightConfig,
): PhotoExportPreflightResult {
  const checked = validatePreflightConfigStrict(rawConfig);
  if (!checked.ok) {
    throw new Error(checked.error);
  }
  const config = checked.config;
  const profile = EXPORT_PROFILES.find((p) => p.id === config.profileId) as ExportProfileMeta;
  const colorMeta = EXPORT_COLOR_SPACES.find(
    (c) => c.id === config.targetColorSpace,
  ) as (typeof EXPORT_COLOR_SPACES)[number];

  const widthScale = config.targetWidthPx / config.sourceWidthPx;
  const heightScale = config.targetHeightPx / config.sourceHeightPx;
  const scaleRatio = Math.max(widthScale, heightScale);
  const minScaleRatio = Math.min(widthScale, heightScale);
  const srcAspect = config.sourceWidthPx / config.sourceHeightPx;
  const dstAspect = config.targetWidthPx / config.targetHeightPx;
  const aspectDriftPct = (Math.abs(dstAspect - srcAspect) / srcAspect) * 100;
  const targetLongEdgePx = Math.max(config.targetWidthPx, config.targetHeightPx);

  const usm = computeUsm1DEdgeProfile(config.usmAmountPct, config.usmRadiusPx, config.usmThreshold);
  const sizes = computeFormatEstimates(config);

  const findings: PreflightFinding[] = [];
  let status: PreflightStatus = "pass";
  const addFinding = (
    code: string,
    severity: PreflightStatus | "info",
    category: PreflightFinding["category"],
    message: string,
  ) => {
    findings.push({ code, severity, category, message });
    if (severity !== "info") status = worstStatus(status, severity);
  };

  // 1. Resize / drift / Nyquist aliasing
  if (scaleRatio > 2.0 + EPS) {
    addFinding(
      "RESIZE_UPSCALE_FAIL",
      "fail",
      "resize",
      `過拡大 (${scaleRatio.toFixed(2)}x > 2.00x)：解像感劣化・ブロックが目立ちます。`,
    );
  } else if (scaleRatio > 1.25 + EPS) {
    addFinding(
      "RESIZE_UPSCALE_WARN",
      "warn",
      "resize",
      `軽度拡大 (${scaleRatio.toFixed(2)}x > 1.25x)：元画像からの拡大による軟化に注意。`,
    );
  }

  if (aspectDriftPct > 10.0 + EPS) {
    addFinding(
      "ASPECT_DRIFT_FAIL",
      "fail",
      "resize",
      `アスペクト比歪みが大きすぎます (${aspectDriftPct.toFixed(2)}% > 10.0%)。`,
    );
  } else if (aspectDriftPct > 2.0 + EPS) {
    addFinding(
      "ASPECT_DRIFT_WARN",
      "warn",
      "resize",
      `アスペクト比歪みがあります (${aspectDriftPct.toFixed(2)}% > 2.0%)。`,
    );
  }

  const nyquistAliasRisk =
    minScaleRatio < 0.25 - EPS &&
    ((config.usmAmountPct > 0 && config.usmRadiusPx >= 1.5 - EPS) || minScaleRatio < 0.125 - EPS);
  if (nyquistAliasRisk) {
    addFinding(
      "NYQUIST_ALIAS_WARN",
      "warn",
      "resize",
      `大幅縮小 (${minScaleRatio.toFixed(2)}x) のためナイキストエイリアシング・モアレの危険があります。`,
    );
  }

  if (config.profileId === "social_sns_compressed" && targetLongEdgePx > 2048) {
    addFinding(
      "SNS_SIZE_WARN",
      "warn",
      "resize",
      `SNS 推奨長辺 2048px を超過しています (${targetLongEdgePx}px)。再圧縮劣化に注意。`,
    );
  }
  if (config.profileId === "web_screen_72ppi" && targetLongEdgePx < 320) {
    addFinding(
      "WEB_TOO_SMALL_WARN",
      "warn",
      "resize",
      `Web 公開用途としては出力解像度が小さすぎます (${targetLongEdgePx}px < 320px)。`,
    );
  }
  if (profile.isPrint) {
    if (targetLongEdgePx < 1000) {
      addFinding(
        "PRINT_RES_FAIL",
        "fail",
        "resize",
        `商業印刷 300ppi 基準に対して解像度が大幅に不足しています (${targetLongEdgePx}px < 1000px)。`,
      );
    } else if (targetLongEdgePx < 1748) {
      addFinding(
        "PRINT_RES_WARN",
        "warn",
        "resize",
        `A5 印刷相当 (1748px @300ppi) 未満です (${targetLongEdgePx}px)。`,
      );
    }
  }

  // 2. Output sharpening / halo / highlight clip
  if (usm.haloOvershootPct > profile.haloFailPct + EPS) {
    addFinding(
      "USM_HALO_FAIL",
      "fail",
      "sharpen",
      `ハロ過多 (${usm.haloOvershootPct.toFixed(1)}% > ${profile.haloFailPct.toFixed(1)}%)：輪郭に強い白黒縁が発生します。`,
    );
  } else if (usm.haloOvershootPct > profile.haloWarnPct + EPS) {
    addFinding(
      "USM_HALO_WARN",
      "warn",
      "sharpen",
      `強めのシャープ (${usm.haloOvershootPct.toFixed(1)}% > ${profile.haloWarnPct.toFixed(1)}%)：エッジのハロを確認してください。`,
    );
  }

  if (usm.highlightClipPct > 20.0 + EPS) {
    addFinding(
      "USM_CLIP_FAIL",
      "fail",
      "sharpen",
      `白飛びクリップ危険率が上限超過 (${usm.highlightClipPct.toFixed(1)}% > 20.0%)。`,
    );
  } else if (usm.highlightClipPct > 5.0 + EPS) {
    addFinding(
      "USM_CLIP_WARN",
      "warn",
      "sharpen",
      `白飛びクリップ危険あり (${usm.highlightClipPct.toFixed(1)}% > 5.0%)。`,
    );
  }

  // 3. Color space & ICC profile audit
  if (profile.isPublicWeb && config.targetColorSpace === "adobe_rgb") {
    addFinding(
      "COLOR_ADOBE_WEB_FAIL",
      "fail",
      "color",
      "Web/SNS 用途で Adobe RGB 未変換です。ブラウザで彩度低下・色くすみが起きます。",
    );
  } else if (
    config.profileId === "social_sns_compressed" &&
    config.targetColorSpace === "display_p3"
  ) {
    addFinding(
      "COLOR_P3_SNS_WARN",
      "warn",
      "color",
      "SNS 投稿は sRGB 推奨です（Display P3 は変換時の発色差に注意）。",
    );
  } else if (profile.isPrint && config.targetColorSpace === "srgb") {
    addFinding(
      "COLOR_SRGB_PRINT_WARN",
      "warn",
      "color",
      "商業印刷用途では Display P3 または Adobe RGB の利用を推奨します。",
    );
  }

  if (!config.embedIccProfile && config.targetColorSpace !== "srgb") {
    addFinding(
      "ICC_MISSING_WIDE_FAIL",
      "fail",
      "color",
      "広色域プロファイルで ICC 埋め込みが無効です。誤解釈による色ズレが発生します。",
    );
  }

  // 4. Privacy & rights metadata audit
  if (profile.isPublicWeb && !config.stripGps) {
    addFinding(
      "META_GPS_LEAK_FAIL",
      "fail",
      "metadata",
      "公開用途で GPS 位置情報が残存しています。自宅や撮影場所が漏洩する恐れがあります。",
    );
  }
  if (config.profileId === "social_sns_compressed" && !config.stripDeviceSerial) {
    addFinding(
      "META_SERIAL_SNS_FAIL",
      "fail",
      "metadata",
      "SNS 投稿で機材シリアル番号が残存しています。除去してください。",
    );
  } else if (config.profileId === "web_screen_72ppi" && !config.stripDeviceSerial) {
    addFinding(
      "META_SERIAL_WEB_WARN",
      "warn",
      "metadata",
      "Web 公開で機材シリアル番号が残存しています。除去を推奨します。",
    );
  } else if (profile.isPrint && (!config.stripGps || !config.stripDeviceSerial)) {
    addFinding(
      "META_PRINT_INFO",
      "info",
      "metadata",
      "印刷入稿データに撮影メタデータが含まれています（Web 転用時は除去してください）。",
    );
  }
  if (!config.keepCopyright) {
    addFinding(
      "META_COPYRIGHT_INFO",
      "info",
      "metadata",
      "著作権情報（EXIF Copyright）は出力から除外されます。",
    );
  }

  // 5. Format / quality / bit-depth checks
  if (
    config.bitDepth === 16 &&
    (config.exportFormat === "jpeg" || config.exportFormat === "webp")
  ) {
    addFinding(
      "FORMAT_16BIT_QUANT_WARN",
      "warn",
      "format",
      `${config.exportFormat.toUpperCase()} は 16-bit 非対応のため、実出力時に 8-bit へ量子化されます。`,
    );
  }
  if (profile.isPrint && config.qualityPct < 75) {
    addFinding(
      "FORMAT_PRINT_QUALITY_WARN",
      "warn",
      "format",
      `印刷用途で圧縮品質が低めです (${config.qualityPct} < 75)。`,
    );
  } else if (profile.isPublicWeb && config.qualityPct < 45) {
    addFinding(
      "FORMAT_WEB_QUALITY_WARN",
      "warn",
      "format",
      `圧縮品質が低いためブロックノイズに注意してください (${config.qualityPct} < 45)。`,
    );
  }

  const selectedFormatEstimate = sizes.formatEstimates.find(
    (f) => f.format === config.exportFormat,
  ) as FormatSizeEstimate;

  return {
    config,
    profile,
    status,
    widthScale,
    heightScale,
    scaleRatio,
    minScaleRatio,
    aspectDriftPct,
    nyquistAliasRisk,
    targetLongEdgePx,
    edgeProfile: usm.edgeProfile,
    haloOvershootPct: usm.haloOvershootPct,
    highlightClipPct: usm.highlightClipPct,
    uncompressedBytes: sizes.uncompressedBytes,
    formatEstimates: sizes.formatEstimates,
    selectedFormatEstimate,
    gamutCoveragePct: colorMeta.gamutCoveragePct,
    findings,
  };
}

// ---------------------------------------------------------------------------
// Strict Non-Recursive JSON Raw-Text Scanner
// ---------------------------------------------------------------------------

export interface StrictJsonScanLimits {
  readonly maxBytes: number;
  readonly maxNodes: number;
  readonly maxDepth: number;
  readonly rejectQuarantinedKey: boolean;
}

export const PACK_SCAN_LIMITS: StrictJsonScanLimits = {
  maxBytes: PACK_MAX_UTF8_BYTES,
  maxNodes: PACK_MAX_NODES,
  maxDepth: MAX_JSON_DEPTH,
  rejectQuarantinedKey: true,
};

export const STORAGE_SCAN_LIMITS: StrictJsonScanLimits = {
  maxBytes: STORAGE_MAX_UTF8_BYTES,
  maxNodes: STORAGE_MAX_NODES,
  maxDepth: MAX_JSON_DEPTH,
  rejectQuarantinedKey: false,
};

type ParseResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string };

const STRICT_NUMBER_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const SHORT_KEY_ESCAPES = new Set(["b", "f", "n", "r", "t"]);

export function scanAndParseStrictJson(
  rawInput: string,
  limits: StrictJsonScanLimits = PACK_SCAN_LIMITS,
): ParseResult<unknown> {
  if (typeof rawInput !== "string" || rawInput.length === 0) {
    return { ok: false, error: "JSON データが空です。" };
  }
  // 1. Check UTF-8 byte length BEFORE stripping BOM
  if (utf8ByteLength(rawInput) > limits.maxBytes) {
    return {
      ok: false,
      error: `データが上限（${limits.maxBytes.toLocaleString("en-US")} B）を超えています。`,
    };
  }
  // 2. Strip ONLY a single leading BOM; reject BOM-only, double BOM, or internal BOM
  let src = rawInput;
  if (src.charCodeAt(0) === 0xfeff) {
    src = src.slice(1);
    if (src.length === 0) {
      return { ok: false, error: "BOM のみのデータは取り込めません。" };
    }
    if (src.charCodeAt(0) === 0xfeff) {
      return { ok: false, error: "二重 BOM は許可されていません。" };
    }
  }
  if (src.includes("\uFEFF")) {
    return { ok: false, error: "データ内部に BOM 文字は使用できません。" };
  }

  let pos = 0;
  let nodes = 0;
  const len = src.length;

  const isWs = (ch: number) => ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d;
  const skipWs = () => {
    while (pos < len && isWs(src.charCodeAt(pos))) pos += 1;
  };
  const countNode = (): string | null => {
    nodes += 1;
    if (nodes > limits.maxNodes) {
      return `データの項目数が上限（${limits.maxNodes}）を超えています。`;
    }
    return null;
  };

  const parseHex4 = (start: number): number => {
    if (start + 4 > len) return -1;
    let val = 0;
    for (let i = 0; i < 4; i += 1) {
      const c = src.charCodeAt(start + i);
      let d = -1;
      if (c >= 0x30 && c <= 0x39) d = c - 0x30;
      else if (c >= 0x41 && c <= 0x46) d = c - 0x41 + 10;
      else if (c >= 0x61 && c <= 0x66) d = c - 0x61 + 10;
      else return -1;
      val = (val << 4) | d;
    }
    return val;
  };

  const parseString = (isKey: boolean): ParseResult<string> => {
    if (src.charCodeAt(pos) !== 0x22) {
      return { ok: false, error: "文字列の開始引用符が不正です。" };
    }
    pos += 1;
    let out = "";
    while (pos < len) {
      const code = src.charCodeAt(pos);
      if (code === 0x22) {
        pos += 1;
        return { ok: true, value: out };
      }
      if (code < 0x20 || code === 0x7f) {
        return { ok: false, error: "文字列に制御文字が含まれています。" };
      }
      if (code === 0x5c) {
        pos += 1;
        if (pos >= len) return { ok: false, error: "エスケープシーケンスが未閉鎖です。" };
        const esc = src[pos];
        if (esc === "u") {
          const u1 = parseHex4(pos + 1);
          if (u1 < 0) return { ok: false, error: "不正な \\uXXXX エスケープです。" };
          pos += 5;
          if (u1 < 0x20 || u1 === 0x7f || u1 === 0xfeff) {
            return {
              ok: false,
              error: "制御文字または内部 BOM の \\uXXXX エスケープは許可されていません。",
            };
          }
          if (u1 >= 0xd800 && u1 <= 0xdbff) {
            if (pos + 6 > len || src[pos] !== "\\" || src[pos + 1] !== "u") {
              return { ok: false, error: "孤立サロゲートは許可されていません。" };
            }
            const u2 = parseHex4(pos + 2);
            if (u2 < 0xdc00 || u2 > 0xdfff) {
              return { ok: false, error: "不正なサロゲートペアです。" };
            }
            pos += 6;
            out += String.fromCharCode(u1, u2);
          } else if (u1 >= 0xdc00 && u1 <= 0xdfff) {
            return { ok: false, error: "孤立下位サロゲートは許可されていません。" };
          } else {
            out += String.fromCharCode(u1);
          }
          continue;
        }
        if (isKey && SHORT_KEY_ESCAPES.has(esc)) {
          return { ok: false, error: "オブジェクトキーに短縮制御エスケープは使用できません。" };
        }
        if (esc === "b" || esc === "f") {
          return { ok: false, error: "値に \\b / \\f エスケープは許可されていません。" };
        }
        if (esc === '"') out += '"';
        else if (esc === "\\") out += "\\";
        else if (esc === "/") out += "/";
        else if (esc === "n") out += "\n";
        else if (esc === "r") out += "\r";
        else if (esc === "t") out += "\t";
        else return { ok: false, error: `未知のエスケープ \\${esc} です。` };
        pos += 1;
        continue;
      }
      if (code >= 0xd800 && code <= 0xdbff) {
        if (pos + 1 >= len) return { ok: false, error: "孤立サロゲートは許可されていません。" };
        const next = src.charCodeAt(pos + 1);
        if (next < 0xdc00 || next > 0xdfff) {
          return { ok: false, error: "逆順または孤立サロゲートは許可されていません。" };
        }
        out += src.slice(pos, pos + 2);
        pos += 2;
        continue;
      }
      if (code >= 0xdc00 && code <= 0xdfff) {
        return { ok: false, error: "孤立下位サロゲートは許可されていません。" };
      }
      out += src[pos];
      pos += 1;
    }
    return { ok: false, error: "文字列が閉じられていません。" };
  };

  const parseNumber = (): ParseResult<number> => {
    const start = pos;
    while (pos < len) {
      const ch = src.charCodeAt(pos);
      if (
        (ch >= 0x30 && ch <= 0x39) ||
        ch === 0x2d ||
        ch === 0x2b ||
        ch === 0x2e ||
        ch === 0x65 ||
        ch === 0x45
      ) {
        pos += 1;
      } else {
        break;
      }
    }
    const token = src.slice(start, pos);
    if (!STRICT_NUMBER_RE.test(token)) {
      return { ok: false, error: `不正な数値表記「${token.slice(0, 24)}」です。` };
    }
    const num = Number(token);
    if (!Number.isFinite(num)) {
      return { ok: false, error: `非有限数値「${token.slice(0, 24)}」は許可されていません。` };
    }
    return { ok: true, value: num };
  };

  type Frame =
    | {
        kind: "object";
        target: Record<string, unknown>;
        seenKeys: Set<string>;
        expect: "key_or_end" | "key" | "colon" | "value" | "comma_or_end";
        currentKey: string;
      }
    | {
        kind: "array";
        target: unknown[];
        expect: "value_or_end" | "value" | "comma_or_end";
      };

  const stack: Frame[] = [];
  let rootAssigned = false;
  let rootValue: unknown;

  const assignValue = (val: unknown): string | null => {
    if (stack.length === 0) {
      if (rootAssigned) return "末尾に余分なデータがあります。";
      rootValue = val;
      rootAssigned = true;
      return null;
    }
    const top = stack[stack.length - 1];
    if (top.kind === "object") {
      if (top.expect !== "value") return "オブジェクトの構文が不正です。";
      top.target[top.currentKey] = val;
      top.currentKey = "";
      top.expect = "comma_or_end";
      return null;
    }
    if (top.expect !== "value" && top.expect !== "value_or_end") {
      return "配列の構文が不正です。";
    }
    top.target.push(val);
    top.expect = "comma_or_end";
    return null;
  };

  const readObjectKey = (seenKeys: Set<string>): ParseResult<string> => {
    const keyRes = parseString(true);
    if (!keyRes.ok) return keyRes;
    if (isPollutedKey(keyRes.value)) {
      return { ok: false, error: `禁止キー「${keyRes.value}」が含まれています。` };
    }
    if (limits.rejectQuarantinedKey && keyRes.value === "__quarantined") {
      return { ok: false, error: "予約キー「__quarantined」は取り込めません。" };
    }
    if (seenKeys.has(keyRes.value)) {
      return { ok: false, error: `重複キー「${keyRes.value}」が検出されました。` };
    }
    seenKeys.add(keyRes.value);
    return keyRes;
  };

  while (true) {
    skipWs();
    if (stack.length === 0) {
      if (rootAssigned) {
        if (pos !== len) return { ok: false, error: "JSON の末尾に余分な文字があります。" };
        return { ok: true, value: rootValue };
      }
    } else {
      const top = stack[stack.length - 1];
      if (pos >= len) return { ok: false, error: "JSON が途中で終了しています。" };
      const ch = src[pos];
      if (top.kind === "object") {
        if (top.expect === "key_or_end") {
          if (ch === "}") {
            pos += 1;
            const finished = stack.pop();
            if (!finished) return { ok: false, error: "JSON スタックが不整合です。" };
            const err = assignValue(finished.target);
            if (err) return { ok: false, error: err };
            continue;
          }
          if (ch !== '"') {
            return { ok: false, error: "オブジェクトのキーは文字列である必要があります。" };
          }
          const keyRes = readObjectKey(top.seenKeys);
          if (!keyRes.ok) return keyRes;
          top.currentKey = keyRes.value;
          top.expect = "colon";
          continue;
        }
        if (top.expect === "key") {
          if (ch !== '"') return { ok: false, error: "カンマ後にキーがありません。" };
          const keyRes = readObjectKey(top.seenKeys);
          if (!keyRes.ok) return keyRes;
          top.currentKey = keyRes.value;
          top.expect = "colon";
          continue;
        }
        if (top.expect === "colon") {
          if (ch !== ":") return { ok: false, error: "キーの後にコロンがありません。" };
          pos += 1;
          top.expect = "value";
          continue;
        }
        if (top.expect === "comma_or_end") {
          if (ch === ",") {
            pos += 1;
            top.expect = "key";
            continue;
          }
          if (ch === "}") {
            pos += 1;
            const finished = stack.pop();
            if (!finished) return { ok: false, error: "JSON スタックが不整合です。" };
            const err = assignValue(finished.target);
            if (err) return { ok: false, error: err };
            continue;
          }
          return { ok: false, error: "オブジェクト内の区切り文字が不正です。" };
        }
      } else {
        if (top.expect === "value_or_end" && ch === "]") {
          pos += 1;
          const finished = stack.pop();
          if (!finished) return { ok: false, error: "JSON スタックが不整合です。" };
          const err = assignValue(finished.target);
          if (err) return { ok: false, error: err };
          continue;
        }
        if (top.expect === "comma_or_end") {
          if (ch === ",") {
            pos += 1;
            top.expect = "value";
            continue;
          }
          if (ch === "]") {
            pos += 1;
            const finished = stack.pop();
            if (!finished) return { ok: false, error: "JSON スタックが不整合です。" };
            const err = assignValue(finished.target);
            if (err) return { ok: false, error: err };
            continue;
          }
          return { ok: false, error: "配列内の区切り文字が不正です。" };
        }
      }
    }

    if (pos >= len) return { ok: false, error: "JSON 値が欠落しています。" };
    const ch = src[pos];
    if (ch === "{" || ch === "[") {
      if (stack.length >= limits.maxDepth) {
        return { ok: false, error: `入れ子深さが上限（${limits.maxDepth}）を超えています。` };
      }
      const nodeErr = countNode();
      if (nodeErr) return { ok: false, error: nodeErr };
      pos += 1;
      if (ch === "{") {
        stack.push({
          kind: "object",
          target: Object.create(null) as Record<string, unknown>,
          seenKeys: new Set<string>(),
          expect: "key_or_end",
          currentKey: "",
        });
      } else {
        stack.push({ kind: "array", target: [], expect: "value_or_end" });
      }
      continue;
    }

    const nodeErr = countNode();
    if (nodeErr) return { ok: false, error: nodeErr };

    if (ch === '"') {
      const sRes = parseString(false);
      if (!sRes.ok) return sRes;
      const err = assignValue(sRes.value);
      if (err) return { ok: false, error: err };
      continue;
    }
    if (ch === "t" && src.startsWith("true", pos)) {
      pos += 4;
      const err = assignValue(true);
      if (err) return { ok: false, error: err };
      continue;
    }
    if (ch === "f" && src.startsWith("false", pos)) {
      pos += 5;
      const err = assignValue(false);
      if (err) return { ok: false, error: err };
      continue;
    }
    if (ch === "n" && src.startsWith("null", pos)) {
      pos += 4;
      const err = assignValue(null);
      if (err) return { ok: false, error: err };
      continue;
    }
    if (ch === "-" || (ch >= "0" && ch <= "9")) {
      const nRes = parseNumber();
      if (!nRes.ok) return nRes;
      const err = assignValue(nRes.value);
      if (err) return { ok: false, error: err };
      continue;
    }
    return { ok: false, error: `不正な JSON トークン「${src.slice(pos, pos + 12)}」です。` };
  }
}

// ---------------------------------------------------------------------------
// Sanitization Helpers (Path / CSV / Markdown / XML-SVG)
// ---------------------------------------------------------------------------

const LOCAL_PATH_SINGLE_PASS_RE =
  /file:\/\/[^\s"'<>]*|\\\\[^\s"'<>\\]+\\[^\s"'<>]+|[A-Za-z]:\\(?:[^\s"'<>\\]+\\)*[^\s"'<>\\]*|(?<![A-Za-z0-9:/_.])(?:\/(?:Users|home|tmp|var|etc|opt|private)\/[^\s"'<>]*)/gi;

export function stripLocalPathsSinglePass(text: string): string {
  return text.replace(LOCAL_PATH_SINGLE_PASS_RE, "[PATH]");
}

export function escapeQuarantinedToken(text: string): string {
  return text.replace(/__quarantined/g, "\\__quarantined");
}

function isMarkdownInvisibleCode(c: number): boolean {
  return (
    c < 0x20 ||
    (c >= 0x7f && c <= 0x9f) ||
    c === 0x200b ||
    c === 0x200c ||
    c === 0x200d ||
    (c >= 0x2060 && c <= 0x2069) ||
    c === 0xfeff
  );
}

function stripCsvNonSkipInvisibleKeepNewlines(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    // Keep \t, \n, \r AND 0x0020 / 0x2060 / NBSP / ZWSP / fullwidth space intact for check
    if (c === 0x09 || c === 0x0a || c === 0x0d || c === 0x20 || c === 0x2060) {
      out += text[i];
      continue;
    }
    if (
      c < 0x20 ||
      (c >= 0x7f && c <= 0x9f) ||
      c === 0x200b ||
      c === 0x200c ||
      c === 0x200d ||
      (c >= 0x2061 && c <= 0x2069) ||
      c === 0xfeff
    ) {
      continue;
    }
    out += text[i];
  }
  return out;
}

export const PURE_NEGATIVE_NUMBER_RE = /^-\d+(?:\.\d+)?$/;

function isCsvSkippableLeadChar(c: number): boolean {
  // Explicitly skip 0x0020, 0x2060, NBSP, fullwidth space; NEVER skip \t, \r, \n
  return c === 0x0020 || c === 0x2060 || c === 0x00a0 || c === 0x3000;
}

export function sanitizeCsvCell(raw: string): string {
  // 1. Local path removal FIRST -> formula inspection
  const pathStripped = escapeQuarantinedToken(stripLocalPathsSinglePass(raw));
  const check = stripCsvNonSkipInvisibleKeepNewlines(pathStripped);
  let idx = 0;
  while (idx < check.length && isCsvSkippableLeadChar(check.charCodeAt(idx))) {
    idx += 1;
  }
  const rest = check.slice(idx);
  const first = rest[0];
  let safe = check;
  if (first !== undefined) {
    const isPureNeg = first === "-" && check[0] === "-" && PURE_NEGATIVE_NUMBER_RE.test(check);
    const isFormulaLead =
      first === "=" ||
      first === "+" ||
      first === "@" ||
      first === "\t" ||
      first === "\r" ||
      first === "\n" ||
      (first === "-" && !isPureNeg);
    if (isFormulaLead) {
      safe = `'${check}`;
    }
  }
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

const HTML_NAMED_ENTITIES: Readonly<Record<string, string>> = Object.assign(Object.create(null), {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  colon: ":",
  tab: "\t",
  newline: "\n",
  nbsp: " ",
});

function decodeHtmlEntitiesOnce(input: string): string {
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);?/g, (match, body: string) => {
    if (body[0] === "#") {
      const isHex = body[1] === "x" || body[1] === "X";
      const num = Number.parseInt(isHex ? body.slice(2) : body.slice(1), isHex ? 16 : 10);
      if (!Number.isFinite(num) || num < 0 || num > 0x10ffff) return "";
      if (num < 0x20 || (num >= 0x7f && num <= 0x9f) || (num >= 0xd800 && num <= 0xdfff)) {
        return "";
      }
      return String.fromCodePoint(num);
    }
    const lower = body.toLowerCase();
    if (Object.hasOwn(HTML_NAMED_ENTITIES, lower)) {
      const mapped = HTML_NAMED_ENTITIES[lower];
      if (mapped === "\t" || mapped === "\n") return "";
      return mapped;
    }
    return match;
  });
}

function stripAllInvisibleAndControl(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i);
    if (isMarkdownInvisibleCode(c)) continue;
    out += input[i];
  }
  return out;
}

export function sanitizeMarkdownText(raw: string): string {
  // 1. Strip local paths FIRST
  let cur = escapeQuarantinedToken(stripLocalPathsSinglePass(raw)).replace(/[\r\n\t]+/g, " ");
  // 2. Alternate HTML entity decode + invisible removal (incl. 0x2060..0x2069) max 8 iterations
  let converged = false;
  for (let i = 0; i < 8; i += 1) {
    const next = stripAllInvisibleAndControl(decodeHtmlEntitiesOnce(cur));
    if (next === cur) {
      converged = true;
      break;
    }
    cur = next;
  }
  if (!converged) {
    return "[BLOCKED]";
  }
  // 3. Re-strip local paths revealed by HTML entity decoding
  cur = stripLocalPathsSinglePass(cur);
  // 4. Neutralize dangerous schemes (even with whitespace/tabs/newlines inserted)
  cur = cur.replace(
    /(j\s*a\s*v\s*a\s*s\s*c\s*r\s*i\s*p\s*t|v\s*b\s*s\s*c\s*r\s*i\s*p\s*t|d\s*a\s*t\s*a|f\s*i\s*l\s*e|b\s*l\s*o\s*b)\s*:/gi,
    (m) => m.replace(/:/, "\\:"),
  );
  // 5. Neutralize code fences (3+ backticks or tildes)
  cur = cur.replace(/`{3,}/g, (m) => m.replace(/`/g, "\\`"));
  cur = cur.replace(/~{3,}/g, (m) => m.replace(/~/g, "\\~"));
  // 6. Escape angle brackets and Markdown table pipes
  return cur
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\|/g, "\\|")
    .replace(/[\r\n]+/g, " ");
}

export function formatMarkdownNum(value: number, digits = 1): string {
  return Number.isFinite(value) ? value.toFixed(digits) : "—";
}

function stripXmlInvalidChars(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i);
    if (c === 0xfffe || c === 0xffff) continue;
    if (c >= 0xd800 && c <= 0xdbff) {
      if (i + 1 < input.length) {
        const next = input.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          out += input[i] + input[i + 1];
          i += 1;
          continue;
        }
      }
      continue;
    }
    if (c >= 0xdc00 && c <= 0xdfff) continue;
    if (c === 0x09 || c === 0x0a || c === 0x0d || (c >= 0x20 && (c < 0x7f || c > 0x9f))) {
      out += input[i];
    }
  }
  return out;
}

function neutralizeSvgForbiddenTokens(input: string): string {
  return input
    .replace(/<!\s*(DOCTYPE|ENTITY)/gi, "[BLOCKED]")
    .replace(
      /<\s*\/?\s*(script|foreignobject|image|feimage|use|style|animate|set|metadata|clippath)\b/gi,
      "[BLOCKED]",
    )
    .replace(
      /(j\s*a\s*v\s*a\s*s\s*c\s*r\s*i\s*p\s*t|v\s*b\s*s\s*c\s*r\s*i\s*p\s*t|d\s*a\s*t\s*a)\s*:/gi,
      "$1_",
    )
    .replace(/\b(var|url)\s*\(/gi, "$1_")
    .replace(/\b(xlink\s*:\s*href|href|src|formaction|style|on[a-z]+)\s*=/gi, "$1_");
}

export function escapeXml(raw: string): string {
  const cleaned = neutralizeSvgForbiddenTokens(
    stripXmlInvalidChars(escapeQuarantinedToken(stripLocalPathsSinglePass(raw))),
  );
  return cleaned
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

// ---------------------------------------------------------------------------
// 2 Real-Time Resolved-HEX SVG Builders (Zero var(/url(/<clipPath/<script/on*=)
// ---------------------------------------------------------------------------

const STATUS_HEX: Readonly<Record<PreflightStatus, string>> = {
  pass: "#3fb97a",
  warn: "#d9a441",
  fail: "#e05a5a",
};

const FORMAT_HEX: Readonly<Record<ExportFileFormat, string>> = {
  avif: "#3fb97a",
  webp: "#4b8df8",
  jpeg: "#d9a441",
  png: "#939aa9",
};

export function buildSharpenEdgeProfileSvg(
  result: PhotoExportPreflightResult,
  lightMode = false,
): string {
  const bg = lightMode ? "#f8fafc" : "#141518";
  const panel = lightMode ? "#ffffff" : "#1e2024";
  const grid = lightMode ? "#e2e8f0" : "#2b2f37";
  const text = lightMode ? "#0f172a" : "#e6e8ec";
  const muted = lightMode ? "#475569" : "#939aa9";
  const inputStroke = lightMode ? "#64748b" : "#939aa9";
  const safeBand = lightMode ? "#d1fae5" : "#17261f";
  const respStroke = STATUS_HEX[result.status];

  const w = 320;
  const h = 152;
  const padL = 32;
  const padR = 14;
  const padT = 24;
  const padB = 24;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const mapX = (x: number) => padL + ((x + 10) / 20) * plotW;
  const mapY = (y: number) => padT + (1 - Math.max(0, Math.min(1, y))) * plotH;

  const haloTolNorm = (result.profile.haloWarnPct / 100) * 0.5;
  const bandTop = mapY(Math.min(1, 0.75 + haloTolNorm));
  const bandBot = mapY(Math.max(0, 0.25 - haloTolNorm));

  const inPts = result.edgeProfile
    .map((p) => `${mapX(p.x).toFixed(1)},${mapY(p.input).toFixed(1)}`)
    .join(" ");
  const outPts = result.edgeProfile
    .map((p) => `${mapX(p.x).toFixed(1)},${mapY(p.displayOutput).toFixed(1)}`)
    .join(" ");

  const title = escapeXml(
    `1D エッジ応答 ハロ ${result.haloOvershootPct.toFixed(1)}% / 白飛び ${result.highlightClipPct.toFixed(1)}%`,
  );
  const foot = escapeXml(
    `USM ${result.config.usmAmountPct}% / r=${result.config.usmRadiusPx.toFixed(1)}px / t=${result.config.usmThreshold}`,
  );

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${title}">`,
    `<rect x="0" y="0" width="${w}" height="${h}" fill="${bg}" />`,
    `<rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="${panel}" stroke="${grid}" stroke-width="1" />`,
    `<rect x="${padL}" y="${bandTop.toFixed(1)}" width="${plotW}" height="${Math.max(2, bandBot - bandTop).toFixed(1)}" fill="${safeBand}" opacity="0.65" />`,
    `<line x1="${padL}" y1="${mapY(0.75).toFixed(1)}" x2="${padL + plotW}" y2="${mapY(0.75).toFixed(1)}" stroke="${grid}" stroke-dasharray="3,3" />`,
    `<line x1="${padL}" y1="${mapY(0.5).toFixed(1)}" x2="${padL + plotW}" y2="${mapY(0.5).toFixed(1)}" stroke="${grid}" stroke-dasharray="2,4" />`,
    `<line x1="${padL}" y1="${mapY(0.25).toFixed(1)}" x2="${padL + plotW}" y2="${mapY(0.25).toFixed(1)}" stroke="${grid}" stroke-dasharray="3,3" />`,
    `<polyline points="${inPts}" fill="none" stroke="${inputStroke}" stroke-width="1.5" stroke-dasharray="4,2" />`,
    `<polyline points="${outPts}" fill="none" stroke="${respStroke}" stroke-width="2.2" stroke-linejoin="round" />`,
    `<text x="${padL}" y="15" fill="${text}" font-size="10" font-family="sans-serif">${title}</text>`,
    `<text x="6" y="${(mapY(1) + 4).toFixed(1)}" fill="${muted}" font-size="9" font-family="monospace">1.0</text>`,
    `<text x="6" y="${(mapY(0.5) + 3).toFixed(1)}" fill="${muted}" font-size="9" font-family="monospace">0.5</text>`,
    `<text x="6" y="${(mapY(0) + 2).toFixed(1)}" fill="${muted}" font-size="9" font-family="monospace">0.0</text>`,
    `<text x="${padL}" y="${h - 7}" fill="${muted}" font-size="9" font-family="sans-serif">${foot}</text>`,
    `</svg>`,
  ].join("");
}

export function buildFormatComparisonSvg(
  result: PhotoExportPreflightResult,
  lightMode = false,
): string {
  const bg = lightMode ? "#f8fafc" : "#141518";
  const panel = lightMode ? "#ffffff" : "#1e2024";
  const grid = lightMode ? "#e2e8f0" : "#2b2f37";
  const text = lightMode ? "#0f172a" : "#e6e8ec";
  const muted = lightMode ? "#475569" : "#939aa9";
  const highlight = lightMode ? "#1d4ed8" : "#4b8df8";

  const w = 320;
  const h = 152;
  const maxKiB = Math.max(1, ...result.formatEstimates.map((e) => e.estimatedKiB));
  const barX = 54;
  const barMaxW = 190;
  const title = escapeXml(
    `形式別予想容量 (q=${result.config.qualityPct} / ${result.config.bitDepth}bit)`,
  );

  const rows: string[] = [];
  result.formatEstimates.forEach((est, i) => {
    const y = 26 + i * 22;
    const barW = Math.max(4, (est.estimatedKiB / maxKiB) * barMaxW);
    const fill = FORMAT_HEX[est.format];
    const stroke = est.selected ? highlight : "none";
    const strokeW = est.selected ? "1.6" : "0";
    const lbl = escapeXml(est.label + (est.selected ? " *" : ""));
    const val = escapeXml(
      est.estimatedKiB >= 1024
        ? `${(est.estimatedKiB / 1024).toFixed(2)} MiB`
        : `${est.estimatedKiB.toFixed(1)} KiB`,
    );
    rows.push(
      `<text x="10" y="${y + 11}" fill="${est.selected ? text : muted}" font-size="10" font-family="sans-serif">${lbl}</text>`,
      `<rect x="${barX}" y="${y + 1}" width="${barMaxW}" height="14" fill="${panel}" stroke="${grid}" stroke-width="1" />`,
      `<rect x="${barX}" y="${y + 1}" width="${barW.toFixed(1)}" height="14" fill="${fill}" stroke="${stroke}" stroke-width="${strokeW}" />`,
      `<text x="${barX + barMaxW + 6}" y="${y + 11}" fill="${text}" font-size="9" font-family="monospace">${val}</text>`,
    );
  });

  // Gamut coverage mini-bar at bottom
  const gamutY = 122;
  const gamutW = Math.max(4, (result.gamutCoveragePct / 60) * barMaxW);
  const colorMeta = EXPORT_COLOR_SPACES.find((c) => c.id === result.config.targetColorSpace);
  const gamutLabel = escapeXml(
    `色域 ${colorMeta?.label ?? result.config.targetColorSpace}: ${result.gamutCoveragePct.toFixed(1)}%`,
  );

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${title}">`,
    `<rect x="0" y="0" width="${w}" height="${h}" fill="${bg}" />`,
    `<text x="10" y="16" fill="${text}" font-size="10" font-family="sans-serif">${title}</text>`,
    ...rows,
    `<line x1="10" y1="115" x2="${w - 10}" y2="115" stroke="${grid}" stroke-width="1" />`,
    `<text x="10" y="${gamutY + 11}" fill="${muted}" font-size="9" font-family="sans-serif">色域</text>`,
    `<rect x="${barX}" y="${gamutY + 1}" width="${barMaxW}" height="12" fill="${panel}" stroke="${grid}" stroke-width="1" />`,
    `<rect x="${barX}" y="${gamutY + 1}" width="${gamutW.toFixed(1)}" height="12" fill="${STATUS_HEX[result.status]}" />`,
    `<text x="10" y="146" fill="${muted}" font-size="9" font-family="sans-serif">${gamutLabel}</text>`,
    `</svg>`,
  ].join("");
}

// ---------------------------------------------------------------------------
// 4 Export Formats & Strict JSON Import
// ---------------------------------------------------------------------------

export function exportPreflightJson(result: PhotoExportPreflightResult): string {
  const payload = {
    format: PHOTO_EXPORT_FORMAT,
    version: PHOTO_EXPORT_SCHEMA_VERSION,
    config: {
      ...result.config,
      jobLabel: escapeQuarantinedToken(stripLocalPathsSinglePass(result.config.jobLabel)),
    },
    evaluation: {
      status: result.status,
      scaleRatio: Number(result.scaleRatio.toFixed(4)),
      aspectDriftPct: Number(result.aspectDriftPct.toFixed(4)),
      nyquistAliasRisk: result.nyquistAliasRisk,
      haloOvershootPct: Number(result.haloOvershootPct.toFixed(4)),
      highlightClipPct: Number(result.highlightClipPct.toFixed(4)),
      gamutCoveragePct: result.gamutCoveragePct,
    },
    formats: result.formatEstimates.map((f) => ({
      format: f.format,
      estimatedKiB: Number(f.estimatedKiB.toFixed(2)),
      reductionPct: Number(f.reductionPct.toFixed(2)),
      selected: f.selected,
    })),
    findings: result.findings.map((fd) => ({
      code: fd.code,
      severity: fd.severity,
      category: fd.category,
      message: escapeQuarantinedToken(stripLocalPathsSinglePass(fd.message)),
    })),
  };
  return JSON.stringify(payload, null, 2);
}

export function exportPreflightCsv(result: PhotoExportPreflightResult): string {
  const rows: string[][] = [
    ["section", "item", "value", "unit_or_status", "note"],
    ["meta", "jobLabel", result.config.jobLabel, result.status, result.profile.label],
    [
      "resize",
      "dimensions",
      `${result.config.sourceWidthPx}x${result.config.sourceHeightPx} -> ${result.config.targetWidthPx}x${result.config.targetHeightPx}`,
      `${result.scaleRatio.toFixed(2)}x`,
      `drift=${result.aspectDriftPct.toFixed(2)}%`,
    ],
    [
      "sharpen",
      "usm",
      String(result.haloOvershootPct.toFixed(2)),
      "halo_pct",
      `amount=${result.config.usmAmountPct} radius=${result.config.usmRadiusPx} threshold=${result.config.usmThreshold}`,
    ],
  ];
  for (const est of result.formatEstimates) {
    rows.push([
      "format",
      est.label,
      est.estimatedKiB.toFixed(2),
      est.reductionPct.toFixed(2),
      est.selected ? `selected / ${est.note}` : est.note,
    ]);
  }
  for (const fd of result.findings) {
    rows.push(["audit", fd.code, fd.category, fd.severity, fd.message]);
  }
  const body = rows.map((cols) => cols.map((c) => sanitizeCsvCell(c)).join(",")).join("\r\n");
  return `\uFEFF${body}\r\n`;
}

export function exportPreflightMarkdown(result: PhotoExportPreflightResult): string {
  const lines: string[] = [
    `# 写真書き出し前チェック仕様書`,
    ``,
    `- ジョブ: ${sanitizeMarkdownText(result.config.jobLabel)}`,
    `- 用途プロファイル: ${sanitizeMarkdownText(result.profile.label)}`,
    `- 総合判定: **${result.status.toUpperCase()}**`,
    `- 解像度: ${result.config.sourceWidthPx}×${result.config.sourceHeightPx} → ${result.config.targetWidthPx}×${result.config.targetHeightPx} (${formatMarkdownNum(result.scaleRatio, 2)}x / 歪み ${formatMarkdownNum(result.aspectDriftPct, 2)}%)`,
    `- シャープニング: USM ${formatMarkdownNum(result.config.usmAmountPct, 0)}% / 半径 ${formatMarkdownNum(result.config.usmRadiusPx, 1)}px / しきい値 ${formatMarkdownNum(result.config.usmThreshold, 0)} (ハロ ${formatMarkdownNum(result.haloOvershootPct, 1)}% / 白飛び危険 ${formatMarkdownNum(result.highlightClipPct, 1)}%)`,
    `- 色空間 / ICC: ${result.config.targetColorSpace} / 埋込=${result.config.embedIccProfile ? "あり" : "なし"} / 色域カバー率 ${formatMarkdownNum(result.gamutCoveragePct, 1)}%`,
    `- メタデータ: GPS除去=${result.config.stripGps ? "済" : "未"} / シリアル除去=${result.config.stripDeviceSerial ? "済" : "未"} / 著作権保持=${result.config.keepCopyright ? "あり" : "なし"}`,
    ``,
    `## 形式別予想ファイル容量`,
    ``,
    `| 形式 | 予想容量 (KiB) | 非圧縮比削減率 (%) | 選択 | 備考 |`,
    `| :--- | ---: | ---: | :--- | :--- |`,
  ];
  for (const est of result.formatEstimates) {
    lines.push(
      `| ${sanitizeMarkdownText(est.label)} | ${formatMarkdownNum(est.estimatedKiB, 2)} | ${formatMarkdownNum(est.reductionPct, 2)} | ${est.selected ? "選択中" : ""} | ${sanitizeMarkdownText(est.note)} |`,
    );
  }
  lines.push(``, `## 監査結果`, ``);
  if (result.findings.length === 0) {
    lines.push(`指摘事項はありません。`);
  } else {
    lines.push(`| 重要度 | 分類 | コード | 内容 |`, `| :--- | :--- | :--- | :--- |`);
    for (const fd of result.findings) {
      lines.push(
        `| ${fd.severity} | ${fd.category} | ${sanitizeMarkdownText(fd.code)} | ${sanitizeMarkdownText(fd.message)} |`,
      );
    }
  }
  return `${lines.join("\n")}\n`;
}

export function exportPreflightSvg(result: PhotoExportPreflightResult): string {
  const edge = buildSharpenEdgeProfileSvg(result, false);
  const bars = buildFormatComparisonSvg(result, false);
  const edgeInner = edge.replace(/^<svg[^>]*>/, "").replace(/<\/svg>$/, "");
  const barsInner = bars.replace(/^<svg[^>]*>/, "").replace(/<\/svg>$/, "");
  const title = escapeXml(`写真書き出し前チェック: ${result.config.jobLabel}`);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 656 168" width="656" height="168" role="img" aria-label="${title}">`,
    `<rect x="0" y="0" width="656" height="168" fill="#141518" />`,
    `<g transform="translate(8,8)">${edgeInner}</g>`,
    `<g transform="translate(328,8)">${barsInner}</g>`,
    `</svg>`,
  ].join("");
}

export function importPreflightPackJson(
  rawText: string,
): { ok: true; config: PhotoExportPreflightConfig } | { ok: false; error: string } {
  const scan = scanAndParseStrictJson(rawText, PACK_SCAN_LIMITS);
  if (!scan.ok) return scan;
  const root = scan.value;
  if (!isPlainRecord(root)) {
    return { ok: false, error: "パックのルートがオブジェクトではありません。" };
  }
  const allowedTop = new Set(["format", "version", "config", "evaluation", "formats", "findings"]);
  for (const k of Object.keys(root)) {
    if (!allowedTop.has(k)) {
      return { ok: false, error: `未知のトップレベルキー「${k}」が含まれています。` };
    }
  }
  if (root.format !== PHOTO_EXPORT_FORMAT) {
    return { ok: false, error: "書き出しプリフライトパックの形式識別子が一致しません。" };
  }
  if (root.version !== PHOTO_EXPORT_SCHEMA_VERSION) {
    return { ok: false, error: "対応していないパックバージョンです。" };
  }
  if (!Object.hasOwn(root, "config")) {
    return { ok: false, error: "必須項目 config が欠落しています。" };
  }
  return validatePreflightConfigStrict(root.config);
}
