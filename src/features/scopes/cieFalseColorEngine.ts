import { clampNumber, REC709_KB, REC709_KG, REC709_KR, type ScopeRgbaFrame } from "./scopeMath";

export type CieColorSpaceId = "rec709" | "display_p3" | "rec2020";

export type CieScopePresetId = "broadcast_rec709" | "cinema_p3" | "hdr_rec2020" | "skin_check";

export type CieQcStatus = "pass" | "warn" | "fail" | "no_data";

export type FalseColorBandId =
  | "black-crush"
  | "deep-shadow"
  | "shadow"
  | "low-mid"
  | "mid-gray"
  | "skin-dark"
  | "skin-bright"
  | "high-mid"
  | "highlight"
  | "warn-highlight"
  | "near-clip"
  | "white-clip";

export interface CieXyPoint {
  readonly x: number;
  readonly y: number;
}

export interface CieXyzPoint {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface FalseColorBandSpec {
  readonly id: FalseColorBandId;
  readonly label: string;
  readonly minIre: number;
  readonly maxIre: number;
  /** 12 帯域目（99-100 IRE）のみ上限を含む閉区間 */
  readonly inclusiveMax: boolean;
  /** Canvas・SVG 書き出し専用 HEX（UI TSX では直色リテラルを書かず本値を描画バッファのみに使う） */
  readonly colorHex: string;
  readonly rgb: readonly [number, number, number];
}

export interface ColorSpaceSpec {
  readonly id: CieColorSpaceId;
  readonly label: string;
  readonly shortLabel: string;
  readonly red: CieXyPoint;
  readonly green: CieXyPoint;
  readonly blue: CieXyPoint;
  readonly white: CieXyPoint;
  readonly strokeHex: string;
}

export interface CieScopeSettings {
  readonly presetId: CieScopePresetId;
  readonly sourceColorSpace: CieColorSpaceId;
  readonly targetGamut: CieColorSpaceId;
  readonly falseColorEnabled: boolean;
  readonly zebraHighEnabled: boolean;
  readonly zebraHighIre: number;
  readonly zebraLowEnabled: boolean;
  readonly zebraLowIre: number;
  readonly zebraSkinEnabled: boolean;
  readonly zebraSkinLowIre: number;
  readonly zebraSkinHighIre: number;
}

export interface CieQcLimits {
  readonly highlightPassMax: number;
  readonly highlightWarnMax: number;
  readonly shadowPassMax: number;
  readonly shadowWarnMax: number;
  readonly gamutPassMax: number;
  readonly gamutWarnMax: number;
  readonly skinGuideMin: number;
  readonly skinGuideMax: number;
}

export interface CieScopePresetSpec {
  readonly id: CieScopePresetId;
  readonly label: string;
  readonly description: string;
  readonly settings: CieScopeSettings;
  readonly limits: CieQcLimits;
}

export interface FalseColorBandStat {
  readonly id: FalseColorBandId;
  readonly label: string;
  readonly minIre: number;
  readonly maxIre: number;
  readonly count: number;
  readonly percent: number;
  readonly colorHex: string;
}

export interface DualZebraAnalysis {
  readonly highCount: number;
  readonly highRate: number;
  readonly lowCount: number;
  readonly lowRate: number;
  readonly skinCount: number;
  readonly skinRate: number;
  /** 優先順描画コード: 0=なし, 1=肌域, 2=下限, 3=上限 */
  readonly overlayCodes: Uint8Array;
}

export interface CiePlotSamplePoint {
  readonly x: number;
  readonly y: number;
  readonly outOfGamut: boolean;
  readonly weight: number;
}

export interface CieChromaticityAnalysis {
  readonly targetGamut: CieColorSpaceId;
  readonly sourceColorSpace: CieColorSpaceId;
  readonly validPixels: number;
  readonly skippedBlackPixels: number;
  readonly outOfGamutPixels: number;
  readonly outOfGamutRate: number;
  readonly samples: readonly CiePlotSamplePoint[];
  readonly maxBinWeight: number;
}

export interface CieQcSummary {
  readonly status: CieQcStatus;
  readonly statusLabel: string;
  readonly highlightClipRate: number;
  readonly highlightStatus: CieQcStatus;
  readonly shadowClipRate: number;
  readonly shadowStatus: CieQcStatus;
  readonly outOfGamutRate: number;
  readonly gamutStatus: CieQcStatus;
  readonly skinExposureRate: number;
  readonly skinInGuide: boolean;
  readonly reasons: readonly string[];
}

export interface CieFalseColorAnalysis {
  readonly hasData: boolean;
  readonly width: number;
  readonly height: number;
  readonly pixelCount: number;
  readonly avgIre: number;
  readonly minIre: number;
  readonly maxIre: number;
  readonly bands: readonly FalseColorBandStat[];
  readonly bandIndices: Uint8Array;
  readonly zebra: DualZebraAnalysis;
  readonly chromaticity: CieChromaticityAnalysis;
  readonly qc: CieQcSummary;
}

export interface CieJsonLimits {
  readonly maxBytes: number;
  readonly maxNodes: number;
  readonly maxDepth: number;
}

export interface StrictJsonParseResult {
  readonly ok: boolean;
  readonly value?: unknown;
  readonly error?: string;
}

export interface CieJsonImportResult {
  readonly ok: boolean;
  readonly settings?: CieScopeSettings;
  readonly label?: string;
  readonly error?: string;
}

export const CIE_PACK_SCHEMA = "shitateya.cie-falsecolor-pack";
export const CIE_PACK_VERSION = 1;
export const MAX_CIE_PACK_BYTES = 1_048_576; // 1 MiB UTF-8
export const MAX_CIE_STORAGE_BYTES = 4 * 1024 * 1024; // 4 MiB UTF-8
export const MAX_CIE_PACK_NODES = 10_000;
export const MAX_CIE_STORAGE_NODES = 100_000;
export const MAX_CIE_JSON_DEPTH = 16;

export const CIE_PACK_JSON_LIMITS: CieJsonLimits = {
  maxBytes: MAX_CIE_PACK_BYTES,
  maxNodes: MAX_CIE_PACK_NODES,
  maxDepth: MAX_CIE_JSON_DEPTH,
};

export const CIE_STORAGE_JSON_LIMITS: CieJsonLimits = {
  maxBytes: MAX_CIE_STORAGE_BYTES,
  maxNodes: MAX_CIE_STORAGE_NODES,
  maxDepth: MAX_CIE_JSON_DEPTH,
};

export const CIE_D65_WHITE_POINT: CieXyPoint = { x: 0.3127, y: 0.329 };

export const CIE_EXPORT_HEX_PALETTE = {
  bg: "#101216",
  surface: "#181c22",
  border: "#343b46",
  grid: "#252b34",
  text: "#f1f5f9",
  textMuted: "#cbd5e1",
  locusStroke: "#94a3b8",
  locusFill: "#1a2230",
  inGamutDot: "#38bdf8",
  outOfGamutDot: "#ef4444",
  whitePoint: "#ffffff",
  pass: "#22c55e",
  warn: "#f59e0b",
  fail: "#ef4444",
  noData: "#94a3b8",
  zebraHighRgb: [239, 68, 68] as const,
  zebraLowRgb: [59, 130, 246] as const,
  zebraSkinRgb: [34, 197, 94] as const,
} as const;

export const FALSE_COLOR_BANDS: readonly FalseColorBandSpec[] = [
  {
    id: "black-crush",
    label: "黒潰れ",
    minIre: 0,
    maxIre: 2,
    inclusiveMax: false,
    colorHex: "#6d28d9",
    rgb: [109, 40, 217],
  },
  {
    id: "deep-shadow",
    label: "極暗部",
    minIre: 2,
    maxIre: 10,
    inclusiveMax: false,
    colorHex: "#1d4ed8",
    rgb: [29, 78, 216],
  },
  {
    id: "shadow",
    label: "暗部",
    minIre: 10,
    maxIre: 20,
    inclusiveMax: false,
    colorHex: "#0284c7",
    rgb: [2, 132, 199],
  },
  {
    id: "low-mid",
    label: "低中調",
    minIre: 20,
    maxIre: 38,
    inclusiveMax: false,
    colorHex: "#0f766e",
    rgb: [15, 118, 110],
  },
  {
    id: "mid-gray",
    label: "18%灰",
    minIre: 38,
    maxIre: 45,
    inclusiveMax: false,
    colorHex: "#16a34a",
    rgb: [22, 163, 74],
  },
  {
    id: "skin-dark",
    label: "肌暗側",
    minIre: 45,
    maxIre: 56,
    inclusiveMax: false,
    colorHex: "#84cc16",
    rgb: [132, 204, 22],
  },
  {
    id: "skin-bright",
    label: "肌明側",
    minIre: 56,
    maxIre: 68,
    inclusiveMax: false,
    colorHex: "#f472b6",
    rgb: [244, 114, 182],
  },
  {
    id: "high-mid",
    label: "高中調",
    minIre: 68,
    maxIre: 78,
    inclusiveMax: false,
    colorHex: "#94a3b8",
    rgb: [148, 163, 184],
  },
  {
    id: "highlight",
    label: "ハイライト",
    minIre: 78,
    maxIre: 88,
    inclusiveMax: false,
    colorHex: "#e2e8f0",
    rgb: [226, 232, 240],
  },
  {
    id: "warn-highlight",
    label: "警戒明部",
    minIre: 88,
    maxIre: 95,
    inclusiveMax: false,
    colorHex: "#facc15",
    rgb: [250, 204, 21],
  },
  {
    id: "near-clip",
    label: "白飛び直前",
    minIre: 95,
    maxIre: 99,
    inclusiveMax: false,
    colorHex: "#f97316",
    rgb: [249, 115, 22],
  },
  {
    id: "white-clip",
    label: "白飛び",
    minIre: 99,
    maxIre: 100,
    inclusiveMax: true,
    colorHex: "#ef4444",
    rgb: [239, 68, 68],
  },
] as const;

export const COLOR_SPACE_SPECS: Record<CieColorSpaceId, ColorSpaceSpec> = {
  rec709: {
    id: "rec709",
    label: "Rec.709 / sRGB",
    shortLabel: "Rec.709",
    red: { x: 0.64, y: 0.33 },
    green: { x: 0.3, y: 0.6 },
    blue: { x: 0.15, y: 0.06 },
    white: CIE_D65_WHITE_POINT,
    strokeHex: "#38bdf8",
  },
  display_p3: {
    id: "display_p3",
    label: "Display P3",
    shortLabel: "P3",
    red: { x: 0.68, y: 0.32 },
    green: { x: 0.265, y: 0.69 },
    blue: { x: 0.15, y: 0.06 },
    white: CIE_D65_WHITE_POINT,
    strokeHex: "#a78bfa",
  },
  rec2020: {
    id: "rec2020",
    label: "Rec.2020",
    shortLabel: "Rec.2020",
    red: { x: 0.708, y: 0.292 },
    green: { x: 0.17, y: 0.797 },
    blue: { x: 0.131, y: 0.046 },
    white: CIE_D65_WHITE_POINT,
    strokeHex: "#fbbf24",
  },
};

/** CIE 1931 2° 標準観測者スペクトル軌跡（380nm〜700nm） */
export const CIE_SPECTRAL_LOCUS_XY: readonly CieXyPoint[] = [
  { x: 0.1741, y: 0.005 },
  { x: 0.174, y: 0.005 },
  { x: 0.1738, y: 0.0049 },
  { x: 0.1733, y: 0.0048 },
  { x: 0.1726, y: 0.0048 },
  { x: 0.1714, y: 0.0051 },
  { x: 0.1689, y: 0.0069 },
  { x: 0.1644, y: 0.0109 },
  { x: 0.1566, y: 0.0177 },
  { x: 0.144, y: 0.0297 },
  { x: 0.1241, y: 0.0578 },
  { x: 0.0913, y: 0.1327 },
  { x: 0.0454, y: 0.295 },
  { x: 0.0082, y: 0.5384 },
  { x: 0.0139, y: 0.7502 },
  { x: 0.0743, y: 0.8338 },
  { x: 0.1547, y: 0.8059 },
  { x: 0.2296, y: 0.7543 },
  { x: 0.3016, y: 0.6923 },
  { x: 0.3731, y: 0.6245 },
  { x: 0.4441, y: 0.5547 },
  { x: 0.5125, y: 0.4866 },
  { x: 0.5752, y: 0.4242 },
  { x: 0.627, y: 0.3725 },
  { x: 0.6658, y: 0.334 },
  { x: 0.6915, y: 0.3083 },
  { x: 0.7079, y: 0.292 },
  { x: 0.719, y: 0.2809 },
  { x: 0.726, y: 0.274 },
  { x: 0.73, y: 0.27 },
  { x: 0.732, y: 0.268 },
  { x: 0.7334, y: 0.2666 },
  { x: 0.7347, y: 0.2653 },
] as const;

export const CIE_SCOPE_PRESETS: readonly CieScopePresetSpec[] = [
  {
    id: "broadcast_rec709",
    label: "放送 Rec.709",
    description: "放送安全域の白飛び・黒潰れ・Rec.709 色域を厳格検品",
    settings: {
      presetId: "broadcast_rec709",
      sourceColorSpace: "rec709",
      targetGamut: "rec709",
      falseColorEnabled: true,
      zebraHighEnabled: true,
      zebraHighIre: 90,
      zebraLowEnabled: true,
      zebraLowIre: 5,
      zebraSkinEnabled: true,
      zebraSkinLowIre: 45,
      zebraSkinHighIre: 68,
    },
    limits: {
      highlightPassMax: 0.5,
      highlightWarnMax: 2.0,
      shadowPassMax: 1.0,
      shadowWarnMax: 5.0,
      gamutPassMax: 0.5,
      gamutWarnMax: 2.0,
      skinGuideMin: 10,
      skinGuideMax: 85,
    },
  },
  {
    id: "cinema_p3",
    label: "Cinema P3",
    description: "Display P3 劇場・シネマ向けガマットと階調を検品",
    settings: {
      presetId: "cinema_p3",
      sourceColorSpace: "display_p3",
      targetGamut: "display_p3",
      falseColorEnabled: true,
      zebraHighEnabled: true,
      zebraHighIre: 92,
      zebraLowEnabled: true,
      zebraLowIre: 3,
      zebraSkinEnabled: true,
      zebraSkinLowIre: 42,
      zebraSkinHighIre: 65,
    },
    limits: {
      highlightPassMax: 1.0,
      highlightWarnMax: 3.0,
      shadowPassMax: 3.0,
      shadowWarnMax: 8.0,
      gamutPassMax: 1.0,
      gamutWarnMax: 3.0,
      skinGuideMin: 8,
      skinGuideMax: 85,
    },
  },
  {
    id: "hdr_rec2020",
    label: "HDR Rec.2020",
    description: "広色域 Rec.2020 とハイライト余裕度を検品",
    settings: {
      presetId: "hdr_rec2020",
      sourceColorSpace: "display_p3",
      targetGamut: "rec2020",
      falseColorEnabled: true,
      zebraHighEnabled: true,
      zebraHighIre: 95,
      zebraLowEnabled: true,
      zebraLowIre: 2,
      zebraSkinEnabled: true,
      zebraSkinLowIre: 40,
      zebraSkinHighIre: 62,
    },
    limits: {
      highlightPassMax: 1.5,
      highlightWarnMax: 4.0,
      shadowPassMax: 2.0,
      shadowWarnMax: 6.0,
      gamutPassMax: 0.5,
      gamutWarnMax: 2.0,
      skinGuideMin: 5,
      skinGuideMax: 85,
    },
  },
  {
    id: "skin_check",
    label: "人物肌チェック",
    description: "肌露出適正域（45〜68 IRE）の集中チェック",
    settings: {
      presetId: "skin_check",
      sourceColorSpace: "rec709",
      targetGamut: "rec709",
      falseColorEnabled: true,
      zebraHighEnabled: true,
      zebraHighIre: 88,
      zebraLowEnabled: true,
      zebraLowIre: 8,
      zebraSkinEnabled: true,
      zebraSkinLowIre: 45,
      zebraSkinHighIre: 68,
    },
    limits: {
      highlightPassMax: 0.5,
      highlightWarnMax: 2.0,
      shadowPassMax: 1.0,
      shadowWarnMax: 5.0,
      gamutPassMax: 0.5,
      gamutWarnMax: 2.0,
      skinGuideMin: 15,
      skinGuideMax: 70,
    },
  },
] as const;

export function getCieScopePreset(id: CieScopePresetId): CieScopePresetSpec {
  return CIE_SCOPE_PRESETS.find((p) => p.id === id) ?? CIE_SCOPE_PRESETS[0];
}

// ---------------------------------------------------------------------------
// Exact linear RGB -> CIE 1931 XYZ matrices derived from primary xy & D65
// ---------------------------------------------------------------------------
type Mat3 = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
];

