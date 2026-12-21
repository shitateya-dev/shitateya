/**
 * DaVinci Resolve Fairlight-grade Loudness (ITU-R BS.1770-4 / EBU R128) & Studio Mastering Engine.
 *
 * Pure TypeScript DSP & state module (zero DOM/React/IPC dependencies):
 * - ITU-R BS.1770-4 K-Weighting biquad cascade (valid for any sample rate)
 * - Momentary (400 ms), Short-Term (3 s), Integrated (2-stage -70 LUFS / -10 LU gated) LUFS
 * - Loudness Range (LRA in LU, EBU Tech 3342)
 * - 4x oversampled True Peak (dBTP) via windowed-sinc polyphase interpolation + clip detection
 * - Safe Auto Loudness Normalize gain computation clamped against True Peak ceiling
 * - Delivery Loudness Standards (YouTube / Podcast / Broadcast EBU R128 / Cinema)
 * - 6 Fairlight Studio Mastering Presets mapped directly to `FairlightAudioChain`
 * - Zero-drift A/B Compare snapshot helper
 */

import {
  BUTTERWORTH_Q,
  clampFinite,
  createDefaultEqBands,
  DEFAULT_AUDIO_SAMPLE_RATE_HZ,
  type EqBandConfig,
  type FairlightAudioChain,
  MAX_OUTPUT_GAIN_DB,
  MIN_OUTPUT_GAIN_DB,
  type SixBandEqTuple,
} from "./audioDspTypes";
import { dbToLinear, estimateFairlightTelemetry } from "./audioEqMath";

// ---------------------------------------------------------------------------
// Delivery Loudness Standards
// ---------------------------------------------------------------------------

export type LoudnessStandardId = "youtube" | "podcast" | "broadcast" | "cinema";

export interface LoudnessStandardDefinition {
  id: LoudnessStandardId;
  label: string;
  shortLabel: string;
  description: string;
  targetLufs: number;
  maxTruePeakDbtp: number;
  toleranceLu: number;
}

export const LOUDNESS_STANDARDS: readonly LoudnessStandardDefinition[] = [
  {
    id: "youtube",
    label: "YouTube / TikTok / Reels",
    shortLabel: "YouTube -14",
    description: "YouTube・TikTok・Reels・ショート動画向けの標準ラウドネス基準",
    targetLufs: -14.0,
    maxTruePeakDbtp: -1.0,
    toleranceLu: 1.0,
  },
  {
    id: "podcast",
    label: "ポッドキャスト / Spotify",
    shortLabel: "Podcast -16",
    description: "ポッドキャスト配信・Spotify 音声番組向けの標準ラウドネス基準",
    targetLufs: -16.0,
    maxTruePeakDbtp: -1.0,
    toleranceLu: 1.0,
  },
  {
    id: "broadcast",
    label: "放送基準 EBU R128",
    shortLabel: "放送 -23",
    description: "テレビ・ラジオ放送納品（EBU R128 / ITU-R BS.1770-4）基準",
    targetLufs: -23.0,
    maxTruePeakDbtp: -1.0,
    toleranceLu: 0.5,
  },
  {
    id: "cinema",
    label: "シネマ / 劇場",
    shortLabel: "シネマ -24",
    description: "映画・ドラマ・劇場上映向けの広ダイナミックレンジ基準",
    targetLufs: -24.0,
    maxTruePeakDbtp: -2.0,
    toleranceLu: 1.0,
  },
] as const;

export const DEFAULT_LOUDNESS_STANDARD_ID: LoudnessStandardId = "youtube";
export const DEFAULT_TRUE_PEAK_CEILING_DBTP = -1.0;

export function getLoudnessStandard(id: LoudnessStandardId): LoudnessStandardDefinition {
  return LOUDNESS_STANDARDS.find((item) => item.id === id) ?? LOUDNESS_STANDARDS[0];
}

// ---------------------------------------------------------------------------
// ITU-R BS.1770-4 K-Weighting Filter & 4x Oversampled True Peak
// ---------------------------------------------------------------------------

