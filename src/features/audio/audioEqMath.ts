import {
  type AutomationLane,
  type CompressorSettings,
  clampFinite,
  DEFAULT_AUDIO_SAMPLE_RATE_HZ,
  type EqBandConfig,
  type FairlightAudioChain,
  type LimiterSettings,
  MAX_EQ_FREQ_HZ,
  MAX_EQ_GAIN_DB,
  MIN_EQ_FREQ_HZ,
  MIN_EQ_GAIN_DB,
} from "./audioDspTypes";

export interface BiquadCoefficients {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

export interface FrequencyResponseSample {
  frequencyHz: number;
  magnitudeDb: number;
}

export interface CompressorTransferPoint {
  inputDb: number;
  outputDb: number;
  gainReductionDb: number;
}

export interface FairlightMeterTelemetry {
  momentaryLufs: number;
  shortTermLufs: number;
  integratedLufs: number;
  truePeakDb: number;
  gainReductionDb: number;
  vuRatioLeft: number;
  vuRatioRight: number;
  clipping: boolean;
}

export const EQ_FREQUENCY_GRID_TICKS = [
  { hz: 20, label: "20" },
  { hz: 50, label: "50" },
  { hz: 100, label: "100" },
  { hz: 200, label: "200" },
  { hz: 500, label: "500" },
  { hz: 1_000, label: "1k" },
  { hz: 2_000, label: "2k" },
  { hz: 5_000, label: "5k" },
  { hz: 10_000, label: "10k" },
  { hz: 20_000, label: "20k" },
] as const;

export const EQ_DB_GRID_TICKS = [24, 12, 0, -12, -24] as const;

export function dbToLinear(db: number): number {
  if (!Number.isFinite(db)) return 0;
  return 10 ** (db / 20);
}

export function linearToDb(linear: number): number {
  if (!Number.isFinite(linear) || linear <= 1e-6) return -120;
  return 20 * Math.log10(linear);
}

/**
 * Maps a frequency (20 Hz .. 20 kHz) to normalized log-X coordinate in [0, 1].
 */
export function frequencyToNormalizedX(
  frequencyHz: number,
  minHz = MIN_EQ_FREQ_HZ,
  maxHz = MAX_EQ_FREQ_HZ,
): number {
  const safeMin = Math.max(1, minHz);
  const safeMax = Math.max(safeMin + 1, maxHz);
  const clamped = clampFinite(frequencyHz, safeMin, safeMax, safeMin);
  const minLog = Math.log10(safeMin);
  const maxLog = Math.log10(safeMax);
  return (Math.log10(clamped) - minLog) / (maxLog - minLog);
}

/**
 * Inverse log mapping from normalized X in [0, 1] to frequency in Hz.
 */
export function normalizedXToFrequency(
  normalizedX: number,
  minHz = MIN_EQ_FREQ_HZ,
  maxHz = MAX_EQ_FREQ_HZ,
): number {
  const safeMin = Math.max(1, minHz);
  const safeMax = Math.max(safeMin + 1, maxHz);
  const t = clampFinite(normalizedX, 0, 1, 0);
  const minLog = Math.log10(safeMin);
  const maxLog = Math.log10(safeMax);
  return 10 ** (minLog + (maxLog - minLog) * t);
}

export function frequencyToSvgX(
  frequencyHz: number,
  width: number,
  padLeft = 0,
  padRight = 0,
): number {
  const innerWidth = Math.max(1, width - padLeft - padRight);
  return padLeft + frequencyToNormalizedX(frequencyHz) * innerWidth;
}

export function svgXToFrequency(svgX: number, width: number, padLeft = 0, padRight = 0): number {
  const innerWidth = Math.max(1, width - padLeft - padRight);
  const norm = clampFinite((svgX - padLeft) / innerWidth, 0, 1, 0);
  return normalizedXToFrequency(norm);
}

export function gainDbToSvgY(
  gainDb: number,
  height: number,
  minDb = MIN_EQ_GAIN_DB,
  maxDb = MAX_EQ_GAIN_DB,
  padTop = 0,
  padBottom = 0,
): number {
  const innerHeight = Math.max(1, height - padTop - padBottom);
  const clamped = clampFinite(gainDb, minDb, maxDb, 0);
  const ratio = (maxDb - clamped) / Math.max(1e-6, maxDb - minDb);
  return padTop + ratio * innerHeight;
}

export function svgYToGainDb(
  svgY: number,
  height: number,
  minDb = MIN_EQ_GAIN_DB,
  maxDb = MAX_EQ_GAIN_DB,
  padTop = 0,
  padBottom = 0,
): number {
  const innerHeight = Math.max(1, height - padTop - padBottom);
  const ratio = clampFinite((svgY - padTop) / innerHeight, 0, 1, 0.5);
  return maxDb - ratio * (maxDb - minDb);
}

export function generateLogFrequencyGrid(
  numPoints = 128,
  minHz = MIN_EQ_FREQ_HZ,
  maxHz = MAX_EQ_FREQ_HZ,
): number[] {
  const count = Math.max(2, Math.round(numPoints));
  const minLog = Math.log10(Math.max(1, minHz));
  const maxLog = Math.log10(Math.max(minHz + 1, maxHz));
  const denom = count - 1;
  const out: number[] = [];
  for (let i = 0; i < count; i += 1) {
    out.push(10 ** (minLog + ((maxLog - minLog) * i) / denom));
  }
  return out;
}

export function formatFrequencyLabel(frequencyHz: number): string {
  if (!Number.isFinite(frequencyHz)) return "1.0 kHz";
  if (frequencyHz >= 1_000) {
    const khz = frequencyHz / 1_000;
    return `${khz >= 10 ? khz.toFixed(1) : khz.toFixed(2)} kHz`;
  }
  return `${Math.round(frequencyHz)} Hz`;
}

export function formatSignedDb(db: number, precision = 1): string {
  if (!Number.isFinite(db)) return "0.0 dB";
  const rounded = Number(db.toFixed(precision));
  const prefix = rounded > 0 ? "+" : "";
  return `${prefix}${rounded.toFixed(precision)} dB`;
}

/**
 * Computes normalized Robert Bristow-Johnson (RBJ) digital biquad coefficients for
 * LowShelf, Peaking, HighShelf, LowPass, and HighPass filters.
 * Formulas align directly with Rust `audio_dsp::domain::frequency_response`.
 */
export function computeBiquadCoefficients(
  band: Pick<EqBandConfig, "filterType" | "frequencyHz" | "gainDb" | "q">,
  sampleRateHz = DEFAULT_AUDIO_SAMPLE_RATE_HZ,
): BiquadCoefficients | null {
  const sr = Math.max(8_000, sampleRateHz);
  const nyquist = sr * 0.5;
  if (
    !Number.isFinite(band.frequencyHz) ||
    band.frequencyHz <= 0 ||
    band.frequencyHz >= nyquist ||
    !Number.isFinite(band.q) ||
    band.q <= 0
  ) {
    return null;
  }

  const w0 = (2 * Math.PI * band.frequencyHz) / sr;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * band.q);
  const a = 10 ** (band.gainDb / 40);