function invertMat3(m: Mat3): Mat3 {
  const [a, b, c] = m[0];
  const [d, e, f] = m[1];
  const [g, h, i] = m[2];
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const D = -(b * i - c * h);
  const E = a * i - c * g;
  const F = -(a * h - b * g);
  const G = b * f - c * e;
  const H = -(a * f - c * d);
  const I = a * e - b * d;
  const det = a * A + b * B + c * C;
  return [
    [A / det, D / det, G / det],
    [B / det, E / det, H / det],
    [C / det, F / det, I / det],
  ];
}

function buildRgbToXyzMatrix(spec: ColorSpaceSpec): Mat3 {
  const xr = spec.red.x / spec.red.y;
  const yr = 1;
  const zr = (1 - spec.red.x - spec.red.y) / spec.red.y;
  const xg = spec.green.x / spec.green.y;
  const yg = 1;
  const zg = (1 - spec.green.x - spec.green.y) / spec.green.y;
  const xb = spec.blue.x / spec.blue.y;
  const yb = 1;
  const zb = (1 - spec.blue.x - spec.blue.y) / spec.blue.y;

  const prim: Mat3 = [
    [xr, xg, xb],
    [yr, yg, yb],
    [zr, zg, zb],
  ];
  const inv = invertMat3(prim);
  const wx = spec.white.x / spec.white.y;
  const wy = 1;
  const wz = (1 - spec.white.x - spec.white.y) / spec.white.y;

  const sr = inv[0][0] * wx + inv[0][1] * wy + inv[0][2] * wz;
  const sg = inv[1][0] * wx + inv[1][1] * wy + inv[1][2] * wz;
  const sb = inv[2][0] * wx + inv[2][1] * wy + inv[2][2] * wz;

  return [
    [sr * xr, sg * xg, sb * xb],
    [sr * yr, sg * yg, sb * yb],
    [sr * zr, sg * zg, sb * zb],
  ];
}

