/**
 * Pure TypeScript CIELAB Optimal Transport (Monge-Kantorovich Covariance Matching)
 * & Reinhard Diagonal Color Transfer + 3D LUT (.cube) Distillation Engine.
 *
 * Zero DOM / I/O dependencies. Continuous floating-point sRGB [0,1] <-> linear RGB
 * <-> CIE XYZ (D65) <-> CIELAB (L*a*b*) with zero 8-bit quantization loss.
 */

import type { ParsedLut, RgbTuple } from "./lutCubeEngine";

export type ColorTransferMethod = "optimal_transport" | "reinhard_diagonal";

export type ColorTransferReferenceId =
  | "teal_orange"
  | "golden_hour"
  | "fuji_chrome"
  | "cyberpunk_moody"
  | "commercial_clean"
  | "bleach_bypass";

export type ColorTransferLutSize = 9 | 17 | 33;

export type Vec3 = readonly [number, number, number];
export type Mat3 = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
];

export interface LabDistributionStats {
  readonly mean: Vec3;
  readonly covariance: Mat3;
  readonly sampleCount: number;
}

export interface ColorTransferReferencePreset {
  readonly id: ColorTransferReferenceId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly stats: LabDistributionStats;
  readonly swatches: readonly string[];
}

export interface ColorTransferConfig {
  readonly referenceId: ColorTransferReferenceId;
  readonly method: ColorTransferMethod;
  /** 0..100 */
  readonly intensity: number;
  readonly preserveLuminance: boolean;
  /** 1.0..4.0 */
  readonly maxGain: number;
  readonly lutSize: ColorTransferLutSize;
  /** 0..100 (x < splitX is Before, x >= splitX is After) */
  readonly wipePosition: number;
  readonly customTitle: string;
}