  let b0 = 1;
  let b1 = 0;
  let b2 = 0;
  let a0 = 1;
  let a1 = 0;
  let a2 = 0;

  switch (band.filterType) {
    case "high_pass": {
      b0 = (1 + cosW0) * 0.5;
      b1 = -(1 + cosW0);
      b2 = (1 + cosW0) * 0.5;
      a0 = 1 + alpha;
      a1 = -2 * cosW0;
      a2 = 1 - alpha;
      break;
    }
    case "low_pass": {
      b0 = (1 - cosW0) * 0.5;
      b1 = 1 - cosW0;
      b2 = (1 - cosW0) * 0.5;
      a0 = 1 + alpha;
      a1 = -2 * cosW0;
      a2 = 1 - alpha;
      break;
    }
    case "peaking": {
      b0 = 1 + alpha * a;
      b1 = -2 * cosW0;
      b2 = 1 - alpha * a;
      a0 = 1 + alpha / a;
      a1 = -2 * cosW0;
      a2 = 1 - alpha / a;
      break;
    }
    case "low_shelf": {
      const twoSqrtAAlpha = 2 * Math.sqrt(a) * alpha;
      b0 = a * (a + 1 - (a - 1) * cosW0 + twoSqrtAAlpha);
      b1 = 2 * a * (a - 1 - (a + 1) * cosW0);
      b2 = a * (a + 1 - (a - 1) * cosW0 - twoSqrtAAlpha);
      a0 = a + 1 + (a - 1) * cosW0 + twoSqrtAAlpha;
      a1 = -2 * (a - 1 + (a + 1) * cosW0);
      a2 = a + 1 + (a - 1) * cosW0 - twoSqrtAAlpha;
      break;
    }
    case "high_shelf": {
      const twoSqrtAAlpha = 2 * Math.sqrt(a) * alpha;
      b0 = a * (a + 1 + (a - 1) * cosW0 + twoSqrtAAlpha);
      b1 = -2 * a * (a - 1 + (a + 1) * cosW0);
      b2 = a * (a + 1 + (a - 1) * cosW0 - twoSqrtAAlpha);
      a0 = a + 1 - (a - 1) * cosW0 + twoSqrtAAlpha;
      a1 = 2 * (a - 1 - (a + 1) * cosW0);
      a2 = a + 1 - (a - 1) * cosW0 - twoSqrtAAlpha;
      break;
    }
  }

