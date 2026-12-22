/**
 * Pure domain DSP analysis engine for DaVinci Resolve Fairlight-grade
 * 31-Band ISO 1/3-Octave Real-Time Frequency Spectrum Analysis, analytical RBJ
 * Biquad EQ magnitude curve evaluation, and Stereo Phase Correlation & L/R Balance
 * metering (Issue #325).
 *
 * Zero DOM / React / Tauri side effects so browser preview, desktop studio, and
 * deterministic Vitest user scenarios share a single mathematical source of truth.
 */

import {
  BUTTERWORTH_Q,
  clampFinite,
  DEFAULT_AUDIO_SAMPLE_RATE_HZ,
  type EqBandConfig,
  type FairlightAudioChain,
} from "./audioDspTypes";
import {
  type BiquadCoefficients,
  computeBiquadCoefficients,
  evaluateBiquadMagnitudeDb,
  type FrequencyResponseSample,
  frequencyToNormalizedX,
  frequencyToSvgX,
  gainDbToSvgY,
  generateLogFrequencyGrid,
  isEqBandEffective,
} from "./audioEqMath";
import type { FairlightPreviewSourceId } from "./fairlightWebAudioEngine";

export const SPECTRUM_MIN_DB = -72;
export const SPECTRUM_MAX_DB = 0;
export const SPECTRUM_EQ_MIN_DB = -24;
export const SPECTRUM_EQ_MAX_DB = 24;

export const ISO_31_BAND_CENTERS_HZ = [
  20, 25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600,
  2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000, 20000,
] as const;

export const SPECTRUM_DB_GRID_TICKS = [-60, -36, -18, -6, 0] as const;

export const SPECTRUM_EQ_GRID_TICKS = [24, 12, 0, -12, -24] as const;

export const SPECTRUM_FREQ_AXIS_TICKS = [
  { hz: 31.5, label: "31" },
  { hz: 125, label: "125" },
  { hz: 500, label: "500" },
  { hz: 2_000, label: "2k" },
  { hz: 8_000, label: "8k" },
  { hz: 16_000, label: "16k" },
] as const;

/** Constants mirrored from `crates/shitateya-core/src/features/timeline/domain/audio_dsp.rs`. */
export const RUST_CLIP_EQ_DEFAULTS = {
  LOW_SHELF_HZ: 120,
  MID_PEAK_HZ: 1_200,
  MID_PEAK_Q: 1.0,
  HIGH_SHELF_HZ: 6_500,
  SHELF_SLOPE: 1.0,
  MIN_LOW_CUT_HZ: 20,
} as const;

const ONE_SIXTH_OCTAVE_FACTOR = 2 ** (1 / 6);

export interface Iso31BandSpec {
  index: number;
  centerHz: number;
  lowHz: number;
  highHz: number;
  label: string;
  normalizedX: number;
}

export interface Spectrum31BandPoint extends Iso31BandSpec {
  levelDb: number;
  /** Normalized height in [0, 1] across [SPECTRUM_MIN_DB, SPECTRUM_MAX_DB] */
  level: number;
}

export interface PeakHoldUpdateOptions {
  dtSec?: number;
  decayDbPerSec?: number;
  minDb?: number;
  maxDb?: number;
}

export interface ThreeBandEqParams {
  enabled?: boolean;
  lowCutHz?: number | null;
  lowGainDb?: number;
  midGainDb?: number;
  highGainDb?: number;
  lowShelfHz?: number;
  midPeakHz?: number;
  midPeakQ?: number;
  highShelfHz?: number;
  shelfSlope?: number;
}

export interface EqBandsCurveSource {
  bands: readonly EqBandConfig[];
  enabled?: boolean;
  chainEnabled?: boolean;
}

export type FairlightEqCurveSource = ThreeBandEqParams | EqBandsCurveSource | FairlightAudioChain;

export interface SpectrumPlotPadding {
  padLeft?: number;
  padRight?: number;
  padTop?: number;
  padBottom?: number;
  minDb?: number;
  maxDb?: number;
}

export interface EqOverlayCurveOptions extends SpectrumPlotPadding {
  sampleRateHz?: number;
  numPoints?: number;
  eqMinDb?: number;
  eqMaxDb?: number;
}

export interface EqOverlaySvgResult {
  samples: FrequencyResponseSample[];
  strokePath: string;
  fillPath: string;
  isFlat: boolean;
}

export type MonoCompatibilityStatus = "モノラル良好" | "広がり広め" | "逆相注意";

