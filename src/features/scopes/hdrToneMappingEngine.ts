// ---------------------------------------------------------------------------
// HDR10 (SMPTE ST 2084 PQ) / HLG (ARIB STD-B67) / ITU-R BT.2390 Hermite EETF
// Pure physical color-conversion, tone-mapping, telemetry & safe-export engine
// ---------------------------------------------------------------------------

export type HdrMasteringPeakNits = 1000 | 4000 | 10000;
export type HdrTargetPeakNits = 100 | 200 | 400 | 600 | 1000 | 4000;
export type HdrTargetSpecId = "hdr10_pq_1000" | "hdr10_pq_4000" | "hlg_1000" | "sdr_rec709_100";
export type HdrScenePresetId =
  | "cinema_night_neon"
  | "sunset_specular_4000"
  | "broadcast_hlg_sports"
  | "anime_hdr_laser"
  | "sdr_safe_dialogue"
  | "hdr_clip_stress";
export type HdrMdcvGamut = "p3_d65" | "rec2020";
export type HdrDeliveryVerdict = "pass" | "warn" | "fail";
export type HdrTransferType = "pq" | "hlg" | "sdr";

export interface HdrToneMappingSettings {
  readonly sceneId: HdrScenePresetId;
  readonly targetSpec: HdrTargetSpecId;
  readonly masteringPeakNits: HdrMasteringPeakNits;
  readonly targetPeakNits: HdrTargetPeakNits;
  readonly applyToneMapping: boolean;
  readonly kneeStartBias: number; // -0.20 .. 0.20
  readonly trimLift: number; // -0.20 .. 0.20
  readonly trimGamma: number; // 0.50 .. 2.00
  readonly trimGain: number; // 0.50 .. 2.00
  readonly trimSaturation: number; // 0.00 .. 2.00
  readonly chromaPreserve: number; // 0.00 .. 1.00
}

export interface HdrTargetSpecMeta {
  readonly id: HdrTargetSpecId;
  readonly label: string;
  readonly shortLabel: string;
  readonly transfer: HdrTransferType;
  readonly defaultPeakNits: HdrTargetPeakNits;
  readonly maxFallLimitNits: number;
  readonly mdcvGamut: HdrMdcvGamut;
  readonly mdcvLabel: string;
}

export interface HdrSceneSample {
  readonly nits: number;
  readonly weight: number;
  readonly chroma: number; // 0 .. 1 relative chroma energy
}

export interface HdrScenePresetSpec {
  readonly id: HdrScenePresetId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly transfer: HdrTransferType;
  readonly nominalPeakNits: number;
  readonly recommendedMasteringPeakNits: HdrMasteringPeakNits;
  readonly mdcvGamut: HdrMdcvGamut;
  readonly samples: readonly HdrSceneSample[];
}

export interface HdrCurveSample {
  readonly inputPq: number;
  readonly outputPq: number;
  readonly inputNits: number;
  readonly outputNits: number;
  readonly identityNits: number;
}

export interface HdrHistogramBin {
  readonly id: string;
  readonly label: string;
  readonly minNits: number;
  readonly maxNits: number;
  readonly zone: "sdr" | "hdr" | "over";
  readonly inputPct: number;
  readonly outputPct: number;
}

export interface HdrMasterEvaluation {
  readonly sceneId: HdrScenePresetId;
  readonly sceneLabel: string;
  readonly targetSpec: HdrTargetSpecId;
  readonly targetPeakNits: HdrTargetPeakNits;
  readonly masteringPeakNits: HdrMasteringPeakNits;
  readonly targetMaxCllLimitNits: number;
  readonly targetMaxFallLimitNits: number;
  readonly mdcvGamut: HdrMdcvGamut;
  readonly mdcvLabel: string;
  readonly systemGamma: number;
  readonly applyToneMapping: boolean;
  readonly rolloffActive: boolean;
  readonly rolloffCompressionPct: number;
  readonly kneeStartNits: number;
  readonly inputMaxCllNits: number;
  readonly inputMaxFallNits: number;
  readonly inputP99Nits: number;
  readonly inputAboveSdrPct: number;
  readonly inputClippedAreaPct: number;
  readonly outputMaxCllNits: number;
  readonly outputMaxFallNits: number;
  readonly outputP99Nits: number;
  readonly outputAboveSdrPct: number;
  readonly outputClippedAreaPct: number;
  readonly clipReductionPct: number;
  readonly chromaRetentionPct: number;
  readonly verdict: HdrDeliveryVerdict;
  readonly verdictLabel: string;
  readonly reasons: readonly string[];
  readonly curveSamples: readonly HdrCurveSample[];
  readonly histogramBins: readonly HdrHistogramBin[];
}

export interface HdrJsonLimits {
  readonly maxBytes: number;
  readonly maxNodes: number;
  readonly maxDepth: number;
}

export interface HdrStrictJsonResult {
  readonly ok: boolean;
  readonly value?: unknown;
  readonly error?: string;
}

export interface HdrJsonImportResult {
  readonly ok: boolean;
  readonly settings?: HdrToneMappingSettings;
  readonly label?: string;
  readonly error?: string;
}

export const HDR_PACK_SCHEMA = "shitateya.hdr-tone-mapping-pack";
export const HDR_PACK_VERSION = 1;
export const MAX_HDR_PACK_BYTES = 1_048_576; // 1 MiB UTF-8
export const MAX_HDR_STORAGE_BYTES = 4 * 1024 * 1024; // 4 MiB UTF-8
export const MAX_HDR_PACK_NODES = 10_000;
export const MAX_HDR_STORAGE_NODES = 100_000;
export const MAX_HDR_JSON_DEPTH = 16;

export const HDR_PACK_JSON_LIMITS: HdrJsonLimits = {
  maxBytes: MAX_HDR_PACK_BYTES,
  maxNodes: MAX_HDR_PACK_NODES,
  maxDepth: MAX_HDR_JSON_DEPTH,
};

export const HDR_STORAGE_JSON_LIMITS: HdrJsonLimits = {
  maxBytes: MAX_HDR_STORAGE_BYTES,
  maxNodes: MAX_HDR_STORAGE_NODES,
  maxDepth: MAX_HDR_JSON_DEPTH,
};

export const HDR_MASTERING_PEAKS: readonly HdrMasteringPeakNits[] = [1000, 4000, 10000];
export const HDR_TARGET_PEAKS: readonly HdrTargetPeakNits[] = [100, 200, 400, 600, 1000, 4000];

// SMPTE ST 2084 PQ exact constants
const PQ_M1 = 2610 / 16384;
const PQ_M2 = (2523 / 4096) * 128;
const PQ_C1 = 3424 / 4096;
const PQ_C2 = (2413 / 4096) * 32;
const PQ_C3 = (2392 / 4096) * 32;
const PQ_MAX_NITS = 10000;

// ARIB STD-B67 HLG exact constants
const HLG_A = 0.17883277;
const HLG_B = 1 - 4 * HLG_A;
const HLG_C = 0.5 - HLG_A * Math.log(4 * HLG_A);

export const HDR_SVG_HEX_PALETTE = {
  bg: "#101216",
  surface: "#181c22",
  border: "#343b46",
  grid: "#252b34",
  text: "#f1f5f9",
  textMuted: "#cbd5e1",
  identity: "#64748b",
  curve: "#38bdf8",
  targetLimit: "#f59e0b",
  knee: "#a78bfa",
  peakIn: "#ef4444",
  peakOut: "#22c55e",
  zoneSdr: "#38bdf8",
  zoneHdr: "#22c55e",
  zoneOver: "#ef4444",
  inputBar: "#64748b",
  pass: "#22c55e",
  warn: "#f59e0b",
  fail: "#ef4444",
} as const;