const RGB_TO_XYZ_MATRICES: Record<CieColorSpaceId, Mat3> = {
  rec709: buildRgbToXyzMatrix(COLOR_SPACE_SPECS.rec709),
  display_p3: buildRgbToXyzMatrix(COLOR_SPACE_SPECS.display_p3),
  rec2020: buildRgbToXyzMatrix(COLOR_SPACE_SPECS.rec2020),
};

export function srgbChannelToLinear(norm: number): number {
  if (!Number.isFinite(norm) || norm <= 0) return 0;
  if (norm >= 1) return 1;
  return norm <= 0.04045 ? norm / 12.92 : ((norm + 0.055) / 1.055) ** 2.4;
}

export function linearRgbToXyz(
  r: number,
  g: number,
  b: number,
  space: CieColorSpaceId = "rec709",
): CieXyzPoint {
  const rl = Number.isFinite(r) ? Math.max(0, r) : 0;
  const gl = Number.isFinite(g) ? Math.max(0, g) : 0;
  const bl = Number.isFinite(b) ? Math.max(0, b) : 0;
  const m = RGB_TO_XYZ_MATRICES[space];
  return {
    x: m[0][0] * rl + m[0][1] * gl + m[0][2] * bl,
    y: m[1][0] * rl + m[1][1] * gl + m[1][2] * bl,
    z: m[2][0] * rl + m[2][1] * gl + m[2][2] * bl,
  };
}

export function xyzToXy(x: number, y: number, z: number): CieXyPoint | null {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
  const sum = x + y + z;
  if (!Number.isFinite(sum) || sum <= 1e-9) return null;
  return { x: x / sum, y: y / sum };
}

export function rgbToCieXy(
  r8: number,
  g8: number,
  b8: number,
  sourceSpace: CieColorSpaceId = "rec709",
): CieXyPoint | null {
  const rLin = srgbChannelToLinear(clampNumber(r8, 0, 255) / 255);
  const gLin = srgbChannelToLinear(clampNumber(g8, 0, 255) / 255);
  const bLin = srgbChannelToLinear(clampNumber(b8, 0, 255) / 255);
  const xyz = linearRgbToXyz(rLin, gLin, bLin, sourceSpace);
  return xyzToXy(xyz.x, xyz.y, xyz.z);
}

/** バリセントリック座標による色域三角形内外判定（辺上・頂点上は色域内） */
export function pointInGamutTriangle(px: number, py: number, gamut: CieColorSpaceId): boolean {
  if (!Number.isFinite(px) || !Number.isFinite(py)) return false;
  const spec = COLOR_SPACE_SPECS[gamut];
  const ax = spec.red.x;
  const ay = spec.red.y;
  const bx = spec.green.x;
  const by = spec.green.y;
  const cx = spec.blue.x;
  const cy = spec.blue.y;

  const v0x = cx - ax;
  const v0y = cy - ay;
  const v1x = bx - ax;
  const v1y = by - ay;
  const v2x = px - ax;
  const v2y = py - ay;

  const denom = v0x * v1y - v1x * v0y;
  if (!Number.isFinite(denom) || Math.abs(denom) <= 1e-12) return false;
  const u = (v2x * v1y - v1x * v2y) / denom;
  const v = (v0x * v2y - v2x * v0y) / denom;
  const eps = 1e-6;
  return u >= -eps && v >= -eps && u + v <= 1 + eps;
}

export function classifyFalseColorBand(ire: number): FalseColorBandSpec {
  const clamped = Number.isFinite(ire) ? Math.max(0, Math.min(100, ire)) : 0;
  for (let i = 0; i < FALSE_COLOR_BANDS.length; i += 1) {
    const band = FALSE_COLOR_BANDS[i];
    if (band.inclusiveMax) {
      if (clamped >= band.minIre && clamped <= band.maxIre) return band;
    } else if (clamped >= band.minIre && clamped < band.maxIre) {
      return band;
    }
  }
  return FALSE_COLOR_BANDS[FALSE_COLOR_BANDS.length - 1];
}

function classifyBandIndex(ire: number): number {
  const clamped = Number.isFinite(ire) ? Math.max(0, Math.min(100, ire)) : 0;
  for (let i = 0; i < FALSE_COLOR_BANDS.length; i += 1) {
    const band = FALSE_COLOR_BANDS[i];
    if (band.inclusiveMax ? clamped <= band.maxIre : clamped < band.maxIre) {
      return i;
    }
  }
  return FALSE_COLOR_BANDS.length - 1;
}

function evaluateMetricStatus(rate: number, passMax: number, warnMax: number): CieQcStatus {
  if (!Number.isFinite(rate)) return "fail";
  if (rate <= passMax) return "pass";
  if (rate <= warnMax) return "warn";
  return "fail";
}

function worstStatus(a: CieQcStatus, b: CieQcStatus): CieQcStatus {
  const rank: Record<CieQcStatus, number> = { no_data: 0, pass: 1, warn: 2, fail: 3 };
  return rank[a] >= rank[b] ? a : b;
}

export function qcStatusLabel(status: CieQcStatus): string {
  switch (status) {
    case "pass":
      return "合格";
    case "warn":
      return "注意";
    case "fail":
      return "不合格";
    default:
      return "計測対象なし";
  }
}

