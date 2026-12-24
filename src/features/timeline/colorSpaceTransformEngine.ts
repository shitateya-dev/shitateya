/**
 * Pure Color Science Engine for Color Space Transform (CST) Studio (Issue #1325).
 *
 * Implements:
 * - 11 input transfer functions (9 Log/SDR + 2 HDR: PQ ST 2084 / HLG) and 6 output transfer functions
 *   with accurate forward/inverse pairs (|encode(decode(x)) - x| < 1e-4, |decode(encode(l)) - l| < 1e-4).
 * - 9 standard gamuts derived from CIE 1931 xy primaries + D65 / ACES D60 white points,
 *   3x3 RGB<->XYZ matrices, and Bradford chromatic adaptation (D60 <-> D65).
 * - Pipeline evaluation: input Log -> input linear -> XYZ (Bradford) -> working gamut
 *   (exposure EV, temperature, tint) -> tone mapping (4 modes) -> gamut compression (3 modes)
 *   -> output gamut -> output transfer function.
 * - 6 curated cinema workflow presets.
 * - Quantitative metrics (18% middle gray input/output, DR stops, highlight rolloff headroom,
 *   out-of-gamut clip rate pre/post compression, CIE xy area coverage ratio, saturation retention).
 * - 5 export formats: .cube (17^3 R-fastest->G->B), JSON, CSV, Markdown, SVG.
 * - Strict O(N) JSON pre-scanner and full semantic validation.
 */

export const CST_PREVIEW_NOTICE = "ローカル色科学プレビュー（実フレーム映像レンダリング非接続）";
export const CST_CUBE_PREVIEW_COMMENT =
  "# Local color science preview (not connected to live frame rendering)";

export const CST_PACK_FORMAT = "shitateya-cst-pack";
export const CST_PACK_VERSION = 1;

export const MAX_CST_PACK_BYTES = 1_048_576; // 1 MiB UTF-8
export const MAX_CST_PACK_NODES = 10_000;
export const MAX_CST_JSON_DEPTH = 16;
export const MAX_CST_LABEL_UNITS = 80; // UTF-16 code units

export const CST_INPUT_GAMMAS = [
  "arri_logc3",
  "arri_logc4",
  "sony_slog3",
  "red_log3g10",
  "panasonic_vlog",
  "acescct",
  "davinci_intermediate",
  "rec709",
  "srgb",
  "pq_st2084",
  "hlg",
] as const;

export type CstInputGamma = (typeof CST_INPUT_GAMMAS)[number];

export const CST_OUTPUT_GAMMAS = [
  "rec709",
  "srgb",
  "pq_st2084",
  "hlg",
  "acescct",
  "davinci_intermediate",
] as const;

export type CstOutputGamma = (typeof CST_OUTPUT_GAMMAS)[number];

export const CST_GAMUTS = [
  "arri_wg3",
  "arri_wg4",
  "sgamut3_cine",
  "red_wg",
  "davinci_wg",
  "aces_ap1",
  "rec709",
  "display_p3",
  "rec2020",
] as const;

export type CstGamut = (typeof CST_GAMUTS)[number];

export const CST_TONE_MAPPINGS = [
  "none",
  "luminance_rolloff",
  "davinci_sat_preserve",
  "aces_filmic",
] as const;

export type CstToneMapping = (typeof CST_TONE_MAPPINGS)[number];

export const CST_GAMUT_COMPRESSIONS = ["none", "smooth_compress", "hard_clip"] as const;

export type CstGamutCompression = (typeof CST_GAMUT_COMPRESSIONS)[number];

export const CST_PRESET_IDS = [
  "arri_logc3_to_rec709",
  "sony_slog3_to_rec709",
  "red_log3g10_dwg_rec709",
  "acescct_p3_cinema",
  "slog3_to_hdr10_pq",
  "vlog_highlight_rolloff",
] as const;

export type CstPresetId = (typeof CST_PRESET_IDS)[number];

export interface CstParams {
  readonly inputGamut: CstGamut;
  readonly inputGamma: CstInputGamma;
  readonly workingGamut: CstGamut;
  readonly outputGamut: CstGamut;
  readonly outputGamma: CstOutputGamma;
  readonly toneMapping: CstToneMapping;
  readonly gamutCompression: CstGamutCompression;
  readonly peakNits: number; // 100..10000
  readonly exposureEv: number; // -4..+4
  readonly temperatureShift: number; // -100..+100
  readonly tintShift: number; // -100..+100
  readonly label: string;
}

export interface CstPresetDefinition {
  readonly id: CstPresetId;
  readonly title: string;
  readonly summary: string;
  readonly params: CstParams;
}

export type Vec3 = readonly [number, number, number];
export type Mat3 = readonly [Vec3, Vec3, Vec3];

export interface CstGamutSpec {
  readonly id: CstGamut;
  readonly label: string;
  readonly shortLabel: string;
  readonly whitePoint: "D65" | "D60";
  readonly r: readonly [number, number];
  readonly g: readonly [number, number];
  readonly b: readonly [number, number];
  readonly area: number;
  readonly toXyz: Mat3;
  readonly fromXyz: Mat3;
}

export interface CstMetrics {
  readonly middleGrayInputCode: number;
  readonly middleGrayOutputCode: number;
  readonly dynamicRangeStops: number;
  readonly highlightRolloffHeadroomPct: number;
  readonly outOfGamutClipRatePct: number;
  readonly postCompressClipRatePct: number;
  readonly gamutCoverageRatioPct: number;
  readonly maxSaturationRetentionPct: number;
  readonly usesBradfordAdaptation: boolean;
}

export interface CstCurvePoint {
  readonly inputCode: number;
  readonly outputCode: number;
}

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

export const CST_INPUT_GAMMA_LABELS: Record<CstInputGamma, string> = {
  arri_logc3: "ARRI LogC3 (EI 800)",
  arri_logc4: "ARRI LogC4",
  sony_slog3: "Sony S-Log3",
  red_log3g10: "RED Log3G10",
  panasonic_vlog: "Panasonic V-Log",
  acescct: "ACEScct",
  davinci_intermediate: "DaVinci Intermediate",
  rec709: "Rec.709 (BT.709)",
  srgb: "sRGB (IEC 61966-2-1)",
  pq_st2084: "PQ (SMPTE ST 2084 / 203 nits)",
  hlg: "HLG (BT.2100)",
};

export const CST_OUTPUT_GAMMA_LABELS: Record<CstOutputGamma, string> = {
  rec709: "Rec.709 (BT.709)",
  srgb: "sRGB (IEC 61966-2-1)",
  pq_st2084: "PQ ST 2084 (HDR10)",
  hlg: "HLG (BT.2100)",
  acescct: "ACEScct",
  davinci_intermediate: "DaVinci Intermediate",
};

export const CST_TONE_MAPPING_LABELS: Record<CstToneMapping, string> = {
  none: "なし（リニア通過）",
  luminance_rolloff: "輝度ロールオフ",
  davinci_sat_preserve: "彩度保持ロールオフ",
  aces_filmic: "ACES フィルム調",
};

export const CST_GAMUT_COMPRESSION_LABELS: Record<CstGamutCompression, string> = {
  none: "なし（非クランプ）",
  smooth_compress: "滑らか圧縮（色域保護）",
  hard_clip: "ハードクリップ（0〜1）",
};

// ---------------------------------------------------------------------------
// Numeric Helpers
// ---------------------------------------------------------------------------

export function normZero(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Object.is(value, -0) ? 0 : value;
}

export function clampFinite(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return normZero(fallback);
  if (value <= min) return normZero(min);
  if (value >= max) return normZero(max);
  return normZero(value);
}

export function roundFixed(value: number, digits = 6): number {
  if (!Number.isFinite(value)) return 0;
  const f = 10 ** digits;
  return normZero(Math.round(value * f) / f);
}

export function formatFiniteOrDash(value: number, digits = 2): string {
  if (!Number.isFinite(value)) return "—";
  return normZero(value).toFixed(digits);
}

// ---------------------------------------------------------------------------
// String / Label Validation
// ---------------------------------------------------------------------------

export function hasLoneSurrogate(str: string): boolean {
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < str.length ? str.charCodeAt(i + 1) : 0;
      if (next < 0xdc00 || next > 0xdfff) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

export function hasControlChar(str: string): boolean {
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0xfeff) {
      return true;
    }
  }
  return false;
}

export function validateCstLabel(
  raw: unknown,
): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof raw !== "string") {
    return { ok: false, error: "ラベルは文字列で指定してください" };
  }
  if (hasControlChar(raw)) {
    return { ok: false, error: "ラベルに制御文字または BOM を含められません" };
  }
  if (hasLoneSurrogate(raw)) {
    return { ok: false, error: "ラベルに不正な文字（孤立サロゲート）が含まれています" };
  }
  const trimmed = raw.trim();
  if (trimmed.length > MAX_CST_LABEL_UNITS) {
    return {
      ok: false,
      error: `ラベルは UTF-16 ${MAX_CST_LABEL_UNITS} 文字以内で入力してください`,
    };
  }
  return { ok: true, value: trimmed };
}

// ---------------------------------------------------------------------------
// Transfer Functions (11 Input / 6 Output)
// ---------------------------------------------------------------------------

// ARRI LogC3 EI 800
const LOGC3_CUT = 0.010591;
const LOGC3_A = 5.555556;
const LOGC3_B = 0.052272;
const LOGC3_C = 0.24719;
const LOGC3_D = 0.385537;
const LOGC3_E = 5.367655;
const LOGC3_F = 0.092809;
const LOGC3_ENC_CUT = LOGC3_E * LOGC3_CUT + LOGC3_F;