export const HDR_TARGET_SPECS: Readonly<Record<HdrTargetSpecId, HdrTargetSpecMeta>> = {
  hdr10_pq_1000: {
    id: "hdr10_pq_1000",
    label: "HDR10 PQ 1000 nit",
    shortLabel: "HDR10 1000",
    transfer: "pq",
    defaultPeakNits: 1000,
    maxFallLimitNits: 400,
    mdcvGamut: "p3_d65",
    mdcvLabel: "P3-D65 / 1000 nit",
  },
  hdr10_pq_4000: {
    id: "hdr10_pq_4000",
    label: "HDR10 PQ 4000 nit",
    shortLabel: "HDR10 4000",
    transfer: "pq",
    defaultPeakNits: 4000,
    maxFallLimitNits: 1000,
    mdcvGamut: "rec2020",
    mdcvLabel: "Rec.2020 / 4000 nit",
  },
  hlg_1000: {
    id: "hlg_1000",
    label: "HLG 1000 nit (BT.2100)",
    shortLabel: "HLG 1000",
    transfer: "hlg",
    defaultPeakNits: 1000,
    maxFallLimitNits: 400,
    mdcvGamut: "rec2020",
    mdcvLabel: "Rec.2020 / HLG 1000",
  },
  sdr_rec709_100: {
    id: "sdr_rec709_100",
    label: "SDR Rec.709 100 nit",
    shortLabel: "SDR 100",
    transfer: "sdr",
    defaultPeakNits: 100,
    maxFallLimitNits: 80,
    mdcvGamut: "p3_d65",
    mdcvLabel: "Rec.709 互換 / 100 nit",
  },
};

export const HDR_TARGET_SPEC_LIST: readonly HdrTargetSpecMeta[] = [
  HDR_TARGET_SPECS.hdr10_pq_1000,
  HDR_TARGET_SPECS.hdr10_pq_4000,
  HDR_TARGET_SPECS.hlg_1000,
  HDR_TARGET_SPECS.sdr_rec709_100,
];

export const HDR_SCENE_PRESETS: readonly HdrScenePresetSpec[] = [
  {
    id: "cinema_night_neon",
    label: "夜景ネオン（1000 nit 適合）",
    shortLabel: "夜景ネオン",
    description: "暗部中心にネオン光源が最大 960 nit まで点在する HDR10 適合見本。",
    transfer: "pq",
    nominalPeakNits: 960,
    recommendedMasteringPeakNits: 1000,
    mdcvGamut: "p3_d65",
    samples: [
      { nits: 0.4, weight: 16, chroma: 0.15 },
      { nits: 2.5, weight: 20, chroma: 0.2 },
      { nits: 12, weight: 22, chroma: 0.35 },
      { nits: 45, weight: 16, chroma: 0.55 },
      { nits: 140, weight: 11, chroma: 0.78 },
      { nits: 360, weight: 8, chroma: 0.9 },
      { nits: 720, weight: 5, chroma: 0.95 },
      { nits: 960, weight: 2, chroma: 0.85 },
    ],
  },
  {
    id: "sunset_specular_4000",
    label: "逆光太陽（4000 nit 超過）",
    shortLabel: "逆光太陽",
    description: "海面反射と太陽芯が 4000 nit に達し、1000 nit 配信では EETF 圧縮が必要。",
    transfer: "pq",
    nominalPeakNits: 4000,
    recommendedMasteringPeakNits: 4000,
    mdcvGamut: "p3_d65",
    samples: [
      { nits: 3, weight: 10, chroma: 0.2 },
      { nits: 18, weight: 22, chroma: 0.35 },
      { nits: 65, weight: 26, chroma: 0.5 },
      { nits: 190, weight: 18, chroma: 0.65 },
      { nits: 520, weight: 11, chroma: 0.72 },
      { nits: 950, weight: 6, chroma: 0.68 },
      { nits: 2100, weight: 4.5, chroma: 0.55 },
      { nits: 4000, weight: 2.5, chroma: 0.42 },
    ],
  },
  {
    id: "broadcast_hlg_sports",
    label: "HLG スタジアム中継（1000 nit）",
    shortLabel: "HLG 中継",
    description: "ARIB STD-B67 準拠の屋外スタジアム中継見本。照明ピーク 980 nit。",
    transfer: "hlg",
    nominalPeakNits: 980,
    recommendedMasteringPeakNits: 1000,
    mdcvGamut: "rec2020",
    samples: [
      { nits: 8, weight: 10, chroma: 0.3 },
      { nits: 36, weight: 18, chroma: 0.48 },
      { nits: 92, weight: 24, chroma: 0.62 },
      { nits: 185, weight: 20, chroma: 0.65 },
      { nits: 340, weight: 13, chroma: 0.58 },
      { nits: 580, weight: 8, chroma: 0.52 },
      { nits: 820, weight: 4.5, chroma: 0.45 },
      { nits: 980, weight: 2.5, chroma: 0.38 },
    ],
  },
  {
    id: "anime_hdr_laser",
    label: "アニメ発光（6000 nit 超過）",
    shortLabel: "アニメ発光",
    description: "強烈なエネルギー発光により MaxCLL・MaxFALL 双方の超過を検証する見本。",
    transfer: "pq",
    nominalPeakNits: 6000,
    recommendedMasteringPeakNits: 10000,
    mdcvGamut: "rec2020",
    samples: [
      { nits: 6, weight: 8, chroma: 0.4 },
      { nits: 35, weight: 14, chroma: 0.58 },
      { nits: 120, weight: 18, chroma: 0.72 },
      { nits: 320, weight: 18, chroma: 0.85 },
      { nits: 760, weight: 16, chroma: 0.92 },
      { nits: 1500, weight: 12, chroma: 0.95 },
      { nits: 3200, weight: 9, chroma: 0.82 },
      { nits: 6000, weight: 5, chroma: 0.65 },
    ],
  },
  {
    id: "sdr_safe_dialogue",
    label: "SDR 基準対話（100 nit 透過）",
    shortLabel: "SDR 対話",
    description: "100 nit 以下の室内対話シーン。ロールオフ自動透過（0%）の基準確認用。",
    transfer: "sdr",
    nominalPeakNits: 95,
    recommendedMasteringPeakNits: 1000,
    mdcvGamut: "p3_d65",
    samples: [
      { nits: 1.5, weight: 16, chroma: 0.12 },
      { nits: 7, weight: 22, chroma: 0.22 },
      { nits: 18, weight: 24, chroma: 0.34 },
      { nits: 34, weight: 18, chroma: 0.42 },
      { nits: 56, weight: 11, chroma: 0.45 },
      { nits: 74, weight: 6, chroma: 0.35 },
      { nits: 88, weight: 2, chroma: 0.22 },
      { nits: 95, weight: 1, chroma: 0.15 },
    ],
  },
  {
    id: "hdr_clip_stress",
    label: "極端白飛び検証（10000 nit）",
    shortLabel: "白飛び検証",
    description: "ST 2084 フルレンジ 10000 nit までの白飛び収束と単調性を確認する見本。",
    transfer: "pq",
    nominalPeakNits: 10000,
    recommendedMasteringPeakNits: 10000,
    mdcvGamut: "rec2020",
    samples: [
      { nits: 2, weight: 14, chroma: 0.2 },
      { nits: 16, weight: 20, chroma: 0.32 },
      { nits: 60, weight: 22, chroma: 0.45 },
      { nits: 210, weight: 14, chroma: 0.58 },
      { nits: 680, weight: 10, chroma: 0.68 },
      { nits: 2400, weight: 8, chroma: 0.6 },
      { nits: 5800, weight: 7, chroma: 0.48 },
      { nits: 10000, weight: 5, chroma: 0.32 },
    ],
  },
];

export const DEFAULT_HDR_TONE_MAPPING_SETTINGS: HdrToneMappingSettings = {
  sceneId: "sunset_specular_4000",
  targetSpec: "hdr10_pq_1000",
  masteringPeakNits: 4000,
  targetPeakNits: 1000,
  applyToneMapping: true,
  kneeStartBias: 0,
  trimLift: 0,
  trimGamma: 1,
  trimGain: 1,
  trimSaturation: 1,
  chromaPreserve: 0.75,
};

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

export function getHdrScenePreset(sceneId: HdrScenePresetId): HdrScenePresetSpec {
  return HDR_SCENE_PRESETS.find((s) => s.id === sceneId) ?? HDR_SCENE_PRESETS[0];
}

// ---------------------------------------------------------------------------
// SMPTE ST 2084 PQ EOTF / OETF
// ---------------------------------------------------------------------------
export function pqToNits(pqSignal: number): number {
  if (!Number.isFinite(pqSignal) || pqSignal <= 0) return 0;
  if (pqSignal >= 1) return PQ_MAX_NITS;
  const ep = pqSignal ** (1 / PQ_M2);
  const num = Math.max(ep - PQ_C1, 0);
  const den = PQ_C2 - PQ_C3 * ep;
  if (den <= 0) return PQ_MAX_NITS;
  const y = (num / den) ** (1 / PQ_M1);
  return clamp(y * PQ_MAX_NITS, 0, PQ_MAX_NITS);
}