export function sanitizeCieSettings(
  input: Partial<CieScopeSettings>,
  fallback: CieScopeSettings,
): CieScopeSettings {
  const validPresetIds: readonly CieScopePresetId[] = [
    "broadcast_rec709",
    "cinema_p3",
    "hdr_rec2020",
    "skin_check",
  ];
  const validSpaces: readonly CieColorSpaceId[] = ["rec709", "display_p3", "rec2020"];

  const presetId =
    input.presetId && validPresetIds.includes(input.presetId) ? input.presetId : fallback.presetId;
  const sourceColorSpace =
    input.sourceColorSpace && validSpaces.includes(input.sourceColorSpace)
      ? input.sourceColorSpace
      : fallback.sourceColorSpace;
  const targetGamut =
    input.targetGamut && validSpaces.includes(input.targetGamut)
      ? input.targetGamut
      : fallback.targetGamut;

  const high = clampFinite(input.zebraHighIre, 0, 100, fallback.zebraHighIre);
  const low = clampFinite(input.zebraLowIre, 0, 100, fallback.zebraLowIre);
  const skinLowCand = clampFinite(input.zebraSkinLowIre, 0, 100, fallback.zebraSkinLowIre);
  const skinHighCand = clampFinite(input.zebraSkinHighIre, 0, 100, fallback.zebraSkinHighIre);
  const skinValid = skinLowCand <= skinHighCand;

  return {
    presetId,
    sourceColorSpace,
    targetGamut,
    falseColorEnabled:
      typeof input.falseColorEnabled === "boolean"
        ? input.falseColorEnabled
        : fallback.falseColorEnabled,
    zebraHighEnabled:
      typeof input.zebraHighEnabled === "boolean"
        ? input.zebraHighEnabled
        : fallback.zebraHighEnabled,
    zebraHighIre: Math.round(high * 10) / 10,
    zebraLowEnabled:
      typeof input.zebraLowEnabled === "boolean" ? input.zebraLowEnabled : fallback.zebraLowEnabled,
    zebraLowIre: Math.round(low * 10) / 10,
    zebraSkinEnabled:
      typeof input.zebraSkinEnabled === "boolean"
        ? input.zebraSkinEnabled
        : fallback.zebraSkinEnabled,
    zebraSkinLowIre: Math.round((skinValid ? skinLowCand : fallback.zebraSkinLowIre) * 10) / 10,
    zebraSkinHighIre: Math.round((skinValid ? skinHighCand : fallback.zebraSkinHighIre) * 10) / 10,
  };
}