// ARRI LogC4
const LOGC4_A = (2 ** 18 - 16) / 117.45;
const LOGC4_B = (1023 - 95) / 1023;
const LOGC4_C = 95 / 1023;
const LOGC4_S = (7 * Math.LN2 * 2 ** (7 - 14 * (LOGC4_C / LOGC4_B))) / (LOGC4_A * LOGC4_B);
const LOGC4_T = (2 ** (14 * (-LOGC4_C / LOGC4_B) + 6) - 64) / LOGC4_A;

// RED Log3G10
const LOG3G10_A = 0.224282;
const LOG3G10_B = 155.975327;
const LOG3G10_C = 0.01;
const LOG3G10_G = 15.1927;

// Panasonic V-Log
const VLOG_CUT1 = 0.01;
const VLOG_CUT2 = 0.181;
const VLOG_B = 0.00873;
const VLOG_C = 0.241514;
const VLOG_D = 0.598206;

// ACEScct (S-2016-001)
const ACESCCT_CUT1 = 0.0078125;
const ACESCCT_CUT2 = 0.155251141552511;
const ACESCCT_A = 10.5402377416545;
const ACESCCT_B = 0.0729055341958355;

// DaVinci Intermediate
const DI_A = 0.0075;
const DI_B = 7.0;
const DI_C = 0.07329248;
const DI_M = 10.44426855;
const DI_LIN_CUT = 0.00262409;
const DI_LOG_CUT = 0.02740668;

// PQ ST 2084 (1.0 linear = 203 nits diffuse white, peak = 10000 nits)
export const PQ_DIFFUSE_WHITE_NITS = 203;
const PQ_MAX_NITS = 10_000;
const PQ_M1 = 2610 / 16384;
const PQ_M2 = (2523 / 4096) * 128;
const PQ_C1 = 3424 / 4096;
const PQ_C2 = (2413 / 4096) * 32;
const PQ_C3 = (2392 / 4096) * 32;

// HLG BT.2100
const HLG_A = 0.17883277;
const HLG_B = 1 - 4 * HLG_A;
const HLG_C = 0.5 - HLG_A * Math.log(4 * HLG_A);

export function encodeGamma(gamma: CstInputGamma, linearValue: number): number {
  const x = Number.isFinite(linearValue) ? linearValue : 0;
  let out = 0;
  switch (gamma) {
    case "arri_logc3": {
      out =
        x > LOGC3_CUT
          ? LOGC3_C * Math.log10(LOGC3_A * x + LOGC3_B) + LOGC3_D
          : LOGC3_E * x + LOGC3_F;
      break;
    }
    case "arri_logc4": {
      if (x >= LOGC4_T) {
        out = ((Math.log2(LOGC4_A * x + 64) - 6) / 14) * LOGC4_B + LOGC4_C;
      } else {
        out = (x - LOGC4_T) / LOGC4_S;
      }
      break;
    }
    case "sony_slog3": {
      if (x >= 0.01125) {
        out = (420 + Math.log10((x + 0.01) / (0.18 + 0.01)) * 261.5) / 1023;
      } else {
        out = (x * ((171.2102946929 - 95) / 0.01125) + 95) / 1023;
      }
      break;
    }
    case "red_log3g10": {
      const adj = x + LOG3G10_C;
      if (adj < 0) {
        out = adj * LOG3G10_G;
      } else {
        out = LOG3G10_A * Math.log10(adj * LOG3G10_B + 1);
      }
      break;
    }
    case "panasonic_vlog": {
      if (x < VLOG_CUT1) {
        out = 5.6 * x + 0.125;
      } else {
        out = VLOG_C * Math.log10(x + VLOG_B) + VLOG_D;
      }
      break;
    }
    case "acescct": {
      if (x <= ACESCCT_CUT1) {
        out = ACESCCT_A * x + ACESCCT_B;
      } else {
        out = (Math.log2(x) + 9.72) / 17.52;
      }
      break;
    }
    case "davinci_intermediate": {
      if (x <= DI_LIN_CUT) {
        out = x * DI_M;
      } else {
        out = (Math.log2(x + DI_A) + DI_B) * DI_C;
      }
      break;
    }
    case "rec709": {
      const c = Math.max(0, x);
      out = c < 0.018 ? 4.5 * c : 1.099 * c ** 0.45 - 0.099;
      break;
    }
    case "srgb": {
      const c = Math.max(0, x);
      out = c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
      break;
    }
    case "pq_st2084": {
      const y = clampFinite((Math.max(0, x) * PQ_DIFFUSE_WHITE_NITS) / PQ_MAX_NITS, 0, 1, 0);
      const yp = y ** PQ_M1;
      out = ((PQ_C1 + PQ_C2 * yp) / (1 + PQ_C3 * yp)) ** PQ_M2;
      break;
    }
    case "hlg": {
      const c = Math.max(0, x);
      out = c <= 1 / 12 ? Math.sqrt(3 * c) : HLG_A * Math.log(12 * c - HLG_B) + HLG_C;
      break;
    }
  }
  return normZero(out);
}

export function decodeGamma(gamma: CstInputGamma, encodedValue: number): number {
  const x = Number.isFinite(encodedValue) ? encodedValue : 0;
  let out = 0;
  switch (gamma) {
    case "arri_logc3": {
      out =
        x > LOGC3_ENC_CUT
          ? (10 ** ((x - LOGC3_D) / LOGC3_C) - LOGC3_B) / LOGC3_A
          : (x - LOGC3_F) / LOGC3_E;
      break;
    }
    case "arri_logc4": {
      if (x >= 0) {
        out = (2 ** (14 * ((x - LOGC4_C) / LOGC4_B) + 6) - 64) / LOGC4_A;
      } else {
        out = x * LOGC4_S + LOGC4_T;
      }
      break;
    }
    case "sony_slog3": {
      if (x >= 171.2102946929 / 1023) {
        out = 10 ** ((x * 1023 - 420) / 261.5) * (0.18 + 0.01) - 0.01;
      } else {
        out = (x * 1023 - 95) * (0.01125 / (171.2102946929 - 95));
      }
      break;
    }
    case "red_log3g10": {
      if (x < 0) {
        out = x / LOG3G10_G - LOG3G10_C;
      } else {
        out = (10 ** (x / LOG3G10_A) - 1) / LOG3G10_B - LOG3G10_C;
      }
      break;
    }
    case "panasonic_vlog": {
      if (x < VLOG_CUT2) {
        out = (x - 0.125) / 5.6;
      } else {
        out = 10 ** ((x - VLOG_D) / VLOG_C) - VLOG_B;
      }
      break;
    }
    case "acescct": {
      if (x <= ACESCCT_CUT2) {
        out = (x - ACESCCT_B) / ACESCCT_A;
      } else {
        out = 2 ** (x * 17.52 - 9.72);
      }
      break;
    }
    case "davinci_intermediate": {
      if (x <= DI_LOG_CUT) {
        out = x / DI_M;
      } else {
        out = 2 ** (x / DI_C - DI_B) - DI_A;
      }
      break;
    }
    case "rec709": {
      const c = Math.max(0, x);
      out = c < 0.081 ? c / 4.5 : ((c + 0.099) / 1.099) ** (1 / 0.45);
      break;
    }
    case "srgb": {
      const c = Math.max(0, x);
      out = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      break;
    }
    case "pq_st2084": {
      const c = clampFinite(x, 0, 1, 0);
      const cp = c ** (1 / PQ_M2);
      const num = Math.max(0, cp - PQ_C1);
      const den = Math.max(1e-12, PQ_C2 - PQ_C3 * cp);
      const y = (num / den) ** (1 / PQ_M1);
      out = (y * PQ_MAX_NITS) / PQ_DIFFUSE_WHITE_NITS;
      break;
    }
    case "hlg": {
      const c = Math.max(0, x);
      out = c <= 0.5 ? (c * c) / 3 : (Math.exp((c - HLG_C) / HLG_A) + HLG_B) / 12;
      break;
    }
  }
  return normZero(out);
}

// ---------------------------------------------------------------------------
// CIE 1931 xy Primaries, 3x3 RGB<->XYZ Matrices & Bradford Adaptation
// ---------------------------------------------------------------------------

const WHITE_POINTS: Record<"D65" | "D60", readonly [number, number]> = {
  D65: [0.3127, 0.329],
  D60: [0.32168, 0.33767],
};

function xyToXYZ(x: number, y: number): Vec3 {
  return [x / y, 1, (1 - x - y) / y];
}

function mulMatVec(m: Mat3, v: Vec3): Vec3 {
  return [
    normZero(m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2]),
    normZero(m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2]),
    normZero(m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2]),
  ];
}

function mulMatMat(a: Mat3, b: Mat3): Mat3 {
  const row = (i: 0 | 1 | 2): Vec3 => [
    normZero(a[i][0] * b[0][0] + a[i][1] * b[1][0] + a[i][2] * b[2][0]),
    normZero(a[i][0] * b[0][1] + a[i][1] * b[1][1] + a[i][2] * b[2][1]),
    normZero(a[i][0] * b[0][2] + a[i][1] * b[1][2] + a[i][2] * b[2][2]),
  ];
  return [row(0), row(1), row(2)];
}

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
  const invDet = Math.abs(det) < 1e-18 ? 0 : 1 / det;
  return [
    [normZero(A * invDet), normZero(D * invDet), normZero(G * invDet)],
    [normZero(B * invDet), normZero(E * invDet), normZero(H * invDet)],
    [normZero(C * invDet), normZero(F * invDet), normZero(I * invDet)],
  ];
}