export interface RgbaImageLike {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

export interface DeltaEMetrics {
  readonly beforeDeltaE: number;
  readonly afterDeltaE: number;
  readonly improvement: number;
  readonly sampleCount: number;
  readonly hasData: boolean;
}

export interface RgbSliceVector {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly outR: number;
  readonly outG: number;
  readonly outB: number;
  readonly inX: number;
  readonly inY: number;
  readonly outX: number;
  readonly outY: number;
  readonly inHex: string;
  readonly outHex: string;
  readonly vecLen: number;
}

export interface ColorTransferJsonPack {
  readonly schema: "shitateya.color-transfer-lut.v1";
  readonly config: ColorTransferConfig;
  readonly customReferenceStats: LabDistributionStats | null;
}

export const COLOR_TRANSFER_SCHEMA = "shitateya.color-transfer-lut.v1" as const;
export const SINGLE_PACK_MAX_UTF8_BYTES = 1_048_576; // 1 MiB
export const SINGLE_PACK_MAX_NODES = 10_000;
export const MAX_JSON_DEPTH = 16;
export const CUSTOM_TITLE_MAX_LEN = 80;
export const OT_REGULARIZATION_EPSILON = 1e-3;

export const ALLOWED_LUT_SIZES: readonly ColorTransferLutSize[] = [9, 17, 33];
export const ALLOWED_TRANSFER_METHODS: readonly ColorTransferMethod[] = [
  "optimal_transport",
  "reinhard_diagonal",
];
export const ALLOWED_REFERENCE_IDS: readonly ColorTransferReferenceId[] = [
  "teal_orange",
  "golden_hour",
  "fuji_chrome",
  "cyberpunk_moody",
  "commercial_clean",
  "bleach_bypass",
];

// D65 reference white point (CIE 1931 2-degree observer)
const D65_XN = 0.95047;
const D65_YN = 1.0;
const D65_ZN = 1.08883;
const LAB_EPSILON = 216 / 24389;
const LAB_KAPPA = 24389 / 27;
const LAB_DELTA = 6 / 29;
const LAB_DELTA_SQ_3 = 3 * LAB_DELTA * LAB_DELTA;
const LAB_OFFSET = 4 / 29;

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype", "__quarantined"]);

export function normalizeSignedZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

export function clampUnitFinite(value: number): number {
  if (Number.isNaN(value)) return 0;
  if (value === Number.NEGATIVE_INFINITY) return 0;
  if (value === Number.POSITIVE_INFINITY) return 1;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return normalizeSignedZero(value);
}

export function clampFiniteRange(
  value: number,
  min: number,
  max: number,
  fallback: number,
): number {
  if (!Number.isFinite(value)) return normalizeSignedZero(fallback);
  if (value < min) return normalizeSignedZero(min);
  if (value > max) return normalizeSignedZero(max);
  return normalizeSignedZero(value);
}

export function srgbFloatToLinear(srgb: number): number {
  const s = clampUnitFinite(srgb);
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function linearToSrgbFloat(linear: number): number {
  const c = clampUnitFinite(linear);
  const s = c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
  return clampUnitFinite(s);
}

export function srgbFloatToXyzD65(r: number, g: number, b: number): Vec3 {
  const lr = srgbFloatToLinear(r);
  const lg = srgbFloatToLinear(g);
  const lb = srgbFloatToLinear(b);
  return [
    normalizeSignedZero(0.4124564 * lr + 0.3575761 * lg + 0.1804375 * lb),
    normalizeSignedZero(0.2126729 * lr + 0.7151522 * lg + 0.072175 * lb),
    normalizeSignedZero(0.0193339 * lr + 0.119192 * lg + 0.9503041 * lb),
  ];
}

export function xyzD65ToSrgbFloat(x: number, y: number, z: number): Vec3 {
  const sx = Number.isFinite(x) ? x : 0;
  const sy = Number.isFinite(y) ? y : 0;
  const sz = Number.isFinite(z) ? z : 0;
  const lr = 3.2404542 * sx - 1.5371385 * sy - 0.4985314 * sz;
  const lg = -0.969266 * sx + 1.8760108 * sy + 0.041556 * sz;
  const lb = 0.0556434 * sx - 0.2040259 * sy + 1.0572252 * sz;
  return [linearToSrgbFloat(lr), linearToSrgbFloat(lg), linearToSrgbFloat(lb)];
}

function labF(t: number): number {
  return t > LAB_EPSILON ? Math.cbrt(t) : (LAB_KAPPA * t + 16) / 116;
}

function labFInv(t: number): number {
  return t > LAB_DELTA ? t * t * t : LAB_DELTA_SQ_3 * (t - LAB_OFFSET);
}

export function srgbFloatToLab(r: number, g: number, b: number): Vec3 {
  const [x, y, z] = srgbFloatToXyzD65(r, g, b);
  const fx = labF(x / D65_XN);
  const fy = labF(y / D65_YN);
  const fz = labF(z / D65_ZN);
  return [
    normalizeSignedZero(116 * fy - 16),
    normalizeSignedZero(500 * (fx - fy)),
    normalizeSignedZero(200 * (fy - fz)),
  ];
}

export function labToSrgbFloat(lStar: number, aStar: number, bStar: number): Vec3 {
  const l = Number.isFinite(lStar) ? lStar : 0;
  const a = Number.isFinite(aStar) ? aStar : 0;
  const b = Number.isFinite(bStar) ? bStar : 0;
  const fy = (l + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;
  return xyzD65ToSrgbFloat(D65_XN * labFInv(fx), D65_YN * labFInv(fy), D65_ZN * labFInv(fz));
}

export function computeDeltaE76(p: Vec3, q: Vec3): number {
  if (!Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(p[2])) return 0;
  if (!Number.isFinite(q[0]) || !Number.isFinite(q[1]) || !Number.isFinite(q[2])) return 0;
  const dl = p[0] - q[0];
  const da = p[1] - q[1];
  const db = p[2] - q[2];
  return normalizeSignedZero(Math.sqrt(dl * dl + da * da + db * db));
}

function srgbTupleToHex(rgb: Vec3): string {
  const ch = (v: number) =>
    Math.round(clampUnitFinite(v) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${ch(rgb[0])}${ch(rgb[1])}${ch(rgb[2])}`;
}

function labToHex(lab: Vec3): string {
  return srgbTupleToHex(labToSrgbFloat(lab[0], lab[1], lab[2]));
}

export const COLOR_TRANSFER_REFERENCES: readonly ColorTransferReferencePreset[] = [
  {
    id: "teal_orange",
    label: "ティール＆オレンジ",
    shortLabel: "T&O",
    description: "暗部をシアン青緑・肌や明部をアンバー橙へ振る映画補色ルック",
    stats: {
      mean: [51.0, 2.5, 4.0],
      covariance: [
        [460.0, 68.0, 145.0],
        [68.0, 190.0, 96.0],
        [145.0, 96.0, 340.0],
      ],
      sampleCount: 1024,
    },
    swatches: [
      labToHex([24, -14, -22]),
      labToHex([42, -10, -14]),
      labToHex([62, 12, 22]),
      labToHex([78, 10, 28]),
    ],
  },
  {
    id: "golden_hour",
    label: "ゴールデンアワー",
    shortLabel: "黄金",
    description: "夕陽の黄金色と柔らかなハイライトの温もりを持つポートレート調",
    stats: {
      mean: [58.0, 8.5, 22.0],
      covariance: [
        [340.0, 52.0, 110.0],
        [52.0, 120.0, 72.0],
        [110.0, 72.0, 260.0],
      ],
      sampleCount: 1024,
    },
    swatches: [
      labToHex([30, 6, 12]),
      labToHex([48, 9, 20]),
      labToHex([68, 10, 30]),
      labToHex([84, 5, 26]),
    ],
  },
  {
    id: "fuji_chrome",
    label: "フジクローム調",
    shortLabel: "Fuji",
    description: "穏やかな彩度とエメラルド寄りの暗部・柔らかい階調のフィルム表現",
    stats: {
      mean: [54.0, -4.5, 3.0],
      covariance: [
        [290.0, -18.0, 32.0],
        [-18.0, 130.0, 28.0],
        [32.0, 28.0, 155.0],
      ],
      sampleCount: 1024,
    },
    swatches: [
      labToHex([26, -8, -4]),
      labToHex([46, -10, 4]),
      labToHex([66, -3, 7]),
      labToHex([82, 0, 5]),
    ],
  },
  {
    id: "cyberpunk_moody",
    label: "サイバーパンク夜景",
    shortLabel: "夜景",
    description: "深い紺青シャドウにマゼンタとシアンのネオンを対比させる夜景調",
    stats: {
      mean: [38.0, 12.0, -24.0],
      covariance: [
        [420.0, -48.0, -120.0],
        [-48.0, 360.0, -135.0],
        [-120.0, -135.0, 410.0],
      ],
      sampleCount: 1024,
    },
    swatches: [
      labToHex([16, 4, -22]),
      labToHex([32, -20, -30]),
      labToHex([48, 38, -28]),
      labToHex([68, 22, -16]),
    ],
  },
  {
    id: "commercial_clean",
    label: "クリーン商用",
    shortLabel: "商用",
    description: "中立な白を保ちつつ自然な抜け感と明瞭さを引き出す商品・広告向け",
    stats: {
      mean: [62.0, 0.5, 1.5],
      covariance: [
        [380.0, 4.0, 8.0],
        [4.0, 165.0, 18.0],
        [8.0, 18.0, 195.0],
      ],
      sampleCount: 1024,
    },
    swatches: [
      labToHex([24, 0, -2]),
      labToHex([52, -4, 10]),
      labToHex([74, 4, 4]),
      labToHex([92, 0, 1]),
    ],
  },
  {
    id: "bleach_bypass",
    label: "ブリーチバイパス",
    shortLabel: "銀残",
    description: "低彩度・高コントラストの硬質な銀塩質感を持つドラマ・ドキュメンタリー調",
    stats: {
      mean: [46.0, -1.0, 2.0],
      covariance: [
        [620.0, -8.0, 14.0],
        [-8.0, 52.0, 12.0],
        [14.0, 12.0, 64.0],
      ],
      sampleCount: 1024,
    },
    swatches: [
      labToHex([14, -2, -1]),
      labToHex([38, -2, 2]),
      labToHex([64, -1, 3]),
      labToHex([86, 0, 2]),
    ],
  },
];

export function getReferencePresetById(id: ColorTransferReferenceId): ColorTransferReferencePreset {
  return COLOR_TRANSFER_REFERENCES.find((item) => item.id === id) ?? COLOR_TRANSFER_REFERENCES[0];
}

export function createDefaultColorTransferConfig(): ColorTransferConfig {
  return {
    referenceId: "teal_orange",
    method: "optimal_transport",
    intensity: 100,
    preserveLuminance: false,
    maxGain: 2.5,
    lutSize: 17,
    wipePosition: 50,
    customTitle: "参照カラー転写 LUT",
  };
}

export function isValidRgbaImageLike(value: unknown): value is RgbaImageLike {
  if (!value || typeof value !== "object") return false;
  const img = value as RgbaImageLike;
  if (!Number.isInteger(img.width) || !Number.isInteger(img.height)) return false;
  if (img.width <= 0 || img.height <= 0) return false;
  const expected = img.width * img.height * 4;
  if (!Number.isSafeInteger(expected)) return false;
  return img.data instanceof Uint8ClampedArray && img.data.length >= expected;
}

export function sanitizeLutTitleForDisplay(raw: string): {
  readonly ok: boolean;
  readonly sanitized: string;
  readonly error: string | null;
} {
  if (typeof raw !== "string") {
    return { ok: false, sanitized: "", error: "タイトルは文字列で入力してください。" };
  }
  const hasControl = hasControlCharOrDel(raw);
  if (hasControl) {
    return {
      ok: false,
      sanitized: raw,
      error: "タイトルに改行や制御文字は使用できません。",
    };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      sanitized: "",
      error: "タイトルを 1〜80 文字で入力してください。",
    };
  }
  if (trimmed.length > CUSTOM_TITLE_MAX_LEN) {
    return {
      ok: false,
      sanitized: trimmed,
      error: `タイトルは ${CUSTOM_TITLE_MAX_LEN} 文字以内で入力してください。`,
    };
  }
  return { ok: true, sanitized: trimmed, error: null };
}

export function hasControlCharOrDel(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 >= text.length) return true;
      const next = text.charCodeAt(i + 1);
      if (next < 0xdc00 || next > 0xdfff) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

export function sanitizeCubeTitle(rawTitle: string): string {
  let cleaned = "";
  for (let i = 0; i < rawTitle.length; i += 1) {
    const ch = rawTitle[i];
    const code = rawTitle.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      cleaned += " ";
    } else if (ch === "\\") {
      cleaned += "\\\\";
    } else if (ch === '"') {
      cleaned += '\\"';
    } else {
      cleaned += ch;
    }
  }
  const normalized = cleaned.replace(/\s+/g, " ").trim();
  return normalized.length > 0 ? normalized : "Shitateya Color Transfer LUT";
}

function makeIdentityMat3(): Mat3 {
  return [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
}

function mulMat3(a: Mat3, b: Mat3): Mat3 {
  const out: number[][] = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let r = 0; r < 3; r += 1) {
    for (let c = 0; c < 3; c += 1) {
      out[r][c] = a[r][0] * b[0][c] + a[r][1] * b[1][c] + a[r][2] * b[2][c];
    }
  }
  return [
    [out[0][0], out[0][1], out[0][2]],
    [out[1][0], out[1][1], out[1][2]],
    [out[2][0], out[2][1], out[2][2]],
  ];
}

function symmetrizeMat3(m: Mat3): Mat3 {
  return [
    [m[0][0], 0.5 * (m[0][1] + m[1][0]), 0.5 * (m[0][2] + m[2][0])],
    [0.5 * (m[1][0] + m[0][1]), m[1][1], 0.5 * (m[1][2] + m[2][1])],
    [0.5 * (m[2][0] + m[0][2]), 0.5 * (m[2][1] + m[1][2]), m[2][2]],
  ];
}

function addDiagonalMat3(m: Mat3, eps: number): Mat3 {
  return [
    [m[0][0] + eps, m[0][1], m[0][2]],
    [m[1][0], m[1][1] + eps, m[1][2]],
    [m[2][0], m[2][1], m[2][2] + eps],
  ];
}

/**
 * 3x3 real symmetric Jacobi eigendecomposition.
 * Returns eigenvalues and column eigenvectors matrix V such that A = V diag(vals) V^T.
 */
export function jacobiEigen3x3(sym: Mat3): {
  readonly values: [number, number, number];
  readonly vectors: [[number, number, number], [number, number, number], [number, number, number]];
} {
  const s = symmetrizeMat3(sym);
  const a: number[][] = [
    [s[0][0], s[0][1], s[0][2]],
    [s[1][0], s[1][1], s[1][2]],
    [s[2][0], s[2][1], s[2][2]],
  ];
  const v: number[][] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];

  for (let iter = 0; iter < 40; iter += 1) {
    let p = 0;
    let q = 1;
    let maxOff = Math.abs(a[0][1]);
    if (Math.abs(a[0][2]) > maxOff) {
      maxOff = Math.abs(a[0][2]);
      p = 0;
      q = 2;
    }
    if (Math.abs(a[1][2]) > maxOff) {
      maxOff = Math.abs(a[1][2]);
      p = 1;
      q = 2;
    }
    if (maxOff < 1e-12) break;

    const app = a[p][p];
    const aqq = a[q][q];
    const apq = a[p][q];
    const tau = (aqq - app) / (2 * apq);
    const t =
      tau >= 0 ? 1 / (tau + Math.sqrt(1 + tau * tau)) : -1 / (-tau + Math.sqrt(1 + tau * tau));
    const c = 1 / Math.sqrt(1 + t * t);
    const sn = t * c;

    a[p][p] = app - t * apq;
    a[q][q] = aqq + t * apq;
    a[p][q] = 0;
    a[q][p] = 0;

    for (let k = 0; k < 3; k += 1) {
      if (k === p || k === q) continue;
      const akp = a[k][p];
      const akq = a[k][q];
      a[k][p] = c * akp - sn * akq;
      a[p][k] = a[k][p];
      a[k][q] = sn * akp + c * akq;
      a[q][k] = a[k][q];
    }

    for (let k = 0; k < 3; k += 1) {
      const vkp = v[k][p];
      const vkq = v[k][q];
      v[k][p] = c * vkp - sn * vkq;
      v[k][q] = sn * vkp + c * vkq;
    }
  }

  return {
    values: [
      normalizeSignedZero(Number.isFinite(a[0][0]) ? a[0][0] : 0),
      normalizeSignedZero(Number.isFinite(a[1][1]) ? a[1][1] : 0),
      normalizeSignedZero(Number.isFinite(a[2][2]) ? a[2][2] : 0),
    ],
    vectors: [
      [v[0][0], v[0][1], v[0][2]],
      [v[1][0], v[1][1], v[1][2]],
      [v[2][0], v[2][1], v[2][2]],
    ],
  };
}

function reconstructSym3x3(vectors: Mat3, mappedValues: readonly [number, number, number]): Mat3 {
  const out: number[][] = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let r = 0; r < 3; r += 1) {
    for (let c = 0; c < 3; c += 1) {
      let sum = 0;
      for (let k = 0; k < 3; k += 1) {
        sum += vectors[r][k] * mappedValues[k] * vectors[c][k];
      }
      out[r][c] = normalizeSignedZero(Number.isFinite(sum) ? sum : 0);
    }
  }
  return [
    [out[0][0], out[0][1], out[0][2]],
    [out[1][0], out[1][1], out[1][2]],
    [out[2][0], out[2][1], out[2][2]],
  ];
}

function matrixFnSym3x3(sym: Mat3, fn: (eigVal: number) => number): Mat3 {
  const { values, vectors } = jacobiEigen3x3(sym);
  return reconstructSym3x3(vectors, [fn(values[0]), fn(values[1]), fn(values[2])]);
}

export function computeLabStatsFromRgba(
  image: RgbaImageLike,
  stride = 1,
): LabDistributionStats | null {
  if (!isValidRgbaImageLike(image)) return null;
  const safeStride = Math.max(1, Math.floor(stride));
  const pixelCount = image.width * image.height;
  let count = 0;
  let sumL = 0;
  let sumA = 0;
  let sumB = 0;
  const samples: number[] = [];

  for (let i = 0; i < pixelCount; i += safeStride) {
    const o = i * 4;
    if (image.data[o + 3] < 16) continue;
    const lab = srgbFloatToLab(
      image.data[o] / 255,
      image.data[o + 1] / 255,
      image.data[o + 2] / 255,
    );
    sumL += lab[0];
    sumA += lab[1];
    sumB += lab[2];
    samples.push(lab[0], lab[1], lab[2]);
    count += 1;
  }

  if (count === 0) return null;
  const meanL = sumL / count;
  const meanA = sumA / count;
  const meanB = sumB / count;

  let c00 = 0;
  let c01 = 0;
  let c02 = 0;
  let c11 = 0;
  let c12 = 0;
  let c22 = 0;

  for (let i = 0; i < count; i += 1) {
    const dl = samples[i * 3] - meanL;
    const da = samples[i * 3 + 1] - meanA;
    const db = samples[i * 3 + 2] - meanB;
    c00 += dl * dl;
    c01 += dl * da;
    c02 += dl * db;
    c11 += da * da;
    c12 += da * db;
    c22 += db * db;
  }

  const denom = count > 1 ? count - 1 : 1;
  return {
    mean: [normalizeSignedZero(meanL), normalizeSignedZero(meanA), normalizeSignedZero(meanB)],
    covariance: [
      [c00 / denom, c01 / denom, c02 / denom],
      [c01 / denom, c11 / denom, c12 / denom],
      [c02 / denom, c12 / denom, c22 / denom],
    ],
    sampleCount: count,
  };
}

export function computeLabStatsFromLabSamples(
  samples: readonly Vec3[],
): LabDistributionStats | null {
  const valid: Vec3[] = [];
  for (const s of samples) {
    if (
      Array.isArray(s) &&
      s.length >= 3 &&
      Number.isFinite(s[0]) &&
      Number.isFinite(s[1]) &&
      Number.isFinite(s[2])
    ) {
      valid.push([s[0], s[1], s[2]]);
    }
  }
  const n = valid.length;
  if (n === 0) return null;
  let sumL = 0;
  let sumA = 0;
  let sumB = 0;
  for (const [l, a, b] of valid) {
    sumL += l;
    sumA += a;
    sumB += b;
  }
  const meanL = sumL / n;
  const meanA = sumA / n;
  const meanB = sumB / n;

  let c00 = 0;
  let c01 = 0;
  let c02 = 0;
  let c11 = 0;
  let c12 = 0;
  let c22 = 0;
  for (const [l, a, b] of valid) {
    const dl = l - meanL;
    const da = a - meanA;
    const db = b - meanB;
    c00 += dl * dl;
    c01 += dl * da;
    c02 += dl * db;
    c11 += da * da;
    c12 += da * db;
    c22 += db * db;
  }
  const denom = n > 1 ? n - 1 : 1;
  return {
    mean: [normalizeSignedZero(meanL), normalizeSignedZero(meanA), normalizeSignedZero(meanB)],
    covariance: [
      [c00 / denom, c01 / denom, c02 / denom],
      [c01 / denom, c11 / denom, c12 / denom],
      [c02 / denom, c12 / denom, c22 / denom],
    ],
    sampleCount: n,
  };
}

export interface CompiledTransferTransform {
  readonly method: ColorTransferMethod;
  readonly sourceMean: Vec3;
  readonly targetMean: Vec3;
  readonly matrix: Mat3;
  readonly intensityMix: number;
  readonly preserveLuminance: boolean;
  readonly maxGain: number;
}

export function compileColorTransferTransform(
  sourceStats: LabDistributionStats,
  targetStats: LabDistributionStats,
  options: Pick<ColorTransferConfig, "method" | "intensity" | "preserveLuminance" | "maxGain">,
): CompiledTransferTransform {
  const maxGain = clampFiniteRange(options.maxGain, 1.0, 4.0, 2.5);
  const minGain = 1 / maxGain;
  const intensityMix = clampFiniteRange(options.intensity, 0, 100, 100) / 100;
  const eps = OT_REGULARIZATION_EPSILON;

  const sCov = addDiagonalMat3(symmetrizeMat3(sourceStats.covariance), eps);
  const tCov = addDiagonalMat3(symmetrizeMat3(targetStats.covariance), eps);

  let matrix: Mat3;
  if (options.method === "reinhard_diagonal") {
    const s0 = clampFiniteRange(
      Math.sqrt(Math.max(tCov[0][0], eps) / Math.max(sCov[0][0], eps)),
      minGain,
      maxGain,
      1,
    );
    const s1 = clampFiniteRange(
      Math.sqrt(Math.max(tCov[1][1], eps) / Math.max(sCov[1][1], eps)),
      minGain,
      maxGain,
      1,
    );
    const s2 = clampFiniteRange(
      Math.sqrt(Math.max(tCov[2][2], eps) / Math.max(sCov[2][2], eps)),
      minGain,
      maxGain,
      1,
    );
    matrix = [
      [s0, 0, 0],
      [0, s1, 0],
      [0, 0, s2],
    ];
  } else {
    // Monge-Kantorovich Optimal Transport:
    // T = Σ_s^{-1/2} (Σ_s^{1/2} Σ_t Σ_s^{1/2})^{1/2} Σ_s^{-1/2}
    const sSqrt = matrixFnSym3x3(sCov, (ev) => Math.sqrt(Math.max(ev, eps)));
    const sInvSqrt = matrixFnSym3x3(sCov, (ev) => 1 / Math.sqrt(Math.max(ev, eps)));
    const mid = symmetrizeMat3(mulMat3(mulMat3(sSqrt, tCov), sSqrt));
    const midSqrt = matrixFnSym3x3(mid, (ev) => Math.sqrt(Math.max(ev, 0)));
    const rawT = symmetrizeMat3(mulMat3(mulMat3(sInvSqrt, midSqrt), sInvSqrt));
    matrix = matrixFnSym3x3(rawT, (ev) => clampFiniteRange(ev, minGain, maxGain, 1));
  }

  return {
    method: options.method,
    sourceMean: sourceStats.mean,
    targetMean: targetStats.mean,
    matrix: Number.isFinite(matrix[0][0]) ? matrix : makeIdentityMat3(),
    intensityMix,
    preserveLuminance: options.preserveLuminance,
    maxGain,
  };
}

export function applyCompiledTransferToLab(lab: Vec3, xf: CompiledTransferTransform): Vec3 {
  if (xf.intensityMix <= 0) {
    return [normalizeSignedZero(lab[0]), normalizeSignedZero(lab[1]), normalizeSignedZero(lab[2])];
  }
  const dx = lab[0] - xf.sourceMean[0];
  const dy = lab[1] - xf.sourceMean[1];
  const dz = lab[2] - xf.sourceMean[2];
  const m = xf.matrix;

  const targetL = xf.preserveLuminance
    ? lab[0]
    : xf.targetMean[0] + m[0][0] * dx + m[0][1] * dy + m[0][2] * dz;
  const targetA = xf.targetMean[1] + m[1][0] * dx + m[1][1] * dy + m[1][2] * dz;
  const targetB = xf.targetMean[2] + m[2][0] * dx + m[2][1] * dy + m[2][2] * dz;

  const t = xf.intensityMix;
  return [
    normalizeSignedZero(xf.preserveLuminance ? lab[0] : lab[0] + (targetL - lab[0]) * t),
    normalizeSignedZero(lab[1] + (targetA - lab[1]) * t),
    normalizeSignedZero(lab[2] + (targetB - lab[2]) * t),
  ];
}

export function applyCompiledTransferToSrgb(
  r: number,
  g: number,
  b: number,
  xf: CompiledTransferTransform,
): Vec3 {
  if (xf.intensityMix <= 0) {
    return [clampUnitFinite(r), clampUnitFinite(g), clampUnitFinite(b)];
  }
  const srcLab = srgbFloatToLab(r, g, b);
  const dstLab = applyCompiledTransferToLab(srcLab, xf);
  return labToSrgbFloat(dstLab[0], dstLab[1], dstLab[2]);
}

export function applyColorTransferToRgbaBuffer(
  image: RgbaImageLike,
  xf: CompiledTransferTransform,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(image.data.length);
  if (xf.intensityMix <= 0) {
    out.set(image.data);
    return out;
  }
  const pixelCount = image.width * image.height;
  for (let i = 0; i < pixelCount; i += 1) {
    const o = i * 4;
    const [tr, tg, tb] = applyCompiledTransferToSrgb(
      image.data[o] / 255,
      image.data[o + 1] / 255,
      image.data[o + 2] / 255,
      xf,
    );
    out[o] = Math.round(tr * 255);
    out[o + 1] = Math.round(tg * 255);
    out[o + 2] = Math.round(tb * 255);
    out[o + 3] = image.data[o + 3];
  }
  return out;
}

/**
 * Splits Before (original, x < splitX) and After (transferred, x >= splitX) vertically.
 * `splitX = Math.floor((width * clamp(wipePosition, 0, 100)) / 100)`.
 */
export function compositeSplitWipePreview(
  before: Uint8ClampedArray,
  after: Uint8ClampedArray,
  width: number,
  height: number,
  wipePosition: number,
): Uint8ClampedArray {
  const safeW = Math.max(0, Math.floor(width));
  const safeH = Math.max(0, Math.floor(height));
  const totalBytes = safeW * safeH * 4;
  const out = new Uint8ClampedArray(totalBytes);
  if (before.length < totalBytes || after.length < totalBytes) return out;

  const pct = clampFiniteRange(wipePosition, 0, 100, 50);
  const splitX = Math.floor((safeW * pct) / 100);

  for (let y = 0; y < safeH; y += 1) {
    const rowStart = y * safeW;
    for (let x = 0; x < safeW; x += 1) {
      const idx = (rowStart + x) * 4;
      const src = x < splitX ? before : after;
      out[idx] = src[idx];
      out[idx + 1] = src[idx + 1];
      out[idx + 2] = src[idx + 2];
      out[idx + 3] = src[idx + 3];
    }
  }
  return out;
}

export function computeFrameDeltaEMetrics(
  sourceImage: RgbaImageLike,
  targetStats: LabDistributionStats,
  xf: CompiledTransferTransform,
  stride = 1,
): DeltaEMetrics {
  if (!isValidRgbaImageLike(sourceImage)) {
    return { beforeDeltaE: 0, afterDeltaE: 0, improvement: 0, sampleCount: 0, hasData: false };
  }
  const safeStride = Math.max(1, Math.floor(stride));
  const pixelCount = sourceImage.width * sourceImage.height;
  let beforeSum = 0;
  let afterSum = 0;
  let count = 0;
  const targetMean = targetStats.mean;

  for (let i = 0; i < pixelCount; i += safeStride) {
    const o = i * 4;
    if (sourceImage.data[o + 3] < 16) continue;
    const srcLab = srgbFloatToLab(
      sourceImage.data[o] / 255,
      sourceImage.data[o + 1] / 255,
      sourceImage.data[o + 2] / 255,
    );
    const dstLab = xf.intensityMix <= 0 ? srcLab : applyCompiledTransferToLab(srcLab, xf);
    beforeSum += computeDeltaE76(srcLab, targetMean);
    afterSum += computeDeltaE76(dstLab, targetMean);
    count += 1;
  }

  if (count === 0) {
    return { beforeDeltaE: 0, afterDeltaE: 0, improvement: 0, sampleCount: 0, hasData: false };
  }

  const beforeDeltaE = normalizeSignedZero(beforeSum / count);
  const afterDeltaE = normalizeSignedZero(xf.intensityMix <= 0 ? beforeDeltaE : afterSum / count);
  return {
    beforeDeltaE,
    afterDeltaE,
    improvement: normalizeSignedZero(beforeDeltaE - afterDeltaE),
    sampleCount: count,
    hasData: true,
  };
}

export function buildRgbSliceVectors(
  xf: CompiledTransferTransform,
  fixedB = 0.5,
  gridSteps = 5,
): readonly RgbSliceVector[] {
  const b = clampUnitFinite(fixedB);
  const n = Math.max(2, Math.floor(gridSteps));
  const pad = 16;
  const span = 160 - pad * 2;
  const out: RgbSliceVector[] = [];

  for (let gy = 0; gy < n; gy += 1) {
    const g = gy / (n - 1);
    for (let gx = 0; gx < n; gx += 1) {
      const r = gx / (n - 1);
      const [outR, outG, outB] = applyCompiledTransferToSrgb(r, g, b, xf);
      const inX = pad + r * span;
      const inY = pad + (1 - g) * span;
      const outX = pad + outR * span;
      const outY = pad + (1 - outG) * span;
      const dx = outX - inX;
      const dy = outY - inY;
      out.push({
        r,
        g,
        b,
        outR,
        outG,
        outB,
        inX,
        inY,
        outX,
        outY,
        inHex: srgbTupleToHex([r, g, b]),
        outHex: srgbTupleToHex([outR, outG, outB]),
        vecLen: normalizeSignedZero(Math.sqrt(dx * dx + dy * dy)),
      });
    }
  }
  return out;
}

export function distillColorTransferLut(
  sourceStats: LabDistributionStats,
  targetStats: LabDistributionStats,
  config: ColorTransferConfig,
): ParsedLut {
  const size: ColorTransferLutSize = ALLOWED_LUT_SIZES.includes(config.lutSize)
    ? config.lutSize
    : 17;
  const xf = compileColorTransferTransform(sourceStats, targetStats, config);
  const data = new Float32Array(size * size * size * 3);
  const denom = size - 1;
  let offset = 0;

  // Standard Adobe .cube lattice order: B outer, G middle, R inner (fastest)
  for (let bIdx = 0; bIdx < size; bIdx += 1) {
    const b = bIdx / denom;
    for (let gIdx = 0; gIdx < size; gIdx += 1) {
      const g = gIdx / denom;
      for (let rIdx = 0; rIdx < size; rIdx += 1) {
        const r = rIdx / denom;
        const [outR, outG, outB] = applyCompiledTransferToSrgb(r, g, b, xf);
        data[offset] = clampUnitFinite(outR);
        data[offset + 1] = clampUnitFinite(outG);
        data[offset + 2] = clampUnitFinite(outB);
        offset += 3;
      }
    }
  }

  const titleCheck = sanitizeLutTitleForDisplay(config.customTitle);
  const safeTitle = titleCheck.ok ? titleCheck.sanitized : "Shitateya Color Transfer LUT";
  const slug =
    safeTitle
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || `transfer-${config.referenceId}`;

  return {
    id: `transfer-${slug}-${size}`,
    title: safeTitle,
    kind: "3d",
    size,
    domainMin: [0, 0, 0],
    domainMax: [1, 1, 1],
    data,
    source: "custom",
    category: "custom",
    description: `CIELAB ${config.method === "optimal_transport" ? "共分散整合" : "チャネル別"} 蒸留 LUT (${size}³)`,
  };
}

function fmtCubeCoord(value: number): string {
  const v = clampUnitFinite(value);
  return normalizeSignedZero(v)
    .toFixed(6)
    .replace(/^-0\.000000$/, "0.000000");
}

export function serializeColorTransferCube(lut: ParsedLut, rawTitle?: string): string {
  const title = sanitizeCubeTitle(rawTitle ?? lut.title);
  const lines = [
    "# Created by Shitateya Color Transfer & 3D LUT Studio",
    `TITLE "${title}"`,
    `LUT_3D_SIZE ${lut.size}`,
    `DOMAIN_MIN ${fmtCubeCoord(lut.domainMin[0])} ${fmtCubeCoord(lut.domainMin[1])} ${fmtCubeCoord(lut.domainMin[2])}`,
    `DOMAIN_MAX ${fmtCubeCoord(lut.domainMax[0])} ${fmtCubeCoord(lut.domainMax[1])} ${fmtCubeCoord(lut.domainMax[2])}`,
    "",
  ];
  const entries = lut.data.length / 3;
  for (let i = 0; i < entries; i += 1) {
    const o = i * 3;
    lines.push(
      `${fmtCubeCoord(lut.data[o])} ${fmtCubeCoord(lut.data[o + 1])} ${fmtCubeCoord(lut.data[o + 2])}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

export type StrictCubeParseResult =
  | { readonly ok: true; readonly lut: ParsedLut }
  | { readonly ok: false; readonly message: string; readonly line?: number };

function stripCubeCommentOutsideQuotes(line: string): string {
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote !== null) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "#") return line.slice(0, i);
  }
  return line;
}

function parseQuotedCubeTitle(arg: string): string | null {
  const t = arg.trim();
  if (!t) return null;
  if (t.startsWith('"')) {
    if (t.length < 2) return null;
    let out = "";
    let i = 1;
    let closed = false;
    while (i < t.length) {
      const ch = t[i];
      if (ch === "\\" && i + 1 < t.length) {
        const next = t[i + 1];
        if (next === '"' || next === "\\") {
          out += next;
          i += 2;
          continue;
        }
        out += next;
        i += 2;
        continue;
      }
      if (ch === '"') {
        closed = true;
        i += 1;
        break;
      }
      out += ch;
      i += 1;
    }
    if (!closed || t.slice(i).trim().length > 0) return null;
    return out;
  }
  return t;
}

export function parseStrictCube3dLut(
  rawText: string,
  options?: { readonly id?: string; readonly fileName?: string },
): StrictCubeParseResult {
  if (typeof rawText !== "string" || rawText.trim().length === 0) {
    return { ok: false, message: ".cube ファイルが空です。" };
  }
  // Reject lone CR (allow CRLF and LF)
  for (let i = 0; i < rawText.length; i += 1) {
    if (rawText[i] === "\r" && rawText[i + 1] !== "\n") {
      return { ok: false, message: "不正な改行コード（孤立した CR）が含まれています。" };
    }
  }

  const normalized = rawText.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");

  let title: string | null = null;
  let size: number | null = null;
  let domainMin: [number, number, number] | null = null;
  let domainMax: [number, number, number] | null = null;
  let sawData = false;
  const values: number[] = [];

  for (let idx = 0; idx < lines.length; idx += 1) {
    const lineNo = idx + 1;
    const stripped = stripCubeCommentOutsideQuotes(lines[idx]).trim();
    if (!stripped) continue;

    if (/^[A-Za-z_]/.test(stripped)) {
      if (sawData) {
        return {
          ok: false,
          line: lineNo,
          message: `データ行の後にヘッダー指定（${lineNo} 行目）は記述できません。`,
        };
      }
      const spaceIdx = stripped.search(/\s/);
      const keyword = (spaceIdx === -1 ? stripped : stripped.slice(0, spaceIdx)).toUpperCase();
      const rest = spaceIdx === -1 ? "" : stripped.slice(spaceIdx).trim();

      if (keyword === "TITLE") {
        if (title !== null) {
          return { ok: false, line: lineNo, message: `TITLE が重複しています（${lineNo} 行目）。` };
        }
        const parsedTitle = parseQuotedCubeTitle(rest);
        if (parsedTitle === null) {
          return { ok: false, line: lineNo, message: `TITLE の書式が不正です（${lineNo} 行目）。` };
        }
        title = parsedTitle;
      } else if (keyword === "LUT_1D_SIZE") {
        return {
          ok: false,
          line: lineNo,
          message: "1D LUT（LUT_1D_SIZE）には対応していません。3D LUT を指定してください。",
        };
      } else if (keyword === "LUT_3D_SIZE") {
        if (size !== null) {
          return {
            ok: false,
            line: lineNo,
            message: `LUT_3D_SIZE が重複しています（${lineNo} 行目）。`,
          };
        }
        if (!/^\d+$/.test(rest)) {
          return {
            ok: false,
            line: lineNo,
            message: `LUT_3D_SIZE の値が不正です（${lineNo} 行目）。`,
          };
        }
        const parsedSize = Number.parseInt(rest, 10);
        if (!Number.isSafeInteger(parsedSize) || parsedSize < 2 || parsedSize > 65) {
          return {
            ok: false,
            line: lineNo,
            message: `LUT_3D_SIZE は 2〜65 の整数である必要があります（${lineNo} 行目）。`,
          };
        }
        size = parsedSize;
      } else if (keyword === "DOMAIN_MIN" || keyword === "DOMAIN_MAX") {
        const isMin = keyword === "DOMAIN_MIN";
        if ((isMin && domainMin !== null) || (!isMin && domainMax !== null)) {
          return {
            ok: false,
            line: lineNo,
            message: `${keyword} が重複しています（${lineNo} 行目）。`,
          };
        }
        const parts = rest.split(/\s+/);
        if (parts.length !== 3) {
          return {
            ok: false,
            line: lineNo,
            message: `${keyword} は 3 つの数値が必要です（${lineNo} 行目）。`,
          };
        }
        const nums: number[] = [];
        for (const part of parts) {
          if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(part)) {
            return {
              ok: false,
              line: lineNo,
              message: `${keyword} に不正な数値があります（${lineNo} 行目）。`,
            };
          }
          const n = Number(part);
          if (!Number.isFinite(n)) {
            return {
              ok: false,
              line: lineNo,
              message: `${keyword} に不正な数値があります（${lineNo} 行目）。`,
            };
          }
          nums.push(normalizeSignedZero(n));
        }
        if (isMin) domainMin = [nums[0], nums[1], nums[2]];
        else domainMax = [nums[0], nums[1], nums[2]];
      } else {
        return {
          ok: false,
          line: lineNo,
          message: `未対応のキーワード「${keyword}」が含まれています（${lineNo} 行目）。`,
        };
      }
      continue;
    }

    sawData = true;
    const parts = stripped.split(/\s+/);
    if (parts.length !== 3) {
      return {
        ok: false,
        line: lineNo,
        message: `色データ行は R G B の 3 値ちょうどである必要があります（${lineNo} 行目）。`,
      };
    }
    for (const part of parts) {
      if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(part)) {
        return { ok: false, line: lineNo, message: `不正な数値書式です（${lineNo} 行目）。` };
      }
      const n = Number(part);
      if (!Number.isFinite(n) || n < 0 || n > 1) {
        return {
          ok: false,
          line: lineNo,
          message: `色データ値は 0〜1 の有限数である必要があります（${lineNo} 行目）。`,
        };
      }
      values.push(normalizeSignedZero(n));
    }
  }