function clampFinite(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

const CIE_BIN_RES = 64;
const MAX_PLOT_SAMPLES = 450;

export function analyzeCieFalseColor(
  frame: ScopeRgbaFrame | null | undefined,
  settings: CieScopeSettings,
  customLimits?: CieQcLimits,
): CieFalseColorAnalysis {
  const width = frame && Number.isFinite(frame.width) ? Math.floor(frame.width) : 0;
  const height = frame && Number.isFinite(frame.height) ? Math.floor(frame.height) : 0;
  const expectedLen = width * height * 4;
  const validFrame = Boolean(
    frame && width > 0 && height > 0 && expectedLen > 0 && frame.data.length >= expectedLen,
  );

  if (!validFrame || !frame) {
    return {
      hasData: false,
      width: 0,
      height: 0,
      pixelCount: 0,
      avgIre: 0,
      minIre: 0,
      maxIre: 0,
      bands: FALSE_COLOR_BANDS.map((b) => ({
        id: b.id,
        label: b.label,
        minIre: b.minIre,
        maxIre: b.maxIre,
        count: 0,
        percent: 0,
        colorHex: b.colorHex,
      })),
      bandIndices: new Uint8Array(0),
      zebra: {
        highCount: 0,
        highRate: 0,
        lowCount: 0,
        lowRate: 0,
        skinCount: 0,
        skinRate: 0,
        overlayCodes: new Uint8Array(0),
      },
      chromaticity: {
        targetGamut: settings.targetGamut,
        sourceColorSpace: settings.sourceColorSpace,
        validPixels: 0,
        skippedBlackPixels: 0,
        outOfGamutPixels: 0,
        outOfGamutRate: 0,
        samples: [],
        maxBinWeight: 0,
      },
      qc: {
        status: "no_data",
        statusLabel: qcStatusLabel("no_data"),
        highlightClipRate: 0,
        highlightStatus: "no_data",
        shadowClipRate: 0,
        shadowStatus: "no_data",
        outOfGamutRate: 0,
        gamutStatus: "no_data",
        skinExposureRate: 0,
        skinInGuide: false,
        reasons: ["有効な画像フレームがありません。"],
      },
    };
  }

  const pixelCount = width * height;
  const data = frame.data;
  const bandCounts = new Uint32Array(FALSE_COLOR_BANDS.length);
  const bandIndices = new Uint8Array(pixelCount);
  const overlayCodes = new Uint8Array(pixelCount);

  let highCount = 0;
  let lowCount = 0;
  let skinCount = 0;
  let sumIre = 0;
  let minIre = 100;
  let maxIre = 0;

  let validChroma = 0;
  let skippedBlack = 0;
  let outOfGamut = 0;

  const binInCount = new Uint32Array(CIE_BIN_RES * CIE_BIN_RES);
  const binOutCount = new Uint32Array(CIE_BIN_RES * CIE_BIN_RES);
  const binSumX = new Float64Array(CIE_BIN_RES * CIE_BIN_RES);
  const binSumY = new Float64Array(CIE_BIN_RES * CIE_BIN_RES);

  const skinLow = Math.min(settings.zebraSkinLowIre, settings.zebraSkinHighIre);
  const skinHigh = Math.max(settings.zebraSkinLowIre, settings.zebraSkinHighIre);

  for (let p = 0; p < pixelCount; p += 1) {
    const o = p * 4;
    const r = Number.isFinite(data[o]) ? Math.max(0, Math.min(255, data[o])) / 255 : 0;
    const g = Number.isFinite(data[o + 1]) ? Math.max(0, Math.min(255, data[o + 1])) / 255 : 0;
    const b = Number.isFinite(data[o + 2]) ? Math.max(0, Math.min(255, data[o + 2])) / 255 : 0;

    const ireRaw = (REC709_KR * r + REC709_KG * g + REC709_KB * b) * 100;
    const ire = Number.isFinite(ireRaw) ? Math.max(0, Math.min(100, ireRaw)) : 0;

    sumIre += ire;
    if (ire < minIre) minIre = ire;
    if (ire > maxIre) maxIre = ire;

    const bandIdx = classifyBandIndex(ire);
    bandCounts[bandIdx] += 1;
    bandIndices[p] = bandIdx;

    const isHigh = settings.zebraHighEnabled && ire >= settings.zebraHighIre;
    const isLow = settings.zebraLowEnabled && ire <= settings.zebraLowIre;
    const isSkin = settings.zebraSkinEnabled && ire >= skinLow && ire <= skinHigh;
    if (isHigh) highCount += 1;
    if (isLow) lowCount += 1;
    if (isSkin) skinCount += 1;
    overlayCodes[p] = isHigh ? 3 : isLow ? 2 : isSkin ? 1 : 0;

    const xyz = linearRgbToXyz(
      srgbChannelToLinear(r),
      srgbChannelToLinear(g),
      srgbChannelToLinear(b),
      settings.sourceColorSpace,
    );
    const xy = xyzToXy(xyz.x, xyz.y, xyz.z);
    if (!xy) {
      skippedBlack += 1;
      continue;
    }
    validChroma += 1;
    const inGamut = pointInGamutTriangle(xy.x, xy.y, settings.targetGamut);
    if (!inGamut) outOfGamut += 1;

    const bx = Math.max(0, Math.min(CIE_BIN_RES - 1, Math.floor((xy.x / 0.8) * CIE_BIN_RES)));
    const by = Math.max(0, Math.min(CIE_BIN_RES - 1, Math.floor((xy.y / 0.9) * CIE_BIN_RES)));
    const bi = by * CIE_BIN_RES + bx;
    if (inGamut) binInCount[bi] += 1;
    else binOutCount[bi] += 1;
    binSumX[bi] += xy.x;
    binSumY[bi] += xy.y;
  }

  const rawSamples: CiePlotSamplePoint[] = [];
  let maxBinWeight = 0;
  for (let i = 0; i < CIE_BIN_RES * CIE_BIN_RES; i += 1) {
    const total = binInCount[i] + binOutCount[i];
    if (total === 0) continue;
    if (total > maxBinWeight) maxBinWeight = total;
    rawSamples.push({
      x: binSumX[i] / total,
      y: binSumY[i] / total,
      outOfGamut: binOutCount[i] > 0,
      weight: total,
    });
  }
  rawSamples.sort((a, b) => {
    if (a.outOfGamut !== b.outOfGamut) return a.outOfGamut ? -1 : 1;
    return b.weight - a.weight;
  });
  const samples = rawSamples.slice(0, MAX_PLOT_SAMPLES);

  const bands: FalseColorBandStat[] = FALSE_COLOR_BANDS.map((spec, idx) => ({
    id: spec.id,
    label: spec.label,
    minIre: spec.minIre,
    maxIre: spec.maxIre,
    count: bandCounts[idx],
    percent: (bandCounts[idx] / pixelCount) * 100,
    colorHex: spec.colorHex,
  }));

  const shadowClipRate = (bandCounts[0] / pixelCount) * 100;
  const highlightClipRate = (bandCounts[11] / pixelCount) * 100;
  const skinExposureRate = ((bandCounts[5] + bandCounts[6]) / pixelCount) * 100;
  const outOfGamutRate = validChroma > 0 ? (outOfGamut / validChroma) * 100 : 0;

  const limits = customLimits ?? getCieScopePreset(settings.presetId).limits;
  const highlightStatus = evaluateMetricStatus(
    highlightClipRate,
    limits.highlightPassMax,
    limits.highlightWarnMax,
  );
  const shadowStatus = evaluateMetricStatus(
    shadowClipRate,
    limits.shadowPassMax,
    limits.shadowWarnMax,
  );
  const gamutStatus = evaluateMetricStatus(
    outOfGamutRate,
    limits.gamutPassMax,
    limits.gamutWarnMax,
  );
  const status = worstStatus(worstStatus(highlightStatus, shadowStatus), gamutStatus);
  const skinInGuide =
    skinExposureRate >= limits.skinGuideMin && skinExposureRate <= limits.skinGuideMax;

  const reasons: string[] = [];
  if (highlightStatus !== "pass") {
    reasons.push(
      `白飛び率が ${highlightClipRate.toFixed(1)}% です（基準 ${limits.highlightPassMax}% 以下）。`,
    );
  }
  if (shadowStatus !== "pass") {
    reasons.push(
      `黒潰れ率が ${shadowClipRate.toFixed(1)}% です（基準 ${limits.shadowPassMax}% 以下）。`,
    );
  }
  if (gamutStatus !== "pass") {
    reasons.push(
      `${COLOR_SPACE_SPECS[settings.targetGamut].shortLabel} 色域外率が ${outOfGamutRate.toFixed(1)}% です。`,
    );
  }
  if (reasons.length === 0) {
    reasons.push("白飛び・黒潰れ・色域外の全指標が基準内です。");
  }

  return {
    hasData: true,
    width,
    height,
    pixelCount,
    avgIre: sumIre / pixelCount,
    minIre,
    maxIre,
    bands,
    bandIndices,
    zebra: {
      highCount,
      highRate: (highCount / pixelCount) * 100,
      lowCount,
      lowRate: (lowCount / pixelCount) * 100,
      skinCount,
      skinRate: (skinCount / pixelCount) * 100,
      overlayCodes,
    },
    chromaticity: {
      targetGamut: settings.targetGamut,
      sourceColorSpace: settings.sourceColorSpace,
      validPixels: validChroma,
      skippedBlackPixels: skippedBlack,
      outOfGamutPixels: outOfGamut,
      outOfGamutRate,
      samples,
      maxBinWeight,
    },
    qc: {
      status,
      statusLabel: qcStatusLabel(status),
      highlightClipRate,
      highlightStatus,
      shadowClipRate,
      shadowStatus,
      outOfGamutRate,
      gamutStatus,
      skinExposureRate,
      skinInGuide,
      reasons,
    },
  };
}

export function buildFalseColorPreviewRgba(
  analysis: CieFalseColorAnalysis,
  mode: "falsecolor" | "zebra",
  sourceFrame: ScopeRgbaFrame | null | undefined,
): Uint8ClampedArray {
  if (!analysis.hasData || analysis.pixelCount <= 0) return new Uint8ClampedArray(0);
  const out = new Uint8ClampedArray(analysis.pixelCount * 4);
  if (mode === "falsecolor") {
    for (let i = 0; i < analysis.pixelCount; i += 1) {
      const band = FALSE_COLOR_BANDS[analysis.bandIndices[i]] ?? FALSE_COLOR_BANDS[0];
      const o = i * 4;
      out[o] = band.rgb[0];
      out[o + 1] = band.rgb[1];
      out[o + 2] = band.rgb[2];
      out[o + 3] = 255;
    }
    return out;
  }

  const w = analysis.width;
  for (let i = 0; i < analysis.pixelCount; i += 1) {
    const o = i * 4;
    const code = analysis.zebra.overlayCodes[i];
    const x = i % w;
    const y = Math.floor(i / w);
    const stripe = (x + y) % 6 < 3;
    if (code === 3 && stripe) {
      out[o] = CIE_EXPORT_HEX_PALETTE.zebraHighRgb[0];
      out[o + 1] = CIE_EXPORT_HEX_PALETTE.zebraHighRgb[1];
      out[o + 2] = CIE_EXPORT_HEX_PALETTE.zebraHighRgb[2];
      out[o + 3] = 255;
    } else if (code === 2 && stripe) {
      out[o] = CIE_EXPORT_HEX_PALETTE.zebraLowRgb[0];
      out[o + 1] = CIE_EXPORT_HEX_PALETTE.zebraLowRgb[1];
      out[o + 2] = CIE_EXPORT_HEX_PALETTE.zebraLowRgb[2];
      out[o + 3] = 255;
    } else if (code === 1 && stripe) {
      out[o] = CIE_EXPORT_HEX_PALETTE.zebraSkinRgb[0];
      out[o + 1] = CIE_EXPORT_HEX_PALETTE.zebraSkinRgb[1];
      out[o + 2] = CIE_EXPORT_HEX_PALETTE.zebraSkinRgb[2];
      out[o + 3] = 255;
    } else if (sourceFrame && sourceFrame.data.length >= o + 3) {
      // Dim desaturated base luma so zebra stripes pop clearly
      const luma = Math.round(
        0.2126 * sourceFrame.data[o] +
          0.7152 * sourceFrame.data[o + 1] +
          0.0722 * sourceFrame.data[o + 2],
      );
      const dimmed = Math.round(luma * 0.55);
      out[o] = dimmed;
      out[o + 1] = dimmed;
      out[o + 2] = dimmed;
      out[o + 3] = 255;
    } else {
      out[o] = 24;
      out[o + 1] = 28;
      out[o + 2] = 34;
      out[o + 3] = 255;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Strict JSON tokenizer & validator (prevents dup keys, surrogates, control
// chars, polluted keys, depth/node bombs, overflow non-finite numbers)
// ---------------------------------------------------------------------------
const POISONED_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const UTF8_ENCODER = new TextEncoder();

export function utf8ByteLength(text: string): number {
  return UTF8_ENCODER.encode(text).length;
}

function hasRawControlOrLoneSurrogate(text: string): string | null {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0x7f) return "不正な制御文字（0x7F）が含まれています。";
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) {
      return "不正な制御文字が含まれています。";
    }
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1;
      } else {
        return "孤立サロゲートが含まれています。";
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return "孤立サロゲートが含まれています。";
    }
  }
  return null;
}

export function parseStrictCieJson(
  raw: string,
  limits: CieJsonLimits = CIE_PACK_JSON_LIMITS,
): StrictJsonParseResult {
  if (typeof raw !== "string") return { ok: false, error: "JSON 入力が文字列ではありません。" };
  if (raw.trim().length === 0) return { ok: false, error: "JSON が空です。" };
  if (utf8ByteLength(raw) > limits.maxBytes) {
    return {
      ok: false,
      error: `JSON サイズ上限（${limits.maxBytes.toLocaleString("en-US")} B）を超過しています。`,
    };
  }
  const rawErr = hasRawControlOrLoneSurrogate(raw);
  if (rawErr) return { ok: false, error: rawErr };

  let pos = 0;
  let nodes = 0;
  const len = raw.length;

  const bumpNode = () => {
    nodes += 1;
    if (nodes > limits.maxNodes) {
      throw new Error(
        `JSON ノード数上限（${limits.maxNodes.toLocaleString("en-US")}）を超過しています。`,
      );
    }
  };

  const skipWs = () => {
    while (pos < len) {
      const c = raw.charCodeAt(pos);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) pos += 1;
      else break;
    }
  };

  const parseHex4 = (): number => {
    if (pos + 4 > len) throw new Error("不完全な Unicode エスケープです。");
    let v = 0;
    for (let i = 0; i < 4; i += 1) {
      const ch = raw.charCodeAt(pos + i);
      let d = -1;
      if (ch >= 0x30 && ch <= 0x39) d = ch - 0x30;
      else if (ch >= 0x41 && ch <= 0x46) d = ch - 0x37;
      else if (ch >= 0x61 && ch <= 0x66) d = ch - 0x57;
      if (d < 0) throw new Error("不正な Unicode エスケープです。");
      v = (v << 4) | d;
    }
    pos += 4;
    return v;
  };

  const parseString = (): string => {
    if (raw.charCodeAt(pos) !== 0x22) throw new Error("文字列の開始引用符がありません。");
    pos += 1;
    let out = "";
    while (pos < len) {
      const ch = raw.charCodeAt(pos);
      if (ch === 0x22) {
        pos += 1;
        return out;
      }
      if (ch < 0x20 || ch === 0x7f) throw new Error("文字列内に生の制御文字があります。");
      if (ch === 0x5c) {
        pos += 1;
        if (pos >= len) throw new Error("不完全なエスケープです。");
        const esc = raw[pos];
        pos += 1;
        if (esc === '"') out += '"';
        else if (esc === "\\") out += "\\";
        else if (esc === "/") out += "/";
        else if (esc === "b") out += "\b";
        else if (esc === "f") out += "\f";
        else if (esc === "n") out += "\n";
        else if (esc === "r") out += "\r";
        else if (esc === "t") out += "\t";
        else if (esc === "u") {
          const unit = parseHex4();
          if (unit >= 0xd800 && unit <= 0xdbff) {
            if (raw[pos] !== "\\" || raw[pos + 1] !== "u") {
              throw new Error("エスケープされた孤立サロゲートは許可されません。");
            }
            pos += 2;
            const low = parseHex4();
            if (low < 0xdc00 || low > 0xdfff) {
              throw new Error("不正なサロゲートペアです。");
            }
            out += String.fromCharCode(unit, low);
          } else if (unit >= 0xdc00 && unit <= 0xdfff) {
            throw new Error("エスケープされた孤立サロゲートは許可されません。");
          } else {
            out += String.fromCharCode(unit);
          }
        } else {
          throw new Error(`不正なエスケープ文字 \\${esc} です。`);
        }
      } else {
        out += raw[pos];
        pos += 1;
      }
    }
    throw new Error("文字列が閉じられていません。");
  };

  const parseNumber = (): number => {
    const start = pos;
    if (raw[pos] === "-") pos += 1;
    if (raw[pos] === "0") {
      pos += 1;
    } else if (raw[pos] >= "1" && raw[pos] <= "9") {
      while (raw[pos] >= "0" && raw[pos] <= "9") pos += 1;
    } else {
      throw new Error("不正な数値トークンです。");
    }
    if (raw[pos] === ".") {
      pos += 1;
      if (!(raw[pos] >= "0" && raw[pos] <= "9")) throw new Error("小数部に数字がありません。");
      while (raw[pos] >= "0" && raw[pos] <= "9") pos += 1;
    }
    if (raw[pos] === "e" || raw[pos] === "E") {
      pos += 1;
      if (raw[pos] === "+" || raw[pos] === "-") pos += 1;
      if (!(raw[pos] >= "0" && raw[pos] <= "9")) throw new Error("指数部に数字がありません。");
      while (raw[pos] >= "0" && raw[pos] <= "9") pos += 1;
    }
    const num = Number(raw.slice(start, pos));
    if (!Number.isFinite(num)) throw new Error("非有限数（オーバーフロー等）は許可されません。");
    return num;
  };

  const parseValue = (depth: number): unknown => {
    skipWs();
    if (pos >= len) throw new Error("予期しない JSON 終端です。");
    bumpNode();
    const ch = raw[pos];
    if (ch === "{") {
      if (depth + 1 > limits.maxDepth) {
        throw new Error(`JSON ネスト深さ上限（${limits.maxDepth}）を超過しています。`);
      }
      pos += 1;
      skipWs();
      const obj = Object.create(null) as Record<string, unknown>;
      const seenKeys = new Set<string>();
      if (raw[pos] === "}") {
        pos += 1;
        return obj;
      }
      while (true) {
        skipWs();
        if (raw[pos] !== '"') throw new Error("オブジェクトキーが文字列ではありません。");
        const key = parseString();
        if (POISONED_KEYS.has(key))
          throw new Error(`許可されないキー名（${key}）が含まれています。`);
        if (seenKeys.has(key)) throw new Error(`重複したキー（${key}）が含まれています。`);
        seenKeys.add(key);
        skipWs();
        if (raw[pos] !== ":") throw new Error("キー後にコロンがありません。");
        pos += 1;
        obj[key] = parseValue(depth + 1);
        skipWs();
        if (raw[pos] === "}") {
          pos += 1;
          return obj;
        }
        if (raw[pos] !== ",") throw new Error("オブジェクト要素区切りが不正です。");
        pos += 1;
      }
    }
    if (ch === "[") {
      if (depth + 1 > limits.maxDepth) {
        throw new Error(`JSON ネスト深さ上限（${limits.maxDepth}）を超過しています。`);
      }
      pos += 1;
      skipWs();
      const arr: unknown[] = [];
      if (raw[pos] === "]") {
        pos += 1;
        return arr;
      }
      while (true) {
        arr.push(parseValue(depth + 1));
        skipWs();
        if (raw[pos] === "]") {
          pos += 1;
          return arr;
        }
        if (raw[pos] !== ",") throw new Error("配列要素区切りが不正です。");
        pos += 1;
      }
    }
    if (ch === '"') return parseString();
    if (ch === "t" && raw.startsWith("true", pos)) {
      pos += 4;
      return true;
    }
    if (ch === "f" && raw.startsWith("false", pos)) {
      pos += 5;
      return false;
    }
    if (ch === "n" && raw.startsWith("null", pos)) {
      pos += 4;
      return null;
    }
    if (ch === "-" || (ch >= "0" && ch <= "9")) return parseNumber();
    throw new Error("不正な JSON 構文です。");
  };

  try {
    const value = parseValue(0);
    skipWs();
    if (pos !== len) return { ok: false, error: "JSON 末尾に不要な文字が含まれています。" };
    return { ok: true, value };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "JSON 構文解析に失敗しました。",
    };
  }
}