function buildRgbToXyz(
  r: readonly [number, number],
  g: readonly [number, number],
  b: readonly [number, number],
  wp: readonly [number, number],
): Mat3 {
  const rXYZ = xyToXYZ(r[0], r[1]);
  const gXYZ = xyToXYZ(g[0], g[1]);
  const bXYZ = xyToXYZ(b[0], b[1]);
  const wXYZ = xyToXYZ(wp[0], wp[1]);
  const prim: Mat3 = [
    [rXYZ[0], gXYZ[0], bXYZ[0]],
    [rXYZ[1], gXYZ[1], bXYZ[1]],
    [rXYZ[2], gXYZ[2], bXYZ[2]],
  ];
  const s = mulMatVec(invertMat3(prim), wXYZ);
  return [
    [normZero(rXYZ[0] * s[0]), normZero(gXYZ[0] * s[1]), normZero(bXYZ[0] * s[2])],
    [normZero(rXYZ[1] * s[0]), normZero(gXYZ[1] * s[1]), normZero(bXYZ[1] * s[2])],
    [normZero(rXYZ[2] * s[0]), normZero(gXYZ[2] * s[1]), normZero(bXYZ[2] * s[2])],
  ];
}

function triangleArea(
  a: readonly [number, number],
  b: readonly [number, number],
  c: readonly [number, number],
): number {
  return Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2;
}

const IDENTITY_MAT3: Mat3 = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

const BRADFORD: Mat3 = [
  [0.8951, 0.2664, -0.1614],
  [-0.7502, 1.7135, 0.0367],
  [0.0389, -0.0685, 1.0296],
];
const BRADFORD_INV = invertMat3(BRADFORD);

function buildBradfordMatrix(srcWp: "D65" | "D60", dstWp: "D65" | "D60"): Mat3 {
  if (srcWp === dstWp) return IDENTITY_MAT3;
  const srcXYZ = xyToXYZ(WHITE_POINTS[srcWp][0], WHITE_POINTS[srcWp][1]);
  const dstXYZ = xyToXYZ(WHITE_POINTS[dstWp][0], WHITE_POINTS[dstWp][1]);
  const srcCone = mulMatVec(BRADFORD, srcXYZ);
  const dstCone = mulMatVec(BRADFORD, dstXYZ);
  const diag: Mat3 = [
    [dstCone[0] / srcCone[0], 0, 0],
    [0, dstCone[1] / srcCone[1], 0],
    [0, 0, dstCone[2] / srcCone[2]],
  ];
  return mulMatMat(BRADFORD_INV, mulMatMat(diag, BRADFORD));
}

const BRADFORD_D60_TO_D65 = buildBradfordMatrix("D60", "D65");
const BRADFORD_D65_TO_D60 = buildBradfordMatrix("D65", "D60");

function makeGamutSpec(
  id: CstGamut,
  label: string,
  shortLabel: string,
  whitePoint: "D65" | "D60",
  r: readonly [number, number],
  g: readonly [number, number],
  b: readonly [number, number],
): CstGamutSpec {
  const toXyz = buildRgbToXyz(r, g, b, WHITE_POINTS[whitePoint]);
  return {
    id,
    label,
    shortLabel,
    whitePoint,
    r,
    g,
    b,
    area: triangleArea(r, g, b),
    toXyz,
    fromXyz: invertMat3(toXyz),
  };
}

export const CST_GAMUT_SPECS: Record<CstGamut, CstGamutSpec> = {
  arri_wg3: makeGamutSpec(
    "arri_wg3",
    "ARRI Wide Gamut 3 (D65)",
    "AWG3",
    "D65",
    [0.684, 0.313],
    [0.221, 0.848],
    [0.0861, -0.102],
  ),
  arri_wg4: makeGamutSpec(
    "arri_wg4",
    "ARRI Wide Gamut 4 (D65)",
    "AWG4",
    "D65",
    [0.7347, 0.2653],
    [0.1424, 0.8576],
    [0.0991, -0.0308],
  ),
  sgamut3_cine: makeGamutSpec(
    "sgamut3_cine",
    "Sony S-Gamut3.Cine (D65)",
    "S-Gamut3.C",
    "D65",
    [0.766, 0.275],
    [0.225, 0.8],
    [0.089, -0.087],
  ),
  red_wg: makeGamutSpec(
    "red_wg",
    "REDWideGamutRGB (D65)",
    "RWG",
    "D65",
    [0.780308, 0.304253],
    [0.121595, 1.493994],
    [0.095612, -0.084589],
  ),
  davinci_wg: makeGamutSpec(
    "davinci_wg",
    "DaVinci Wide Gamut (D65)",
    "DWG",
    "D65",
    [0.8, 0.313],
    [0.1682, 0.9877],
    [0.079, -0.1155],
  ),
  aces_ap1: makeGamutSpec(
    "aces_ap1",
    "ACES AP1 / ACEScg (D60)",
    "AP1",
    "D60",
    [0.713, 0.293],
    [0.165, 0.83],
    [0.128, 0.044],
  ),
  rec709: makeGamutSpec(
    "rec709",
    "Rec.709 (D65)",
    "Rec.709",
    "D65",
    [0.64, 0.33],
    [0.3, 0.6],
    [0.15, 0.06],
  ),
  display_p3: makeGamutSpec(
    "display_p3",
    "Display P3 (D65)",
    "P3",
    "D65",
    [0.68, 0.32],
    [0.265, 0.69],
    [0.15, 0.06],
  ),
  rec2020: makeGamutSpec(
    "rec2020",
    "Rec.2020 (D65)",
    "Rec.2020",
    "D65",
    [0.708, 0.292],
    [0.17, 0.797],
    [0.131, 0.046],
  ),
};

export function buildGamutConversionMatrix(src: CstGamut, dst: CstGamut): Mat3 {
  if (src === dst) return IDENTITY_MAT3;
  const s = CST_GAMUT_SPECS[src];
  const d = CST_GAMUT_SPECS[dst];
  if (s.whitePoint === d.whitePoint) {
    return mulMatMat(d.fromXyz, s.toXyz);
  }
  const adapt = s.whitePoint === "D60" ? BRADFORD_D60_TO_D65 : BRADFORD_D65_TO_D60;
  return mulMatMat(d.fromXyz, mulMatMat(adapt, s.toXyz));
}

// ---------------------------------------------------------------------------
// 6 Curated Cinema Workflow Presets
// ---------------------------------------------------------------------------

export const CST_PRESETS: readonly CstPresetDefinition[] = [
  {
    id: "arri_logc3_to_rec709",
    title: "ARRI LogC3→Rec.709 標準",
    summary: "AWG3 / LogC3 → DWG リニア → Rec.709（彩度保持）",
    params: {
      inputGamut: "arri_wg3",
      inputGamma: "arri_logc3",
      workingGamut: "davinci_wg",
      outputGamut: "rec709",
      outputGamma: "rec709",
      toneMapping: "davinci_sat_preserve",
      gamutCompression: "smooth_compress",
      peakNits: 100,
      exposureEv: 0,
      temperatureShift: 0,
      tintShift: 0,
      label: "ARRI LogC3→Rec.709 標準",
    },
  },
  {
    id: "sony_slog3_to_rec709",
    title: "Sony S-Log3→Rec.709",
    summary: "S-Gamut3.Cine / S-Log3 → DWG → Rec.709（輝度ロールオフ）",
    params: {
      inputGamut: "sgamut3_cine",
      inputGamma: "sony_slog3",
      workingGamut: "davinci_wg",
      outputGamut: "rec709",
      outputGamma: "rec709",
      toneMapping: "luminance_rolloff",
      gamutCompression: "smooth_compress",
      peakNits: 100,
      exposureEv: 0,
      temperatureShift: 0,
      tintShift: 0,
      label: "Sony S-Log3→Rec.709",
    },
  },
  {
    id: "red_log3g10_dwg_rec709",
    title: "RED Log3G10→DWG→Rec.709",
    summary: "REDWideGamut / Log3G10 → DWG → Rec.709（彩度保持）",
    params: {
      inputGamut: "red_wg",
      inputGamma: "red_log3g10",
      workingGamut: "davinci_wg",
      outputGamut: "rec709",
      outputGamma: "rec709",
      toneMapping: "davinci_sat_preserve",
      gamutCompression: "smooth_compress",
      peakNits: 100,
      exposureEv: 0,
      temperatureShift: 0,
      tintShift: 0,
      label: "RED Log3G10→DWG→Rec.709",
    },
  },
  {
    id: "acescct_p3_cinema",
    title: "ACEScct→Display P3 シネマ",
    summary: "AP1 (D60) → Display P3 (D65) / sRGB（ACES フィルム調）",
    params: {
      inputGamut: "aces_ap1",
      inputGamma: "acescct",
      workingGamut: "aces_ap1",
      outputGamut: "display_p3",
      outputGamma: "srgb",
      toneMapping: "aces_filmic",
      gamutCompression: "smooth_compress",
      peakNits: 100,
      exposureEv: 0,
      temperatureShift: 0,
      tintShift: 0,
      label: "ACEScct→Display P3 シネマ",
    },
  },
  {
    id: "slog3_to_hdr10_pq",
    title: "S-Log3→Rec.2020 HDR10 PQ",
    summary: "S-Gamut3.Cine → Rec.2020 / PQ ST 2084（1000 nits）",
    params: {
      inputGamut: "sgamut3_cine",
      inputGamma: "sony_slog3",
      workingGamut: "davinci_wg",
      outputGamut: "rec2020",
      outputGamma: "pq_st2084",
      toneMapping: "luminance_rolloff",
      gamutCompression: "smooth_compress",
      peakNits: 1000,
      exposureEv: 0,
      temperatureShift: 0,
      tintShift: 0,
      label: "S-Log3→Rec.2020 HDR10 PQ",
    },
  },
  {
    id: "vlog_highlight_rolloff",
    title: "V-Log→Rec.709 ハイライト保護",
    summary: "Rec.2020 格納 V-Log → DWG → Rec.709（ロールオフ保護）",
    params: {
      inputGamut: "rec2020",
      inputGamma: "panasonic_vlog",
      workingGamut: "davinci_wg",
      outputGamut: "rec709",
      outputGamma: "rec709",
      toneMapping: "luminance_rolloff",
      gamutCompression: "smooth_compress",
      peakNits: 100,
      exposureEv: 0,
      temperatureShift: 0,
      tintShift: 0,
      label: "V-Log→Rec.709 ハイライト保護",
    },
  },
];