  if (size === null) {
    return { ok: false, message: "LUT_3D_SIZE の指定が見つかりません。" };
  }
  const finalMin: RgbTuple = domainMin ?? [0, 0, 0];
  const finalMax: RgbTuple = domainMax ?? [1, 1, 1];
  for (let c = 0; c < 3; c += 1) {
    if (finalMin[c] >= finalMax[c]) {
      return {
        ok: false,
        message: "DOMAIN_MIN は DOMAIN_MAX より小さい値である必要があります。",
      };
    }
  }

  const expected = size * size * size;
  const actual = values.length / 3;
  if (actual !== expected) {
    return {
      ok: false,
      message: `色データ行数が一致しません（期待: ${expected} 行、実際: ${actual} 行）。`,
    };
  }

  const resolvedTitle = title ?? "Imported 3D LUT";
  return {
    ok: true,
    lut: {
      id:
        options?.id ??
        `transfer-import-${
          resolvedTitle
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "") || "lut"
        }`,
      title: resolvedTitle,
      kind: "3d",
      size,
      domainMin: finalMin,
      domainMax: finalMax,
      data: new Float32Array(values),
      source: "custom",
      category: "custom",
      fileName: options?.fileName,
    },
  };
}

/**
 * Exact 6-simplex tetrahedral 3D LUT interpolation across all 6 orderings of (dr, dg, db).
 */