  if (Math.abs(a0) < 1e-12) return null;
  return {
    b0: b0 / a0,
    b1: b1 / a0,
    b2: b2 / a0,
    a1: a1 / a0,
    a2: a2 / a0,
  };
}

/**
 * Evaluates exact digital biquad magnitude response in dB at `frequencyHz`
 * using the numerically stable sin^2(w / 2) formulation.
 */
export function evaluateBiquadMagnitudeDb(
  coeffs: BiquadCoefficients,
  frequencyHz: number,
  sampleRateHz = DEFAULT_AUDIO_SAMPLE_RATE_HZ,
): number {
  const sr = Math.max(8_000, sampleRateHz);
  const w = (2 * Math.PI * frequencyHz) / sr;
  const sinHalf = Math.sin(w * 0.5);
  const phi = sinHalf * sinHalf;

  const num =
    (coeffs.b0 + coeffs.b1 + coeffs.b2) ** 2 -
    4 * (coeffs.b0 * coeffs.b1 + 4 * coeffs.b0 * coeffs.b2 + coeffs.b1 * coeffs.b2) * phi +
    16 * coeffs.b0 * coeffs.b2 * phi * phi;
  const den =
    (1 + coeffs.a1 + coeffs.a2) ** 2 -
    4 * (coeffs.a1 + 4 * coeffs.a2 + coeffs.a1 * coeffs.a2) * phi +
    16 * coeffs.a2 * phi * phi;

  if (den <= 1e-18 || num <= 1e-18) {
    return -120;
  }
  return 10 * Math.log10(Math.max(1e-12, num / den));
}

export function isEqBandEffective(band: EqBandConfig): boolean {
  if (!band.enabled) return false;
  if (band.filterType === "high_pass" || band.filterType === "low_pass") {
    return true;
  }
  return Math.abs(band.gainDb) > 1e-4;
}

export function evaluateBandMagnitudeDb(
  band: EqBandConfig,
  frequencyHz: number,
  sampleRateHz = DEFAULT_AUDIO_SAMPLE_RATE_HZ,
): number {
  if (!isEqBandEffective(band)) return 0;
  const coeffs = computeBiquadCoefficients(band, sampleRateHz);
  if (!coeffs) return 0;
  return evaluateBiquadMagnitudeDb(coeffs, frequencyHz, sampleRateHz);
}

export interface EvaluateEqResponseOptions {
  eqEnabled?: boolean;
  chainEnabled?: boolean;
  sampleRateHz?: number;
}