export function createDefaultCstParams(): CstParams {
  return { ...CST_PRESETS[0].params };
}

export function cloneCstParams(params: CstParams): CstParams {
  return { ...params };
}

export function cstParamsEqual(a: CstParams, b: CstParams): boolean {
  return (
    a.inputGamut === b.inputGamut &&
    a.inputGamma === b.inputGamma &&
    a.workingGamut === b.workingGamut &&
    a.outputGamut === b.outputGamut &&
    a.outputGamma === b.outputGamma &&
    a.toneMapping === b.toneMapping &&
    a.gamutCompression === b.gamutCompression &&
    a.peakNits === b.peakNits &&
    a.exposureEv === b.exposureEv &&
    a.temperatureShift === b.temperatureShift &&
    a.tintShift === b.tintShift &&
    a.label === b.label
  );
}

export function detectMatchingCstPresetId(params: CstParams): CstPresetId | null {
  for (const preset of CST_PRESETS) {
    const p = preset.params;
    if (
      p.inputGamut === params.inputGamut &&
      p.inputGamma === params.inputGamma &&
      p.workingGamut === params.workingGamut &&
      p.outputGamut === params.outputGamut &&
      p.outputGamma === params.outputGamma &&
      p.toneMapping === params.toneMapping &&
      p.gamutCompression === params.gamutCompression &&
      p.peakNits === params.peakNits &&
      p.exposureEv === params.exposureEv &&
      p.temperatureShift === params.temperatureShift &&
      p.tintShift === params.tintShift
    ) {
      return preset.id;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Pipeline Evaluation: Tone Mapping & Gamut Compression
// ---------------------------------------------------------------------------

function applyWorkingGrade(
  rgb: Vec3,
  exposureEv: number,
  tempShift: number,
  tintShift: number,
): Vec3 {
  const evGain = 2 ** exposureEv;
  // Positive tempShift = warmer (more R, less B). Positive tintShift = magenta (less G, slightly more R/B).
  const t = tempShift / 100;
  const ti = tintShift / 100;
  const rGain = evGain * (1 + t * 0.25 + ti * 0.08);
  const gGain = evGain * (1 - ti * 0.18);
  const bGain = evGain * (1 - t * 0.25 + ti * 0.08);
  return [normZero(rgb[0] * rGain), normZero(rgb[1] * gGain), normZero(rgb[2] * bGain)];
}

function acesFilmicScalar(x: number, peakScale: number): number {
  const v = Math.max(0, x) / peakScale;
  const a = 2.51;
  const b = 0.03;
  const c = 2.43;
  const d = 0.59;
  const e = 0.14;
  return clampFinite(((v * (a * v + b)) / (v * (c * v + d) + e)) * peakScale, 0, peakScale, 0);
}

function applyToneMapping(rgb: Vec3, mode: CstToneMapping, peakNits: number): Vec3 {
  if (mode === "none") return rgb;
  // 100 nits -> peakScale 1.0, 1000 nits -> ~4.93 (relative to 203 nits diffuse white baseline)
  const peakScale = Math.max(1, peakNits / 100);
  const [r, g, b] = rgb;
  if (mode === "luminance_rolloff") {
    const lum = Math.max(0, 0.2126 * r + 0.7152 * g + 0.0722 * b);
    if (lum <= 1e-6) return rgb;
    const knee = peakScale * 0.65;
    let mappedLum = lum;
    if (lum > knee) {
      const over = lum - knee;
      const room = Math.max(1e-6, peakScale - knee);
      mappedLum = knee + (over * room) / (over + room);
    }
    const scale = mappedLum / lum;
    return [normZero(r * scale), normZero(g * scale), normZero(b * scale)];
  }
  if (mode === "davinci_sat_preserve") {
    const maxC = Math.max(r, g, b);
    if (maxC <= 1e-6) return rgb;
    // Soft Reinhard-style max-channel shoulder that preserves hue ratios better than per-channel clip
    const shoulder = peakScale * 0.75;
    let mappedMax = maxC;
    if (maxC > shoulder) {
      const over = maxC - shoulder;
      const room = Math.max(1e-6, peakScale - shoulder);
      mappedMax = shoulder + ((over * room) / (over + room)) * 0.96;
    }
    const scale = mappedMax / maxC;
    // Gentle highlight desaturation toward Rec.709-weighted luminance
    const lum = 0.2126 * r * scale + 0.7152 * g * scale + 0.0722 * b * scale;
    const desat = maxC > shoulder ? clampFinite((maxC - shoulder) / (maxC + 1.5), 0, 0.35, 0) : 0;
    return [
      normZero(r * scale * (1 - desat) + lum * desat),
      normZero(g * scale * (1 - desat) + lum * desat),
      normZero(b * scale * (1 - desat) + lum * desat),
    ];
  }
  // aces_filmic (per-channel filmic curve scaled by peak)
  return [
    normZero(acesFilmicScalar(r, peakScale)),
    normZero(acesFilmicScalar(g, peakScale)),
    normZero(acesFilmicScalar(b, peakScale)),
  ];
}

function applyGamutCompression(rgb: Vec3, mode: CstGamutCompression): Vec3 {
  if (mode === "none") return rgb;
  if (mode === "hard_clip") {
    return [
      clampFinite(rgb[0], 0, 1, 0),
      clampFinite(rgb[1], 0, 1, 0),
      clampFinite(rgb[2], 0, 1, 0),
    ];
  }
  // smooth_compress: ACES-inspired soft distance compression around achromatic axis
  const [r, g, b] = rgb;
  const ach = Math.max(r, g, b);
  if (ach <= 1e-6) {
    return [clampFinite(r, 0, 1, 0), clampFinite(g, 0, 1, 0), clampFinite(b, 0, 1, 0)];
  }
  const compressChannel = (c: number): number => {
    const d = (ach - c) / ach;
    const threshold = 0.78;
    const limit = 1.25;
    if (d <= threshold) return c;
    const s = (limit - threshold) / (1 - threshold);
    const over = d - threshold;
    const compressedD = threshold + (over * s) / (over + s);
    return ach - compressedD * ach;
  };
  return [
    clampFinite(compressChannel(r), 0, 1, 0),
    clampFinite(compressChannel(g), 0, 1, 0),
    clampFinite(compressChannel(b), 0, 1, 0),
  ];
}

export interface EvaluatedCstStageResult {
  readonly outputLinearPreCompress: Vec3;
  readonly outputLinearPostCompress: Vec3;
  readonly outputEncoded: Vec3;
}

export function evaluateColorSpaceTransformStages(
  inputEncoded: Vec3,
  params: CstParams,
): EvaluatedCstStageResult {
  const inLin: Vec3 = [
    decodeGamma(params.inputGamma, inputEncoded[0]),
    decodeGamma(params.inputGamma, inputEncoded[1]),
    decodeGamma(params.inputGamma, inputEncoded[2]),
  ];
  const mInToWork = buildGamutConversionMatrix(params.inputGamut, params.workingGamut);
  const workLin = mulMatVec(mInToWork, inLin);
  const graded = applyWorkingGrade(
    workLin,
    params.exposureEv,
    params.temperatureShift,
    params.tintShift,
  );
  const toneMapped = applyToneMapping(graded, params.toneMapping, params.peakNits);
  const mWorkToOut = buildGamutConversionMatrix(params.workingGamut, params.outputGamut);
  const outPre = mulMatVec(mWorkToOut, toneMapped);
  const outPost = applyGamutCompression(outPre, params.gamutCompression);
  const outEncoded: Vec3 = [
    encodeGamma(params.outputGamma, outPost[0]),
    encodeGamma(params.outputGamma, outPost[1]),
    encodeGamma(params.outputGamma, outPost[2]),
  ];
  return {
    outputLinearPreCompress: outPre,
    outputLinearPostCompress: outPost,
    outputEncoded: outEncoded,
  };
}

export function evaluateColorSpaceTransform(inputEncoded: Vec3, params: CstParams): Vec3 {
  return evaluateColorSpaceTransformStages(inputEncoded, params).outputEncoded;
}

// ---------------------------------------------------------------------------
// Quantitative Metrics & Curve Sampling
// ---------------------------------------------------------------------------

function buildWideGamutTestPatches(): readonly Vec3[] {
  const levels = [0.05, 0.35, 0.65, 0.95];
  const patches: Vec3[] = [];
  for (const b of levels) {
    for (const g of levels) {
      for (const r of levels) {
        patches.push([r, g, b]);
      }
    }
  }
  return patches;
}

const TEST_PATCHES_64 = buildWideGamutTestPatches();

export function computeCstMetrics(params: CstParams): CstMetrics {
  const midIn = encodeGamma(params.inputGamma, 0.18);
  const midOutVec = evaluateColorSpaceTransform([midIn, midIn, midIn], params);
  const midOut = normZero(midOutVec[0]);

  const linHi = Math.max(1e-6, decodeGamma(params.inputGamma, 0.98));
  const linLo = Math.max(1e-6, decodeGamma(params.inputGamma, 0.02));
  const dynamicRangeStops = clampFinite(Math.log2(linHi / linLo), 0, 30, 0);

  // Highlight rolloff headroom: fraction of [1.0, 4.0] linear range preserved above 18% gray after tone map
  const peakScale = Math.max(1, params.peakNits / 100);
  const hiTest1 = applyToneMapping([1, 1, 1], params.toneMapping, params.peakNits)[0];
  const hiTest4 = applyToneMapping([4, 4, 4], params.toneMapping, params.peakNits)[0];
  const rawHeadroom =
    params.toneMapping === "none"
      ? 100
      : clampFinite(
          ((hiTest4 - hiTest1) / Math.max(1e-6, hiTest4)) * 100 +
            (peakScale > 1 ? Math.log10(peakScale) * 28 : 0),
          0,
          100,
          0,
        );

  let preClipCount = 0;
  let postClipCount = 0;
  let satRatioSum = 0;
  let satSampleCount = 0;

  for (const patch of TEST_PATCHES_64) {
    const stage = evaluateColorSpaceTransformStages(patch, params);
    const pre = stage.outputLinearPreCompress;
    const post = stage.outputLinearPostCompress;
    if (
      pre[0] < -1e-4 ||
      pre[0] > 1 + 1e-4 ||
      pre[1] < -1e-4 ||
      pre[1] > 1 + 1e-4 ||
      pre[2] < -1e-4 ||
      pre[2] > 1 + 1e-4
    ) {
      preClipCount += 1;
    }
    if (
      post[0] < -1e-4 ||
      post[0] > 1 + 1e-4 ||
      post[1] < -1e-4 ||
      post[1] > 1 + 1e-4 ||
      post[2] < -1e-4 ||
      post[2] > 1 + 1e-4
    ) {
      postClipCount += 1;
    }
    const satPre = Math.max(pre[0], pre[1], pre[2]) - Math.min(pre[0], pre[1], pre[2]);
    if (satPre > 1e-4) {
      const clampedPost: Vec3 = [
        clampFinite(post[0], 0, 1, 0),
        clampFinite(post[1], 0, 1, 0),
        clampFinite(post[2], 0, 1, 0),
      ];
      const satPost =
        Math.max(clampedPost[0], clampedPost[1], clampedPost[2]) -
        Math.min(clampedPost[0], clampedPost[1], clampedPost[2]);
      satRatioSum += clampFinite(satPost / satPre, 0, 1, 0);
      satSampleCount += 1;
    }
  }

  const inArea = CST_GAMUT_SPECS[params.inputGamut].area;
  const outArea = CST_GAMUT_SPECS[params.outputGamut].area;
  const gamutCoverageRatioPct = roundFixed((inArea / Math.max(1e-9, outArea)) * 100, 2);

  const usesBradfordAdaptation =
    CST_GAMUT_SPECS[params.inputGamut].whitePoint !==
      CST_GAMUT_SPECS[params.workingGamut].whitePoint ||
    CST_GAMUT_SPECS[params.workingGamut].whitePoint !==
      CST_GAMUT_SPECS[params.outputGamut].whitePoint;

  return {
    middleGrayInputCode: roundFixed(midIn, 4),
    middleGrayOutputCode: roundFixed(midOut, 4),
    dynamicRangeStops: roundFixed(dynamicRangeStops, 2),
    highlightRolloffHeadroomPct: roundFixed(rawHeadroom, 1),
    outOfGamutClipRatePct: roundFixed((preClipCount / TEST_PATCHES_64.length) * 100, 1),
    postCompressClipRatePct: roundFixed((postClipCount / TEST_PATCHES_64.length) * 100, 1),
    gamutCoverageRatioPct,
    maxSaturationRetentionPct:
      satSampleCount > 0 ? roundFixed((satRatioSum / satSampleCount) * 100, 1) : 100,
    usesBradfordAdaptation,
  };
}

export function sampleTransferCurve(params: CstParams, steps = 33): readonly CstCurvePoint[] {
  const safeSteps = Math.max(2, Math.min(129, Math.floor(steps)));
  const points: CstCurvePoint[] = [];
  for (let i = 0; i < safeSteps; i += 1) {
    const t = i / (safeSteps - 1);
    const out = evaluateColorSpaceTransform([t, t, t], params)[0];
    points.push({
      inputCode: roundFixed(t, 4),
      outputCode: clampFinite(out, 0, 1, 0),
    });
  }
  return points;
}

// ---------------------------------------------------------------------------
// Strict O(N) JSON Pre-Scanner (UTF-8 bytes, depth, nodes, control chars, dup keys, polluted keys)
// ---------------------------------------------------------------------------

const FORBIDDEN_JSON_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "hasOwnProperty",
  "valueOf",
  "__quarantined",
]);

const textEncoder = new TextEncoder();

export function utf8ByteLength(str: string): number {
  return textEncoder.encode(str).byteLength;
}

export function isStrictJsonKeyForbidden(key: string): boolean {
  return FORBIDDEN_JSON_KEYS.has(key);
}

export interface StrictJsonScanResult {
  readonly ok: boolean;
  readonly error: string | null;
  readonly nodeCount: number;
  readonly maxDepth: number;
}

export function scanStrictJson(
  raw: string,
  limits: {
    readonly maxBytes: number;
    readonly maxNodes: number;
    readonly maxDepth: number;
    readonly forbidReservedKeys?: boolean;
  } = {
    maxBytes: MAX_CST_PACK_BYTES,
    maxNodes: MAX_CST_PACK_NODES,
    maxDepth: MAX_CST_JSON_DEPTH,
    forbidReservedKeys: true,
  },
): StrictJsonScanResult {
  if (typeof raw !== "string") {
    return { ok: false, error: "JSON 入力が文字列ではありません", nodeCount: 0, maxDepth: 0 };
  }
  const bytes = utf8ByteLength(raw);
  if (bytes === 0) {
    return { ok: false, error: "JSON が空です", nodeCount: 0, maxDepth: 0 };
  }
  if (bytes > limits.maxBytes) {
    return {
      ok: false,
      error: `JSON サイズ上限（${limits.maxBytes.toLocaleString("en-US")} B）を超えています`,
      nodeCount: 0,
      maxDepth: 0,
    };
  }
  if (raw.charCodeAt(0) === 0xfeff) {
    return { ok: false, error: "先頭 BOM 付き JSON は拒否されました", nodeCount: 0, maxDepth: 0 };
  }

  let idx = 0;
  let nodes = 0;
  let maxDepth = 0;
  const len = raw.length;
  const forbidKeys = limits.forbidReservedKeys !== false;

  const skipWs = (): void => {
    while (idx < len) {
      const ch = raw.charCodeAt(idx);
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) idx += 1;
      else break;
    }
  };

  const fail = (error: string): never => {
    throw new Error(error);
  };

  const parseString = (isKey: boolean): string => {
    if (raw.charCodeAt(idx) !== 0x22) fail("文字列の開始引用符がありません");
    idx += 1;
    let out = "";
    while (idx < len) {
      const ch = raw.charCodeAt(idx);
      if (ch === 0x22) {
        idx += 1;
        return out;
      }
      if (ch <= 0x1f || (ch >= 0x7f && ch <= 0x9f) || ch === 0xfeff) {
        fail(
          isKey ? "オブジェクトキーに制御文字が含まれています" : "文字列に制御文字が含まれています",
        );
      }
      if (ch >= 0xd800 && ch <= 0xdbff) {
        const next = idx + 1 < len ? raw.charCodeAt(idx + 1) : 0;
        if (next < 0xdc00 || next > 0xdfff) fail("孤立上位サロゲートが含まれています");
        out += raw.slice(idx, idx + 2);
        idx += 2;
        continue;
      }
      if (ch >= 0xdc00 && ch <= 0xdfff) {
        fail("孤立下位サロゲートが含まれています");
      }
      if (ch === 0x5c) {
        idx += 1;
        if (idx >= len) fail("不完全なエスケープシーケンスです");
        const esc = raw.charCodeAt(idx);
        if (esc === 0x22) {
          out += '"';
          idx += 1;
        } else if (esc === 0x5c) {
          out += "\\";
          idx += 1;
        } else if (esc === 0x2f) {
          out += "/";
          idx += 1;
        } else if (esc === 0x62 || esc === 0x66 || esc === 0x6e || esc === 0x72 || esc === 0x74) {
          // Reject short control escapes (\b, \f, \n, \r, \t) in keys & strictly in values
          fail("制御文字エスケープは許可されていません");
        } else if (esc === 0x75) {
          const hex = raw.slice(idx + 1, idx + 5);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail("不正な Unicode エスケープです");
          const code = Number.parseInt(hex, 16);
          if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0xfeff) {
            fail("制御文字または BOM エスケープは許可されていません");
          }
          if (code >= 0xd800 && code <= 0xdbff) {
            if (raw.slice(idx + 5, idx + 7) !== "\\u") fail("孤立上位サロゲートエスケープです");
            const hex2 = raw.slice(idx + 7, idx + 11);
            if (!/^[0-9a-fA-F]{4}$/.test(hex2)) fail("不正な下位サロゲートエスケープです");
            const code2 = Number.parseInt(hex2, 16);
            if (code2 < 0xdc00 || code2 > 0xdfff) fail("不正なサロゲートペアです");
            out += String.fromCharCode(code, code2);
            idx += 11;
          } else if (code >= 0xdc00 && code <= 0xdfff) {
            fail("孤立下位サロゲートエスケープです");
          } else {
            out += String.fromCharCode(code);
            idx += 5;
          }
        } else {
          fail("未対応のエスケープ文字です");
        }
        continue;
      }
      out += raw[idx];
      idx += 1;
    }
    return fail("文字列が閉じられていません");
  };

  const parseNumber = (): void => {
    const start = idx;
    if (raw.charCodeAt(idx) === 0x2d) idx += 1;
    if (idx >= len) fail("数値が不正です");
    const first = raw.charCodeAt(idx);
    if (first === 0x30) {
      idx += 1;
      const next = idx < len ? raw.charCodeAt(idx) : 0;
      if (next >= 0x30 && next <= 0x39) fail("先頭ゼロ数値は許可されていません");
    } else if (first >= 0x31 && first <= 0x39) {
      while (idx < len && raw.charCodeAt(idx) >= 0x30 && raw.charCodeAt(idx) <= 0x39) idx += 1;
    } else {
      fail("数値トークンが不正です");
    }
    if (idx < len && raw.charCodeAt(idx) === 0x2e) {
      idx += 1;
      const fracStart = idx;
      while (idx < len && raw.charCodeAt(idx) >= 0x30 && raw.charCodeAt(idx) <= 0x39) idx += 1;
      if (idx === fracStart) fail("小数部が空です");
    }
    if (idx < len && (raw.charCodeAt(idx) === 0x65 || raw.charCodeAt(idx) === 0x45)) {
      idx += 1;
      if (idx < len && (raw.charCodeAt(idx) === 0x2b || raw.charCodeAt(idx) === 0x2d)) idx += 1;
      const expStart = idx;
      while (idx < len && raw.charCodeAt(idx) >= 0x30 && raw.charCodeAt(idx) <= 0x39) idx += 1;
      if (idx === expStart) fail("指数部が空です");
    }
    const numStr = raw.slice(start, idx);
    const num = Number(numStr);
    if (!Number.isFinite(num)) fail("数値が有限範囲外（オーバーフロー）です");
  };

  const parseValue = (depth: number): void => {
    nodes += 1;
    if (nodes > limits.maxNodes) {
      fail(`JSON ノード数上限（${limits.maxNodes}）を超えています`);
    }
    skipWs();
    if (idx >= len) fail("予期しない JSON 終端です");
    const ch = raw.charCodeAt(idx);
    if (ch === 0x7b) {
      const nextDepth = depth + 1;
      if (nextDepth > limits.maxDepth) {
        fail(`JSON ネスト深さ上限（${limits.maxDepth}）を超えています`);
      }
      if (nextDepth > maxDepth) maxDepth = nextDepth;
      idx += 1;
      skipWs();
      const seenKeys = new Set<string>();
      if (idx < len && raw.charCodeAt(idx) === 0x7d) {
        idx += 1;
        return;
      }
      while (true) {
        skipWs();
        if (raw.charCodeAt(idx) !== 0x22) fail("オブジェクトキーまたは末尾カンマが不正です");
        const key = parseString(true);
        if (forbidKeys && FORBIDDEN_JSON_KEYS.has(key)) {
          fail(`禁止された予約キー "${key}" が含まれています`);
        }
        if (seenKeys.has(key)) fail("重複オブジェクトキーが含まれています");
        seenKeys.add(key);
        skipWs();
        if (raw.charCodeAt(idx) !== 0x3a) fail("キーの後にコロンがありません");
        idx += 1;
        parseValue(nextDepth);
        skipWs();
        const sep = raw.charCodeAt(idx);
        if (sep === 0x2c) {
          idx += 1;
          continue;
        }
        if (sep === 0x7d) {
          idx += 1;
          break;
        }
        fail("オブジェクト構文が不正です");
      }
      return;
    }
    if (ch === 0x5b) {
      const nextDepth = depth + 1;
      if (nextDepth > limits.maxDepth) {
        fail(`JSON ネスト深さ上限（${limits.maxDepth}）を超えています`);
      }
      if (nextDepth > maxDepth) maxDepth = nextDepth;
      idx += 1;
      skipWs();
      if (idx < len && raw.charCodeAt(idx) === 0x5d) {
        idx += 1;
        return;
      }
      while (true) {
        parseValue(nextDepth);
        skipWs();
        const sep = raw.charCodeAt(idx);
        if (sep === 0x2c) {
          idx += 1;
          continue;
        }
        if (sep === 0x5d) {
          idx += 1;
          break;
        }
        fail("配列構文が不正です");
      }
      return;
    }
    if (ch === 0x22) {
      parseString(false);
      return;
    }
    if (ch === 0x2d || (ch >= 0x30 && ch <= 0x39)) {
      parseNumber();
      return;
    }
    if (raw.startsWith("true", idx)) {
      idx += 4;
      return;
    }
    if (raw.startsWith("false", idx)) {
      idx += 5;
      return;
    }
    if (raw.startsWith("null", idx)) {
      idx += 4;
      return;
    }
    fail("不正な JSON トークンが含まれています");
  };

  try {
    parseValue(0);
    skipWs();
    if (idx !== len) fail("JSON 末尾に余剰データがあります");
    return { ok: true, error: null, nodeCount: nodes, maxDepth };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "JSON 検証に失敗しました",
      nodeCount: nodes,
      maxDepth,
    };
  }
}