export function sampleLut3dTetrahedral(
  lut: ParsedLut,
  r: number,
  g: number,
  b: number,
): [number, number, number] {
  const { size, domainMin, domainMax, data } = lut;
  const maxIdx = size - 1;
  const spanR = domainMax[0] - domainMin[0];
  const spanG = domainMax[1] - domainMin[1];
  const spanB = domainMax[2] - domainMin[2];

  const ur = spanR > 0 ? clampUnitFinite((r - domainMin[0]) / spanR) : 0;
  const ug = spanG > 0 ? clampUnitFinite((g - domainMin[1]) / spanG) : 0;
  const ub = spanB > 0 ? clampUnitFinite((b - domainMin[2]) / spanB) : 0;

  const fr = ur * maxIdx;
  const fg = ug * maxIdx;
  const fb = ub * maxIdx;

  const r0 = Math.floor(fr);
  const g0 = Math.floor(fg);
  const b0 = Math.floor(fb);
  const r1 = Math.min(maxIdx, r0 + 1);
  const g1 = Math.min(maxIdx, g0 + 1);
  const b1 = Math.min(maxIdx, b0 + 1);

  const dr = fr - r0;
  const dg = fg - g0;
  const db = fb - b0;

  const strideG = size;
  const strideB = size * size;
  const idx = (ri: number, gi: number, bi: number) => (bi * strideB + gi * strideG + ri) * 3;

  const o000 = idx(r0, g0, b0);
  const o111 = idx(r1, g1, b1);

  let oA: number;
  let oB: number;
  let w0: number;
  let wA: number;
  let wB: number;
  let w1: number;

  if (dr >= dg) {
    if (dg >= db) {
      // dr >= dg >= db
      oA = idx(r1, g0, b0);
      oB = idx(r1, g1, b0);
      w0 = 1 - dr;
      wA = dr - dg;
      wB = dg - db;
      w1 = db;
    } else if (dr >= db) {
      // dr >= db > dg
      oA = idx(r1, g0, b0);
      oB = idx(r1, g0, b1);
      w0 = 1 - dr;
      wA = dr - db;
      wB = db - dg;
      w1 = dg;
    } else {
      // db > dr >= dg
      oA = idx(r0, g0, b1);
      oB = idx(r1, g0, b1);
      w0 = 1 - db;
      wA = db - dr;
      wB = dr - dg;
      w1 = dg;
    }
  } else if (db >= dg) {
    // db >= dg > dr
    oA = idx(r0, g0, b1);
    oB = idx(r0, g1, b1);
    w0 = 1 - db;
    wA = db - dg;
    wB = dg - dr;
    w1 = dr;
  } else if (db >= dr) {
    // dg > db >= dr
    oA = idx(r0, g1, b0);
    oB = idx(r0, g1, b1);
    w0 = 1 - dg;
    wA = dg - db;
    wB = db - dr;
    w1 = dr;
  } else {
    // dg > dr > db
    oA = idx(r0, g1, b0);
    oB = idx(r1, g1, b0);
    w0 = 1 - dg;
    wA = dg - dr;
    wB = dr - db;
    w1 = db;
  }

  return [
    clampUnitFinite(w0 * data[o000] + wA * data[oA] + wB * data[oB] + w1 * data[o111]),
    clampUnitFinite(
      w0 * data[o000 + 1] + wA * data[oA + 1] + wB * data[oB + 1] + w1 * data[o111 + 1],
    ),
    clampUnitFinite(
      w0 * data[o000 + 2] + wA * data[oA + 2] + wB * data[oB + 2] + w1 * data[o111 + 2],
    ),
  ];
}