export interface StereoPhaseCorrelationResult {
  /** Normalized cross-correlation in [-1, +1] */
  correlation: number;
  monoStatus: MonoCompatibilityStatus;
  /** Stereo L/R balance in [-1 (Left) .. 0 (Center) .. +1 (Right)] */
  balanceLR: number;
  /** Mid (L+R)/2 RMS energy in dBFS clamped to [-72, 0] */
  midEnergyDb: number;
  /** Side (L-R)/2 RMS energy in dBFS clamped to [-72, 0] */
  sideEnergyDb: number;
  isSilent: boolean;
}

export interface PreviewSpectrumSynthesisOptions {
  sourceId?: FairlightPreviewSourceId;
  isPlaying?: boolean;
  inputLevelDb?: number;
  phaseTick?: number;
}

export interface SynthesizedSpectrumPreview {
  bands: Spectrum31BandPoint[];
  phase: StereoPhaseCorrelationResult;
}

function formatBandShortLabel(centerHz: number): string {
  if (centerHz >= 1_000) {
    const khz = centerHz / 1_000;
    return Number.isInteger(khz) ? `${khz}k` : `${Number(khz.toFixed(2))}k`;
  }
  return Number.isInteger(centerHz) ? `${centerHz}` : `${centerHz}`;
}

export const ISO_31_BAND_SPECS: readonly Iso31BandSpec[] = ISO_31_BAND_CENTERS_HZ.map(
  (centerHz, index) => ({
    index,
    centerHz,
    lowHz: centerHz / ONE_SIXTH_OCTAVE_FACTOR,
    highHz: centerHz * ONE_SIXTH_OCTAVE_FACTOR,
    label: formatBandShortLabel(centerHz),
    normalizedX: frequencyToNormalizedX(centerHz, 20, 20_000),
  }),
);

export function spectrumDbToNormalized(
  db: number,
  minDb = SPECTRUM_MIN_DB,
  maxDb = SPECTRUM_MAX_DB,
): number {
  if (!Number.isFinite(db) || db <= minDb) return 0;
  if (db >= maxDb) return 1;
  return (db - minDb) / Math.max(1e-6, maxDb - minDb);
}

/**
 * Maps raw FFT magnitude bins (in dBFS) into the 31 ISO 1/3-octave frequency bands
 * spanning 20 Hz .. 20 kHz, clamped to [-72, 0] dB.
 */
export function compute31BandSpectrumFromFft(
  fftMagnitudesDb: ArrayLike<number>,
  sampleRate = DEFAULT_AUDIO_SAMPLE_RATE_HZ,
  fftSize = 2048,
): Spectrum31BandPoint[] {
  const binCount = fftMagnitudesDb.length;
  const safeSampleRate = Math.max(8_000, Number.isFinite(sampleRate) ? sampleRate : 48_000);
  const safeFftSize = Math.max(
    16,
    Number.isFinite(fftSize) && fftSize > 0 ? Math.round(fftSize) : Math.max(16, binCount * 2),
  );
  const binWidthHz = safeSampleRate / safeFftSize;

  const readBinDb = (binIdx: number): number => {
    if (binCount <= 0) return SPECTRUM_MIN_DB;
    const clampedIdx = Math.max(0, Math.min(binCount - 1, binIdx));
    const raw = fftMagnitudesDb[clampedIdx];
    if (!Number.isFinite(raw)) return SPECTRUM_MIN_DB;
    return clampFinite(raw, SPECTRUM_MIN_DB, SPECTRUM_MAX_DB, SPECTRUM_MIN_DB);
  };

  return ISO_31_BAND_SPECS.map((spec) => {
    if (binCount <= 0) {
      return {
        ...spec,
        levelDb: SPECTRUM_MIN_DB,
        level: 0,
      };
    }

    const rawStart = spec.lowHz / binWidthHz;
    const rawEnd = spec.highHz / binWidthHz;
    const startIdx = Math.max(1, Math.ceil(rawStart));
    const endIdx = Math.min(binCount - 1, Math.floor(rawEnd));

    let bandDb = SPECTRUM_MIN_DB;

    if (binCount === 1) {
      bandDb = readBinDb(0);
    } else if (startIdx <= endIdx) {
      // Peak magnitude across all FFT bins inside this ISO 1/3-octave band so
      // single-frequency test tones and broadband energy both register accurately.
      let peakDb = SPECTRUM_MIN_DB;
      for (let bin = startIdx; bin <= endIdx; bin += 1) {
        const val = readBinDb(bin);
        if (val > peakDb) {
          peakDb = val;
        }
      }
      bandDb = peakDb;
    } else {
      // Narrow low-frequency band narrower than one FFT bin: linearly interpolate
      // between the two nearest non-DC FFT bins around the band center frequency.
      const centerBin = clampFinite(spec.centerHz / binWidthHz, 1, binCount - 1, 1);
      const loBin = Math.floor(centerBin);
      const hiBin = Math.min(binCount - 1, loBin + 1);
      const frac = centerBin - loBin;
      const loDb = readBinDb(loBin);
      const hiDb = readBinDb(hiBin);
      bandDb = loDb + (hiDb - loDb) * frac;
    }

    const clampedDb = Number(
      clampFinite(bandDb, SPECTRUM_MIN_DB, SPECTRUM_MAX_DB, SPECTRUM_MIN_DB).toFixed(2),
    );
    return {
      ...spec,
      levelDb: clampedDb,
      level: spectrumDbToNormalized(clampedDb),
    };
  });
}