// ---------------------------------------------------------------------------
// Semantic Validation
// ---------------------------------------------------------------------------

const INPUT_GAMMA_SET = new Set<string>(CST_INPUT_GAMMAS);
const OUTPUT_GAMMA_SET = new Set<string>(CST_OUTPUT_GAMMAS);
const GAMUT_SET = new Set<string>(CST_GAMUTS);
const TONE_MAP_SET = new Set<string>(CST_TONE_MAPPINGS);
const GAMUT_COMP_SET = new Set<string>(CST_GAMUT_COMPRESSIONS);

const ALLOWED_PARAMS_KEYS = new Set([
  "inputGamut",
  "inputGamma",
  "workingGamut",
  "outputGamut",
  "outputGamma",
  "toneMapping",
  "gamutCompression",
  "peakNits",
  "exposureEv",
  "temperatureShift",
  "tintShift",
  "label",
]);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function validateFiniteRange(
  value: unknown,
  min: number,
  max: number,
  fieldLabel: string,
): { ok: true; value: number } | { ok: false; error: string } {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return { ok: false, error: `${fieldLabel}は有限数値で指定してください` };
  }
  if (value < min || value > max) {
    return { ok: false, error: `${fieldLabel}は ${min}〜${max} の範囲で指定してください` };
  }
  return { ok: true, value: normZero(value) };
}