export function applyLut3dTetrahedralToRgba(
  image: RgbaImageLike,
  lut: ParsedLut,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(image.data.length);
  const pixelCount = image.width * image.height;
  for (let i = 0; i < pixelCount; i += 1) {
    const o = i * 4;
    const [r, g, b] = sampleLut3dTetrahedral(
      lut,
      image.data[o] / 255,
      image.data[o + 1] / 255,
      image.data[o + 2] / 255,
    );
    out[o] = Math.round(r * 255);
    out[o + 1] = Math.round(g * 255);
    out[o + 2] = Math.round(b * 255);
    out[o + 3] = image.data[o + 3];
  }
  return out;
}

// ---------------------------------------------------------------------------
// Strict JSON validator (shared by single-pack import & storage restore)
// ---------------------------------------------------------------------------

export function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text).byteLength;
  }
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

export interface StrictJsonLimits {
  readonly maxBytes: number;
  readonly maxNodes: number;
  readonly maxDepth: number;
  readonly forbidQuarantinedKey: boolean;
}

export type StrictJsonResult =
  { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly message: string };

/**
 * Custom strict recursive-descent JSON parser enforcing:
 * - UTF-8 byte cap
 * - node count cap
 * - depth cap checked on entering `{` / `[` (`depth + 1 > maxDepth`)
 * - single root & no trailing characters
 * - no trailing commas / unclosed containers
 * - no raw control chars (0x00..0x1F) or 0x7F
 * - no raw or \uXXXX lone surrogates
 * - no duplicate decoded object keys
 * - no prototype-pollution keys (__proto__, constructor, prototype, optionally __quarantined)
 * - safe Object.create(null) object materialization
 */