// ---------------------------------------------------------------------------
// Sanitization & 4-format report exporters (JSON / CSV / Markdown / SVG)
// ---------------------------------------------------------------------------
export function stripLocalPaths(text: string): string {
  const safe = String(text ?? "");
  return safe
    .replace(/file:\/\/\/[^\s"'<>|)]+/gi, "[ローカルパス省略]")
    .replace(/[A-Za-z]:\\[^\s"'<>|)]+/g, "[ローカルパス省略]")
    .replace(/\/(?:Users|home|var|tmp|private|opt|etc)\/[^\s"'<>|)]+/g, "[ローカルパス省略]");
}

function stripEmbeddedBomsAndControls(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0xfeff || code === 0x7f) continue;
    if (code < 0x20 && code !== 0x0a && code !== 0x0d && code !== 0x09) continue;
    out += text[i];
  }
  return out;
}

export function escapeCsvCell(raw: unknown): string {
  const str = stripLocalPaths(stripEmbeddedBomsAndControls(String(raw ?? "")));
  // Skip leading whitespace (including Unicode WS such as NBSP / fullwidth space),
  // control chars and embedded BOMs for formula check while keeping \t and \r triggerable.
  let idx = 0;
  while (idx < str.length) {
    const code = str.charCodeAt(idx);
    const ch = str[idx];
    const isLeadingWs =
      code !== 0x09 &&
      code !== 0x0d &&
      (code === 0x20 ||
        code === 0x0a ||
        code === 0xa0 ||
        code === 0xfeff ||
        code === 0x7f ||
        code < 0x20 ||
        /\s/.test(ch));
    if (isLeadingWs) idx += 1;
    else break;
  }
  const first = str[idx] ?? "";
  const isFormula =
    first === "=" ||
    first === "+" ||
    first === "-" ||
    first === "@" ||
    first === "\t" ||
    first === "\r";
  const guarded = isFormula ? `'${str}` : str;
  const escaped = guarded.replaceAll('"', '""');
  return `"${escaped}"`;
}

function formatFinite(value: number, digits = 2): string {
  return Number.isFinite(value) ? value.toFixed(digits) : "—";
}

function escapeMarkdownSinglePass(raw: unknown): string {
  const cleaned = stripLocalPaths(stripEmbeddedBomsAndControls(String(raw ?? ""))).replace(
    /[\r\n]+/g,
    " ",
  );
  return cleaned.replace(/[\\|`<>[\]*_~]/g, (m) => `\\${m}`);
}

export function escapeXml(raw: unknown): string {
  return stripLocalPaths(stripEmbeddedBomsAndControls(String(raw ?? "")))
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function buildCieJsonPack(
  settings: CieScopeSettings,
  analysis: CieFalseColorAnalysis,
  projectLabel = "default",
): string {
  return JSON.stringify(
    {
      schema: CIE_PACK_SCHEMA,
      version: CIE_PACK_VERSION,
      exportedAtIso: new Date().toISOString(),
      label: stripLocalPaths(stripEmbeddedBomsAndControls(projectLabel)).slice(0, 80),
      settings: {
        presetId: settings.presetId,
        sourceColorSpace: settings.sourceColorSpace,
        targetGamut: settings.targetGamut,
        falseColorEnabled: settings.falseColorEnabled,
        zebraHighEnabled: settings.zebraHighEnabled,
        zebraHighIre: settings.zebraHighIre,
        zebraLowEnabled: settings.zebraLowEnabled,
        zebraLowIre: settings.zebraLowIre,
        zebraSkinEnabled: settings.zebraSkinEnabled,
        zebraSkinLowIre: settings.zebraSkinLowIre,
        zebraSkinHighIre: settings.zebraSkinHighIre,
      },
      summary: {
        status: analysis.qc.status,
        avgIre: Number.isFinite(analysis.avgIre) ? Number(analysis.avgIre.toFixed(2)) : null,
        highlightClipRate: Number.isFinite(analysis.qc.highlightClipRate)
          ? Number(analysis.qc.highlightClipRate.toFixed(2))
          : null,
        shadowClipRate: Number.isFinite(analysis.qc.shadowClipRate)
          ? Number(analysis.qc.shadowClipRate.toFixed(2))
          : null,
        outOfGamutRate: Number.isFinite(analysis.qc.outOfGamutRate)
          ? Number(analysis.qc.outOfGamutRate.toFixed(2))
          : null,
        skinExposureRate: Number.isFinite(analysis.qc.skinExposureRate)
          ? Number(analysis.qc.skinExposureRate.toFixed(2))
          : null,
      },
    },
    null,
    2,
  );
}

export function validateCieSettingsObject(obj: unknown): CieScopeSettings | null {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  const rec = obj as Record<string, unknown>;
  const validPresets: readonly CieScopePresetId[] = [
    "broadcast_rec709",
    "cinema_p3",
    "hdr_rec2020",
    "skin_check",
  ];
  const validSpaces: readonly CieColorSpaceId[] = ["rec709", "display_p3", "rec2020"];
  if (!validPresets.includes(rec.presetId as CieScopePresetId)) return null;
  if (!validSpaces.includes(rec.sourceColorSpace as CieColorSpaceId)) return null;
  if (!validSpaces.includes(rec.targetGamut as CieColorSpaceId)) return null;
  if (typeof rec.falseColorEnabled !== "boolean") return null;
  if (typeof rec.zebraHighEnabled !== "boolean") return null;
  if (typeof rec.zebraLowEnabled !== "boolean") return null;
  if (typeof rec.zebraSkinEnabled !== "boolean") return null;
  const isIre = (v: unknown): v is number =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100;
  if (
    !isIre(rec.zebraHighIre) ||
    !isIre(rec.zebraLowIre) ||
    !isIre(rec.zebraSkinLowIre) ||
    !isIre(rec.zebraSkinHighIre)
  ) {
    return null;
  }
  if (rec.zebraSkinLowIre > rec.zebraSkinHighIre) return null;
  return {
    presetId: rec.presetId as CieScopePresetId,
    sourceColorSpace: rec.sourceColorSpace as CieColorSpaceId,
    targetGamut: rec.targetGamut as CieColorSpaceId,
    falseColorEnabled: rec.falseColorEnabled,
    zebraHighEnabled: rec.zebraHighEnabled,
    zebraHighIre: Math.round(rec.zebraHighIre * 10) / 10,
    zebraLowEnabled: rec.zebraLowEnabled,
    zebraLowIre: Math.round(rec.zebraLowIre * 10) / 10,
    zebraSkinEnabled: rec.zebraSkinEnabled,
    zebraSkinLowIre: Math.round(rec.zebraSkinLowIre * 10) / 10,
    zebraSkinHighIre: Math.round(rec.zebraSkinHighIre * 10) / 10,
  };
}

export function importCieJsonPack(raw: string): CieJsonImportResult {
  const parsed = parseStrictCieJson(raw, CIE_PACK_JSON_LIMITS);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const root = parsed.value;
  if (!root || typeof root !== "object" || Array.isArray(root)) {
    return { ok: false, error: "JSON ルートがオブジェクトではありません。" };
  }
  const rec = root as Record<string, unknown>;
  if (rec.schema !== CIE_PACK_SCHEMA || rec.version !== CIE_PACK_VERSION) {
    return { ok: false, error: "対応していない検品パック形式です。" };
  }
  const settings = validateCieSettingsObject(rec.settings);
  if (!settings) return { ok: false, error: "検品設定フィールドが不正です。" };
  const label = typeof rec.label === "string" ? stripLocalPaths(rec.label).slice(0, 80) : undefined;
  return { ok: true, settings, label };
}

export function buildCieCsvReport(
  analysis: CieFalseColorAnalysis,
  settings: CieScopeSettings,
  projectLabel = "default",
): string {
  const rows: string[] = [];
  rows.push(["項目", "帯域/範囲", "値", "単位", "対象"].map(escapeCsvCell).join(","));
  rows.push(
    ["総合合否", "-", analysis.qc.statusLabel, "-", projectLabel].map(escapeCsvCell).join(","),
  );
  rows.push(
    [
      "目標色域",
      "-",
      COLOR_SPACE_SPECS[settings.targetGamut].label,
      "-",
      COLOR_SPACE_SPECS[settings.sourceColorSpace].label,
    ]
      .map(escapeCsvCell)
      .join(","),
  );
  rows.push(
    ["平均 IRE", "0-100", formatFinite(analysis.avgIre, 2), "IRE", projectLabel]
      .map(escapeCsvCell)
      .join(","),
  );
  rows.push(
    ["白飛び率", "99-100 IRE", formatFinite(analysis.qc.highlightClipRate, 2), "%", projectLabel]
      .map(escapeCsvCell)
      .join(","),
  );
  rows.push(
    ["黒潰れ率", "0-2 IRE", formatFinite(analysis.qc.shadowClipRate, 2), "%", projectLabel]
      .map(escapeCsvCell)
      .join(","),
  );
  rows.push(
    [
      "色域外率",
      COLOR_SPACE_SPECS[settings.targetGamut].shortLabel,
      formatFinite(analysis.qc.outOfGamutRate, 2),
      "%",
      projectLabel,
    ]
      .map(escapeCsvCell)
      .join(","),
  );
  rows.push(
    ["肌露出適正率", "45-68 IRE", formatFinite(analysis.qc.skinExposureRate, 2), "%", projectLabel]
      .map(escapeCsvCell)
      .join(","),
  );
  rows.push(
    [
      "ゼブラ上限",
      `>= ${formatFinite(settings.zebraHighIre, 1)} IRE`,
      formatFinite(analysis.zebra.highRate, 2),
      "%",
      projectLabel,
    ]
      .map(escapeCsvCell)
      .join(","),
  );
  rows.push(
    [
      "ゼブラ下限",
      `<= ${formatFinite(settings.zebraLowIre, 1)} IRE`,
      formatFinite(analysis.zebra.lowRate, 2),
      "%",
      projectLabel,
    ]
      .map(escapeCsvCell)
      .join(","),
  );
  rows.push(
    [
      "ゼブラ肌域",
      `${formatFinite(settings.zebraSkinLowIre, 1)}-${formatFinite(settings.zebraSkinHighIre, 1)} IRE`,
      formatFinite(analysis.zebra.skinRate, 2),
      "%",
      projectLabel,
    ]
      .map(escapeCsvCell)
      .join(","),
  );
  for (const b of analysis.bands) {
    rows.push(
      [
        `フォルスカラー: ${b.label}`,
        `${b.minIre}-${b.maxIre} IRE`,
        formatFinite(b.percent, 2),
        "%",
        projectLabel,
      ]
        .map(escapeCsvCell)
        .join(","),
    );
  }
  return `\uFEFF${rows.join("\r\n")}`;
}

export function buildCieMarkdownReport(
  analysis: CieFalseColorAnalysis,
  settings: CieScopeSettings,
  projectLabel = "default",
): string {
  const safeLabel = escapeMarkdownSinglePass(projectLabel);
  const lines: string[] = [
    `# CIE 1931 色度図・フォルスカラー検品レポート（${safeLabel}）`,
    "",
    `- 総合判定: **${escapeMarkdownSinglePass(analysis.qc.statusLabel)}**`,
    `- 目標色域: ${escapeMarkdownSinglePass(COLOR_SPACE_SPECS[settings.targetGamut].label)}（入力: ${escapeMarkdownSinglePass(COLOR_SPACE_SPECS[settings.sourceColorSpace].label)}）`,
    `- 平均 IRE: ${formatFinite(analysis.avgIre, 2)} IRE`,
    `- 白飛び率 (99-100 IRE): ${formatFinite(analysis.qc.highlightClipRate, 2)}%`,
    `- 黒潰れ率 (0-2 IRE): ${formatFinite(analysis.qc.shadowClipRate, 2)}%`,
    `- 色域外率: ${formatFinite(analysis.qc.outOfGamutRate, 2)}%（有効色度画素 ${analysis.chromaticity.validPixels} / 黒スキップ ${analysis.chromaticity.skippedBlackPixels}）`,
    `- 肌露出適正率 (45-68 IRE): ${formatFinite(analysis.qc.skinExposureRate, 2)}%`,
    `- ゼブラ警告面積率: 上限 ${formatFinite(analysis.zebra.highRate, 2)}% / 下限 ${formatFinite(analysis.zebra.lowRate, 2)}% / 肌域 ${formatFinite(analysis.zebra.skinRate, 2)}%`,
    "",
    "## 12 帯域 IRE フォルスカラー分布",
    "",
    "| 帯域 | IRE 範囲 | 割合 (%) | 画素数 |",
    "| :--- | :--- | ---: | ---: |",
  ];
  for (const b of analysis.bands) {
    lines.push(
      `| ${escapeMarkdownSinglePass(b.label)} | ${b.minIre}–${b.maxIre} | ${formatFinite(b.percent, 2)}% | ${b.count} |`,
    );
  }
  return lines.join("\n");
}

export function buildCieSvgReport(
  analysis: CieFalseColorAnalysis,
  settings: CieScopeSettings,
  projectLabel = "default",
): string {
  const width = 420;
  const height = 460;
  const padL = 44;
  const padT = 56;
  const plotW = 340;
  const plotH = 340;
  const toX = (x: number) => padL + (x / 0.8) * plotW;
  const toY = (y: number) => padT + plotH - (y / 0.9) * plotH;

  const locusPoints = CIE_SPECTRAL_LOCUS_XY.map(
    (p) => `${toX(p.x).toFixed(1)},${toY(p.y).toFixed(1)}`,
  ).join(" ");
  const trianglePoly = (id: CieColorSpaceId) => {
    const s = COLOR_SPACE_SPECS[id];
    return `${toX(s.red.x).toFixed(1)},${toY(s.red.y).toFixed(1)} ${toX(s.green.x).toFixed(1)},${toY(s.green.y).toFixed(1)} ${toX(s.blue.x).toFixed(1)},${toY(s.blue.y).toFixed(1)}`;
  };
  const statusColor =
    analysis.qc.status === "pass"
      ? CIE_EXPORT_HEX_PALETTE.pass
      : analysis.qc.status === "warn"
        ? CIE_EXPORT_HEX_PALETTE.warn
        : analysis.qc.status === "fail"
          ? CIE_EXPORT_HEX_PALETTE.fail
          : CIE_EXPORT_HEX_PALETTE.noData;

  const dots = analysis.chromaticity.samples
    .slice(0, 300)
    .map((pt) => {
      const r = pt.outOfGamut ? 3.2 : 2.1;
      const fill = pt.outOfGamut
        ? CIE_EXPORT_HEX_PALETTE.outOfGamutDot
        : CIE_EXPORT_HEX_PALETTE.inGamutDot;
      return `<circle cx="${toX(pt.x).toFixed(1)}" cy="${toY(pt.y).toFixed(1)}" r="${r}" fill="${fill}" fill-opacity="0.85" />`;
    })
    .join("\n  ");

  const gridLines: string[] = [];
  for (let i = 0; i <= 4; i += 1) {
    const xv = i * 0.2;
    const yv = i * 0.2;
    gridLines.push(
      `<line x1="${toX(xv).toFixed(1)}" y1="${padT}" x2="${toX(xv).toFixed(1)}" y2="${padT + plotH}" stroke="${CIE_EXPORT_HEX_PALETTE.grid}" stroke-width="1" />`,
      `<line x1="${padL}" y1="${toY(yv).toFixed(1)}" x2="${padL + plotW}" y2="${toY(yv).toFixed(1)}" stroke="${CIE_EXPORT_HEX_PALETTE.grid}" stroke-width="1" />`,
    );
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `  <rect width="${width}" height="${height}" fill="${CIE_EXPORT_HEX_PALETTE.bg}" />`,
    `  <text x="16" y="24" fill="${CIE_EXPORT_HEX_PALETTE.text}" font-family="sans-serif" font-size="13" font-weight="700">CIE 1931 xy 色度図 — ${escapeXml(projectLabel)}</text>`,
    `  <text x="16" y="42" fill="${statusColor}" font-family="sans-serif" font-size="11">判定: ${escapeXml(analysis.qc.statusLabel)} / 目標: ${escapeXml(COLOR_SPACE_SPECS[settings.targetGamut].shortLabel)} / 色域外: ${formatFinite(analysis.qc.outOfGamutRate, 1)}%</text>`,
    `  <rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="${CIE_EXPORT_HEX_PALETTE.surface}" stroke="${CIE_EXPORT_HEX_PALETTE.border}" />`,
    `  ${gridLines.join("\n  ")}`,
    `  <polygon points="${locusPoints}" fill="${CIE_EXPORT_HEX_PALETTE.locusFill}" stroke="${CIE_EXPORT_HEX_PALETTE.locusStroke}" stroke-width="1.4" />`,
    `  <polygon points="${trianglePoly("rec2020")}" fill="none" stroke="${COLOR_SPACE_SPECS.rec2020.strokeHex}" stroke-width="${settings.targetGamut === "rec2020" ? "2" : "1"}" stroke-dasharray="4 3" />`,
    `  <polygon points="${trianglePoly("display_p3")}" fill="none" stroke="${COLOR_SPACE_SPECS.display_p3.strokeHex}" stroke-width="${settings.targetGamut === "display_p3" ? "2" : "1"}" stroke-dasharray="3 2" />`,
    `  <polygon points="${trianglePoly("rec709")}" fill="none" stroke="${COLOR_SPACE_SPECS.rec709.strokeHex}" stroke-width="${settings.targetGamut === "rec709" ? "2.2" : "1"}" />`,
    `  <circle cx="${toX(CIE_D65_WHITE_POINT.x).toFixed(1)}" cy="${toY(CIE_D65_WHITE_POINT.y).toFixed(1)}" r="4" fill="${CIE_EXPORT_HEX_PALETTE.whitePoint}" stroke="${CIE_EXPORT_HEX_PALETTE.bg}" stroke-width="1.2" />`,
    `  ${dots}`,
    `  <text x="${padL + plotW / 2}" y="${height - 20}" text-anchor="middle" fill="${CIE_EXPORT_HEX_PALETTE.textMuted}" font-family="sans-serif" font-size="11">CIE x（0.0 – 0.8） / 白飛び ${formatFinite(analysis.qc.highlightClipRate, 1)}% ・ 黒潰れ ${formatFinite(analysis.qc.shadowClipRate, 1)}% ・ 肌露出 ${formatFinite(analysis.qc.skinExposureRate, 1)}%</text>`,
    `</svg>`,
  ].join("\n");
}