export function validateCstParams(
  raw: unknown,
): { ok: true; params: CstParams } | { ok: false; error: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, error: "色空間変換パラメータはオブジェクトである必要があります" };
  }
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_PARAMS_KEYS.has(key)) {
      return { ok: false, error: `未知のパラメータキー "${key}" が含まれています` };
    }
  }
  for (const reqKey of ALLOWED_PARAMS_KEYS) {
    if (!Object.hasOwn(raw, reqKey)) {
      return { ok: false, error: `必須パラメータ "${reqKey}" が不足しています` };
    }
  }

  if (typeof raw.inputGamut !== "string" || !GAMUT_SET.has(raw.inputGamut)) {
    return { ok: false, error: "入力色域の値が不正です" };
  }
  if (typeof raw.inputGamma !== "string" || !INPUT_GAMMA_SET.has(raw.inputGamma)) {
    return { ok: false, error: "入力ガンマの値が不正です" };
  }
  if (typeof raw.workingGamut !== "string" || !GAMUT_SET.has(raw.workingGamut)) {
    return { ok: false, error: "作業色域の値が不正です" };
  }
  if (typeof raw.outputGamut !== "string" || !GAMUT_SET.has(raw.outputGamut)) {
    return { ok: false, error: "出力色域の値が不正です" };
  }
  if (typeof raw.outputGamma !== "string" || !OUTPUT_GAMMA_SET.has(raw.outputGamma)) {
    return { ok: false, error: "出力ガンマの値が許容集合（6種）外です" };
  }
  if (typeof raw.toneMapping !== "string" || !TONE_MAP_SET.has(raw.toneMapping)) {
    return { ok: false, error: "トーンマッピング方式が不正です" };
  }
  if (typeof raw.gamutCompression !== "string" || !GAMUT_COMP_SET.has(raw.gamutCompression)) {
    return { ok: false, error: "色域圧縮方式が不正です" };
  }

  const peakNits = validateFiniteRange(raw.peakNits, 100, 10_000, "ピーク輝度");
  if (!peakNits.ok) return peakNits;
  const exposureEv = validateFiniteRange(raw.exposureEv, -4, 4, "露出 (EV)");
  if (!exposureEv.ok) return exposureEv;
  const temperatureShift = validateFiniteRange(raw.temperatureShift, -100, 100, "色温度シフト");
  if (!temperatureShift.ok) return temperatureShift;
  const tintShift = validateFiniteRange(raw.tintShift, -100, 100, "ティントシフト");
  if (!tintShift.ok) return tintShift;
  const label = validateCstLabel(raw.label);
  if (!label.ok) return label;

  return {
    ok: true,
    params: {
      inputGamut: raw.inputGamut as CstGamut,
      inputGamma: raw.inputGamma as CstInputGamma,
      workingGamut: raw.workingGamut as CstGamut,
      outputGamut: raw.outputGamut as CstGamut,
      outputGamma: raw.outputGamma as CstOutputGamma,
      toneMapping: raw.toneMapping as CstToneMapping,
      gamutCompression: raw.gamutCompression as CstGamutCompression,
      peakNits: peakNits.value,
      exposureEv: exposureEv.value,
      temperatureShift: temperatureShift.value,
      tintShift: tintShift.value,
      label: label.value,
    },
  };
}

// ---------------------------------------------------------------------------
// Export Sanitizers & 5 Export Formats (.cube / JSON / CSV / Markdown / SVG)
// ---------------------------------------------------------------------------