export function nitsToPq(nits: number): number {
  if (!Number.isFinite(nits) || nits <= 0) return 0;
  if (nits >= PQ_MAX_NITS) return 1;
  const y = nits / PQ_MAX_NITS;
  const ym1 = y ** PQ_M1;
  const num = PQ_C1 + PQ_C2 * ym1;
  const den = 1 + PQ_C3 * ym1;
  return clamp((num / den) ** PQ_M2, 0, 1);
}

// ---------------------------------------------------------------------------
// ARIB STD-B67 HLG Display-referred EOTF / Inverse EOTF
// ---------------------------------------------------------------------------
export function computeHlgSystemGamma(nominalPeakNits = 1000): number {
  const safePeak = Number.isFinite(nominalPeakNits) && nominalPeakNits > 0 ? nominalPeakNits : 1000;
  return 1.2 + 0.42 * Math.log10(safePeak / 1000);
}

export function hlgToNits(hlgSignal: number, nominalPeakNits = 1000): number {
  const lw = Number.isFinite(nominalPeakNits) && nominalPeakNits > 0 ? nominalPeakNits : 1000;
  if (!Number.isFinite(hlgSignal) || hlgSignal <= 0) return 0;
  const e = Math.min(1, hlgSignal);
  const sceneLinear = e <= 0.5 ? (e * e) / 3 : (Math.exp((e - HLG_C) / HLG_A) + HLG_B) / 12;
  const gamma = computeHlgSystemGamma(lw);
  return clamp(lw * Math.max(0, sceneLinear) ** gamma, 0, lw);
}

export function nitsToHlg(nits: number, nominalPeakNits = 1000): number {
  const lw = Number.isFinite(nominalPeakNits) && nominalPeakNits > 0 ? nominalPeakNits : 1000;
  if (!Number.isFinite(nits) || nits <= 0) return 0;
  if (nits >= lw) return 1;
  const gamma = computeHlgSystemGamma(lw);
  const sceneLinear = (nits / lw) ** (1 / gamma);
  if (sceneLinear <= 1 / 12) {
    return clamp(Math.sqrt(3 * sceneLinear), 0, 1);
  }
  return clamp(HLG_A * Math.log(12 * sceneLinear - HLG_B) + HLG_C, 0, 1);
}

// ---------------------------------------------------------------------------
// ITU-R BT.2390 Hermite EETF Roll-Off
// ---------------------------------------------------------------------------
export interface Bt2390EetfOptions {
  readonly masteringPeakNits: number;
  readonly targetPeakNits: number;
  readonly kneeStartBias: number;
  readonly refPeakNits?: number;
}

export interface Bt2390EetfResult {
  readonly outputNits: number;
  readonly kneeStartNits: number;
  readonly rolloffActive: boolean;
}

export function applyBt2390Eetf(inputNits: number, options: Bt2390EetfOptions): Bt2390EetfResult {
  if (!Number.isFinite(inputNits) || inputNits <= 0) {
    return { outputNits: 0, kneeStartNits: options.targetPeakNits, rolloffActive: false };
  }
  const safeTarget = clamp(options.targetPeakNits, 1, PQ_MAX_NITS);
  const safeMastering = clamp(options.masteringPeakNits, 1, PQ_MAX_NITS);
  const safeRefInput =
    options.refPeakNits !== undefined && Number.isFinite(options.refPeakNits)
      ? clamp(options.refPeakNits, 0, PQ_MAX_NITS)
      : inputNits;
  const safeBias = clamp(options.kneeStartBias, -0.2, 0.2);

  // Passthrough when mastering/input peak already fits within target peak
  if (safeMastering <= safeTarget && safeRefInput <= safeTarget) {
    return {
      outputNits: clamp(inputNits, 0, PQ_MAX_NITS),
      kneeStartNits: safeTarget,
      rolloffActive: false,
    };
  }

  const refPeak = Math.max(safeMastering, safeTarget, safeRefInput);
  const refPq = nitsToPq(refPeak);
  const targetPq = nitsToPq(safeTarget);
  const maxLum = refPq > 0 ? clamp(targetPq / refPq, 0.01, 1) : 1;

  if (maxLum >= 0.999999) {
    return {
      outputNits: clamp(inputNits, 0, PQ_MAX_NITS),
      kneeStartNits: safeTarget,
      rolloffActive: false,
    };
  }

  const ksBase = 1.5 * maxLum - 0.5;
  const ksMax = Math.max(0.05, Math.min(0.99, maxLum - 0.005));
  const ks = clamp(ksBase + safeBias, 0.05, ksMax);
  const kneeStartNits = pqToNits(ks * refPq);

  const e1 = refPq > 0 ? clamp(nitsToPq(inputNits) / refPq, 0, 1) : 0;
  if (e1 <= ks) {
    return {
      outputNits: clamp(inputNits, 0, safeTarget),
      kneeStartNits,
      rolloffActive: true,
    };
  }

  const t = clamp((e1 - ks) / (1 - ks), 0, 1);
  const t2 = t * t;
  const t3 = t2 * t;
  // Cap initial Hermite tangent at 3*(maxLum - ks) so P'(t) >= 0 and P(t) <= maxLum everywhere
  const tangent = Math.min(1 - ks, 3 * Math.max(0, maxLum - ks));
  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const e2 = clamp(h00 * ks + h10 * tangent + h01 * maxLum, ks, maxLum);
  const outNits = Math.min(safeTarget, pqToNits(e2 * refPq));

  return {
    outputNits: outNits,
    kneeStartNits,
    rolloffActive: true,
  };
}

// ---------------------------------------------------------------------------
// SDR Compatible Trim Pass (Lift / Gamma / Gain / Saturation / ChromaPreserve)
// ---------------------------------------------------------------------------
export function applySdrTrim(
  inputNits: number,
  targetPeakNits: number,
  settings: Pick<HdrToneMappingSettings, "trimLift" | "trimGamma" | "trimGain">,
): number {
  if (!Number.isFinite(inputNits) || inputNits <= 0) return 0;
  if (settings.trimLift === 0 && settings.trimGamma === 1 && settings.trimGain === 1) {
    return clamp(inputNits, 0, PQ_MAX_NITS);
  }
  const safeTarget = Math.max(1, targetPeakNits);
  const x = inputNits / safeTarget;
  const lifted = Math.max(0, x + settings.trimLift * (1 - Math.min(1, x)));
  const gained = Math.max(0, lifted * settings.trimGain);
  const gamma = clamp(settings.trimGamma, 0.5, 2.0);
  const gammaed = gained > 0 ? gained ** (1 / gamma) : 0;
  return clamp(gammaed * safeTarget, 0, PQ_MAX_NITS);
}

// ---------------------------------------------------------------------------
// Full HDR Master Evaluation & SVG Model Construction
// ---------------------------------------------------------------------------
interface WeightedSample {
  nits: number;
  weight: number;
}

function computePercentile(samples: readonly WeightedSample[], p: number): number {
  if (samples.length === 0) return 0;
  const sorted = [...samples].sort((a, b) => a.nits - b.nits);
  const total = sorted.reduce((acc, s) => acc + s.weight, 0);
  if (total <= 0) return 0;
  const threshold = total * clamp(p, 0, 1);
  let acc = 0;
  for (const s of sorted) {
    acc += s.weight;
    if (acc >= threshold) return s.nits;
  }
  return sorted[sorted.length - 1].nits;
}

function buildHistogramBins(
  inSamples: readonly WeightedSample[],
  outSamples: readonly WeightedSample[],
  totalWeight: number,
  targetPeakNits: number,
): HdrHistogramBin[] {
  const ranges: readonly {
    id: string;
    label: string;
    min: number;
    max: number;
    inclusiveMax?: boolean;
  }[] = [
    { id: "0-10", label: "0–10", min: 0, max: 10 },
    { id: "10-50", label: "10–50", min: 10, max: 50 },
    { id: "50-100", label: "50–100", min: 50, max: 100 },
    { id: "100-400", label: "100–400", min: 100, max: 400 },
    { id: "400-1000", label: "400–1k", min: 400, max: 1000 },
    { id: "1000-4000", label: "1k–4k", min: 1000, max: 4000 },
    { id: "4000-10000", label: "4k–10k", min: 4000, max: 10000, inclusiveMax: true },
  ];

  const denom = totalWeight > 0 ? totalWeight : 1;
  return ranges.map((r) => {
    const inBin = (nits: number) =>
      nits >= r.min && (r.inclusiveMax ? nits <= r.max : nits < r.max);
    let inW = 0;
    let outW = 0;
    for (const s of inSamples) if (inBin(s.nits)) inW += s.weight;
    for (const s of outSamples) if (inBin(s.nits)) outW += s.weight;
    const zone: "sdr" | "hdr" | "over" =
      r.min >= targetPeakNits ? "over" : r.max <= 100 ? "sdr" : "hdr";
    return {
      id: r.id,
      label: r.label,
      minNits: r.min,
      maxNits: r.max,
      zone,
      inputPct: (inW / denom) * 100,
      outputPct: (outW / denom) * 100,
    };
  });
}