export function parseStrictJsonText(rawText: string, limits: StrictJsonLimits): StrictJsonResult {
  if (typeof rawText !== "string" || rawText.trim().length === 0) {
    return { ok: false, message: "JSON データが空です。" };
  }
  if (utf8ByteLength(rawText) > limits.maxBytes) {
    return {
      ok: false,
      message: `JSON データが上限サイズ（${limits.maxBytes.toLocaleString("en-US")} バイト）を超えています。`,
    };
  }
  if (hasLoneSurrogate(rawText)) {
    return { ok: false, message: "不正なサロゲート文字が含まれています。" };
  }

  let i = 0;
  let nodes = 0;
  const len = rawText.length;

  const fail = (message: string): never => {
    throw new Error(message);
  };

  const skipWs = () => {
    while (i < len) {
      const ch = rawText.charCodeAt(i);
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) i += 1;
      else break;
    }
  };

  const tickNode = () => {
    nodes += 1;
    if (nodes > limits.maxNodes) {
      fail(`JSON ノード数が上限（${limits.maxNodes}）を超えています。`);
    }
  };

  const readHex4 = (): number => {
    if (i + 4 > len) fail("不正な Unicode エスケープです。");
    const hex = rawText.slice(i, i + 4);
    if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail("不正な Unicode エスケープです。");
    i += 4;
    return Number.parseInt(hex, 16);
  };

  const readString = (): string => {
    if (rawText[i] !== '"') fail("文字列の開始引用符がありません。");
    i += 1;
    let out = "";
    while (i < len) {
      const code = rawText.charCodeAt(i);
      if (code <= 0x1f || code === 0x7f) {
        fail("JSON 文字列に生の制御文字または DEL（0x7F）が含まれています。");
      }
      if (code === 0x22) {
        i += 1;
        return out;
      }
      if (code === 0x5c) {
        i += 1;
        if (i >= len) fail("JSON 文字列が途中で終了しています。");
        const esc = rawText[i];
        i += 1;
        if (esc === '"' || esc === "\\" || esc === "/") out += esc;
        else if (esc === "b") out += "\b";
        else if (esc === "f") out += "\f";
        else if (esc === "n") out += "\n";
        else if (esc === "r") out += "\r";
        else if (esc === "t") out += "\t";
        else if (esc === "u") {
          const u1 = readHex4();
          if (u1 >= 0xd800 && u1 <= 0xdbff) {
            if (rawText[i] !== "\\" || rawText[i + 1] !== "u") {
              fail("JSON に孤立した上位サロゲートが含まれています。");
            }
            i += 2;
            const u2 = readHex4();
            if (u2 < 0xdc00 || u2 > 0xdfff) {
              fail("JSON に不正なサロゲートペアが含まれています。");
            }
            out += String.fromCharCode(u1, u2);
          } else if (u1 >= 0xdc00 && u1 <= 0xdfff) {
            fail("JSON に孤立した下位サロゲートが含まれています。");
          } else {
            if (u1 <= 0x1f || u1 === 0x7f) {
              fail("JSON に制御文字エスケープまたは DEL（0x7F）が含まれています。");
            }
            out += String.fromCharCode(u1);
          }
        } else {
          fail("不正なエスケープ文字が含まれています。");
        }
      } else {
        out += rawText[i];
        i += 1;
      }
    }
    return fail("JSON 文字列が閉じられていません。");
  };

  const readNumber = (): number => {
    const start = i;
    if (rawText[i] === "-") i += 1;
    if (i >= len) fail("不正な数値です。");
    if (rawText[i] === "0") {
      i += 1;
    } else if (rawText[i] >= "1" && rawText[i] <= "9") {
      while (i < len && rawText[i] >= "0" && rawText[i] <= "9") i += 1;
    } else {
      fail("不正な数値（NaN/Infinity 等は不可）です。");
    }
    if (rawText[i] === ".") {
      i += 1;
      if (i >= len || rawText[i] < "0" || rawText[i] > "9") fail("小数部が不正です。");
      while (i < len && rawText[i] >= "0" && rawText[i] <= "9") i += 1;
    }
    if (rawText[i] === "e" || rawText[i] === "E") {
      i += 1;
      if (rawText[i] === "+" || rawText[i] === "-") i += 1;
      if (i >= len || rawText[i] < "0" || rawText[i] > "9") fail("指数部が不正です。");
      while (i < len && rawText[i] >= "0" && rawText[i] <= "9") i += 1;
    }
    const n = Number(rawText.slice(start, i));
    if (!Number.isFinite(n)) fail("非有限数値（NaN/Infinity）は許可されていません。");
    return normalizeSignedZero(n);
  };

  const readValue = (depth: number): unknown => {
    skipWs();
    if (i >= len) fail("JSON が途中で終了しています。");
    const ch = rawText[i];

    if (ch === "{") {
      if (depth + 1 > limits.maxDepth) {
        fail(`JSON の入れ子深さが上限（${limits.maxDepth}）を超えています。`);
      }
      tickNode();
      i += 1;
      skipWs();
      const obj: Record<string, unknown> = Object.create(null);
      const seenKeys = new Set<string>();
      if (rawText[i] === "}") {
        i += 1;
        return obj;
      }
      while (true) {
        skipWs();
        if (rawText[i] !== '"') fail("オブジェクトキーまたは末尾カンマが不正です。");
        const key = readString();
        if (FORBIDDEN_KEYS.has(key) && (key !== "__quarantined" || limits.forbidQuarantinedKey)) {
          fail(`許可されていないキー「${key}」が含まれています。`);
        }
        if (seenKeys.has(key)) {
          fail(`重複したキー「${key}」が含まれています。`);
        }
        seenKeys.add(key);
        skipWs();
        if (rawText[i] !== ":") fail("キーの後にコロンがありません。");
        i += 1;
        obj[key] = readValue(depth + 1);
        skipWs();
        if (rawText[i] === "}") {
          i += 1;
          return obj;
        }
        if (rawText[i] !== ",") fail("オブジェクト区切りカンマまたは閉じ括弧がありません。");
        i += 1;
      }
    }

    if (ch === "[") {
      if (depth + 1 > limits.maxDepth) {
        fail(`JSON の入れ子深さが上限（${limits.maxDepth}）を超えています。`);
      }
      tickNode();
      i += 1;
      skipWs();
      const arr: unknown[] = [];
      if (rawText[i] === "]") {
        i += 1;
        return arr;
      }
      while (true) {
        arr.push(readValue(depth + 1));
        skipWs();
        if (rawText[i] === "]") {
          i += 1;
          return arr;
        }
        if (rawText[i] !== ",") fail("配列区切りカンマまたは閉じ括弧がありません。");
        i += 1;
      }
    }

    if (ch === '"') {
      tickNode();
      return readString();
    }
    if (ch === "-" || (ch >= "0" && ch <= "9")) {
      tickNode();
      return readNumber();
    }
    if (rawText.startsWith("true", i)) {
      tickNode();
      i += 4;
      return true;
    }
    if (rawText.startsWith("false", i)) {
      tickNode();
      i += 5;
      return false;
    }
    if (rawText.startsWith("null", i)) {
      tickNode();
      i += 4;
      return null;
    }
    return fail("JSON 構文が不正です。");
  };

  try {
    const value = readValue(0);
    skipWs();
    if (i !== len) {
      return { ok: false, message: "JSON ルート要素の後に余分な文字があります。" };
    }
    return { ok: true, value };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : "JSON の解析に失敗しました。",
    };
  }
}