// Single-pass regex protecting leading https?:// URLs while stripping local paths (keeping later v1.0 / 1/2)
const PATH_SANITIZE_RE =
  /(https?:\/\/[^\s"'<>]+)|(?:file:\/\/(?:localhost)?\/[^\s"'<>]*|\/(?:Users|home)\/[^\s"'<>]*|[A-Za-z]:[\\/][^\s"'<>]*)/gi;

export function stripLocalPaths(raw: string): string {
  return raw.replace(PATH_SANITIZE_RE, (_match, httpUrl: string | undefined) => {
    if (httpUrl) return httpUrl;
    return "[path-redacted]";
  });
}

function sanitizeCubeTitle(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0xfeff) continue;
    const ch = raw[i];
    if (ch === '"') out += "'";
    else out += ch;
  }
  const clean = stripLocalPaths(out).trim();
  return clean.length > 0 ? clean.slice(0, MAX_CST_LABEL_UNITS) : "Shitateya CST LUT";
}

function formatFixedNoExp(value: number): string {
  const clamped = clampFinite(value, 0, 1, 0);
  return normZero(clamped).toFixed(6);
}

/**
 * Generates an Adobe / DaVinci Resolve compatible 17^3 3D LUT in `.cube` format.
 * Loop order: R fastest -> G -> B (for b -> for g -> for r).
 */
export function exportCstCubeLut(params: CstParams, size = 17): string {
  const safeSize = Math.max(2, Math.min(33, Math.floor(size)));
  const title = sanitizeCubeTitle(params.label || "Shitateya CST LUT");
  const lines: string[] = [
    CST_CUBE_PREVIEW_COMMENT,
    `TITLE "${title}"`,
    `LUT_3D_SIZE ${safeSize}`,
    "DOMAIN_MIN 0 0 0",
    "DOMAIN_MAX 1 1 1",
  ];
  const denom = safeSize - 1;
  for (let bi = 0; bi < safeSize; bi += 1) {
    const b = bi / denom;
    for (let gi = 0; gi < safeSize; gi += 1) {
      const g = gi / denom;
      for (let ri = 0; ri < safeSize; ri += 1) {
        const r = ri / denom;
        const out = evaluateColorSpaceTransform([r, g, b], params);
        lines.push(
          `${formatFixedNoExp(out[0])} ${formatFixedNoExp(out[1])} ${formatFixedNoExp(out[2])}`,
        );
      }
    }
  }
  return `${lines.join("\n")}\n`;
}

export function exportCstJson(params: CstParams, scopeKey?: string): string {
  const payload = {
    format: CST_PACK_FORMAT,
    version: CST_PACK_VERSION,
    previewNotice: CST_PREVIEW_NOTICE,
    scopeKey: scopeKey ? stripLocalPaths(scopeKey).slice(0, 128) : "__default__",
    params: cloneCstParams(params),
  };
  return JSON.stringify(payload, null, 2);
}

// CSV sanitizer: single BOM prefix, strip inline U+FEFF, skip invisible leading spaces
// (NOT \t / \r — those ARE formula triggers!), keep pure negative numbers, single-pass local path redaction.
const PURE_NUMBER_RE = /^-\d+(?:\.\d+)?$/;

function isCsvInvisibleLeadingCode(code: number): boolean {
  if (code === 0x09 || code === 0x0d) return false; // \t and \r are formula triggers, never skip
  return (
    code <= 0x20 ||
    code === 0xa0 ||
    code === 0x1680 ||
    code === 0x180e ||
    (code >= 0x2000 && code <= 0x200f) ||
    (code >= 0x2028 && code <= 0x202f) ||
    code === 0x205f ||
    (code >= 0x2060 && code <= 0x2064) ||
    code === 0x3000
  );
}

function stripCsvLeadingInvisible(str: string): string {
  let start = 0;
  while (start < str.length && isCsvInvisibleLeadingCode(str.charCodeAt(start))) {
    start += 1;
  }
  return str.slice(start);
}