export function evaluateHdrMaster(settings: HdrToneMappingSettings): HdrMasterEvaluation {
  const scene = getHdrScenePreset(settings.sceneId);
  const spec = HDR_TARGET_SPECS[settings.targetSpec];
  const targetPeak = settings.targetPeakNits;
  const masteringPeak = settings.masteringPeakNits;
  const maxFallLimit = spec.maxFallLimitNits;
  const totalWeight = scene.samples.reduce((acc, s) => acc + s.weight, 0);
  const safeTotal = totalWeight > 0 ? totalWeight : 1;

  const inputMaxCll = scene.samples.reduce((m, s) => Math.max(m, s.nits), 0);
  const shouldRolloff = settings.applyToneMapping && inputMaxCll > targetPeak;

  const inSamples: WeightedSample[] = scene.samples.map((s) => ({
    nits: s.nits,
    weight: s.weight,
  }));

  let kneeStartNits: number = targetPeak;
  let rolloffActive = false;

  if (shouldRolloff) {
    const probe = applyBt2390Eetf(inputMaxCll, {
      masteringPeakNits: masteringPeak,
      targetPeakNits: targetPeak,
      kneeStartBias: settings.kneeStartBias,
      refPeakNits: inputMaxCll,
    });
    kneeStartNits = probe.kneeStartNits;
    rolloffActive = probe.rolloffActive;
  }

  let inSum = 0;
  let outSum = 0;
  let inAboveSdrW = 0;
  let outAboveSdrW = 0;
  let inClipW = 0;
  let outClipW = 0;
  let outputMaxCll = 0;
  let totalReductionRatio = 0;

  const outSamples: WeightedSample[] = [];
  const clipThreshold = targetPeak * 1.0001;

  for (const s of scene.samples) {
    inSum += s.nits * s.weight;
    if (s.nits > 100) inAboveSdrW += s.weight;
    if (s.nits > clipThreshold) inClipW += s.weight;

    const afterEetf = rolloffActive
      ? applyBt2390Eetf(s.nits, {
          masteringPeakNits: masteringPeak,
          targetPeakNits: targetPeak,
          kneeStartBias: settings.kneeStartBias,
          refPeakNits: inputMaxCll,
        }).outputNits
      : s.nits;

    const outNits = applySdrTrim(afterEetf, targetPeak, settings);
    outSamples.push({ nits: outNits, weight: s.weight });
    outSum += outNits * s.weight;
    if (outNits > 100) outAboveSdrW += s.weight;
    if (outNits > clipThreshold) outClipW += s.weight;
    if (outNits > outputMaxCll) outputMaxCll = outNits;
    if (s.nits > 0) {
      totalReductionRatio += Math.max(0, (s.nits - afterEetf) / s.nits) * s.weight;
    }
  }

  const inputMaxFall = inSum / safeTotal;
  const outputMaxFall = outSum / safeTotal;
  const inputP99 = computePercentile(inSamples, 0.99);
  const outputP99 = computePercentile(outSamples, 0.99);
  const inputAboveSdrPct = (inAboveSdrW / safeTotal) * 100;
  const outputAboveSdrPct = (outAboveSdrW / safeTotal) * 100;
  const inputClippedAreaPct = (inClipW / safeTotal) * 100;
  const outputClippedAreaPct = (outClipW / safeTotal) * 100;
  const clipReductionPct =
    inputClippedAreaPct > 0
      ? clamp(((inputClippedAreaPct - outputClippedAreaPct) / inputClippedAreaPct) * 100, -100, 100)
      : 0;
  const rolloffCompressionPct = rolloffActive
    ? clamp((totalReductionRatio / safeTotal) * 100, 0, 100)
    : 0;

  // Chroma retention accounts for saturation trim and luminance-compression rolloff
  const compressionPenalty =
    rolloffActive || settings.trimGain !== 1
      ? Math.max(0.08, rolloffCompressionPct / 100) * (1 - clamp(settings.chromaPreserve, 0, 1))
      : 0;
  const chromaRetentionPct = clamp(
    settings.trimSaturation * (1 - compressionPenalty * 0.65) * 100,
    0,
    200,
  );

  // Delivery verdict evaluation (strict thresholds matching scenario contract)
  const reasons: string[] = [];
  let verdict: HdrDeliveryVerdict = "pass";
  const isFail =
    outputMaxCll > targetPeak * 1.05 ||
    outputClippedAreaPct > 2.0 ||
    outputMaxFall > maxFallLimit * 1.15;
  const isWarn =
    !isFail &&
    (outputMaxCll > targetPeak * 1.001 ||
      outputClippedAreaPct > 0.0 ||
      outputMaxFall > maxFallLimit);

  if (outputMaxCll > targetPeak * 1.001) {
    reasons.push(`MaxCLL ${outputMaxCll.toFixed(0)} nit が上限 ${targetPeak} nit を超過`);
  }
  if (outputClippedAreaPct > 0.0) {
    reasons.push(`白飛び領域 ${outputClippedAreaPct.toFixed(1)}%`);
  }
  if (outputMaxFall > maxFallLimit) {
    reasons.push(`MaxFALL ${outputMaxFall.toFixed(0)} nit が基準 ${maxFallLimit} nit を超過`);
  }
  if (isFail) verdict = "fail";
  else if (isWarn) verdict = "warn";

  const verdictLabel = verdict === "pass" ? "適合" : verdict === "warn" ? "警告" : "超過";

  // Build 41-point tone curve across normalized PQ [0..1]
  const curveSamples: HdrCurveSample[] = [];
  const curveRefPeak = Math.max(inputMaxCll, masteringPeak, targetPeak);
  for (let i = 0; i <= 40; i += 1) {
    const pqIn = i / 40;
    const inNits = pqToNits(pqIn);
    const afterEetf = rolloffActive
      ? applyBt2390Eetf(inNits, {
          masteringPeakNits: masteringPeak,
          targetPeakNits: targetPeak,
          kneeStartBias: settings.kneeStartBias,
          refPeakNits: curveRefPeak,
        }).outputNits
      : inNits;
    const outNits = applySdrTrim(afterEetf, targetPeak, settings);
    curveSamples.push({
      inputPq: pqIn,
      outputPq: nitsToPq(outNits),
      inputNits: inNits,
      outputNits: outNits,
      identityNits: inNits,
    });
  }

  return {
    sceneId: scene.id,
    sceneLabel: scene.label,
    targetSpec: spec.id,
    targetPeakNits: targetPeak,
    masteringPeakNits: masteringPeak,
    targetMaxCllLimitNits: targetPeak,
    targetMaxFallLimitNits: maxFallLimit,
    mdcvGamut: spec.mdcvGamut,
    mdcvLabel: spec.mdcvLabel,
    systemGamma: computeHlgSystemGamma(targetPeak),
    applyToneMapping: settings.applyToneMapping,
    rolloffActive,
    rolloffCompressionPct,
    kneeStartNits,
    inputMaxCllNits: inputMaxCll,
    inputMaxFallNits: inputMaxFall,
    inputP99Nits: inputP99,
    inputAboveSdrPct,
    inputClippedAreaPct,
    outputMaxCllNits: outputMaxCll,
    outputMaxFallNits: outputMaxFall,
    outputP99Nits: outputP99,
    outputAboveSdrPct,
    outputClippedAreaPct,
    clipReductionPct,
    chromaRetentionPct,
    verdict,
    verdictLabel,
    reasons,
    curveSamples,
    histogramBins: buildHistogramBins(inSamples, outSamples, safeTotal, targetPeak),
  };
}

// ---------------------------------------------------------------------------
// Strict Iterative JSON Scanner (no recursion SO, exact UTF-8 byte & node limits)
// ---------------------------------------------------------------------------
const POISONED_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const RESERVED_IMPORT_KEYS = new Set(["__quarantined"]);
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
      if (next >= 0xdc00 && next <= 0xdfff) i += 1;
      else return "孤立サロゲートが含まれています。";
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return "孤立サロゲートが含まれています。";
    }
  }
  return null;
}

function hasControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