/**
 * Updates 31-band peak-hold levels with smooth deterministic dB/sec decay.
 */
export function updatePeakHoldBands(
  currentBandsDb: readonly number[],
  previousPeaksDb: readonly number[] | null | undefined,
  options: PeakHoldUpdateOptions = {},
): number[] {
  const minDb = options.minDb ?? SPECTRUM_MIN_DB;
  const maxDb = options.maxDb ?? SPECTRUM_MAX_DB;
  const dtSec = Math.max(0, Number.isFinite(options.dtSec) ? (options.dtSec ?? 1 / 30) : 1 / 30);
  const decayDbPerSec = Math.max(
    0,
    Number.isFinite(options.decayDbPerSec) ? (options.decayDbPerSec ?? 14) : 14,
  );
  const decayStep = decayDbPerSec * dtSec;

  return currentBandsDb.map((rawCurrent, idx) => {
    const current = clampFinite(rawCurrent, minDb, maxDb, minDb);
    const prevRaw =
      previousPeaksDb && previousPeaksDb.length === currentBandsDb.length
        ? previousPeaksDb[idx]
        : undefined;
    if (prevRaw === undefined || !Number.isFinite(prevRaw)) {
      return Number(current.toFixed(2));
    }
    const decayedPrev = Math.max(minDb, clampFinite(prevRaw, minDb, maxDb, minDb) - decayStep);
    return Number(Math.max(current, decayedPrev).toFixed(2));
  });
}

/**
 * Resets 31-band peak-hold levels immediately to current levels (or floor `-72 dB`).
 */
export function resetPeakHoldBands(currentBandsDb?: readonly number[]): number[] {
  if (currentBandsDb && currentBandsDb.length > 0) {
    return currentBandsDb.map((v) =>
      Number(clampFinite(v, SPECTRUM_MIN_DB, SPECTRUM_MAX_DB, SPECTRUM_MIN_DB).toFixed(2)),
    );
  }
  return ISO_31_BAND_CENTERS_HZ.map(() => SPECTRUM_MIN_DB);
}

export function findDominantSpectrumBand(
  bands: readonly Spectrum31BandPoint[],
): Spectrum31BandPoint | null {
  if (bands.length === 0) return null;
  let best = bands[0];
  for (let i = 1; i < bands.length; i += 1) {
    if (bands[i].levelDb > best.levelDb) {
      best = bands[i];
    }
  }
  return best;
}