export function sanitizeCsvCell(raw: string): string {
  const stripped = stripLocalPaths(raw).replace(/\uFEFF/g, "");
  const trimmedLead = stripCsvLeadingInvisible(stripped);
  const first = trimmedLead.charAt(0);
  const needsFormulaPrefix =
    first === "=" ||
    first === "+" ||
    first === "@" ||
    first === "\t" ||
    first === "\r" ||
    (first === "-" && !PURE_NUMBER_RE.test(trimmedLead.trim()));
  const guarded = needsFormulaPrefix ? `'${stripped}` : stripped;
  if (/[",\r\n]/.test(guarded)) {
    return `"${guarded.replace(/"/g, '""')}"`;
  }
  return guarded;
}

export function exportCstCsv(params: CstParams): string {
  const metrics = computeCstMetrics(params);
  const rows: string[][] = [
    ["項目", "値", "注記"],
    ["前提", CST_PREVIEW_NOTICE, ""],
    ["ラベル", params.label || "（未設定）", ""],
    ["入力色域", CST_GAMUT_SPECS[params.inputGamut].label, params.inputGamut],
    ["入力ガンマ", CST_INPUT_GAMMA_LABELS[params.inputGamma], params.inputGamma],
    ["作業色域", CST_GAMUT_SPECS[params.workingGamut].label, "リニア固定"],
    ["出力色域", CST_GAMUT_SPECS[params.outputGamut].label, params.outputGamut],
    ["出力ガンマ", CST_OUTPUT_GAMMA_LABELS[params.outputGamma], params.outputGamma],
    ["トーンマッピング", CST_TONE_MAPPING_LABELS[params.toneMapping], params.toneMapping],
    ["色域圧縮", CST_GAMUT_COMPRESSION_LABELS[params.gamutCompression], params.gamutCompression],
    ["ピーク輝度 (nits)", formatFiniteOrDash(params.peakNits, 0), "100..10000"],
    ["露出 (EV)", formatFiniteOrDash(params.exposureEv, 2), "-4..+4"],
    ["色温度シフト", formatFiniteOrDash(params.temperatureShift, 1), "-100..+100"],
    ["ティントシフト", formatFiniteOrDash(params.tintShift, 1), "-100..+100"],
    ["18%グレー入力コード", formatFiniteOrDash(metrics.middleGrayInputCode, 4), ""],
    ["18%グレー出力コード", formatFiniteOrDash(metrics.middleGrayOutputCode, 4), ""],
    ["ダイナミックレンジ (stops)", formatFiniteOrDash(metrics.dynamicRangeStops, 2), ""],
    ["ハイライト余裕率 (%)", formatFiniteOrDash(metrics.highlightRolloffHeadroomPct, 1), ""],
    [
      "色域外クリッピング率・圧縮前 (%)",
      formatFiniteOrDash(metrics.outOfGamutClipRatePct, 1),
      "64パッチ",
    ],
    [
      "色域外クリッピング率・圧縮後 (%)",
      formatFiniteOrDash(metrics.postCompressClipRatePct, 1),
      "64パッチ",
    ],
    [
      "色域カバレッジ比 (%)",
      formatFiniteOrDash(metrics.gamutCoverageRatioPct, 2),
      "入力面積/出力面積",
    ],
    ["最大彩度保持率 (%)", formatFiniteOrDash(metrics.maxSaturationRetentionPct, 1), ""],
  ];
  const body = rows.map((row) => row.map(sanitizeCsvCell).join(",")).join("\n");
  return `\uFEFF${body}\n`;
}

// Markdown sanitizer: strip paths -> decode/strip invisible chars & HTML refs -> block dangerous schemes (bounded) -> single-pass escape
function isMdInvisibleCode(code: number): boolean {
  return (
    code <= 0x1f ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x00a0 ||
    code === 0x00ad ||
    code === 0x034f ||
    code === 0x1680 ||
    code === 0x180e ||
    (code >= 0x200b && code <= 0x200f) ||
    (code >= 0x202a && code <= 0x202f) ||
    code === 0x205f ||
    (code >= 0x2060 && code <= 0x2064) ||
    code === 0xfeff
  );
}

function stripMdInvisibles(str: string): string {
  let out = "";
  for (let i = 0; i < str.length; i += 1) {
    if (!isMdInvisibleCode(str.charCodeAt(i))) out += str[i];
  }
  return out;
}

const NAMED_ENTITY_MAP: Record<string, string> = {
  colon: ":",
  tab: "\t",
  newline: "\n",
  nbsp: "\u00a0",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};
const HTML_ENTITY_RE = /&(?:#(\d{1,7})|#x([0-9a-fA-F]{1,6})|([a-zA-Z]{2,10}));?/g;
const DANGEROUS_SCHEME_TEST_RE = /(?:javascript|vbscript|data|file)\s*:/i;
const DANGEROUS_SCHEME_REPLACE_RE = /(?:javascript|vbscript|data|file)\s*:/gi;
const MD_ESCAPE_RE = /[\\|<>[\]()_`*]/g;

function decodeHtmlEntitiesForCheck(str: string): string {
  return str.replace(
    HTML_ENTITY_RE,
    (full, dec: string | undefined, hex: string | undefined, name: string | undefined) => {
      if (dec) {
        const code = Number.parseInt(dec, 10);
        if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff)
          return String.fromCodePoint(code);
      }
      if (hex) {
        const code = Number.parseInt(hex, 16);
        if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff)
          return String.fromCodePoint(code);
      }
      if (name) {
        const mapped = NAMED_ENTITY_MAP[name.toLowerCase()];
        if (mapped !== undefined) return mapped;
      }
      return full;
    },
  );
}

export function sanitizeMarkdownCell(raw: string): string {
  let s = stripLocalPaths(raw).replace(/[\r\n]+/g, " ");
  // Decode entities + strip invisibles + neutralize dangerous schemes in bounded loop (max 8 passes)
  let blockedHit = false;
  let converged = false;
  for (let pass = 0; pass < 8; pass += 1) {
    const normalized = stripMdInvisibles(decodeHtmlEntitiesForCheck(s));
    if (DANGEROUS_SCHEME_TEST_RE.test(normalized)) {
      blockedHit = true;
      s = normalized.replace(DANGEROUS_SCHEME_REPLACE_RE, "[blocked]:");
      continue;
    }
    if (normalized === s) {
      converged = true;
      break;
    }
    s = normalized;
  }
  if (!converged) {
    // Fail-closed when bounded normalization did not converge within 8 passes.
    return "[blocked]";
  }
  const finalCheck = stripMdInvisibles(decodeHtmlEntitiesForCheck(s));
  if (DANGEROUS_SCHEME_TEST_RE.test(finalCheck)) {
    return "[blocked]";
  }
  const clean = stripMdInvisibles(s);
  if (blockedHit) {
    return clean.replace(/\[blocked\]:/g, "[blocked]").replace(MD_ESCAPE_RE, (ch) => `\\${ch}`);
  }
  return clean.replace(MD_ESCAPE_RE, (ch) => `\\${ch}`);
}

export function exportCstMarkdown(params: CstParams): string {
  const metrics = computeCstMetrics(params);
  const title = sanitizeMarkdownCell(params.label || "色空間変換設定");
  const lines = [
    `# 色空間変換（CST）仕様レポート: ${title}`,
    "",
    `> ${CST_PREVIEW_NOTICE}`,
    "",
    "| 項目 | 値 |",
    "| :--- | :--- |",
    `| 入力色域 | ${sanitizeMarkdownCell(CST_GAMUT_SPECS[params.inputGamut].label)} |`,
    `| 入力ガンマ | ${sanitizeMarkdownCell(CST_INPUT_GAMMA_LABELS[params.inputGamma])} |`,
    `| 作業色域 | ${sanitizeMarkdownCell(CST_GAMUT_SPECS[params.workingGamut].label)}（リニア固定） |`,
    `| 出力色域 | ${sanitizeMarkdownCell(CST_GAMUT_SPECS[params.outputGamut].label)} |`,
    `| 出力ガンマ | ${sanitizeMarkdownCell(CST_OUTPUT_GAMMA_LABELS[params.outputGamma])} |`,
    `| トーンマッピング | ${sanitizeMarkdownCell(CST_TONE_MAPPING_LABELS[params.toneMapping])} |`,
    `| 色域圧縮 | ${sanitizeMarkdownCell(CST_GAMUT_COMPRESSION_LABELS[params.gamutCompression])} |`,
    `| ピーク輝度 (nits) | ${formatFiniteOrDash(params.peakNits, 0)} |`,
    `| 露出 (EV) | ${formatFiniteOrDash(params.exposureEv, 2)} |`,
    `| 色温度 / ティント | ${formatFiniteOrDash(params.temperatureShift, 1)} / ${formatFiniteOrDash(params.tintShift, 1)} |`,
    `| 18% ミドルグレー (入力→出力) | ${formatFiniteOrDash(metrics.middleGrayInputCode, 4)} → ${formatFiniteOrDash(metrics.middleGrayOutputCode, 4)} |`,
    `| ダイナミックレンジ | ${formatFiniteOrDash(metrics.dynamicRangeStops, 2)} stops |`,
    `| ハイライト余裕率 | ${formatFiniteOrDash(metrics.highlightRolloffHeadroomPct, 1)}% |`,
    `| 色域外クリップ率（前 / 後） | ${formatFiniteOrDash(metrics.outOfGamutClipRatePct, 1)}% / ${formatFiniteOrDash(metrics.postCompressClipRatePct, 1)}% |`,
    `| 色域カバレッジ比（入力/出力） | ${formatFiniteOrDash(metrics.gamutCoverageRatioPct, 2)}% |`,
    `| 最大彩度保持率 | ${formatFiniteOrDash(metrics.maxSaturationRetentionPct, 1)}% |`,
    "",
  ];
  return lines.join("\n");
}

function escapeXml(raw: string): string {
  let cleaned = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (
      code === 0x09 ||
      code === 0x0a ||
      code === 0x0d ||
      (code >= 0x20 && code !== 0x7f && code !== 0xfeff)
    ) {
      cleaned += raw[i];
    }
  }
  return stripLocalPaths(cleaned)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function cieTrianglePath(spec: CstGamutSpec, x0: number, y0: number, size: number): string {
  // Map CIE xy (x: 0..0.85, y: 0..0.95) into SVG box, inverting Y axis
  const mapX = (x: number) =>
    clampFinite(x0 + ((x + 0.02) / 0.88) * size, x0, x0 + size, x0).toFixed(1);
  const mapY = (y: number) =>
    clampFinite(y0 + size - ((y + 0.14) / 1.12) * size, y0, y0 + size, y0).toFixed(1);
  return `${mapX(spec.r[0])},${mapY(spec.r[1])} ${mapX(spec.g[0])},${mapY(spec.g[1])} ${mapX(spec.b[0])},${mapY(spec.b[1])}`;
}

/**
 * Standalone SVG report with fully resolved HEX colors (zero `var(--...)`, zero external refs,
 * high-contrast dark studio background for clear standalone rendering).
 */
export function exportCstSvg(params: CstParams): string {
  const curve = sampleTransferCurve(params, 33);
  const metrics = computeCstMetrics(params);
  const title = escapeXml(params.label || "色空間変換スタジオ");
  const w = 720;
  const h = 340;
  // Gamma curve plot region
  const cx = 40;
  const cy = 54;
  const cw = 280;
  const ch = 220;
  const curvePts = curve
    .map(
      (pt) =>
        `${(cx + pt.inputCode * cw).toFixed(1)},${(cy + (1 - pt.outputCode) * ch).toFixed(1)}`,
    )
    .join(" ");
  const midInX = (cx + metrics.middleGrayInputCode * cw).toFixed(1);
  const midOutY = (cy + (1 - clampFinite(metrics.middleGrayOutputCode, 0, 1, 0)) * ch).toFixed(1);

  // CIE triangle region
  const tx = 380;
  const ty = 54;
  const ts = 220;
  const inPoly = cieTrianglePath(CST_GAMUT_SPECS[params.inputGamut], tx, ty, ts);
  const workPoly = cieTrianglePath(CST_GAMUT_SPECS[params.workingGamut], tx, ty, ts);
  const outPoly = cieTrianglePath(CST_GAMUT_SPECS[params.outputGamut], tx, ty, ts);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`,
    `<rect x="0" y="0" width="${w}" height="${h}" fill="#141518"/>`,
    `<text x="24" y="30" fill="#e6e8ec" font-size="14" font-family="sans-serif" font-weight="700">CST: ${title}</text>`,
    `<text x="${cx}" y="46" fill="#b0b6c2" font-size="11" font-family="sans-serif">入出力ガンマ曲線 (18% グレー基準線)</text>`,
    `<rect x="${cx}" y="${cy}" width="${cw}" height="${ch}" fill="#1e2024" stroke="#343841" stroke-width="1"/>`,
    `<line x1="${cx}" y1="${cy + ch}" x2="${cx + cw}" y2="${cy}" stroke="#475569" stroke-width="1" stroke-dasharray="4 3"/>`,
    `<line x1="${midInX}" y1="${cy}" x2="${midInX}" y2="${cy + ch}" stroke="#d9a441" stroke-width="1" stroke-dasharray="3 3"/>`,
    `<line x1="${cx}" y1="${midOutY}" x2="${cx + cw}" y2="${midOutY}" stroke="#d9a441" stroke-width="1" stroke-dasharray="3 3"/>`,
    `<polyline fill="none" stroke="#4b8df8" stroke-width="2.5" points="${curvePts}"/>`,
    `<circle cx="${midInX}" cy="${midOutY}" r="4" fill="#d9a441" stroke="#141518" stroke-width="1"/>`,
    `<text x="${tx}" y="46" fill="#b0b6c2" font-size="11" font-family="sans-serif">CIE 1931 xy 色域三角形比較</text>`,
    `<rect x="${tx}" y="${ty}" width="${ts}" height="${ts}" fill="#1e2024" stroke="#343841" stroke-width="1"/>`,
    `<polygon points="${inPoly}" fill="none" stroke="#38bdf8" stroke-width="2"/>`,
    `<polygon points="${workPoly}" fill="none" stroke="#d9a441" stroke-width="1.5" stroke-dasharray="4 3"/>`,
    `<polygon points="${outPoly}" fill="none" stroke="#3fb97a" stroke-width="2"/>`,
    `<text x="614" y="84" fill="#38bdf8" font-size="11" font-family="sans-serif">入力: ${escapeXml(CST_GAMUT_SPECS[params.inputGamut].shortLabel)}</text>`,
    `<text x="614" y="106" fill="#d9a441" font-size="11" font-family="sans-serif">作業: ${escapeXml(CST_GAMUT_SPECS[params.workingGamut].shortLabel)}</text>`,
    `<text x="614" y="128" fill="#3fb97a" font-size="11" font-family="sans-serif">出力: ${escapeXml(CST_GAMUT_SPECS[params.outputGamut].shortLabel)}</text>`,
    `<text x="614" y="164" fill="#e6e8ec" font-size="11" font-family="sans-serif">DR: ${formatFiniteOrDash(metrics.dynamicRangeStops, 1)} stops</text>`,
    `<text x="614" y="186" fill="#e6e8ec" font-size="11" font-family="sans-serif">面積比: ${formatFiniteOrDash(metrics.gamutCoverageRatioPct, 1)}%</text>`,
    `<text x="614" y="208" fill="#e6e8ec" font-size="11" font-family="sans-serif">彩度保持: ${formatFiniteOrDash(metrics.maxSaturationRetentionPct, 1)}%</text>`,
    `<text x="24" y="316" fill="#939aa9" font-size="11" font-family="sans-serif">${escapeXml(CST_PREVIEW_NOTICE)}</text>`,
    `</svg>`,
  ].join("\n");
}

export function getCiePolygonPointsForBox(
  spec: CstGamutSpec,
  x0: number,
  y0: number,
  size: number,
): string {
  return cieTrianglePath(spec, x0, y0, size);
}