interface ParseFrame {
  readonly kind: "object" | "array";
  readonly depth: number;
  readonly container: Record<string, unknown> | unknown[];
  readonly seenKeys: Set<string> | null;
  expecting: "key" | "colon" | "value" | "commaOrEnd" | "firstOrEnd";
  pendingKey: string | null;
}

export function parseStrictHdrJson(
  raw: string,
  limits: HdrJsonLimits = HDR_PACK_JSON_LIMITS,
  options?: { readonly rejectReservedKeys?: boolean },
): HdrStrictJsonResult {
  if (typeof raw !== "string") return { ok: false, error: "JSON 入力が文字列ではありません。" };
  if (utf8ByteLength(raw) > limits.maxBytes) {
    return {
      ok: false,
      error: `JSON サイズ上限（${limits.maxBytes.toLocaleString("en-US")} B）を超過しています。`,
    };
  }
  const src = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  if (src.trim().length === 0) return { ok: false, error: "JSON が空です。" };
  const rawErr = hasRawControlOrLoneSurrogate(src);
  if (rawErr) return { ok: false, error: rawErr };

  let pos = 0;
  let nodes = 0;
  const len = src.length;
  const rejectReserved = Boolean(options?.rejectReservedKeys);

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
      const c = src.charCodeAt(pos);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) pos += 1;
      else break;
    }
  };

  const parseHex4 = (): number => {
    if (pos + 4 > len) throw new Error("不完全な Unicode エスケープです。");
    let v = 0;
    for (let i = 0; i < 4; i += 1) {
      const ch = src.charCodeAt(pos + i);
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

  const parseString = (isKey: boolean): string => {
    if (src.charCodeAt(pos) !== 0x22) throw new Error("文字列の開始引用符がありません。");
    pos += 1;
    let out = "";
    while (pos < len) {
      const ch = src.charCodeAt(pos);
      if (ch === 0x22) {
        pos += 1;
        if (isKey && hasControlChar(out)) {
          throw new Error("オブジェクトキーに制御文字を含められません。");
        }
        return out;
      }
      if (ch < 0x20 || ch === 0x7f) throw new Error("文字列内に生の制御文字があります。");
      if (ch === 0x5c) {
        pos += 1;
        if (pos >= len) throw new Error("不完全なエスケープです。");
        const esc = src[pos];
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
            if (src[pos] !== "\\" || src[pos + 1] !== "u") {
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
        out += src[pos];
        pos += 1;
      }
    }
    throw new Error("文字列が閉じられていません。");
  };

  const parseNumber = (): number => {
    const start = pos;
    if (src[pos] === "-") pos += 1;
    if (src[pos] === "0") {
      pos += 1;
    } else if (src[pos] >= "1" && src[pos] <= "9") {
      while (src[pos] >= "0" && src[pos] <= "9") pos += 1;
    } else {
      throw new Error("不正な数値トークンです。");
    }
    if (src[pos] === ".") {
      pos += 1;
      if (!(src[pos] >= "0" && src[pos] <= "9")) throw new Error("小数部に数字がありません。");
      while (src[pos] >= "0" && src[pos] <= "9") pos += 1;
    }
    if (src[pos] === "e" || src[pos] === "E") {
      pos += 1;
      if (src[pos] === "+" || src[pos] === "-") pos += 1;
      if (!(src[pos] >= "0" && src[pos] <= "9")) throw new Error("指数部に数字がありません。");
      while (src[pos] >= "0" && src[pos] <= "9") pos += 1;
    }
    const num = Number(src.slice(start, pos));
    if (!Number.isFinite(num)) throw new Error("非有限数（オーバーフロー等）は許可されません。");
    return num;
  };

  const stack: ParseFrame[] = [];
  let rootValue: unknown;
  let rootDone = false;

  const attachValue = (val: unknown) => {
    if (stack.length === 0) {
      rootValue = val;
      rootDone = true;
      return;
    }
    const top = stack[stack.length - 1];
    if (top.kind === "object") {
      if (top.pendingKey === null) throw new Error("オブジェクトキーが欠落しています。");
      (top.container as Record<string, unknown>)[top.pendingKey] = val;
      top.pendingKey = null;
      top.expecting = "commaOrEnd";
    } else {
      (top.container as unknown[]).push(val);
      top.expecting = "commaOrEnd";
    }
  };

  try {
    while (true) {
      skipWs();
      if (stack.length === 0) {
        if (rootDone) {
          if (pos !== len) return { ok: false, error: "JSON 末尾に不要な文字が含まれています。" };
          return { ok: true, value: rootValue };
        }
      } else {
        const top = stack[stack.length - 1];
        if (pos >= len) throw new Error("JSON が途中で終了しています。");

        if (top.kind === "object") {
          if (top.expecting === "firstOrEnd") {
            if (src[pos] === "}") {
              pos += 1;
              stack.pop();
              attachValue(top.container);
              continue;
            }
            top.expecting = "key";
          }
          if (top.expecting === "key") {
            if (src[pos] !== '"') throw new Error("オブジェクトキーが文字列ではありません。");
            const key = parseString(true);
            if (POISONED_KEYS.has(key)) {
              throw new Error(`許可されないキー名（${key}）が含まれています。`);
            }
            if (rejectReserved && RESERVED_IMPORT_KEYS.has(key)) {
              throw new Error(`予約キー（${key}）を含む入力は許可されません。`);
            }
            if (top.seenKeys?.has(key)) {
              throw new Error(`重複したキー（${key}）が含まれています。`);
            }
            top.seenKeys?.add(key);
            top.pendingKey = key;
            top.expecting = "colon";
            continue;
          }
          if (top.expecting === "colon") {
            if (src[pos] !== ":") throw new Error("キー後にコロンがありません。");
            pos += 1;
            top.expecting = "value";
            continue;
          }
          if (top.expecting === "commaOrEnd") {
            if (src[pos] === "}") {
              pos += 1;
              stack.pop();
              attachValue(top.container);
              continue;
            }
            if (src[pos] === ",") {
              pos += 1;
              top.expecting = "key";
              continue;
            }
            throw new Error("オブジェクト要素区切りが不正です。");
          }
        } else {
          if (top.expecting === "firstOrEnd") {
            if (src[pos] === "]") {
              pos += 1;
              stack.pop();
              attachValue(top.container);
              continue;
            }
            top.expecting = "value";
          }
          if (top.expecting === "commaOrEnd") {
            if (src[pos] === "]") {
              pos += 1;
              stack.pop();
              attachValue(top.container);
              continue;
            }
            if (src[pos] === ",") {
              pos += 1;
              top.expecting = "value";
              continue;
            }
            throw new Error("配列要素区切りが不正です。");
          }
        }
      }

      if (pos >= len) throw new Error("予期しない JSON 終端です。");
      bumpNode();
      const ch = src[pos];
      if (ch === "{") {
        const nextDepth = stack.length + 1;
        if (nextDepth > limits.maxDepth) {
          throw new Error(`JSON ネスト深さ上限（${limits.maxDepth}）を超過しています。`);
        }
        pos += 1;
        stack.push({
          kind: "object",
          depth: nextDepth,
          container: Object.create(null) as Record<string, unknown>,
          seenKeys: new Set<string>(),
          expecting: "firstOrEnd",
          pendingKey: null,
        });
      } else if (ch === "[") {
        const nextDepth = stack.length + 1;
        if (nextDepth > limits.maxDepth) {
          throw new Error(`JSON ネスト深さ上限（${limits.maxDepth}）を超過しています。`);
        }
        pos += 1;
        stack.push({
          kind: "array",
          depth: nextDepth,
          container: [],
          seenKeys: null,
          expecting: "firstOrEnd",
          pendingKey: null,
        });
      } else if (ch === '"') {
        attachValue(parseString(false));
      } else if (ch === "t" && src.startsWith("true", pos)) {
        pos += 4;
        attachValue(true);
      } else if (ch === "f" && src.startsWith("false", pos)) {
        pos += 5;
        attachValue(false);
      } else if (ch === "n" && src.startsWith("null", pos)) {
        pos += 4;
        attachValue(null);
      } else if (ch === "-" || (ch >= "0" && ch <= "9")) {
        attachValue(parseNumber());
      } else {
        throw new Error("不正な JSON 構文です。");
      }
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "JSON 構文解析に失敗しました。",
    };
  }
}

// ---------------------------------------------------------------------------
// Sanitization & 4-Format Exporters (JSON / CSV / Markdown / SVG)
// ---------------------------------------------------------------------------
const SINGLE_PASS_PATH_RE =
  /https?:\/\/[^\s"'<>|)]+|file:\/\/\/[^\s"'<>|)]+|\\\\[A-Za-z0-9._-]+\\[^\s"'<>|)]+|[A-Za-z]:\\[^\s"'<>|)]+|\/(?:Users|home|var|tmp|private|opt|etc|root)\/[^\s"'<>|)]+/gi;

export function stripHdrLocalPaths(text: string): string {
  const safe = String(text ?? "");
  return safe.replace(SINGLE_PASS_PATH_RE, (match) => {
    if (/^https?:\/\//i.test(match)) return match;
    return "[ローカルパス省略]";
  });
}

function stripControlsKeepTabCrLf(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0xfeff || code === 0x7f) continue;
    if (code >= 0x200b && code <= 0x200f) continue;
    if (code >= 0x202a && code <= 0x202e) continue;
    if (code >= 0x2060 && code <= 0x206f) continue;
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) continue;
    out += text[i];
  }
  return out;
}