export function evaluateCombinedEqResponse(
  bands: readonly EqBandConfig[],
  frequenciesHz: readonly number[],
  options: EvaluateEqResponseOptions = {},
): FrequencyResponseSample[] {
  const eqEnabled = options.eqEnabled ?? true;
  const chainEnabled = options.chainEnabled ?? true;
  const sampleRateHz = options.sampleRateHz ?? DEFAULT_AUDIO_SAMPLE_RATE_HZ;

  const activeBiquads: BiquadCoefficients[] =
    eqEnabled && chainEnabled
      ? bands
          .filter(isEqBandEffective)
          .map((band) => computeBiquadCoefficients(band, sampleRateHz))
          .filter((item): item is BiquadCoefficients => item !== null)
      : [];

  return frequenciesHz.map((frequencyHz) => {
    let totalDb = 0;
    for (const biquad of activeBiquads) {
      totalDb += evaluateBiquadMagnitudeDb(biquad, frequencyHz, sampleRateHz);
    }
    return { frequencyHz, magnitudeDb: totalDb };
  });
}

export interface EqSvgPathOptions {
  minDb?: number;
  maxDb?: number;
  padLeft?: number;
  padRight?: number;
  padTop?: number;
  padBottom?: number;
}

export function buildEqResponseSvgPaths(
  samples: readonly FrequencyResponseSample[],
  width: number,
  height: number,
  options: EqSvgPathOptions = {},
): { strokePath: string; fillPath: string } {
  const minDb = options.minDb ?? MIN_EQ_GAIN_DB;
  const maxDb = options.maxDb ?? MAX_EQ_GAIN_DB;
  const padLeft = options.padLeft ?? 0;
  const padRight = options.padRight ?? 0;
  const padTop = options.padTop ?? 0;
  const padBottom = options.padBottom ?? 0;

  if (samples.length === 0) {
    return { strokePath: "", fillPath: "" };
  }

  const zeroY = gainDbToSvgY(0, height, minDb, maxDb, padTop, padBottom);
  const strokeParts: string[] = [];
  let firstX = padLeft;
  let lastX = width - padRight;

  for (let i = 0; i < samples.length; i += 1) {
    const sample = samples[i];
    const x = frequencyToSvgX(sample.frequencyHz, width, padLeft, padRight);
    const y = gainDbToSvgY(sample.magnitudeDb, height, minDb, maxDb, padTop, padBottom);
    if (i === 0) {
      firstX = x;
      strokeParts.push(`M ${x.toFixed(2)} ${y.toFixed(2)}`);
    } else {
      strokeParts.push(`L ${x.toFixed(2)} ${y.toFixed(2)}`);
    }
    lastX = x;
  }

  const strokePath = strokeParts.join(" ");
  const fillPath = `${strokePath} L ${lastX.toFixed(2)} ${zeroY.toFixed(2)} L ${firstX.toFixed(2)} ${zeroY.toFixed(2)} Z`;
  return { strokePath, fillPath };
}

/**
 * Evaluates downward compressor transfer function (with quadratic soft knee, makeup gain,
 * dry/wet parallel mix, and optional brickwall limiter ceiling).
 *
 * `gainReductionDb` is returned as a non-negative dB amount (e.g. `6.0` means 6 dB of reduction).
 */
export function evaluateCompressorTransferDb(
  inputDb: number,
  compressor: CompressorSettings,
  limiter?: LimiterSettings,
  chainEnabled = true,
): CompressorTransferPoint {
  if (!chainEnabled) {
    return { inputDb, outputDb: inputDb, gainReductionDb: 0 };
  }

  let rawReductionDb = 0;
  let outputDb = inputDb;

  if (compressor.enabled) {
    const threshold = compressor.thresholdDb;
    const ratio = Math.max(1, compressor.ratio);
    const knee = Math.max(0, compressor.kneeDb);
    const halfKnee = knee * 0.5;
    const slope = 1 - 1 / ratio;

    if (knee > 0 && inputDb > threshold - halfKnee && inputDb < threshold + halfKnee) {
      const delta = inputDb - threshold + halfKnee;
      rawReductionDb = (slope * delta * delta) / (2 * knee);
    } else if (inputDb >= threshold + halfKnee) {
      rawReductionDb = (inputDb - threshold) * slope;
    }

    const wetOutputDb = inputDb - rawReductionDb + compressor.makeupGainDb;
    const mix = clampFinite(compressor.mix, 0, 1, 1);
    outputDb = inputDb * (1 - mix) + wetOutputDb * mix;
  }

  let totalReductionDb =
    rawReductionDb * (compressor.enabled ? clampFinite(compressor.mix, 0, 1, 1) : 0);

  if (limiter?.enabled && outputDb > limiter.ceilingDb) {
    totalReductionDb += outputDb - limiter.ceilingDb;
    outputDb = limiter.ceilingDb;
  }

  return {
    inputDb,
    outputDb,
    gainReductionDb: Math.max(0, totalReductionDb),
  };
}