interface KWeightBiquad {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

interface KWeightStages {
  preFilter: KWeightBiquad;
  rlbFilter: KWeightBiquad;
}

const kWeightStageCache = new Map<number, KWeightStages>();

/**
 * Computes exact ITU-R BS.1770-4 Stage 1 (pre-filter high-shelf) and Stage 2
 * (RLB high-pass) digital biquad coefficients for any sample rate using the
 * bilinear transform of the ITU analog prototypes.
 */
function getKWeightingStages(sampleRate: number): KWeightStages {
  const sr = Math.max(8_000, Math.round(sampleRate || DEFAULT_AUDIO_SAMPLE_RATE_HZ));
  const cached = kWeightStageCache.get(sr);
  if (cached) return cached;

  // Stage 1: High-shelf pre-filter (+3.99984 dB above 1681.97 Hz)
  const f0Pre = 1681.974450955533;
  const gPre = 3.999843853973347;
  const qPre = 0.7071752369554196;
  const kPre = Math.tan((Math.PI * f0Pre) / sr);
  const vh = 10 ** (gPre / 20);
  const vb = vh ** 0.4996667741545416;
  const a0Pre = 1 + kPre / qPre + kPre * kPre;

  const preFilter: KWeightBiquad = {
    b0: (vh + (vb * kPre) / qPre + kPre * kPre) / a0Pre,
    b1: (2 * (kPre * kPre - vh)) / a0Pre,
    b2: (vh - (vb * kPre) / qPre + kPre * kPre) / a0Pre,
    a1: (2 * (kPre * kPre - 1)) / a0Pre,
    a2: (1 - kPre / qPre + kPre * kPre) / a0Pre,
  };

  // Stage 2: RLB high-pass filter (38.135 Hz)
  const f0Rlb = 38.13547087602444;
  const qRlb = 0.5003270373238773;
  const kRlb = Math.tan((Math.PI * f0Rlb) / sr);
  const a0Rlb = 1 + kRlb / qRlb + kRlb * kRlb;

  const rlbFilter: KWeightBiquad = {
    b0: 1 / a0Rlb,
    b1: -2 / a0Rlb,
    b2: 1 / a0Rlb,
    a1: (2 * (kRlb * kRlb - 1)) / a0Rlb,
    a2: (1 - kRlb / qRlb + kRlb * kRlb) / a0Rlb,
  };

  const stages = { preFilter, rlbFilter };
  kWeightStageCache.set(sr, stages);
  return stages;
}

/**
 * Applies the 2-stage ITU-R BS.1770-4 K-Weighting cascade to a mono PCM buffer.
 */
export function applyKWeighting(samples: Float32Array, sampleRate: number): Float32Array {
  const n = samples.length;
  const out = new Float32Array(n);
  if (n === 0) return out;

  const { preFilter, rlbFilter } = getKWeightingStages(sampleRate);

  // Transposed Direct Form II state for Stage 1 & Stage 2
  let s1z1 = 0;
  let s1z2 = 0;
  let s2z1 = 0;
  let s2z2 = 0;

  for (let i = 0; i < n; i += 1) {
    const raw = samples[i];
    const x = Number.isFinite(raw) ? raw : 0;

    // Stage 1: High-shelf pre-filter
    const y1 = preFilter.b0 * x + s1z1;
    s1z1 = preFilter.b1 * x - preFilter.a1 * y1 + s1z2;
    s1z2 = preFilter.b2 * x - preFilter.a2 * y1;

    // Stage 2: RLB high-pass filter
    const y2 = rlbFilter.b0 * y1 + s2z1;
    s2z1 = rlbFilter.b1 * y1 - rlbFilter.a1 * y2 + s2z2;
    s2z2 = rlbFilter.b2 * y1 - rlbFilter.a2 * y2;

    out[i] = y2;
  }

  return out;
}

// 4x oversampling polyphase Hann-windowed sinc kernels (8 taps per phase: offsets -3..+4)
const TRUE_PEAK_HALF_TAPS = 4;
const TRUE_PEAK_TAP_COUNT = TRUE_PEAK_HALF_TAPS * 2;

function buildSincPhaseKernel(phase: number): Float64Array {
  const kernel = new Float64Array(TRUE_PEAK_TAP_COUNT);
  let sum = 0;
  for (let t = 0; t < TRUE_PEAK_TAP_COUNT; t += 1) {
    const offset = t - (TRUE_PEAK_HALF_TAPS - 1); // -3, -2, -1, 0, +1, +2, +3, +4
    const x = offset - phase;
    const sinc = Math.abs(x) < 1e-12 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
    const window = 0.5 * (1 + Math.cos((Math.PI * x) / TRUE_PEAK_HALF_TAPS));
    const val = sinc * window;
    kernel[t] = val;
    sum += val;
  }
  if (Math.abs(sum) > 1e-12) {
    for (let t = 0; t < TRUE_PEAK_TAP_COUNT; t += 1) {
      kernel[t] /= sum;
    }
  }
  return kernel;
}

const OVERSAMPLE_4X_KERNELS: readonly Float64Array[] = [
  buildSincPhaseKernel(0.25),
  buildSincPhaseKernel(0.5),
  buildSincPhaseKernel(0.75),
] as const;

/**
 * Estimates True Peak linear amplitude via 4x windowed-sinc oversampling
 * so inter-sample peaks exceeding sample peaks are caught reliably.
 */
export function estimateTruePeakLinear(samples: Float32Array): number {
  const n = samples.length;
  if (n === 0) return 0;

  let peak = 0;
  for (let i = 0; i < n; i += 1) {
    const s = samples[i];
    const abs = Number.isFinite(s) ? Math.abs(s) : 0;
    if (abs > peak) peak = abs;
  }

  if (peak < 1e-9 || n < 4) {
    return peak;
  }

  // Evaluate 3 inter-sample phases (0.25, 0.50, 0.75) between each adjacent pair
  const k1 = OVERSAMPLE_4X_KERNELS[0];
  const k2 = OVERSAMPLE_4X_KERNELS[1];
  const k3 = OVERSAMPLE_4X_KERNELS[2];

  for (let i = 0; i < n - 1; i += 1) {
    const s0 = i >= 3 ? samples[i - 3] : 0;
    const s1 = i >= 2 ? samples[i - 2] : 0;
    const s2 = i >= 1 ? samples[i - 1] : 0;
    const s3 = samples[i];
    const s4 = samples[i + 1];
    const s5 = i + 2 < n ? samples[i + 2] : 0;
    const s6 = i + 3 < n ? samples[i + 3] : 0;
    const s7 = i + 4 < n ? samples[i + 4] : 0;

    const p1 = Math.abs(
      s0 * k1[0] +
        s1 * k1[1] +
        s2 * k1[2] +
        s3 * k1[3] +
        s4 * k1[4] +
        s5 * k1[5] +
        s6 * k1[6] +
        s7 * k1[7],
    );
    if (p1 > peak) peak = p1;

    const p2 = Math.abs(
      s0 * k2[0] +
        s1 * k2[1] +
        s2 * k2[2] +
        s3 * k2[3] +
        s4 * k2[4] +
        s5 * k2[5] +
        s6 * k2[6] +
        s7 * k2[7],
    );
    if (p2 > peak) peak = p2;

    const p3 = Math.abs(
      s0 * k3[0] +
        s1 * k3[1] +
        s2 * k3[2] +
        s3 * k3[3] +
        s4 * k3[4] +
        s5 * k3[5] +
        s6 * k3[6] +
        s7 * k3[7],
    );
    if (p3 > peak) peak = p3;
  }

  return peak;
}

// ---------------------------------------------------------------------------
// ITU-R BS.1770-4 Loudness Analyzer
// ---------------------------------------------------------------------------

export interface LoudnessAnalysisResult {
  /** 400 ms trailing Momentary Loudness in LUFS (-Infinity if silent) */
  momentaryLufs: number;
  /** 3 s trailing Short-Term Loudness in LUFS (-Infinity if silent) */
  shortTermLufs: number;
  /** 2-stage gated (-70 LUFS absolute, -10 LU relative) Integrated Loudness in LUFS */
  integratedLufs: number;
  /** Loudness Range (LRA) in LU (EBU Tech 3342) */
  lraLu: number;
  /** 4x oversampled True Peak in dBTP (-Infinity if silent) */
  truePeakDbtp: number;
  /** Linear peak amplitude from 4x oversampled estimator */
  truePeakLinear: number;
  /** True when `truePeakDbtp > ceilingDbtp` (default ceiling -1.0 dBTP) */
  isClipping: boolean;
  /** True when signal energy is below -70 LUFS / silence */
  isSilent: boolean;
  sampleRate: number;
  durationSec: number;
}

const ABSOLUTE_GATE_LUFS = -70.0;
const RELATIVE_GATE_OFFSET_LU = -10.0;
const LRA_RELATIVE_GATE_OFFSET_LU = -20.0;

function meanSquareToLufs(meanSquare: number): number {
  if (!Number.isFinite(meanSquare) || meanSquare <= 1e-12) {
    return Number.NEGATIVE_INFINITY;
  }
  return -0.691 + 10 * Math.log10(meanSquare);
}

function roundMetric(value: number, digits = 2): number {
  if (!Number.isFinite(value)) return value;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function computeWindowMeanSquare(
  prefixSquares: Float64Array,
  startIdx: number,
  endIdx: number,
): number {
  const len = endIdx - startIdx;
  if (len <= 0) return 0;
  return Math.max(0, (prefixSquares[endIdx] - prefixSquares[startIdx]) / len);
}

function computePercentile(sortedAsc: readonly number[], percentile01: number): number {
  if (sortedAsc.length === 0) return 0;
  if (sortedAsc.length === 1) return sortedAsc[0];
  const clamped = clampFinite(percentile01, 0, 1, 0.5);
  const pos = clamped * (sortedAsc.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.min(sortedAsc.length - 1, Math.ceil(pos));
  const frac = pos - lo;
  return sortedAsc[lo] * (1 - frac) + sortedAsc[hi] * frac;
}

/**
 * Analyzes a mono Float32 PCM buffer according to ITU-R BS.1770-4 & EBU R128:
 * Momentary (400ms), Short-Term (3s), Integrated (absolute -70 LUFS + relative -10 LU gated),
 * Loudness Range (LRA), and 4x oversampled True Peak (dBTP) with clip warning flag.
 */
export function analyzeLoudness(
  samples: Float32Array,
  sampleRate: number,
  ceilingDbtp = DEFAULT_TRUE_PEAK_CEILING_DBTP,
): LoudnessAnalysisResult {
  const sr = Math.max(8_000, Math.round(sampleRate || DEFAULT_AUDIO_SAMPLE_RATE_HZ));
  const n = samples.length;
  const durationSec = n / sr;

  if (n === 0) {
    return {
      momentaryLufs: Number.NEGATIVE_INFINITY,
      shortTermLufs: Number.NEGATIVE_INFINITY,
      integratedLufs: Number.NEGATIVE_INFINITY,
      lraLu: 0,
      truePeakDbtp: Number.NEGATIVE_INFINITY,
      truePeakLinear: 0,
      isClipping: false,
      isSilent: true,
      sampleRate: sr,
      durationSec: 0,
    };
  }

  // 1. 4x oversampled True Peak
  const truePeakLinear = estimateTruePeakLinear(samples);
  const truePeakDbtp =
    truePeakLinear > 1e-9
      ? roundMetric(20 * Math.log10(truePeakLinear), 2)
      : Number.NEGATIVE_INFINITY;
  const isClipping = Number.isFinite(truePeakDbtp) && truePeakDbtp > ceilingDbtp;

  // 2. ITU-R BS.1770-4 K-Weighting + prefix energy table for O(1) sliding window queries
  const weighted = applyKWeighting(samples, sr);
  const prefixSquares = new Float64Array(n + 1);
  for (let i = 0; i < n; i += 1) {
    const y = weighted[i];
    prefixSquares[i + 1] = prefixSquares[i] + y * y;
  }

  // 3. Momentary (400 ms trailing window) & Short-Term (3.0 s trailing window)
  const momentaryLen = Math.max(1, Math.min(n, Math.round(sr * 0.4)));
  const shortTermLen = Math.max(1, Math.min(n, Math.round(sr * 3.0)));
  const momentaryMs = computeWindowMeanSquare(prefixSquares, n - momentaryLen, n);
  const shortTermMs = computeWindowMeanSquare(prefixSquares, n - shortTermLen, n);
  const momentaryLufs = roundMetric(meanSquareToLufs(momentaryMs), 2);
  const shortTermLufs = roundMetric(meanSquareToLufs(shortTermMs), 2);

  // 4. Integrated LUFS: 400 ms blocks with 100 ms hop (75% overlap), 2-stage BS.1770-4 gating
  const blockLen = Math.max(1, Math.round(sr * 0.4));
  const hopLen = Math.max(1, Math.round(sr * 0.1));
  const blockMeanSquares: number[] = [];

  if (n < blockLen) {
    blockMeanSquares.push(computeWindowMeanSquare(prefixSquares, 0, n));
  } else {
    for (let start = 0; start + blockLen <= n; start += hopLen) {
      blockMeanSquares.push(computeWindowMeanSquare(prefixSquares, start, start + blockLen));
    }
  }

  // Stage 1: Absolute gate (> -70.0 LUFS)
  const absPassing: number[] = [];
  for (let i = 0; i < blockMeanSquares.length; i += 1) {
    const z = blockMeanSquares[i];
    if (meanSquareToLufs(z) > ABSOLUTE_GATE_LUFS) {
      absPassing.push(z);
    }
  }

  let integratedLufs = Number.NEGATIVE_INFINITY;
  if (absPassing.length > 0) {
    let sumAbs = 0;
    for (let i = 0; i < absPassing.length; i += 1) {
      sumAbs += absPassing[i];
    }
    const ungatedMeanZ = sumAbs / absPassing.length;
    const relativeThresholdLufs = meanSquareToLufs(ungatedMeanZ) + RELATIVE_GATE_OFFSET_LU;

    // Stage 2: Relative gate (> ungatedMean - 10.0 LU)
    let sumRel = 0;
    let countRel = 0;
    for (let i = 0; i < absPassing.length; i += 1) {
      const z = absPassing[i];
      if (meanSquareToLufs(z) > relativeThresholdLufs) {
        sumRel += z;
        countRel += 1;
      }
    }
    if (countRel > 0) {
      integratedLufs = roundMetric(meanSquareToLufs(sumRel / countRel), 2);
    }
  }

  // 5. Loudness Range (LRA in LU, EBU Tech 3342: 95th - 10th percentile of gated 3s blocks)
  const lraWindowLen = Math.max(1, Math.round(sr * 3.0));
  const lraHopLen = Math.max(1, Math.round(sr * 0.5));
  const lraBlocks: number[] = [];

  if (n >= lraWindowLen + lraHopLen) {
    for (let start = 0; start + lraWindowLen <= n; start += lraHopLen) {
      lraBlocks.push(computeWindowMeanSquare(prefixSquares, start, start + lraWindowLen));
    }
  } else if (blockMeanSquares.length >= 2) {
    for (let i = 0; i < blockMeanSquares.length; i += 1) {
      lraBlocks.push(blockMeanSquares[i]);
    }
  }

  let lraLu = 0;
  if (lraBlocks.length >= 2) {
    const absLra: number[] = [];
    for (let i = 0; i < lraBlocks.length; i += 1) {
      const z = lraBlocks[i];
      if (meanSquareToLufs(z) > ABSOLUTE_GATE_LUFS) {
        absLra.push(z);
      }
    }
    if (absLra.length >= 2) {
      const meanZ = absLra.reduce((acc, z) => acc + z, 0) / absLra.length;
      const relGate = meanSquareToLufs(meanZ) + LRA_RELATIVE_GATE_OFFSET_LU;
      const relLufs = absLra
        .map(meanSquareToLufs)
        .filter((val) => Number.isFinite(val) && val > relGate)
        .sort((a, b) => a - b);
      if (relLufs.length >= 2) {
        const p95 = computePercentile(relLufs, 0.95);
        const p10 = computePercentile(relLufs, 0.1);
        lraLu = roundMetric(Math.max(0, p95 - p10), 1);
      }
    }
  }

  const isSilent =
    !Number.isFinite(integratedLufs) &&
    (!Number.isFinite(momentaryLufs) || momentaryLufs <= ABSOLUTE_GATE_LUFS);

  return {
    momentaryLufs,
    shortTermLufs,
    integratedLufs,
    lraLu,
    truePeakDbtp,
    truePeakLinear,
    isClipping,
    isSilent,
    sampleRate: sr,
    durationSec: roundMetric(durationSec, 3),
  };
}

// ---------------------------------------------------------------------------
// Auto Loudness Normalize Calculator
// ---------------------------------------------------------------------------

export interface LoudnessNormalizePlan {
  /** Final safe gain delta in dB to apply */
  gainDb: number;
  /** Unclamped gain delta (`targetLufs - integratedLufs`) */
  rawGainDb: number;
  /** True when True Peak ceiling restricted the boost (or pulled peaks down) */
  ceilingLimited: boolean;
  predictedIntegratedLufs: number;
  predictedTruePeakDbtp: number;
}

/**
 * Computes exact gain adjustment in dB to reach `targetLufs`, clamped so the
 * resulting True Peak never exceeds `ceilingDbtp` (default `-1.0 dBTP`).
 */
export function computeNormalizeGainDb(
  integratedLufs: number,
  targetLufs: number,
  truePeakDbtp: number,
  ceilingDbtp = DEFAULT_TRUE_PEAK_CEILING_DBTP,
): number {
  if (!Number.isFinite(integratedLufs) || !Number.isFinite(targetLufs)) {
    return 0;
  }
  const rawGainDb = targetLufs - integratedLufs;
  const maxSafeGainDb = Number.isFinite(truePeakDbtp) ? ceilingDbtp - truePeakDbtp : rawGainDb;
  const safeGainDb = Math.min(rawGainDb, maxSafeGainDb);
  const clamped = clampFinite(safeGainDb, MIN_OUTPUT_GAIN_DB, MAX_OUTPUT_GAIN_DB, 0);
  return roundMetric(clamped, 2);
}

/**
 * Detailed normalization plan including ceiling-limit detection and predicted post-normalize levels.
 */
export function computeLoudnessNormalizePlan(
  integratedLufs: number,
  targetLufs: number,
  truePeakDbtp: number,
  ceilingDbtp = DEFAULT_TRUE_PEAK_CEILING_DBTP,
): LoudnessNormalizePlan {
  if (!Number.isFinite(integratedLufs) || !Number.isFinite(targetLufs)) {
    return {
      gainDb: 0,
      rawGainDb: 0,
      ceilingLimited: false,
      predictedIntegratedLufs: integratedLufs,
      predictedTruePeakDbtp: truePeakDbtp,
    };
  }
  const rawGainDb = roundMetric(targetLufs - integratedLufs, 2);
  const gainDb = computeNormalizeGainDb(integratedLufs, targetLufs, truePeakDbtp, ceilingDbtp);
  const ceilingLimited =
    Number.isFinite(truePeakDbtp) && rawGainDb > ceilingDbtp - truePeakDbtp + 1e-4;
  return {
    gainDb,
    rawGainDb,
    ceilingLimited,
    predictedIntegratedLufs: roundMetric(integratedLufs + gainDb, 1),
    predictedTruePeakDbtp: Number.isFinite(truePeakDbtp)
      ? roundMetric(truePeakDbtp + gainDb, 1)
      : truePeakDbtp,
  };
}

// ---------------------------------------------------------------------------
// 6 Fairlight Studio Mastering Presets
// ---------------------------------------------------------------------------

export type FairlightMasteringPresetId =
  | "narration_clear"
  | "podcast_warm"
  | "youtube_loud"
  | "cinema_punch"
  | "vocal_deesser"
  | "radio_voice";

export interface FairlightMasteringPresetDefinition {
  id: FairlightMasteringPresetId;
  labelJa: string;
  shortLabel: string;
  description: string;
  recommendedStandardId: LoudnessStandardId;
  applyToChain: (baseChain: FairlightAudioChain) => FairlightAudioChain;
}

function buildMasteringEqBands(
  overrides: Array<Partial<Omit<EqBandConfig, "id" | "index" | "label" | "colorHex">>>,
): SixBandEqTuple {
  const defaults = createDefaultEqBands();
  return defaults.map((band, idx) => ({
    ...band,
    ...(overrides[idx] ?? {}),
  })) as SixBandEqTuple;
}

export function cloneFairlightAudioChain(chain: FairlightAudioChain): FairlightAudioChain {
  return {
    ...chain,
    eq: {
      ...chain.eq,
      bands: chain.eq.bands.map((band) => ({ ...band })) as SixBandEqTuple,
    },
    dynamics: {
      compressor: { ...chain.dynamics.compressor },
      limiter: { ...chain.dynamics.limiter },
      noiseGate: { ...chain.dynamics.noiseGate },
    },
    denoise: { ...chain.denoise },
    spatial: {
      reverb: { ...chain.spatial.reverb },
      delay: { ...chain.spatial.delay },
    },
    pitchTime: { ...chain.pitchTime },
    volumeAutomation: {
      ...chain.volumeAutomation,
      points: chain.volumeAutomation.points.map((pt) => ({ ...pt })),
    },
    panAutomation: {
      ...chain.panAutomation,
      points: chain.panAutomation.points.map((pt) => ({ ...pt })),
    },
  };
}

export const FAIRLIGHT_MASTERING_PRESETS: readonly FairlightMasteringPresetDefinition[] = [
  {
    id: "narration_clear",
    labelJa: "ナレーション明瞭化",
    shortLabel: "ナレーション",
    description: "ローカット＋3kHzプレゼンス＋軽いコンプでナレーションの輪郭をくっきり整えます。",
    recommendedStandardId: "youtube",
    applyToChain: (baseChain) => {
      const cloned = cloneFairlightAudioChain(baseChain);
      return {
        ...cloned,
        enabled: true,
        activePresetId: null,
        eq: {
          enabled: true,
          bands: buildMasteringEqBands([
            {
              enabled: true,
              filterType: "high_pass",
              frequencyHz: 95,
              gainDb: 0,
              q: BUTTERWORTH_Q,
            },
            {
              enabled: true,
              filterType: "low_shelf",
              frequencyHz: 140,
              gainDb: -1.5,
              q: BUTTERWORTH_Q,
            },
            { enabled: true, filterType: "peaking", frequencyHz: 300, gainDb: -2.5, q: 1.4 },
            { enabled: true, filterType: "peaking", frequencyHz: 1_500, gainDb: 1.0, q: 1.1 },
            { enabled: true, filterType: "peaking", frequencyHz: 3_000, gainDb: 3.5, q: 1.2 },
            {
              enabled: true,
              filterType: "high_shelf",
              frequencyHz: 10_000,
              gainDb: 1.5,
              q: BUTTERWORTH_Q,
            },
          ]),
        },
        denoise: {
          ...cloned.denoise,
          enabled: true,
          reductionDb: 8,
          bandMode: "voice_focus",
        },
        dynamics: {
          ...cloned.dynamics,
          compressor: {
            enabled: true,
            thresholdDb: -18,
            ratio: 2.5,
            attackMs: 10,
            releaseMs: 110,
            kneeDb: 6,
            makeupGainDb: 2.0,
            mix: 1.0,
          },
          limiter: {
            enabled: true,
            ceilingDb: -1.0,
            attackMs: 3,
            releaseMs: 50,
          },
        },
        outputGainDb: 0,
      };
    },
  },
  {
    id: "podcast_warm",
    labelJa: "ポッドキャスト温かみ",
    shortLabel: "ポッドキャスト",
    description:
      "低域ボトム補強＋声の艶＋-16 LUFS基準の安定コンプで聞き疲れしないラジオ調に仕上げます。",
    recommendedStandardId: "podcast",
    applyToChain: (baseChain) => {
      const cloned = cloneFairlightAudioChain(baseChain);
      return {
        ...cloned,
        enabled: true,
        activePresetId: "podcast_warm",
        eq: {
          enabled: true,
          bands: buildMasteringEqBands([
            {
              enabled: true,
              filterType: "high_pass",
              frequencyHz: 75,
              gainDb: 0,
              q: BUTTERWORTH_Q,
            },
            {
              enabled: true,
              filterType: "low_shelf",
              frequencyHz: 120,
              gainDb: 3.0,
              q: BUTTERWORTH_Q,
            },
            { enabled: true, filterType: "peaking", frequencyHz: 350, gainDb: -2.0, q: 1.4 },
            { enabled: true, filterType: "peaking", frequencyHz: 1_200, gainDb: 0.5, q: 1.0 },
            { enabled: true, filterType: "peaking", frequencyHz: 3_500, gainDb: 2.5, q: 1.2 },
            {
              enabled: true,
              filterType: "high_shelf",
              frequencyHz: 10_000,
              gainDb: 2.0,
              q: BUTTERWORTH_Q,
            },
          ]),
        },
        denoise: {
          ...cloned.denoise,
          enabled: true,
          reductionDb: 10,
          bandMode: "voice_focus",
        },
        dynamics: {
          ...cloned.dynamics,
          compressor: {
            enabled: true,
            thresholdDb: -21,
            ratio: 3.5,
            attackMs: 8,
            releaseMs: 140,
            kneeDb: 6,
            makeupGainDb: 3.0,
            mix: 1.0,
          },
          limiter: {
            enabled: true,
            ceilingDb: -1.0,
            attackMs: 3,
            releaseMs: 60,
          },
        },
        outputGainDb: 0,
      };
    },
  },
  {
    id: "youtube_loud",
    labelJa: "YouTube 配信最適化",
    shortLabel: "YouTube 配信",
    description:
      "声とBGMの両立を図りつつ -14 LUFS 基準の音圧と -1.0 dBTP 天井へ最適マスタリングします。",
    recommendedStandardId: "youtube",
    applyToChain: (baseChain) => {
      const cloned = cloneFairlightAudioChain(baseChain);
      return {
        ...cloned,
        enabled: true,
        activePresetId: null,
        eq: {
          enabled: true,
          bands: buildMasteringEqBands([
            {
              enabled: true,
              filterType: "high_pass",
              frequencyHz: 60,
              gainDb: 0,
              q: BUTTERWORTH_Q,
            },
            {
              enabled: true,
              filterType: "low_shelf",
              frequencyHz: 110,
              gainDb: 1.5,
              q: BUTTERWORTH_Q,
            },
            { enabled: true, filterType: "peaking", frequencyHz: 380, gainDb: -1.5, q: 1.2 },
            { enabled: true, filterType: "peaking", frequencyHz: 2_000, gainDb: 1.5, q: 1.0 },
            { enabled: true, filterType: "peaking", frequencyHz: 4_500, gainDb: 2.0, q: 1.1 },
            {
              enabled: true,
              filterType: "high_shelf",
              frequencyHz: 11_000,
              gainDb: 1.5,
              q: BUTTERWORTH_Q,
            },
          ]),
        },
        dynamics: {
          ...cloned.dynamics,
          compressor: {
            enabled: true,
            thresholdDb: -19,
            ratio: 3.2,
            attackMs: 8,
            releaseMs: 120,
            kneeDb: 5,
            makeupGainDb: 3.5,
            mix: 0.95,
          },
          limiter: {
            enabled: true,
            ceilingDb: -1.0,
            attackMs: 2,
            releaseMs: 50,
          },
        },
        outputGainDb: 0.5,
      };
    },
  },
  {
    id: "cinema_punch",
    labelJa: "シネマ重低音",
    shortLabel: "シネマ重低音",
    description:
      "広いダイナミックレンジを保ちながら 85Hz 重低音パンチと -2.0 dBTP 劇場天井を設定します。",
    recommendedStandardId: "cinema",
    applyToChain: (baseChain) => {
      const cloned = cloneFairlightAudioChain(baseChain);
      return {
        ...cloned,
        enabled: true,
        activePresetId: null,
        eq: {
          enabled: true,
          bands: buildMasteringEqBands([
            {
              enabled: true,
              filterType: "high_pass",
              frequencyHz: 32,
              gainDb: 0,
              q: BUTTERWORTH_Q,
            },
            {
              enabled: true,
              filterType: "low_shelf",
              frequencyHz: 85,
              gainDb: 3.5,
              q: BUTTERWORTH_Q,
            },
            { enabled: true, filterType: "peaking", frequencyHz: 250, gainDb: -1.0, q: 1.1 },
            { enabled: true, filterType: "peaking", frequencyHz: 1_800, gainDb: 1.0, q: 0.9 },
            { enabled: true, filterType: "peaking", frequencyHz: 4_200, gainDb: 0.5, q: 1.0 },
            {
              enabled: true,
              filterType: "high_shelf",
              frequencyHz: 10_000,
              gainDb: -1.0,
              q: BUTTERWORTH_Q,
            },
          ]),
        },
        dynamics: {
          ...cloned.dynamics,
          compressor: {
            enabled: true,
            thresholdDb: -14,
            ratio: 1.8,
            attackMs: 24,
            releaseMs: 220,
            kneeDb: 10,
            makeupGainDb: 1.0,
            mix: 0.75,
          },
          limiter: {
            enabled: true,
            ceilingDb: -2.0,
            attackMs: 5,
            releaseMs: 90,
          },
        },
        outputGainDb: 0,
      };
    },
  },
  {
    id: "vocal_deesser",
    labelJa: "ボーカル・歯擦音抑制",
    shortLabel: "歯擦音抑制",
    description:
      "6〜8kHz の耳障りなサ行歯擦音（シビランス）を抑え、滑らかなコンプで声質を整えます。",
    recommendedStandardId: "youtube",
    applyToChain: (baseChain) => {
      const cloned = cloneFairlightAudioChain(baseChain);
      return {
        ...cloned,
        enabled: true,
        activePresetId: null,
        eq: {
          enabled: true,
          bands: buildMasteringEqBands([
            {
              enabled: true,
              filterType: "high_pass",
              frequencyHz: 85,
              gainDb: 0,
              q: BUTTERWORTH_Q,
            },
            {
              enabled: true,
              filterType: "low_shelf",
              frequencyHz: 130,
              gainDb: 1.0,
              q: BUTTERWORTH_Q,
            },
            { enabled: true, filterType: "peaking", frequencyHz: 340, gainDb: -1.5, q: 1.3 },
            { enabled: true, filterType: "peaking", frequencyHz: 2_400, gainDb: 1.5, q: 1.1 },
            { enabled: true, filterType: "peaking", frequencyHz: 7_000, gainDb: -4.5, q: 2.6 },
            {
              enabled: true,
              filterType: "high_shelf",
              frequencyHz: 12_000,
              gainDb: 1.0,
              q: BUTTERWORTH_Q,
            },
          ]),
        },
        dynamics: {
          ...cloned.dynamics,
          compressor: {
            enabled: true,
            thresholdDb: -20,
            ratio: 3.0,
            attackMs: 6,
            releaseMs: 130,
            kneeDb: 8,
            makeupGainDb: 2.0,
            mix: 0.9,
          },
          limiter: {
            enabled: true,
            ceilingDb: -1.0,
            attackMs: 3,
            releaseMs: 55,
          },
        },
        outputGainDb: 0,
      };
    },
  },
  {
    id: "radio_voice",
    labelJa: "電話・ラジオ演出",
    shortLabel: "ラジオ演出",
    description:
      "320Hz〜3.8kHz バンドパス制限と強めの圧縮でトランシーバー・電話・AMラジオ風の質感を再現します。",
    recommendedStandardId: "broadcast",
    applyToChain: (baseChain) => {
      const cloned = cloneFairlightAudioChain(baseChain);
      return {
        ...cloned,
        enabled: true,
        activePresetId: null,
        eq: {
          enabled: true,
          bands: buildMasteringEqBands([
            { enabled: true, filterType: "high_pass", frequencyHz: 320, gainDb: 0, q: 0.9 },
            {
              enabled: true,
              filterType: "low_shelf",
              frequencyHz: 240,
              gainDb: -7.0,
              q: BUTTERWORTH_Q,
            },
            { enabled: true, filterType: "peaking", frequencyHz: 750, gainDb: 2.5, q: 1.3 },
            { enabled: true, filterType: "peaking", frequencyHz: 1_600, gainDb: 5.0, q: 1.4 },
            { enabled: true, filterType: "peaking", frequencyHz: 3_200, gainDb: -3.0, q: 1.1 },
            { enabled: true, filterType: "low_pass", frequencyHz: 3_800, gainDb: 0, q: 0.9 },
          ]),
        },
        dynamics: {
          ...cloned.dynamics,
          compressor: {
            enabled: true,
            thresholdDb: -24,
            ratio: 6.0,
            attackMs: 4,
            releaseMs: 85,
            kneeDb: 3,
            makeupGainDb: 4.5,
            mix: 1.0,
          },
          limiter: {
            enabled: true,
            ceilingDb: -1.5,
            attackMs: 2,
            releaseMs: 45,
          },
        },
        outputGainDb: 0,
      };
    },
  },
] as const;

export function getMasteringPreset(
  presetId: FairlightMasteringPresetId,
): FairlightMasteringPresetDefinition {
  return (
    FAIRLIGHT_MASTERING_PRESETS.find((preset) => preset.id === presetId) ??
    FAIRLIGHT_MASTERING_PRESETS[0]
  );
}

export function applyMasteringPresetToChain(
  baseChain: FairlightAudioChain,
  presetId: FairlightMasteringPresetId,
): FairlightAudioChain {
  const preset = getMasteringPreset(presetId);
  return preset.applyToChain(baseChain);
}

// ---------------------------------------------------------------------------
// A/B Compare Snapshot Helper (Zero-Drift Toggle)
// ---------------------------------------------------------------------------

export type MasteringAbCompareMode = "mastered" | "original";

export interface MasteringAbCompareState {
  mode: MasteringAbCompareMode;
  originalChain: FairlightAudioChain | null;
  masteredChain: FairlightAudioChain | null;
}

export function createInitialMasteringAbState(): MasteringAbCompareState {
  return {
    mode: "mastered",
    originalChain: null,
    masteredChain: null,
  };
}

export function cloneMasteringAbState(state: MasteringAbCompareState): MasteringAbCompareState {
  return {
    mode: state.mode,
    originalChain: state.originalChain ? cloneFairlightAudioChain(state.originalChain) : null,
    masteredChain: state.masteredChain ? cloneFairlightAudioChain(state.masteredChain) : null,
  };
}

/**
 * Records a mastering operation (preset apply or auto-normalize) while preserving
 * the pre-preset original chain snapshot for zero-drift A/B comparison.
 */
export function captureMasteringAbSnapshot(
  currentAb: MasteringAbCompareState,
  preOperationChain: FairlightAudioChain,
  postOperationMasteredChain: FairlightAudioChain,
): MasteringAbCompareState {
  const originalChain = currentAb.originalChain
    ? cloneFairlightAudioChain(currentAb.originalChain)
    : cloneFairlightAudioChain(preOperationChain);

  return {
    mode: "mastered",
    originalChain,
    masteredChain: cloneFairlightAudioChain(postOperationMasteredChain),
  };
}

/**
 * Toggles cleanly between the active mastered DSP chain ("mastered" / A) and
 * the pre-preset original / bypassed snapshot ("original" / B) without losing
 * any EQ, Dynamics, Limiter, or Output Gain tweaks.
 */
export function toggleMasteringAbCompare(
  currentAb: MasteringAbCompareState,
  currentActiveChain: FairlightAudioChain,
): { nextAb: MasteringAbCompareState; nextChain: FairlightAudioChain } {
  if (currentAb.mode === "mastered") {
    const savedMastered = cloneFairlightAudioChain(currentActiveChain);
    const originalChain = currentAb.originalChain
      ? cloneFairlightAudioChain(currentAb.originalChain)
      : { ...cloneFairlightAudioChain(currentActiveChain), enabled: false };

    return {
      nextAb: {
        mode: "original",
        originalChain: currentAb.originalChain
          ? cloneFairlightAudioChain(currentAb.originalChain)
          : null,
        masteredChain: savedMastered,
      },
      nextChain: originalChain,
    };
  }

  const restoredMastered = currentAb.masteredChain
    ? cloneFairlightAudioChain(currentAb.masteredChain)
    : { ...cloneFairlightAudioChain(currentActiveChain), enabled: true };

  return {
    nextAb: {
      mode: "mastered",
      originalChain: currentAb.originalChain
        ? cloneFairlightAudioChain(currentAb.originalChain)
        : null,
      masteredChain: cloneFairlightAudioChain(restoredMastered),
    },
    nextChain: restoredMastered,
  };
}

// ---------------------------------------------------------------------------
// Rolling Live Accumulator & Deterministic Offline Buffer Probe
// ---------------------------------------------------------------------------

/**
 * Accumulates real-time time-domain frames from `FairlightWebAudioEngine` into a
 * bounded rolling buffer so the live UI meter computes genuine ITU-R BS.1770-4
 * Momentary (400ms), Short-Term (3s), Integrated, LRA, and True Peak readings.
 */
export class RollingLoudnessAccumulator {
  private readonly sampleRate: number;
  private readonly maxSamples: number;
  private buffer: Float32Array;
  private length = 0;
  private peakHoldDbtp = Number.NEGATIVE_INFINITY;

  constructor(sampleRate = DEFAULT_AUDIO_SAMPLE_RATE_HZ, maxDurationSec = 6.0) {
    this.sampleRate = Math.max(8_000, Math.round(sampleRate));
    this.maxSamples = Math.max(this.sampleRate, Math.round(this.sampleRate * maxDurationSec));
    this.buffer = new Float32Array(this.maxSamples);
  }

  pushFrame(frame: Float32Array): void {
    const n = frame.length;
    if (n === 0) return;

    if (n >= this.maxSamples) {
      this.buffer.set(frame.subarray(n - this.maxSamples), 0);
      this.length = this.maxSamples;
      return;
    }

    if (this.length + n <= this.maxSamples) {
      this.buffer.set(frame, this.length);
      this.length += n;
    } else {
      const overflow = this.length + n - this.maxSamples;
      this.buffer.copyWithin(0, overflow, this.length);
      this.buffer.set(frame, this.maxSamples - n);
      this.length = this.maxSamples;
    }
  }

  measure(ceilingDbtp = DEFAULT_TRUE_PEAK_CEILING_DBTP): LoudnessAnalysisResult {
    const slice = this.buffer.subarray(0, this.length);
    const result = analyzeLoudness(slice, this.sampleRate, ceilingDbtp);
    if (Number.isFinite(result.truePeakDbtp) && result.truePeakDbtp > this.peakHoldDbtp) {
      this.peakHoldDbtp = result.truePeakDbtp;
    }
    const effectiveTruePeak = Number.isFinite(this.peakHoldDbtp)
      ? Math.max(result.truePeakDbtp, this.peakHoldDbtp)
      : result.truePeakDbtp;

    return {
      ...result,
      truePeakDbtp: effectiveTruePeak,
      isClipping: Number.isFinite(effectiveTruePeak) && effectiveTruePeak > ceilingDbtp,
    };
  }

  reset(): void {
    this.length = 0;
    this.peakHoldDbtp = Number.NEGATIVE_INFINITY;
  }
}

/**
 * Synthesizes a deterministic speech-like probe buffer calibrated to the chain's
 * estimated output level so the loudness meter produces realistic ITU-R BS.1770-4
 * readouts during offline inspection, SSR, and automated tests.
 */
export function synthesizeDeterministicProbeBuffer(
  inputLevelDb: number,
  chain: FairlightAudioChain,
  sampleRate = DEFAULT_AUDIO_SAMPLE_RATE_HZ,
  durationSec = 1.2,
): Float32Array {
  const sr = Math.max(8_000, Math.round(sampleRate));
  const length = Math.max(1_024, Math.round(sr * durationSec));
  const out = new Float32Array(length);

  if (!Number.isFinite(inputLevelDb) || inputLevelDb <= -90) {
    return out;
  }

  const est = estimateFairlightTelemetry(inputLevelDb, chain);
  const targetRmsLinear = dbToLinear(est.integratedLufs + 0.691);
  const limiterCeilingLinear =
    chain.enabled && chain.dynamics.limiter.enabled
      ? dbToLinear(chain.dynamics.limiter.ceilingDb)
      : Number.POSITIVE_INFINITY;

  // Generate deterministic speech-like multi-harmonic cadence (F0=165Hz + formants)
  let sumSq = 0;
  for (let i = 0; i < length; i += 1) {
    const t = i / sr;
    const envelope = 0.68 + 0.32 * Math.sin(2 * Math.PI * 2.5 * t);
    const wave =
      0.52 * Math.sin(2 * Math.PI * 165 * t) +
      0.32 * Math.sin(2 * Math.PI * 520 * t) +
      0.24 * Math.sin(2 * Math.PI * 1_100 * t) +
      0.14 * Math.sin(2 * Math.PI * 2_800 * t);
    const val = wave * envelope;
    out[i] = val;
    sumSq += val * val;
  }

  const rawRms = Math.sqrt(sumSq / length);
  if (rawRms <= 1e-9) return out;

  const scale = targetRmsLinear / rawRms;
  for (let i = 0; i < length; i += 1) {
    const scaled = out[i] * scale;
    if (scaled > limiterCeilingLinear) {
      out[i] = limiterCeilingLinear;
    } else if (scaled < -limiterCeilingLinear) {
      out[i] = -limiterCeilingLinear;
    } else {
      out[i] = scaled;
    }
  }

  return out;
}

/**
 * Formats a LUFS / dBTP readout cleanly for dark-studio meter displays.
 */
export function formatLoudnessReadout(
  value: number,
  unit = "",
  silentPlaceholder = "--.-",
): string {
  if (!Number.isFinite(value) || value <= -70) {
    return unit ? `${silentPlaceholder} ${unit}` : silentPlaceholder;
  }
  const rounded = Number(value.toFixed(1));
  return unit ? `${rounded.toFixed(1)} ${unit}` : rounded.toFixed(1);
}