export function validateLabDistributionStats(raw: unknown): LabDistributionStats | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (
    !Object.hasOwn(obj, "mean") ||
    !Object.hasOwn(obj, "covariance") ||
    !Object.hasOwn(obj, "sampleCount")
  ) {
    return null;
  }
  const { mean, covariance, sampleCount } = obj;
  if (
    !Array.isArray(mean) ||
    mean.length !== 3 ||
    !mean.every((n) => typeof n === "number" && Number.isFinite(n))
  ) {
    return null;
  }
  if (!Array.isArray(covariance) || covariance.length !== 3) return null;
  const covRows: [number, number, number][] = [];
  for (const row of covariance) {
    if (
      !Array.isArray(row) ||
      row.length !== 3 ||
      !row.every((n) => typeof n === "number" && Number.isFinite(n))
    ) {
      return null;
    }
    covRows.push([row[0] as number, row[1] as number, row[2] as number]);
  }
  if (typeof sampleCount !== "number" || !Number.isInteger(sampleCount) || sampleCount <= 0) {
    return null;
  }
  return {
    mean: [mean[0] as number, mean[1] as number, mean[2] as number],
    covariance: [covRows[0], covRows[1], covRows[2]],
    sampleCount,
  };
}

export function validateColorTransferConfig(raw: unknown):
  | {
      readonly ok: true;
      readonly config: ColorTransferConfig;
    }
  | {
      readonly ok: false;
      readonly message: string;
    } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, message: "設定オブジェクトの形式が不正です。" };
  }
  const obj = raw as Record<string, unknown>;
  const required = [
    "referenceId",
    "method",
    "intensity",
    "preserveLuminance",
    "maxGain",
    "lutSize",
    "wipePosition",
    "customTitle",
  ];
  for (const key of required) {
    if (!Object.hasOwn(obj, key)) {
      return { ok: false, message: `必須項目「${key}」が不足しています。` };
    }
  }
  if (!ALLOWED_REFERENCE_IDS.includes(obj.referenceId as ColorTransferReferenceId)) {
    return { ok: false, message: "未知の参照見本 ID が指定されています。" };
  }
  if (!ALLOWED_TRANSFER_METHODS.includes(obj.method as ColorTransferMethod)) {
    return { ok: false, message: "未知の転写方式が指定されています。" };
  }
  if (
    typeof obj.intensity !== "number" ||
    !Number.isFinite(obj.intensity) ||
    obj.intensity < 0 ||
    obj.intensity > 100
  ) {
    return { ok: false, message: "適用強度は 0〜100 の範囲である必要があります。" };
  }
  if (typeof obj.preserveLuminance !== "boolean") {
    return { ok: false, message: "輝度保持フラグが真偽値ではありません。" };
  }
  if (
    typeof obj.maxGain !== "number" ||
    !Number.isFinite(obj.maxGain) ||
    obj.maxGain < 1 ||
    obj.maxGain > 4
  ) {
    return { ok: false, message: "過剰ゲイン上限は 1.0〜4.0 の範囲である必要があります。" };
  }
  if (!ALLOWED_LUT_SIZES.includes(obj.lutSize as ColorTransferLutSize)) {
    return { ok: false, message: "LUT 格子サイズは 9 / 17 / 33 のいずれかである必要があります。" };
  }
  if (
    typeof obj.wipePosition !== "number" ||
    !Number.isFinite(obj.wipePosition) ||
    obj.wipePosition < 0 ||
    obj.wipePosition > 100
  ) {
    return { ok: false, message: "ワイプ位置は 0〜100 の範囲である必要があります。" };
  }
  const titleCheck = sanitizeLutTitleForDisplay(obj.customTitle as string);
  if (!titleCheck.ok) {
    return { ok: false, message: titleCheck.error ?? "カスタムタイトルが不正です。" };
  }

  return {
    ok: true,
    config: {
      referenceId: obj.referenceId as ColorTransferReferenceId,
      method: obj.method as ColorTransferMethod,
      intensity: normalizeSignedZero(obj.intensity),
      preserveLuminance: obj.preserveLuminance,
      maxGain: normalizeSignedZero(obj.maxGain),
      lutSize: obj.lutSize as ColorTransferLutSize,
      wipePosition: normalizeSignedZero(obj.wipePosition),
      customTitle: titleCheck.sanitized,
    },
  };
}

export function exportTransferPackToJson(pack: {
  readonly config: ColorTransferConfig;
  readonly customReferenceStats: LabDistributionStats | null;
}): string {
  const payload: ColorTransferJsonPack = {
    schema: COLOR_TRANSFER_SCHEMA,
    config: pack.config,
    customReferenceStats: pack.customReferenceStats,
  };
  return JSON.stringify(payload, null, 2);
}

export function parseStrictTransferJsonPack(
  rawText: string,
):
  | { readonly ok: true; readonly pack: ColorTransferJsonPack }
  | { readonly ok: false; readonly message: string } {
  const parsed = parseStrictJsonText(rawText, {
    maxBytes: SINGLE_PACK_MAX_UTF8_BYTES,
    maxNodes: SINGLE_PACK_MAX_NODES,
    maxDepth: MAX_JSON_DEPTH,
    forbidQuarantinedKey: true,
  });
  if (!parsed.ok) return parsed;
  const root = parsed.value;
  if (!root || typeof root !== "object" || Array.isArray(root)) {
    return { ok: false, message: "JSON ルートはオブジェクトである必要があります。" };
  }
  const obj = root as Record<string, unknown>;
  if (!Object.hasOwn(obj, "schema") || obj.schema !== COLOR_TRANSFER_SCHEMA) {
    return { ok: false, message: "スキーマバージョンが一致しません。" };
  }
  if (!Object.hasOwn(obj, "config")) {
    return { ok: false, message: "必須項目「config」が不足しています。" };
  }
  const cfgCheck = validateColorTransferConfig(obj.config);
  if (!cfgCheck.ok) return cfgCheck;

  let customStats: LabDistributionStats | null = null;
  if (Object.hasOwn(obj, "customReferenceStats") && obj.customReferenceStats !== null) {
    customStats = validateLabDistributionStats(obj.customReferenceStats);
    if (!customStats) {
      return { ok: false, message: "カスタム参照統計データの形式が不正です。" };
    }
  }
  return {
    ok: true,
    pack: {
      schema: COLOR_TRANSFER_SCHEMA,
      config: cfgCheck.config,
      customReferenceStats: customStats,
    },
  };
}

// ---------------------------------------------------------------------------
// Export sanitizers: CSV / Markdown / SVG
// ---------------------------------------------------------------------------

// Single-pass regex stripping local filesystem paths:
// - file:///... and file://localhost/... (including extensionless `file:///Users/alice/project v1.0` without swallowing trailing `and 1/2` or `https://...`)
// - Unix /Users|home|var|tmp|etc|opt|mnt|Volumes|private/...
// - Windows C:\... and C:/...
// while preserving http(s)://, standalone v1.0, and 1/2.
const LOCAL_PATH_RE =
  /file:\/\/(?:localhost)?\/[^\s"'<>|]+(?:\s+v\d+(?:\.\d+)*)?|(?<![A-Za-z0-9:/])(?:\/(?:Users|home|var|tmp|etc|opt|mnt|Volumes|private)\/[^\s"'<>|]+|[A-Za-z]:[\\/][^\s"'<>|]+)/gi;

export function stripLocalPaths(text: string): string {
  return text.replace(LOCAL_PATH_RE, "[local-path]");
}