function computeRustShelfCoefficients(
  kind: "low_shelf" | "high_shelf",
  freqHz: number,
  gainDb: number,
  slope: number,
  sampleRateHz: number,
): BiquadCoefficients | null {
  if (!Number.isFinite(gainDb) || Math.abs(gainDb) <= 1e-4) {
    return null;
  }
  const sr = Math.max(8_000, sampleRateHz);
  const f0 = clampFinite(freqHz, 20, sr * 0.45, kind === "low_shelf" ? 120 : 6_500);
  const safeSlope = Math.max(0.1, Number.isFinite(slope) ? slope : 1.0);
  const a = 10 ** (gainDb / 40);
  const w0 = (2 * Math.PI * f0) / sr;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 * 0.5 * Math.sqrt(Math.max(0, (a + 1 / a) * (1 / safeSlope - 1) + 2));
  const twoSqrtAAlpha = 2 * Math.sqrt(a) * alpha;

  let b0: number;
  let b1: number;
  let b2: number;
  let a0: number;
  let a1: number;
  let a2: number;

  if (kind === "low_shelf") {
    b0 = a * (a + 1 - (a - 1) * cosW0 + twoSqrtAAlpha);
    b1 = 2 * a * (a - 1 - (a + 1) * cosW0);
    b2 = a * (a + 1 - (a - 1) * cosW0 - twoSqrtAAlpha);
    a0 = a + 1 + (a - 1) * cosW0 + twoSqrtAAlpha;
    a1 = -2 * (a - 1 + (a + 1) * cosW0);
    a2 = a + 1 + (a - 1) * cosW0 - twoSqrtAAlpha;
  } else {
    b0 = a * (a + 1 + (a - 1) * cosW0 + twoSqrtAAlpha);
    b1 = -2 * a * (a - 1 + (a + 1) * cosW0);
    b2 = a * (a + 1 + (a - 1) * cosW0 - twoSqrtAAlpha);
    a0 = a + 1 - (a - 1) * cosW0 + twoSqrtAAlpha;
    a1 = 2 * (a - 1 - (a + 1) * cosW0);
    a2 = a + 1 - (a - 1) * cosW0 - twoSqrtAAlpha;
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

function isFairlightAudioChain(source: FairlightEqCurveSource): source is FairlightAudioChain {
  return (
    "eq" in source && typeof source.eq === "object" && source.eq !== null && "bands" in source.eq
  );
}

function isEqBandsCurveSource(source: FairlightEqCurveSource): source is EqBandsCurveSource {
  return "bands" in source && Array.isArray(source.bands);
}

function resolveActiveBiquads(
  eqParams: FairlightEqCurveSource,
  sampleRateHz: number,
): BiquadCoefficients[] {
  const sr = Math.max(
    8_000,
    Number.isFinite(sampleRateHz) ? sampleRateHz : DEFAULT_AUDIO_SAMPLE_RATE_HZ,
  );

  if (isFairlightAudioChain(eqParams)) {
    if (!eqParams.enabled || !eqParams.eq.enabled) {
      return [];
    }
    const chainSr = Math.max(8_000, eqParams.sampleRateHz || sr);
    return eqParams.eq.bands
      .filter(isEqBandEffective)
      .map((band) => computeBiquadCoefficients(band, chainSr))
      .filter((item): item is BiquadCoefficients => item !== null);
  }

  if (isEqBandsCurveSource(eqParams)) {
    const chainEnabled = eqParams.chainEnabled ?? true;
    const eqEnabled = eqParams.enabled ?? true;
    if (!chainEnabled || !eqEnabled) {
      return [];
    }
    return eqParams.bands
      .filter(isEqBandEffective)
      .map((band) => computeBiquadCoefficients(band, sr))
      .filter((item): item is BiquadCoefficients => item !== null);
  }

  // Direct 3-band + Butterworth Low-Cut HPF matching Rust `audio_dsp.rs`
  if (eqParams.enabled === false) {
    return [];
  }

  const biquads: BiquadCoefficients[] = [];
  const slope = eqParams.shelfSlope ?? RUST_CLIP_EQ_DEFAULTS.SHELF_SLOPE;

  if (
    typeof eqParams.lowCutHz === "number" &&
    Number.isFinite(eqParams.lowCutHz) &&
    eqParams.lowCutHz > 0
  ) {
    const hpfFreq = clampFinite(
      eqParams.lowCutHz,
      RUST_CLIP_EQ_DEFAULTS.MIN_LOW_CUT_HZ,
      sr * 0.45,
      80,
    );
    const hpf = computeBiquadCoefficients(
      { filterType: "high_pass", frequencyHz: hpfFreq, gainDb: 0, q: BUTTERWORTH_Q },
      sr,
    );
    if (hpf) biquads.push(hpf);
  }

  const lowGainDb = eqParams.lowGainDb ?? 0;
  const lowShelf = computeRustShelfCoefficients(
    "low_shelf",
    eqParams.lowShelfHz ?? RUST_CLIP_EQ_DEFAULTS.LOW_SHELF_HZ,
    lowGainDb,
    slope,
    sr,
  );
  if (lowShelf) biquads.push(lowShelf);

  const midGainDb = eqParams.midGainDb ?? 0;
  if (Number.isFinite(midGainDb) && Math.abs(midGainDb) > 1e-4) {
    const midFreq = clampFinite(
      eqParams.midPeakHz ?? RUST_CLIP_EQ_DEFAULTS.MID_PEAK_HZ,
      20,
      sr * 0.45,
      RUST_CLIP_EQ_DEFAULTS.MID_PEAK_HZ,
    );
    const mid = computeBiquadCoefficients(
      {
        filterType: "peaking",
        frequencyHz: midFreq,
        gainDb: midGainDb,
        q: Math.max(0.1, eqParams.midPeakQ ?? RUST_CLIP_EQ_DEFAULTS.MID_PEAK_Q),
      },
      sr,
    );
    if (mid) biquads.push(mid);
  }

  const highGainDb = eqParams.highGainDb ?? 0;
  const highShelf = computeRustShelfCoefficients(
    "high_shelf",
    eqParams.highShelfHz ?? RUST_CLIP_EQ_DEFAULTS.HIGH_SHELF_HZ,
    highGainDb,
    slope,
    sr,
  );
  if (highShelf) biquads.push(highShelf);

  return biquads;
}

/**
 * Evaluates the exact analytical RBJ digital biquad transfer-function magnitude in dB
 * at `freqHz`. Matches Rust `audio_dsp.rs` (120Hz Low-Shelf, 1.2kHz Peaking Mid,
 * 6.5kHz High-Shelf, and 2nd-order Butterworth Low-Cut HPF) as well as full 6-band
 * `FairlightAudioChain` EQ configurations.
 */
export function evaluateEqFrequencyResponseDb(
  freqHz: number,
  eqParams: FairlightEqCurveSource,
  sampleRateHz = DEFAULT_AUDIO_SAMPLE_RATE_HZ,
): number {
  if (!Number.isFinite(freqHz) || freqHz <= 0) {
    return 0;
  }
  const sr =
    isFairlightAudioChain(eqParams) && eqParams.sampleRateHz > 0
      ? eqParams.sampleRateHz
      : sampleRateHz;
  const biquads = resolveActiveBiquads(eqParams, sr);
  if (biquads.length === 0) {
    return 0;
  }

  let totalDb = 0;
  for (const coeffs of biquads) {
    totalDb += evaluateBiquadMagnitudeDb(coeffs, freqHz, sr);
  }
  return totalDb;
}

/**
 * Evaluates analytical EQ frequency response at all 31 ISO 1/3-octave center frequencies.
 */
export function evaluateEqCurve31Bands(
  eqParams: FairlightEqCurveSource,
  sampleRateHz = DEFAULT_AUDIO_SAMPLE_RATE_HZ,
): FrequencyResponseSample[] {
  const sr =
    isFairlightAudioChain(eqParams) && eqParams.sampleRateHz > 0
      ? eqParams.sampleRateHz
      : sampleRateHz;
  const biquads = resolveActiveBiquads(eqParams, sr);

  return ISO_31_BAND_CENTERS_HZ.map((frequencyHz) => {
    if (biquads.length === 0) {
      return { frequencyHz, magnitudeDb: 0 };
    }
    let totalDb = 0;
    for (const coeffs of biquads) {
      totalDb += evaluateBiquadMagnitudeDb(coeffs, frequencyHz, sr);
    }
    return { frequencyHz, magnitudeDb: totalDb };
  });
}

/**
 * Builds a smooth 64-point log-spaced EQ magnitude overlay curve and SVG path
 * aligned with the 20 Hz .. 20 kHz 31-band spectrum canvas.
 */
export function buildEqOverlaySvgPaths(
  eqParams: FairlightEqCurveSource,
  width: number,
  height: number,
  options: EqOverlayCurveOptions = {},
): EqOverlaySvgResult {
  const sr =
    options.sampleRateHz ??
    (isFairlightAudioChain(eqParams) && eqParams.sampleRateHz > 0
      ? eqParams.sampleRateHz
      : DEFAULT_AUDIO_SAMPLE_RATE_HZ);
  const numPoints = Math.max(31, Math.round(options.numPoints ?? 64));
  const padLeft = options.padLeft ?? 0;
  const padRight = options.padRight ?? 0;
  const padTop = options.padTop ?? 0;
  const padBottom = options.padBottom ?? 0;
  const eqMinDb = options.eqMinDb ?? SPECTRUM_EQ_MIN_DB;
  const eqMaxDb = options.eqMaxDb ?? SPECTRUM_EQ_MAX_DB;

  const grid = generateLogFrequencyGrid(numPoints, 20, 20_000);
  const biquads = resolveActiveBiquads(eqParams, sr);

  const samples: FrequencyResponseSample[] = grid.map((frequencyHz) => {
    if (biquads.length === 0) {
      return { frequencyHz, magnitudeDb: 0 };
    }
    let totalDb = 0;
    for (const coeffs of biquads) {
      totalDb += evaluateBiquadMagnitudeDb(coeffs, frequencyHz, sr);
    }
    return { frequencyHz, magnitudeDb: totalDb };
  });

  const isFlat = samples.every((s) => Math.abs(s.magnitudeDb) < 0.05);
  const zeroY = gainDbToSvgY(0, height, eqMinDb, eqMaxDb, padTop, padBottom);

  const parts: string[] = [];
  let firstX = padLeft;
  let lastX = width - padRight;

  for (let i = 0; i < samples.length; i += 1) {
    const sample = samples[i];
    const x = frequencyToSvgX(sample.frequencyHz, width, padLeft, padRight);
    const y = gainDbToSvgY(sample.magnitudeDb, height, eqMinDb, eqMaxDb, padTop, padBottom);
    if (i === 0) {
      firstX = x;
      parts.push(`M ${x.toFixed(2)} ${y.toFixed(2)}`);
    } else {
      parts.push(`L ${x.toFixed(2)} ${y.toFixed(2)}`);
    }
    lastX = x;
  }

  const strokePath = parts.join(" ");
  const fillPath = `${strokePath} L ${lastX.toFixed(2)} ${zeroY.toFixed(2)} L ${firstX.toFixed(2)} ${zeroY.toFixed(2)} Z`;

  return {
    samples,
    strokePath,
    fillPath,
    isFlat,
  };
}

/**
 * Builds continuous SVG stroke & fill paths for the 31-band spectrum in `曲線表示` mode.
 */
export function buildSpectrumCurveSvgPaths(
  bands: readonly Spectrum31BandPoint[],
  width: number,
  height: number,
  options: SpectrumPlotPadding = {},
): { strokePath: string; fillPath: string } {
  if (bands.length === 0) {
    return { strokePath: "", fillPath: "" };
  }
  const padLeft = options.padLeft ?? 0;
  const padRight = options.padRight ?? 0;
  const padTop = options.padTop ?? 0;
  const padBottom = options.padBottom ?? 0;
  const minDb = options.minDb ?? SPECTRUM_MIN_DB;
  const maxDb = options.maxDb ?? SPECTRUM_MAX_DB;
  const baselineY = height - padBottom;

  const coords = bands.map((band) => ({
    x: frequencyToSvgX(band.centerHz, width, padLeft, padRight),
    y: gainDbToSvgY(band.levelDb, height, minDb, maxDb, padTop, padBottom),
  }));

  const parts: string[] = [`M ${coords[0].x.toFixed(2)} ${coords[0].y.toFixed(2)}`];
  for (let i = 1; i < coords.length; i += 1) {
    const prev = coords[i - 1];
    const curr = coords[i];
    const midX = (prev.x + curr.x) * 0.5;
    parts.push(
      `Q ${prev.x.toFixed(2)} ${prev.y.toFixed(2)} ${midX.toFixed(2)} ${((prev.y + curr.y) * 0.5).toFixed(2)}`,
    );
  }
  const last = coords[coords.length - 1];
  parts.push(`L ${last.x.toFixed(2)} ${last.y.toFixed(2)}`);

  const strokePath = parts.join(" ");
  const fillPath = `${strokePath} L ${last.x.toFixed(2)} ${baselineY.toFixed(2)} L ${coords[0].x.toFixed(2)} ${baselineY.toFixed(2)} Z`;
  return { strokePath, fillPath };
}

/**
 * Builds an SVG path connecting the 31 peak-hold markers for `曲線表示` mode.
 */
export function buildPeakHoldSvgPath(
  peaksDb: readonly number[],
  width: number,
  height: number,
  options: SpectrumPlotPadding = {},
): string {
  if (peaksDb.length === 0) return "";
  const padLeft = options.padLeft ?? 0;
  const padRight = options.padRight ?? 0;
  const padTop = options.padTop ?? 0;
  const padBottom = options.padBottom ?? 0;
  const minDb = options.minDb ?? SPECTRUM_MIN_DB;
  const maxDb = options.maxDb ?? SPECTRUM_MAX_DB;

  const count = Math.min(peaksDb.length, ISO_31_BAND_SPECS.length);
  const parts: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const x = frequencyToSvgX(ISO_31_BAND_SPECS[i].centerHz, width, padLeft, padRight);
    const y = gainDbToSvgY(peaksDb[i], height, minDb, maxDb, padTop, padBottom);
    parts.push(`${i === 0 ? "M" : "L"} ${x.toFixed(2)} ${y.toFixed(2)}`);
  }
  return parts.join(" ");
}

function classifyMonoStatus(correlation: number, isSilent: boolean): MonoCompatibilityStatus {
  if (isSilent) return "モノラル良好";
  if (correlation < 0) return "逆相注意";
  if (correlation < 0.35) return "広がり広め";
  return "モノラル良好";
}

/**
 * Computes exact normalized stereo phase cross-correlation:
 *   r = sum(L * R) / sqrt(sum(L^2) * sum(R^2))   clamped to [-1, +1]
 * along with L/R RMS balance (-1..+1), Mid/Side energy (dBFS), and Japanese mono status.
 */
export function computeStereoPhaseCorrelation(
  leftSamples: ArrayLike<number>,
  rightSamples: ArrayLike<number>,
): StereoPhaseCorrelationResult {
  const n = Math.min(leftSamples.length, rightSamples.length);
  if (n <= 0) {
    return {
      correlation: 0,
      monoStatus: "モノラル良好",
      balanceLR: 0,
      midEnergyDb: SPECTRUM_MIN_DB,
      sideEnergyDb: SPECTRUM_MIN_DB,
      isSilent: true,
    };
  }

  let sumLR = 0;
  let sumL2 = 0;
  let sumR2 = 0;
  let sumM2 = 0;
  let sumS2 = 0;

  for (let i = 0; i < n; i += 1) {
    const l = Number.isFinite(leftSamples[i]) ? leftSamples[i] : 0;
    const r = Number.isFinite(rightSamples[i]) ? rightSamples[i] : 0;
    sumLR += l * r;
    sumL2 += l * l;
    sumR2 += r * r;
    const mid = 0.5 * (l + r);
    const side = 0.5 * (l - r);
    sumM2 += mid * mid;
    sumS2 += side * side;
  }

  const totalEnergy = sumL2 + sumR2;
  if (totalEnergy <= 1e-12) {
    return {
      correlation: 0,
      monoStatus: "モノラル良好",
      balanceLR: 0,
      midEnergyDb: SPECTRUM_MIN_DB,
      sideEnergyDb: SPECTRUM_MIN_DB,
      isSilent: true,
    };
  }

  const denom = Math.sqrt(sumL2 * sumR2);
  const rawCorrelation = denom > 1e-12 ? sumLR / denom : 0;
  const correlation = Number(clampFinite(rawCorrelation, -1, 1, 0).toFixed(3));

  const rmsL = Math.sqrt(sumL2 / n);
  const rmsR = Math.sqrt(sumR2 / n);
  const balanceLR =
    rmsL + rmsR > 1e-12
      ? Number(clampFinite((rmsR - rmsL) / (rmsR + rmsL), -1, 1, 0).toFixed(3))
      : 0;

  const midRms = Math.sqrt(sumM2 / n);
  const sideRms = Math.sqrt(sumS2 / n);
  const midEnergyDb = Number(
    clampFinite(
      midRms > 1e-6 ? 20 * Math.log10(midRms) : SPECTRUM_MIN_DB,
      SPECTRUM_MIN_DB,
      SPECTRUM_MAX_DB,
      SPECTRUM_MIN_DB,
    ).toFixed(1),
  );
  const sideEnergyDb = Number(
    clampFinite(
      sideRms > 1e-6 ? 20 * Math.log10(sideRms) : SPECTRUM_MIN_DB,
      SPECTRUM_MIN_DB,
      SPECTRUM_MAX_DB,
      SPECTRUM_MIN_DB,
    ).toFixed(1),
  );

  return {
    correlation,
    monoStatus: classifyMonoStatus(correlation, false),
    balanceLR,
    midEnergyDb,
    sideEnergyDb,
    isSilent: false,
  };
}

export function formatStereoBalanceLabel(balanceLR: number): string {
  const safe = clampFinite(balanceLR, -1, 1, 0);
  if (Math.abs(safe) < 0.04) {
    return "中央";
  }
  const pct = Math.round(Math.abs(safe) * 100);
  return safe < 0 ? `左 ${pct}%` : `右 ${pct}%`;
}

function evaluateStaticPanFromChain(chain: FairlightAudioChain): number {
  if (!chain.panAutomation.enabled || chain.panAutomation.points.length === 0) {
    return 0;
  }
  const sorted = [...chain.panAutomation.points].sort((a, b) => a.timeMs - b.timeMs);
  return clampFinite(sorted[0].value, -1, 1, 0);
}

function baselinePreviewContourDb(
  centerHz: number,
  sourceId: FairlightPreviewSourceId,
  phaseTick: number,
): number {
  const logF = Math.log10(centerHz);
  const gentleRipple = Math.sin(logF * 5.2 + phaseTick * 0.35) * 1.4;

  if (sourceId === "vocal_formant") {
    // Vocal formant envelope peaking around 160 Hz (fundamental), 520 Hz (F1), 1.6-3.15 kHz (presence)
    const f0 = 7.5 * Math.exp(-(((logF - Math.log10(160)) / 0.22) ** 2));
    const f1 = 9.0 * Math.exp(-(((logF - Math.log10(520)) / 0.28) ** 2));
    const f2 = 6.8 * Math.exp(-(((logF - Math.log10(2_200)) / 0.32) ** 2));
    const airRoll = centerHz > 8_000 ? -11 * (logF - Math.log10(8_000)) : 0;
    const subRoll = centerHz < 80 ? -16 * (Math.log10(80) - logF) : 0;
    return -44 + f0 + f1 + f2 + airRoll + subRoll + gentleRipple;
  }

  if (sourceId === "bgm_beat") {
    // Full-range musical curve with kick/bass around 63-125 Hz, snare body, and crisp hi-hats
    const bass = 10.5 * Math.exp(-(((logF - Math.log10(80)) / 0.26) ** 2));
    const body = 5.5 * Math.exp(-(((logF - Math.log10(400)) / 0.35) ** 2));
    const hats = 6.2 * Math.exp(-(((logF - Math.log10(8_000)) / 0.28) ** 2));
    return -42 + bass + body + hats + gentleRipple;
  }

  // "noise_test": Broadband floor + 60Hz hum bump + 1kHz test tone
  const hum = 8.5 * Math.exp(-(((logF - Math.log10(63)) / 0.14) ** 2));
  const tone = 7.5 * Math.exp(-(((logF - Math.log10(1_000)) / 0.16) ** 2));
  return -45 + hum + tone + gentleRipple * 0.7;
}

/**
 * Deterministic preview synthesizer for idle/paused states and headless verification:
 * shapes a realistic 31-band baseline spectrum using the exact analytical EQ/Low-Cut
 * response and output gain of `chain`, plus deterministic stereo phase & L/R balance.
 */
export function synthesizePreviewSpectrumFromRack(
  chain: FairlightAudioChain,
  options: PreviewSpectrumSynthesisOptions = {},
): SynthesizedSpectrumPreview {
  const sourceId = options.sourceId ?? "vocal_formant";
  const isPlaying = options.isPlaying ?? false;
  const phaseTick = options.phaseTick ?? 0;
  const levelOffsetDb =
    options.inputLevelDb !== undefined && Number.isFinite(options.inputLevelDb)
      ? clampFinite(options.inputLevelDb + 24, -24, 18, 0)
      : isPlaying
        ? 14
        : 0;

  const outputTrimDb = chain.enabled ? clampFinite(chain.outputGainDb, -24, 18, 0) : 0;

  const bands: Spectrum31BandPoint[] = ISO_31_BAND_SPECS.map((spec) => {
    const baseDb = baselinePreviewContourDb(spec.centerHz, sourceId, phaseTick);
    const eqDeltaDb = evaluateEqFrequencyResponseDb(spec.centerHz, chain, chain.sampleRateHz);
    const shapedDb = clampFinite(
      baseDb + levelOffsetDb + eqDeltaDb + outputTrimDb * 0.5,
      SPECTRUM_MIN_DB,
      SPECTRUM_MAX_DB,
      SPECTRUM_MIN_DB,
    );
    const roundedDb = Number(shapedDb.toFixed(2));
    return {
      ...spec,
      levelDb: roundedDb,
      level: spectrumDbToNormalized(roundedDb),
    };
  });

  // Synthesize deterministic 64-sample stereo waveform reflecting pan, ping-pong delay, and reverb width
  const pan = chain.enabled ? evaluateStaticPanFromChain(chain) : 0;
  const pingPongSpread =
    chain.enabled && chain.spatial.delay.enabled && chain.spatial.delay.pingPong
      ? 0.22 + chain.spatial.delay.wetMix * 0.35
      : 0;
  const reverbSpread =
    chain.enabled && chain.spatial.reverb.enabled ? chain.spatial.reverb.wetMix * 0.25 : 0;
  const sourceSpread = sourceId === "bgm_beat" ? 0.18 : sourceId === "noise_test" ? 0.28 : 0.06;
  const totalSpread = clampFinite(sourceSpread + pingPongSpread + reverbSpread, 0, 0.85, 0.08);

  const sampleCount = 128;
  const left = new Float32Array(sampleCount);
  const right = new Float32Array(sampleCount);
  const panAngle = ((pan + 1) * Math.PI) / 4;
  const gainL = Math.cos(panAngle);
  const gainR = Math.sin(panAngle);
  const amp = isPlaying ? 0.42 : 0.14;

  for (let i = 0; i < sampleCount; i += 1) {
    const t = (2 * Math.PI * i) / sampleCount;
    const monoCore = Math.sin(t * 4) * 0.72 + Math.sin(t * 9 + 0.4) * 0.28;
    const sideDecor = Math.cos(t * 7 + 1.1) * 0.65 + Math.sin(t * 13) * 0.35;
    left[i] = amp * gainL * (monoCore + sideDecor * totalSpread);
    right[i] = amp * gainR * (monoCore - sideDecor * totalSpread);
  }

  return {
    bands,
    phase: computeStereoPhaseCorrelation(left, right),
  };
}