function isInvisibleForCsvSkip(code: number): boolean {
  // Never skip \t (0x09), \n (0x0A), \r (0x0D)
  if (code === 0x09 || code === 0x0a || code === 0x0d) return false;
  return (
    code === 0x20 ||
    code === 0xa0 ||
    code === 0x3000 ||
    code === 0xfeff ||
    code === 0x7f ||
    code < 0x20 ||
    (code >= 0x80 && code <= 0x9f) ||
    (code >= 0x200b && code <= 0x200f) ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2060 && code <= 0x206f)
  );
}

const PURE_NEGATIVE_NUMBER_RE = /^-\d+(?:\.\d+)?$/;

export function escapeHdrCsvCell(raw: unknown): string {
  const cleaned = stripHdrLocalPaths(stripControlsKeepTabCrLf(String(raw ?? "")));
  if (PURE_NEGATIVE_NUMBER_RE.test(cleaned.trim())) {
    return `"${cleaned.trim()}"`;
  }
  let idx = 0;
  while (idx < cleaned.length && isInvisibleForCsvSkip(cleaned.charCodeAt(idx))) {
    idx += 1;
  }
  const first = cleaned[idx] ?? "";
  const isFormula =
    first === "=" ||
    first === "+" ||
    first === "-" ||
    first === "@" ||
    first === "\t" ||
    first === "\r" ||
    first === "\n";
  const guarded = isFormula ? `'${cleaned}` : cleaned;
  return `"${guarded.replaceAll('"', '""')}"`;
}

const NAMED_HTML_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  tab: "\t",
  newline: "\n",
  colon: ":",
};

function decodeHtmlEntitiesOnce(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]{1,8});/g, (_m, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      if (!Number.isFinite(cp) || cp < 0x20 || (cp >= 0x7f && cp <= 0x9f)) return "";
      if (cp >= 0xd800 && cp <= 0xdfff) return "";
      if (cp > 0x10ffff) return "";
      return String.fromCodePoint(cp);
    })
    .replace(/&#([0-9]{1,8});/g, (_m, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      if (!Number.isFinite(cp) || cp < 0x20 || (cp >= 0x7f && cp <= 0x9f)) return "";
      if (cp >= 0xd800 && cp <= 0xdfff) return "";
      if (cp > 0x10ffff) return "";
      return String.fromCodePoint(cp);
    })
    .replace(/&([a-zA-Z]{2,10});/g, (m, name: string) => {
      const lower = name.toLowerCase();
      return Object.hasOwn(NAMED_HTML_ENTITIES, lower) ? NAMED_HTML_ENTITIES[lower] : m;
    });
}

function stripInvisibleAndControlsForMarkdown(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0xfeff) continue;
    if (code < 0x20 && code !== 0x20) continue;
    if (code >= 0x7f && code <= 0x9f) continue;
    if (code >= 0x200b && code <= 0x200f) continue;
    if (code >= 0x202a && code <= 0x202e) continue;
    if (code >= 0x2060 && code <= 0x206f) continue;
    if (code >= 0xd800 && code <= 0xdfff) continue;
    out += text[i];
  }
  return out;
}

const SUSPICIOUS_MD_PATTERN =
  /<\s*script|javascript:|vbscript:|on[a-z]+\s*=|data\s*:\s*text\/html/i;
const REMAINING_ENTITY_RE = /&#x?[0-9a-fA-F]+;|&(?:lt|gt|amp|quot|apos|colon|tab|newline);/i;