function stripLeadingInertForFormula(text: string): string {
  // Skip spaces, NBSP, fullwidth space \u3000, ZW \u200B-\u200D, CR/LF-less controls, embedded BOM.
  // Intentionally DO NOT skip \t (0x09) or \r (0x0D) so leading tab/CR still triggers formula prefix.
  let idx = 0;
  while (idx < text.length) {
    const code = text.charCodeAt(idx);
    if (code === 0x09 || code === 0x0d) break;
    if (
      code === 0x20 ||
      code === 0x0a ||
      code === 0xa0 ||
      code === 0x3000 ||
      code === 0xfeff ||
      (code >= 0x200b && code <= 0x200d) ||
      (code <= 0x1f && code !== 0x09 && code !== 0x0d) ||
      code === 0x7f
    ) {
      idx += 1;
      continue;
    }
    break;
  }
  return text.slice(idx);
}

export function sanitizeCsvCell(raw: string): string {
  const withoutBom = raw.replace(/^\uFEFF+/, "");
  const pathStripped = stripLocalPaths(withoutBom);
  const effectiveStart = stripLeadingInertForFormula(pathStripped);
  const needsFormulaGuard = effectiveStart.length > 0 && /^[=+\-@\t\r]/.test(effectiveStart);
  const guarded = needsFormulaGuard ? `'${pathStripped}` : pathStripped;
  if (/[",\r\n]/.test(guarded)) {
    return `"${guarded.replace(/"/g, '""')}"`;
  }
  return guarded;
}

export function exportTransferReportToCsv(params: {
  readonly config: ColorTransferConfig;
  readonly metrics: DeltaEMetrics;
  readonly referenceLabel: string;
}): string {
  const fmtNum = (n: number, digits = 2) =>
    Number.isFinite(n) ? normalizeSignedZero(n).toFixed(digits) : "—";
  const rows: readonly (readonly string[])[] = [
    ["項目", "値"],
    ["タイトル", params.config.customTitle],
    ["参照見本", params.referenceLabel],
    ["転写方式", params.config.method],
    ["適用強度(%)", fmtNum(params.config.intensity, 1)],
    ["輝度保持", params.config.preserveLuminance ? "ON" : "OFF"],
    ["過剰ゲイン上限", fmtNum(params.config.maxGain, 2)],
    [
      "3D LUT 格子精度",
      `${params.config.lutSize}x${params.config.lutSize}x${params.config.lutSize}`,
    ],
    ["ΔE76 適用前", params.metrics.hasData ? fmtNum(params.metrics.beforeDeltaE, 2) : "—"],
    ["ΔE76 適用後", params.metrics.hasData ? fmtNum(params.metrics.afterDeltaE, 2) : "—"],
    ["ΔE76 改善量", params.metrics.hasData ? fmtNum(params.metrics.improvement, 2) : "—"],
  ];
  const csvBody = rows.map((row) => row.map(sanitizeCsvCell).join(",")).join("\r\n");
  return `\uFEFF${csvBody.replace(/^\uFEFF+/, "")}\r\n`;
}

const INVISIBLE_GAP = "[\\uFEFF\\u200B-\\u200D\\x00-\\x1F\\x7F\\s]*";
const DANGEROUS_SCHEME_RE = new RegExp(
  `${INVISIBLE_GAP}(?:j${INVISIBLE_GAP}a${INVISIBLE_GAP}v${INVISIBLE_GAP}a${INVISIBLE_GAP}s${INVISIBLE_GAP}c${INVISIBLE_GAP}r${INVISIBLE_GAP}i${INVISIBLE_GAP}p${INVISIBLE_GAP}t|d${INVISIBLE_GAP}a${INVISIBLE_GAP}t${INVISIBLE_GAP}a|v${INVISIBLE_GAP}b${INVISIBLE_GAP}s${INVISIBLE_GAP}c${INVISIBLE_GAP}r${INVISIBLE_GAP}i${INVISIBLE_GAP}p${INVISIBLE_GAP}t)${INVISIBLE_GAP}:`,
  "gi",
);

function sanitizeMarkdownInline(raw: string): string {
  // 1) Remove local paths FIRST
  let text = stripLocalPaths(raw);
  // 2) Neutralize dangerous URL schemes even when BOM / zero-width / control chars are injected inside scheme letters
  text = text.replace(DANGEROUS_SCHEME_RE, "[blocked-scheme]:");
  // 3) Single-pass escape & newline neutralization (preserve our internal markers, zero double-escaping)
  return text.replace(/\[(?:local-path|blocked-scheme)\]|[\r\n]+|[\\`*_{}[\]()#+\-.!|<>]/g, (m) => {
    if (m === "[local-path]" || m === "[blocked-scheme]") return m;
    if (m.startsWith("\r") || m.startsWith("\n")) return " ";
    if (m === "<") return "&lt;";
    if (m === ">") return "&gt;";
    if (m === "|") return "\\|";
    if (m === "\\") return "\\\\";
    if (m === "[" || m === "]" || m === "(" || m === ")" || m === "`" || m === "*" || m === "_") {
      return `\\${m}`;
    }
    return m;
  });
}

export function exportTransferReportToMarkdown(params: {
  readonly config: ColorTransferConfig;
  readonly metrics: DeltaEMetrics;
  readonly referenceLabel: string;
}): string {
  const fmt = (n: number, digits = 2) =>
    Number.isFinite(n) ? normalizeSignedZero(n).toFixed(digits) : "—";
  const lines = [
    `# カラー転写・3D LUT レポート`,
    "",
    "| 項目 | 値 |",
    "| :--- | :--- |",
    `| タイトル | ${sanitizeMarkdownInline(params.config.customTitle)} |`,
    `| 参照見本 | ${sanitizeMarkdownInline(params.referenceLabel)} |`,
    `| 転写方式 | ${params.config.method === "optimal_transport" ? "最適輸送（共分散整合）" : "Reinhard（チャネル別）"} |`,
    `| 適用強度 | ${fmt(params.config.intensity, 1)}% |`,
    `| 輝度保持 | ${params.config.preserveLuminance ? "有効" : "無効"} |`,
    `| 過剰ゲイン上限 | ${fmt(params.config.maxGain, 2)} |`,
    `| 格子精度 | ${params.config.lutSize}³ |`,
    `| ΔE76 適用前 | ${params.metrics.hasData ? fmt(params.metrics.beforeDeltaE, 2) : "—"} |`,
    `| ΔE76 適用後 | ${params.metrics.hasData ? fmt(params.metrics.afterDeltaE, 2) : "—"} |`,
    `| ΔE76 改善量 | ${params.metrics.hasData ? fmt(params.metrics.improvement, 2) : "—"} |`,
    "",
  ];
  return lines.join("\n");
}

const DARK_SVG_HEX_MAP: Readonly<Record<string, string>> = Object.freeze({
  "--bg-canvas": "#141518",
  "--border-default": "#343841",
  "--border-subtle": "#2b2f37",
  "--text-primary": "#e6e8ec",
  "--text-secondary": "#b0b6c2",
  "--accent-focus": "#4b8df8",
});

const LIGHT_SVG_HEX_MAP: Readonly<Record<string, string>> = Object.freeze({
  "--bg-canvas": "#eef1f6",
  "--border-default": "#cbd5e1",
  "--border-subtle": "#e2e8f0",
  "--text-primary": "#0f172a",
  "--text-secondary": "#334155",
  "--accent-focus": "#1d4ed8",
});

export function resolveThemeHex(varName: string, theme: "dark" | "light" = "dark"): string {
  const map = theme === "light" ? LIGHT_SVG_HEX_MAP : DARK_SVG_HEX_MAP;
  return Object.hasOwn(map, varName) ? map[varName] : theme === "light" ? "#0f172a" : "#e6e8ec";
}

function xmlEscape(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

function safeSvgCoord(value: number, fallback = 0): string {
  return (Number.isFinite(value) ? normalizeSignedZero(value) : fallback).toFixed(2);
}

export function exportRgbSliceSvgMarkup(
  vectors: readonly RgbSliceVector[],
  options: { readonly title: string; readonly theme?: "dark" | "light" },
): string {
  const theme = options.theme ?? "dark";
  const bg = resolveThemeHex("--bg-canvas", theme);
  const border = resolveThemeHex("--border-default", theme);
  const fg = resolveThemeHex("--text-primary", theme);
  const accent = resolveThemeHex("--accent-focus", theme);
  const escapedTitle = xmlEscape(stripLocalPaths(options.title));

  const body: string[] = [];
  for (const v of vectors) {
    const x1 = safeSvgCoord(v.inX, 16);
    const y1 = safeSvgCoord(v.inY, 16);
    const x2 = safeSvgCoord(v.outX, 16);
    const y2 = safeSvgCoord(v.outY, 16);
    body.push(
      `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${fg}" stroke-width="1.2" />`,
      `<circle cx="${x1}" cy="${y1}" r="3.5" fill="${xmlEscape(v.inHex)}" stroke="${border}" stroke-width="0.8" />`,
      `<circle cx="${x2}" cy="${y2}" r="2.2" fill="${xmlEscape(v.outHex)}" stroke="${accent}" stroke-width="0.8" />`,
    );
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160" width="320" height="320" role="img" aria-label="${escapedTitle}">`,
    `<title>${escapedTitle}</title>`,
    `<rect x="0" y="0" width="160" height="160" fill="${bg}" stroke="${border}" stroke-width="1" />`,
    ...body,
    `</svg>`,
    "",
  ].join("\n");
}