export function buildCompressorTransferCurve(
  compressor: CompressorSettings,
  limiter?: LimiterSettings,
  chainEnabled = true,
  minDb = -60,
  maxDb = 0,
  steps = 61,
): CompressorTransferPoint[] {
  const count = Math.max(2, Math.round(steps));
  const out: CompressorTransferPoint[] = [];
  for (let i = 0; i < count; i += 1) {
    const inputDb = minDb + ((maxDb - minDb) * i) / (count - 1);
    out.push(evaluateCompressorTransferDb(inputDb, compressor, limiter, chainEnabled));
  }
  return out;
}

export function buildCompressorTransferSvgPath(
  points: readonly CompressorTransferPoint[],
  size: number,
  minDb = -60,
  maxDb = 0,
  pad = 8,
): string {
  if (points.length === 0) return "";
  const inner = Math.max(1, size - pad * 2);
  const span = Math.max(1e-6, maxDb - minDb);
  return points
    .map((pt, idx) => {
      const x = pad + ((clampFinite(pt.inputDb, minDb, maxDb, minDb) - minDb) / span) * inner;
      const y = pad + ((maxDb - clampFinite(pt.outputDb, minDb, maxDb, minDb)) / span) * inner;
      return `${idx === 0 ? "M" : "L"} ${x.toFixed(2)} ${y.toFixed(2)}`;
    })
    .join(" ");
}

/**
 * Converts a dBFS / LUFS reading into normalized meter bar height/width ratio in [0, 1].
 */
export function dbToMeterRatio(db: number, minDb = -60, maxDb = 6): number {
  if (!Number.isFinite(db) || db <= minDb) return 0;
  if (db >= maxDb) return 1;
  return (db - minDb) / Math.max(1e-6, maxDb - minDb);
}

/**
 * Converts gain reduction amount (positive dB, e.g. 0..24 dB) to a normalized meter ratio in [0, 1].
 */
export function gainReductionToMeterRatio(gainReductionDb: number, maxReductionDb = 24): number {
  if (!Number.isFinite(gainReductionDb) || gainReductionDb <= 0) return 0;
  return Math.min(1, gainReductionDb / Math.max(1, maxReductionDb));
}

/**
 * Estimates preview VU / LUFS / True Peak / Gain Reduction telemetry for a given nominal input level
 * passing through the Fairlight DSP chain so editors get immediate visual feedback while tuning.
 */