export function sanitizeHdrMarkdownText(raw: unknown): string {
  // 1. Strip local paths FIRST
  let cur = stripHdrLocalPaths(String(raw ?? ""));
  // 2. Iteratively decode HTML entities & strip invisibles up to 8 passes
  let converged = false;
  for (let pass = 0; pass < 8; pass += 1) {
    const next = stripInvisibleAndControlsForMarkdown(decodeHtmlEntitiesOnce(cur));
    if (next === cur) {
      converged = true;
      break;
    }
    cur = next;
  }
  // 3. Fail-closed on non-convergence or residual dangerous content/entities
  if (!converged || REMAINING_ENTITY_RE.test(cur) || SUSPICIOUS_MD_PATTERN.test(cur)) {
    return "[安全のため省略]";
  }
  // 4. Collapse newlines and escape Markdown/HTML meta chars including '<' and '>'
  return cur.replace(/[\r\n]+/g, " ").replace(/[\\|`<>[\]*_~]/g, (m) => `\\${m}`);
}

export function formatHdrFinite(value: number, digits = 1): string {
  return Number.isFinite(value) ? value.toFixed(digits) : "—";
}

export function escapeHdrXml(raw: unknown): string {
  return stripHdrLocalPaths(stripControlsKeepTabCrLf(String(raw ?? "")))
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function finiteOrNull(value: number, digits = 2): number | null {
  return Number.isFinite(value) ? Number(value.toFixed(digits)) : null;
}

// ---------------------------------------------------------------------------
// Strict Settings Validator
// ---------------------------------------------------------------------------
const VALID_SCENE_IDS = new Set<string>(HDR_SCENE_PRESETS.map((s) => s.id));
const VALID_TARGET_SPECS = new Set<string>(Object.keys(HDR_TARGET_SPECS));
const VALID_MASTERING_PEAKS = new Set<number>(HDR_MASTERING_PEAKS);
const VALID_TARGET_PEAKS = new Set<number>(HDR_TARGET_PEAKS);

export function validateHdrSettingsObject(obj: unknown): HdrToneMappingSettings | null {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  const keys = Object.keys(obj);
  for (const k of keys) {
    if (POISONED_KEYS.has(k) || RESERVED_IMPORT_KEYS.has(k)) return null;
  }
  const rec = obj as Record<string, unknown>;
  const get = (k: string) => (Object.hasOwn(rec, k) ? rec[k] : undefined);

  const sceneId = get("sceneId");
  const targetSpec = get("targetSpec");
  const masteringPeakNits = get("masteringPeakNits");
  const targetPeakNits = get("targetPeakNits");
  const applyToneMapping = get("applyToneMapping");
  const kneeStartBias = get("kneeStartBias");
  const trimLift = get("trimLift");
  const trimGamma = get("trimGamma");
  const trimGain = get("trimGain");
  const trimSaturation = get("trimSaturation");
  const chromaPreserve = get("chromaPreserve");

  if (typeof sceneId !== "string" || !VALID_SCENE_IDS.has(sceneId)) return null;
  if (typeof targetSpec !== "string" || !VALID_TARGET_SPECS.has(targetSpec)) return null;
  if (typeof masteringPeakNits !== "number" || !VALID_MASTERING_PEAKS.has(masteringPeakNits)) {
    return null;
  }
  if (typeof targetPeakNits !== "number" || !VALID_TARGET_PEAKS.has(targetPeakNits)) return null;
  if (typeof applyToneMapping !== "boolean") return null;

  const inRange = (v: unknown, min: number, max: number): v is number =>
    typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;

  if (!inRange(kneeStartBias, -0.2, 0.2)) return null;
  if (!inRange(trimLift, -0.2, 0.2)) return null;
  if (!inRange(trimGamma, 0.5, 2.0)) return null;
  if (!inRange(trimGain, 0.5, 2.0)) return null;
  if (!inRange(trimSaturation, 0.0, 2.0)) return null;
  if (!inRange(chromaPreserve, 0.0, 1.0)) return null;

  return {
    sceneId: sceneId as HdrScenePresetId,
    targetSpec: targetSpec as HdrTargetSpecId,
    masteringPeakNits: masteringPeakNits as HdrMasteringPeakNits,
    targetPeakNits: targetPeakNits as HdrTargetPeakNits,
    applyToneMapping,
    kneeStartBias: Math.round(kneeStartBias * 100) / 100,
    trimLift: Math.round(trimLift * 100) / 100,
    trimGamma: Math.round(trimGamma * 100) / 100,
    trimGain: Math.round(trimGain * 100) / 100,
    trimSaturation: Math.round(trimSaturation * 100) / 100,
    chromaPreserve: Math.round(chromaPreserve * 100) / 100,
  };
}

// ---------------------------------------------------------------------------
// Exporters / Importer
// ---------------------------------------------------------------------------
export function buildHdrJsonPack(
  settings: HdrToneMappingSettings,
  evaluation: HdrMasterEvaluation,
  projectLabel = "default",
): string {
  return JSON.stringify(
    {
      schema: HDR_PACK_SCHEMA,
      version: HDR_PACK_VERSION,
      exportedAtIso: new Date().toISOString(),
      label: stripHdrLocalPaths(stripControlsKeepTabCrLf(projectLabel)).slice(0, 80),
      settings: {
        sceneId: settings.sceneId,
        targetSpec: settings.targetSpec,
        masteringPeakNits: settings.masteringPeakNits,
        targetPeakNits: settings.targetPeakNits,
        applyToneMapping: settings.applyToneMapping,
        kneeStartBias: settings.kneeStartBias,
        trimLift: settings.trimLift,
        trimGamma: settings.trimGamma,
        trimGain: settings.trimGain,
        trimSaturation: settings.trimSaturation,
        chromaPreserve: settings.chromaPreserve,
      },
      delivery: {
        verdict: evaluation.verdict,
        mdcvGamut: evaluation.mdcvGamut,
        targetMaxCllLimitNits: finiteOrNull(evaluation.targetMaxCllLimitNits, 1),
        targetMaxFallLimitNits: finiteOrNull(evaluation.targetMaxFallLimitNits, 1),
        inputMaxCllNits: finiteOrNull(evaluation.inputMaxCllNits, 1),
        inputMaxFallNits: finiteOrNull(evaluation.inputMaxFallNits, 1),
        outputMaxCllNits: finiteOrNull(evaluation.outputMaxCllNits, 1),
        outputMaxFallNits: finiteOrNull(evaluation.outputMaxFallNits, 1),
        outputP99Nits: finiteOrNull(evaluation.outputP99Nits, 1),
        outputClippedAreaPct: finiteOrNull(evaluation.outputClippedAreaPct, 2),
        outputAboveSdrPct: finiteOrNull(evaluation.outputAboveSdrPct, 2),
        chromaRetentionPct: finiteOrNull(evaluation.chromaRetentionPct, 1),
      },
    },
    null,
    2,
  );
}

export function importHdrJsonPack(raw: string): HdrJsonImportResult {
  const parsed = parseStrictHdrJson(raw, HDR_PACK_JSON_LIMITS, { rejectReservedKeys: true });
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const root = parsed.value;
  if (!root || typeof root !== "object" || Array.isArray(root)) {
    return { ok: false, error: "JSON ルートがオブジェクトではありません。" };
  }
  const rec = root as Record<string, unknown>;
  const schema = Object.hasOwn(rec, "schema") ? rec.schema : undefined;
  const version = Object.hasOwn(rec, "version") ? rec.version : undefined;
  if (schema !== HDR_PACK_SCHEMA || version !== HDR_PACK_VERSION) {
    return { ok: false, error: "対応していない HDR 納品パック形式です。" };
  }
  const settingsRaw = Object.hasOwn(rec, "settings") ? rec.settings : undefined;
  const settings = validateHdrSettingsObject(settingsRaw);
  if (!settings) return { ok: false, error: "HDR トーンマップ設定フィールドが不正です。" };
  const label =
    Object.hasOwn(rec, "label") && typeof rec.label === "string"
      ? stripHdrLocalPaths(rec.label).slice(0, 80)
      : undefined;
  return { ok: true, settings, label };
}

export function buildHdrCsvReport(
  evaluation: HdrMasterEvaluation,
  settings: HdrToneMappingSettings,
  projectLabel = "default",
): string {
  const rows: string[] = [];
  rows.push(["項目", "入力値", "出力値", "単位", "対象"].map(escapeHdrCsvCell).join(","));
  rows.push(
    ["納品判定", "-", evaluation.verdictLabel, "-", projectLabel].map(escapeHdrCsvCell).join(","),
  );
  rows.push(
    [
      "配信規格",
      HDR_TARGET_SPECS[settings.targetSpec].label,
      evaluation.mdcvLabel,
      "-",
      projectLabel,
    ]
      .map(escapeHdrCsvCell)
      .join(","),
  );
  rows.push(
    [
      "MaxCLL",
      formatHdrFinite(evaluation.inputMaxCllNits, 1),
      formatHdrFinite(evaluation.outputMaxCllNits, 1),
      "nit",
      projectLabel,
    ]
      .map(escapeHdrCsvCell)
      .join(","),
  );
  rows.push(
    [
      "MaxFALL",
      formatHdrFinite(evaluation.inputMaxFallNits, 1),
      formatHdrFinite(evaluation.outputMaxFallNits, 1),
      "nit",
      projectLabel,
    ]
      .map(escapeHdrCsvCell)
      .join(","),
  );
  rows.push(
    [
      "99%ile輝度",
      formatHdrFinite(evaluation.inputP99Nits, 1),
      formatHdrFinite(evaluation.outputP99Nits, 1),
      "nit",
      projectLabel,
    ]
      .map(escapeHdrCsvCell)
      .join(","),
  );
  rows.push(
    [
      "白飛び率",
      formatHdrFinite(evaluation.inputClippedAreaPct, 2),
      formatHdrFinite(evaluation.outputClippedAreaPct, 2),
      "%",
      projectLabel,
    ]
      .map(escapeHdrCsvCell)
      .join(","),
  );
  rows.push(
    [
      "100nit超過率",
      formatHdrFinite(evaluation.inputAboveSdrPct, 2),
      formatHdrFinite(evaluation.outputAboveSdrPct, 2),
      "%",
      projectLabel,
    ]
      .map(escapeHdrCsvCell)
      .join(","),
  );
  rows.push(
    ["彩度保持率", "100.0", formatHdrFinite(evaluation.chromaRetentionPct, 1), "%", projectLabel]
      .map(escapeHdrCsvCell)
      .join(","),
  );
  for (const bin of evaluation.histogramBins) {
    rows.push(
      [
        `輝度帯 ${bin.label}`,
        formatHdrFinite(bin.inputPct, 2),
        formatHdrFinite(bin.outputPct, 2),
        "%",
        bin.zone,
      ]
        .map(escapeHdrCsvCell)
        .join(","),
    );
  }
  const body = rows.join("\r\n").replace(/^\uFEFF+/, "");
  return `\uFEFF${body}`;
}

export function buildHdrMarkdownReport(
  evaluation: HdrMasterEvaluation,
  settings: HdrToneMappingSettings,
  projectLabel = "default",
): string {
  const safeLabel = sanitizeHdrMarkdownText(projectLabel);
  const spec = HDR_TARGET_SPECS[settings.targetSpec];
  const lines: string[] = [
    `# HDR 納品仕様書（${safeLabel}）`,
    "",
    `- 対象見本: ${sanitizeHdrMarkdownText(evaluation.sceneLabel)}`,
    `- 配信規格: ${sanitizeHdrMarkdownText(spec.label)}（MDCV: ${sanitizeHdrMarkdownText(evaluation.mdcvLabel)}）`,
    `- 納品判定: **${sanitizeHdrMarkdownText(evaluation.verdictLabel)}**`,
    `- マスタリング上限 / ターゲット上限: ${settings.masteringPeakNits} nit / ${settings.targetPeakNits} nit`,
    `- EETF ロールオフ: ${evaluation.rolloffActive ? `有効（圧縮率 ${formatHdrFinite(evaluation.rolloffCompressionPct, 1)}%, ニー ${formatHdrFinite(evaluation.kneeStartNits, 1)} nit）` : "透過（0.0%）"}`,
    `- SDR トリム: Lift ${formatHdrFinite(settings.trimLift, 2)} / Gamma ${formatHdrFinite(settings.trimGamma, 2)} / Gain ${formatHdrFinite(settings.trimGain, 2)} / Sat ${formatHdrFinite(settings.trimSaturation, 2)} / 色保持 ${formatHdrFinite(settings.chromaPreserve, 2)}`,
    "",
    "## 輝度計測サマリ",
    "",
    "| 指標 | 入力 | 出力 | 基準上限 |",
    "| :--- | ---: | ---: | ---: |",
    `| MaxCLL (nit) | ${formatHdrFinite(evaluation.inputMaxCllNits, 1)} | ${formatHdrFinite(evaluation.outputMaxCllNits, 1)} | ${formatHdrFinite(evaluation.targetMaxCllLimitNits, 1)} |`,
    `| MaxFALL (nit) | ${formatHdrFinite(evaluation.inputMaxFallNits, 1)} | ${formatHdrFinite(evaluation.outputMaxFallNits, 1)} | ${formatHdrFinite(evaluation.targetMaxFallLimitNits, 1)} |`,
    `| 99%ile (nit) | ${formatHdrFinite(evaluation.inputP99Nits, 1)} | ${formatHdrFinite(evaluation.outputP99Nits, 1)} | — |`,
    `| 白飛び率 (%) | ${formatHdrFinite(evaluation.inputClippedAreaPct, 2)}% | ${formatHdrFinite(evaluation.outputClippedAreaPct, 2)}% | 0.00% |`,
    `| 100 nit 超過率 (%) | ${formatHdrFinite(evaluation.inputAboveSdrPct, 2)}% | ${formatHdrFinite(evaluation.outputAboveSdrPct, 2)}% | — |`,
    `| 彩度保持率 (%) | 100.0% | ${formatHdrFinite(evaluation.chromaRetentionPct, 1)}% | — |`,
    "",
    "## ニト輝度分布",
    "",
    "| 帯域 (nit) | 区分 | 入力 (%) | 出力 (%) |",
    "| :--- | :--- | ---: | ---: |",
  ];
  for (const bin of evaluation.histogramBins) {
    lines.push(
      `| ${sanitizeHdrMarkdownText(bin.label)} | ${sanitizeHdrMarkdownText(bin.zone.toUpperCase())} | ${formatHdrFinite(bin.inputPct, 1)}% | ${formatHdrFinite(bin.outputPct, 1)}% |`,
    );
  }
  return lines.join("\n");
}

export function buildHdrSvgReport(
  evaluation: HdrMasterEvaluation,
  settings: HdrToneMappingSettings,
  projectLabel = "default",
): string {
  const width = 520;
  const height = 340;
  const p = HDR_SVG_HEX_PALETTE;

  // Panel 1: ITU-R BT.2390 EETF tone curve (log PQ axes)
  const cx = 42;
  const cy = 62;
  const cw = 210;
  const ch = 180;
  const targetPq = nitsToPq(settings.targetPeakNits);
  const kneePq = nitsToPq(evaluation.kneeStartNits);
  const inPeakPq = nitsToPq(evaluation.inputMaxCllNits);
  const outPeakPq = nitsToPq(evaluation.outputMaxCllNits);

  const curvePts = evaluation.curveSamples
    .map((pt) => `${(cx + pt.inputPq * cw).toFixed(1)},${(cy + ch - pt.outputPq * ch).toFixed(1)}`)
    .join(" ");
  const targetY = (cy + ch - targetPq * ch).toFixed(1);
  const kneeX = (cx + kneePq * cw).toFixed(1);
  const kneeY = (cy + ch - kneePq * ch).toFixed(1);
  const inPeakX = (cx + inPeakPq * cw).toFixed(1);
  const inPeakY = (cy + ch - inPeakPq * ch).toFixed(1);
  const outPeakX = (cx + inPeakPq * cw).toFixed(1);
  const outPeakY = (cy + ch - outPeakPq * ch).toFixed(1);

  // Panel 2: Nit luminance histogram
  const hx = 282;
  const hy = 62;
  const hw = 216;
  const hh = 180;
  const maxPct = Math.max(
    10,
    ...evaluation.histogramBins.flatMap((b) => [b.inputPct, b.outputPct]),
  );
  const slotW = hw / Math.max(1, evaluation.histogramBins.length);
  const bars = evaluation.histogramBins
    .map((b, i) => {
      const bx = hx + i * slotW + 3;
      const bw = Math.max(4, (slotW - 8) / 2);
      const inH = (b.inputPct / maxPct) * (hh - 16);
      const outH = (b.outputPct / maxPct) * (hh - 16);
      const zoneColor = b.zone === "over" ? p.zoneOver : b.zone === "sdr" ? p.zoneSdr : p.zoneHdr;
      return [
        `<rect x="${bx.toFixed(1)}" y="${(hy + hh - inH).toFixed(1)}" width="${bw.toFixed(1)}" height="${inH.toFixed(1)}" fill="${p.inputBar}" fill-opacity="0.7" />`,
        `<rect x="${(bx + bw + 2).toFixed(1)}" y="${(hy + hh - outH).toFixed(1)}" width="${bw.toFixed(1)}" height="${outH.toFixed(1)}" fill="${zoneColor}" />`,
        `<text x="${(bx + bw + 1).toFixed(1)}" y="${(hy + hh + 12).toFixed(1)}" text-anchor="middle" fill="${p.textMuted}" font-family="sans-serif" font-size="8">${escapeHdrXml(b.label)}</text>`,
      ].join("\n  ");
    })
    .join("\n  ");

  const statusColor =
    evaluation.verdict === "pass" ? p.pass : evaluation.verdict === "warn" ? p.warn : p.fail;

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `  <rect width="${width}" height="${height}" fill="${p.bg}" />`,
    `  <text x="16" y="24" fill="${p.text}" font-family="sans-serif" font-size="13" font-weight="700">HDR10・HLG トーンマップ納品レポート — ${escapeHdrXml(projectLabel)}</text>`,
    `  <text x="16" y="42" fill="${statusColor}" font-family="sans-serif" font-size="11">判定: ${escapeHdrXml(evaluation.verdictLabel)} / 規格: ${escapeHdrXml(HDR_TARGET_SPECS[settings.targetSpec].shortLabel)} / MaxCLL: ${formatHdrFinite(evaluation.outputMaxCllNits, 0)} nit / MaxFALL: ${formatHdrFinite(evaluation.outputMaxFallNits, 0)} nit / 白飛び: ${formatHdrFinite(evaluation.outputClippedAreaPct, 1)}%</text>`,
    `  <rect x="${cx}" y="${cy}" width="${cw}" height="${ch}" fill="${p.surface}" stroke="${p.border}" />`,
    `  <line x1="${cx}" y1="${cy + ch}" x2="${cx + cw}" y2="${cy}" stroke="${p.identity}" stroke-width="1" stroke-dasharray="3 3" />`,
    `  <line x1="${cx}" y1="${targetY}" x2="${cx + cw}" y2="${targetY}" stroke="${p.targetLimit}" stroke-width="1.2" stroke-dasharray="4 2" />`,
    `  <polyline points="${curvePts}" fill="none" stroke="${p.curve}" stroke-width="2" />`,
    `  <circle cx="${kneeX}" cy="${kneeY}" r="3.5" fill="${p.knee}" stroke="${p.bg}" stroke-width="1" />`,
    `  <circle cx="${inPeakX}" cy="${inPeakY}" r="3.5" fill="${p.peakIn}" />`,
    `  <circle cx="${outPeakX}" cy="${outPeakY}" r="3.5" fill="${p.peakOut}" stroke="${p.bg}" stroke-width="1" />`,
    `  <text x="${cx + cw / 2}" y="${cy + ch + 18}" text-anchor="middle" fill="${p.textMuted}" font-family="sans-serif" font-size="10">ITU-R BT.2390 EETF（PQ 対数軸）</text>`,
    `  <rect x="${hx}" y="${hy}" width="${hw}" height="${hh}" fill="${p.surface}" stroke="${p.border}" />`,
    `  ${bars}`,
    `  <text x="${hx + hw / 2}" y="${hy + hh + 26}" text-anchor="middle" fill="${p.textMuted}" font-family="sans-serif" font-size="10">ニト輝度分布（入力灰 / 出力ゾーン）</text>`,
    `  <text x="16" y="${height - 20}" fill="${p.textMuted}" font-family="sans-serif" font-size="10">MDCV: ${escapeHdrXml(evaluation.mdcvLabel)} / 99%ile: ${formatHdrFinite(evaluation.outputP99Nits, 0)} nit / 100nit超過: ${formatHdrFinite(evaluation.outputAboveSdrPct, 1)}% / 彩度保持: ${formatHdrFinite(evaluation.chromaRetentionPct, 1)}%</text>`,
    `</svg>`,
  ].join("\n");
}