export function estimateFairlightTelemetry(
  inputLevelDb: number,
  chain: FairlightAudioChain,
): FairlightMeterTelemetry {
  if (!chain.enabled) {
    const vu = dbToMeterRatio(inputLevelDb, -60, 0);
    return {
      momentaryLufs: Number((inputLevelDb - 0.6).toFixed(1)),
      shortTermLufs: Number((inputLevelDb - 1.0).toFixed(1)),
      integratedLufs: Number((inputLevelDb - 1.2).toFixed(1)),
      truePeakDb: Number(Math.min(0, inputLevelDb + 3.0).toFixed(1)),
      gainReductionDb: 0,
      vuRatioLeft: vu,
      vuRatioRight: vu,
      clipping: inputLevelDb + 3.0 > 0,
    };
  }

  // Mid-band average EQ energy contribution (250 Hz, 1 kHz, 3.5 kHz)
  const probeFreqs = [250, 1_000, 3_500];
  const eqSamples = evaluateCombinedEqResponse(chain.eq.bands, probeFreqs, {
    eqEnabled: chain.eq.enabled,
    chainEnabled: chain.enabled,
    sampleRateHz: chain.sampleRateHz,
  });
  const avgEqDb =
    eqSamples.reduce((acc, s) => acc + clampFinite(s.magnitudeDb, -18, 18, 0), 0) /
    probeFreqs.length;

  const postEqDb = inputLevelDb + avgEqDb;
  const gateDropDb =
    chain.dynamics.noiseGate.enabled && postEqDb < chain.dynamics.noiseGate.thresholdDb
      ? Math.abs(chain.dynamics.noiseGate.rangeDb) * 0.5
      : 0;
  const postGateDb = postEqDb - gateDropDb;

  const transfer = evaluateCompressorTransferDb(
    postGateDb,
    chain.dynamics.compressor,
    chain.dynamics.limiter,
    chain.enabled,
  );

  const postOutputDb = transfer.outputDb + chain.outputGainDb;
  const truePeakCandidate = postOutputDb + (chain.dynamics.limiter.enabled ? 1.0 : 3.0);
  const truePeakDb = chain.dynamics.limiter.enabled
    ? Math.min(chain.dynamics.limiter.ceilingDb, truePeakCandidate)
    : truePeakCandidate;

  const momentaryLufs = postOutputDb - 0.6;
  const shortTermLufs = postOutputDb - 1.0;
  const integratedLufs = postOutputDb - 1.3;

  const baseVu = dbToMeterRatio(postOutputDb, -60, 0);
  const stereoOffset = chain.spatial.delay.enabled && chain.spatial.delay.pingPong ? 0.04 : 0.015;

  return {
    momentaryLufs: Number(momentaryLufs.toFixed(1)),
    shortTermLufs: Number(shortTermLufs.toFixed(1)),
    integratedLufs: Number(integratedLufs.toFixed(1)),
    truePeakDb: Number(truePeakDb.toFixed(1)),
    gainReductionDb: Number(transfer.gainReductionDb.toFixed(1)),
    vuRatioLeft: clampFinite(baseVu, 0, 1, 0),
    vuRatioRight: clampFinite(baseVu - stereoOffset, 0, 1, 0),
    clipping: truePeakDb > -0.1,
  };
}

/**
 * Evaluates a piecewise-linear automation lane at `timeMs` (matching Rust `AutomationCurve`).
 */
export function evaluateAutomationCurve(
  lane: AutomationLane,
  timeMs: number,
  fallbackValue: number,
): number {
  if (!lane.enabled || lane.points.length === 0) {
    return fallbackValue;
  }
  const sorted = [...lane.points].sort((a, b) => a.timeMs - b.timeMs);
  if (timeMs <= sorted[0].timeMs || sorted.length === 1) {
    return sorted[0].value;
  }
  const last = sorted[sorted.length - 1];
  if (timeMs >= last.timeMs) {
    return last.value;
  }
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (timeMs >= a.timeMs && timeMs <= b.timeMs) {
      const span = b.timeMs - a.timeMs;
      if (span <= 0) return b.value;
      const t = (timeMs - a.timeMs) / span;
      return a.value + (b.value - a.value) * t;
    }
  }
  return last.value;
}

export function buildAutomationSvgPath(
  lane: AutomationLane,
  durationMs: number,
  minVal: number,
  maxVal: number,
  width: number,
  height: number,
  padX = 8,
  padY = 8,
): string {
  const safeDuration = Math.max(1, durationMs);
  const innerW = Math.max(1, width - padX * 2);
  const innerH = Math.max(1, height - padY * 2);
  const span = Math.max(1e-6, maxVal - minVal);
  const points =
    lane.points.length > 0
      ? [...lane.points].sort((a, b) => a.timeMs - b.timeMs)
      : [
          { timeMs: 0, value: 0 },
          { timeMs: safeDuration, value: 0 },
        ];

  return points
    .map((pt, idx) => {
      const x = padX + clampFinite(pt.timeMs / safeDuration, 0, 1, 0) * innerW;
      const y = padY + ((maxVal - clampFinite(pt.value, minVal, maxVal, 0)) / span) * innerH;
      return `${idx === 0 ? "M" : "L"} ${x.toFixed(2)} ${y.toFixed(2)}`;
    })
    .join(" ");
}
