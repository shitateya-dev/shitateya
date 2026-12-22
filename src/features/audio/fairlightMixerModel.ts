/**
 * DaVinci Resolve Fairlight-grade multi-track mixer & sub-bus routing engine.
 *
 * Pure TypeScript computation model with zero React, DOM, or I/O dependencies:
 * - Per-track channel strip state (Gain -60..+12 dB with 0 dB detent snap,
 *   Pan -100..+100 with -3 dB constant-power pan law, Mute, Solo, output bus
 *   assignment [Master / Dialogue / BGM / SFX], FX sends [Reverb / Delay], DSP bypass)
 * - Exclusive Solo priority rules (when any track is Soloed, non-Solo tracks are muted)
 * - Sub-bus (Dialogue / BGM / SFX) to Master bus summing with RMS/Peak/LUFS estimation
 * - Automatic sidechain ducking (Dialogue bus triggering attenuation on BGM bus)
 */

import { clampFinite } from "./audioDspTypes";
import { dbToMeterRatio } from "./audioEqMath";

export const MIN_MIXER_GAIN_DB = -60;
export const MAX_MIXER_GAIN_DB = 12;
export const MIXER_GAIN_DETENT_SNAP_DB = 0.5;
export const MIN_MIXER_PAN = -100;
export const MAX_MIXER_PAN = 100;
export const MIXER_METER_FLOOR_DB = -60;
export const MIXER_METER_CEILING_DB = 0;
export const MIXER_CLIP_THRESHOLD_DB = -0.1;
export const MIXER_CREST_FACTOR_DB = 3.0;
export const MIXER_LINEAR_EPSILON = 1e-6;
export const MASTER_DIM_ATTENUATION_DB = 20;

export type MixerSubBusId = "dialogue" | "bgm" | "sfx";
export type MixerBusId = "master" | MixerSubBusId;

export const MIXER_SUB_BUS_IDS: readonly MixerSubBusId[] = ["dialogue", "bgm", "sfx"] as const;
export const MIXER_BUS_IDS: readonly MixerBusId[] = ["dialogue", "bgm", "sfx", "master"] as const;

export interface MixerBusOption {
  id: MixerBusId;
  label: string;
  shortLabel: string;
  labelJa: string;
  colorHex: string;
}

export const MIXER_BUS_OPTIONS: readonly MixerBusOption[] = [
  {
    id: "master",
    label: "Master",
    shortLabel: "MST",
    labelJa: "マスター",
    colorHex: "#3fb97a",
  },
  {
    id: "dialogue",
    label: "Dialogue",
    shortLabel: "DLG",
    labelJa: "セリフ",
    colorHex: "#4b8df8",
  },
  {
    id: "bgm",
    label: "BGM",
    shortLabel: "BGM",
    labelJa: "音楽",
    colorHex: "#3da072",
  },
  {
    id: "sfx",
    label: "SFX",
    shortLabel: "SFX",
    labelJa: "効果音",
    colorHex: "#cc6f3b",
  },
] as const;

export interface MixerFxSends {
  /** Reverb send level normalized in [0, 1] */
  reverb: number;
  /** Delay send level normalized in [0, 1] */
  delay: number;
}

export interface MixerChannelStripState {
  id: string;
  name: string;
  shortLabel: string;
  colorHex: string;
  /** Fader gain in dB (-60..+12; -60 acts as -infinity cutoff) */
  gainDb: number;
  /** Stereo pan in [-100..+100] (-100 = Full L, 0 = Center, +100 = Full R) */
  pan: number;
  muted: boolean;
  solo: boolean;
  outputBus: MixerBusId;
  fxSends: MixerFxSends;
  /** When true, channel DSP insert processing is bypassed */
  dspBypassed: boolean;
  /** Optional channel DSP makeup/trim offset in dB applied only when !dspBypassed */
  dspGainOffsetDb?: number;
}

export interface MixerBusStripState {
  id: MixerBusId;
  name: string;
  shortLabel: string;
  labelJa: string;
  colorHex: string;
  gainDb: number;
  pan: number;
  muted: boolean;
  solo: boolean;
  dspBypassed: boolean;
  /** Master-only temporary monitor attenuation (-20 dB), strictly independent of `muted` and `gainDb`. */
  dimmed?: boolean;
}

export interface SidechainDuckingConfig {
  enabled: boolean;
  triggerBus: MixerSubBusId;
  targetBus: MixerSubBusId;
  /** Sidechain detector threshold in dBFS (e.g. -24 dBFS) */
  thresholdDb: number;
  /** Ducking compression ratio (>= 1, e.g. 4:1) */
  ratio: number;
  /** Maximum attenuation cap in positive dB (e.g. 12 dB -> -12 dB max cut) */
  maxReductionDb: number;
  /** Envelope attack time in ms (for runtime DSP sync) */
  attackMs: number;
  /** Envelope release time in ms (for runtime DSP sync) */
  releaseMs: number;
}

export interface FairlightMixerState {
  tracks: MixerChannelStripState[];
  buses: Record<MixerBusId, MixerBusStripState>;
  ducking: SidechainDuckingConfig;
}

export interface ConstantPowerPanGains {
  left: number;
  right: number;
  leftDb: number;
  rightDb: number;
}

export interface StereoMeterTelemetry {
  leftLinear: number;
  rightLinear: number;
  leftDb: number;
  rightDb: number;
  /** Combined stereo RMS level in dBFS: 20 * log10(sqrt(L^2 + R^2)) */
  combinedLevelDb: number;
  /** Estimated true peak in dBFS (-Infinity when silent) */
  truePeakDb: number;
  /** Estimated EBU R128 Momentary LUFS (-Infinity when silent) */
  momentaryLufs: number;
  /** Estimated EBU R128 Short-term LUFS (-Infinity when silent) */
  shortTermLufs: number;
  /** Estimated EBU R128 Integrated LUFS (-Infinity when silent) */
  integratedLufs: number;
  /** Normalized L/R meter ratios in [0, 1] (strictly 0 when silent or stopped) */
  vuRatioLeft: number;
  vuRatioRight: number;
  clipping: boolean;
  silent: boolean;
}

export type TrackMuteReason = "none" | "muted" | "solo_other" | "fader_cut";

export interface EvaluatedTrackStrip {
  id: string;
  outputBus: MixerBusId;
  effectiveMuted: boolean;
  muteReason: TrackMuteReason;
  effectiveGainDb: number;
  panGains: ConstantPowerPanGains;
  reverbSendLinear: number;
  delaySendLinear: number;
  telemetry: StereoMeterTelemetry;
}

export interface EvaluatedBusStrip {
  id: MixerBusId;
  effectiveMuted: boolean;
  /** True when Master monitor DIM (-20 dB) is active. */
  dimmed?: boolean;
  routedTrackIds: string[];
  preDuckingLevelDb: number;
  duckingGainReductionDb: number;
  duckingActive: boolean;
  telemetry: StereoMeterTelemetry;
}

export interface EvaluatedFxSendBus {
  reverbLinear: number;
  delayLinear: number;
  reverbDb: number;
  delayDb: number;
}

export interface FairlightMixerEvaluation {
  isPlaying: boolean;
  hasSoloedTrack: boolean;
  hasSoloedSubBus: boolean;
  tracks: Record<string, EvaluatedTrackStrip>;
  buses: Record<MixerBusId, EvaluatedBusStrip>;
  fxSends: EvaluatedFxSendBus;
  ducking: {
    enabled: boolean;
    triggerBus: MixerSubBusId;
    targetBus: MixerSubBusId;
    triggerLevelDb: number;
    gainReductionDb: number;
    active: boolean;
  };
}

export interface EvaluateFairlightMixerOptions {
  /** Playback transport state; when false all meters evaluate to strict 0% silence */
  isPlaying?: boolean;
  /** Per-track input RMS level in dBFS keyed by track id (omit or -Infinity for silence) */
  trackInputLevelsDb?: Readonly<Record<string, number>>;
}

/**
 * Converts a finite decibel value to linear amplitude (`10^(db/20)`).
 * Non-finite values (e.g. `-Infinity`) return `0`.
 */
export function dbToLinearAmplitude(db: number): number {
  if (!Number.isFinite(db)) return 0;
  return 10 ** (db / 20);
}

/**
 * Converts a linear amplitude (`>= 0`) to decibels (`20 * log10(linear)`).
 * Values at or below `MIXER_LINEAR_EPSILON` return `-Infinity`.
 */
export function linearAmplitudeToDb(linear: number): number {
  if (!Number.isFinite(linear) || linear <= MIXER_LINEAR_EPSILON) {
    return Number.NEGATIVE_INFINITY;
  }
  return 20 * Math.log10(linear);
}

/**
 * Converts a channel/bus fader position in dB (`-60..+12`) to linear gain.
 * Bottom of the fader (`<= -60 dB`) acts as `-infinity` full cut.
 */
export function faderDbToLinearGain(gainDb: number): number {
  if (!Number.isFinite(gainDb) || gainDb <= MIN_MIXER_GAIN_DB) {
    return 0;
  }
  const clamped = clampFinite(gainDb, MIN_MIXER_GAIN_DB, MAX_MIXER_GAIN_DB, 0);
  return 10 ** (clamped / 20);
}

/**
 * Clamps a fader gain to `[-60, +12] dB` and snaps values near `0 dB`
 * to exact `0.0 dB` (0 dB detent snap).
 */
export function snapMixerGainDb(
  gainDb: number,
  detentThresholdDb = MIXER_GAIN_DETENT_SNAP_DB,
): number {
  const clamped = clampFinite(gainDb, MIN_MIXER_GAIN_DB, MAX_MIXER_GAIN_DB, 0);
  const threshold = Math.max(0, detentThresholdDb);
  if (Math.abs(clamped) <= threshold) {
    return 0;
  }
  return Number(clamped.toFixed(1));
}

/**
 * Clamps a pan value to `[-100, +100]` with optional center detent snap.
 */
export function clampMixerPan(pan: number, centerSnapThreshold = 0): number {
  const clamped = clampFinite(pan, MIN_MIXER_PAN, MAX_MIXER_PAN, 0);
  if (centerSnapThreshold > 0 && Math.abs(clamped) <= centerSnapThreshold) {
    return 0;
  }
  return Math.round(clamped);
}

/**
 * Computes `-3 dB` constant-power pan law L/R linear gains for `pan` in `[-100, +100]`.
 *
 * - Center (`0`): `L = cos(pi/4) = 0.7071 (-3.01 dB)`, `R = sin(pi/4) = 0.7071 (-3.01 dB)`
 * - Hard Left (`-100`): `L = 1.0 (0 dB)`, `R = 0.0 (-Infinity)`
 * - Hard Right (`+100`): `L = 0.0 (-Infinity)`, `R = 1.0 (0 dB)`
 * - Invariant: `L^2 + R^2 === 1.0` across the entire pan range.
 */
export function computeConstantPowerPanGains(pan: number): ConstantPowerPanGains {
  const clamped = clampFinite(pan, MIN_MIXER_PAN, MAX_MIXER_PAN, 0);
  const normalized = (clamped + 100) / 200; // [0, 1]
  const angle = normalized * (Math.PI * 0.5);
  const rawLeft = Math.cos(angle);
  const rawRight = Math.sin(angle);
  const left = rawLeft < 1e-12 ? 0 : rawLeft;
  const right = rawRight < 1e-12 ? 0 : rawRight;
  return {
    left,
    right,
    leftDb: linearAmplitudeToDb(left),
    rightDb: linearAmplitudeToDb(right),
  };
}

/**
 * Computes stereo bus balance multipliers normalized so center (`pan = 0`) is unity `(1, 1)`
 * without cascading extra `-3 dB` attenuation through sub-bus -> master chains.
 */
export function computeStereoBusBalanceGains(pan: number): { left: number; right: number } {
  const clamped = clampFinite(pan, MIN_MIXER_PAN, MAX_MIXER_PAN, 0);
  if (clamped === 0) {
    return { left: 1, right: 1 };
  }
  const cp = computeConstantPowerPanGains(clamped);
  return {
    left: Math.min(1, cp.left * Math.SQRT2),
    right: Math.min(1, cp.right * Math.SQRT2),
  };
}

/**
 * Maps a normalized vertical fader ratio `[0, 1]` (0 = bottom, 1 = top) to dB `[-60, +12]`
 * using a pro-console taper that places `0 dB` at `0.75` for high precision around unity.
 */
export function faderRatioToDb(ratio: number, snapDetent = true): number {
  const r = clampFinite(ratio, 0, 1, 0.75);
  let db: number;
  if (r <= 0.2) {
    db = -60 + (r / 0.2) * 30; // [-60, -30]
  } else if (r <= 0.45) {
    db = -30 + ((r - 0.2) / 0.25) * 18; // [-30, -12]
  } else if (r <= 0.75) {
    db = -12 + ((r - 0.45) / 0.3) * 12; // [-12, 0]
  } else {
    db = ((r - 0.75) / 0.25) * 12; // [0, +12]
  }
  return snapDetent ? snapMixerGainDb(db) : Number(clampFinite(db, -60, 12, 0).toFixed(1));
}

/**
 * Inverse of `faderRatioToDb`: maps a fader gain in `[-60, +12] dB` to `[0, 1]`.
 */
export function dbToFaderRatio(gainDb: number): number {
  const db = clampFinite(gainDb, MIN_MIXER_GAIN_DB, MAX_MIXER_GAIN_DB, 0);
  if (db <= -30) {
    return ((db + 60) / 30) * 0.2;
  }
  if (db <= -12) {
    return 0.2 + ((db + 30) / 18) * 0.25;
  }
  if (db <= 0) {
    return 0.45 + ((db + 12) / 12) * 0.3;
  }
  return 0.75 + (db / 12) * 0.25;
}

/**
 * Formats a mixer fader gain in dB for digital readout (`+0.0`, `-6.5`, `-∞`).
 */
export function formatMixerGainDb(gainDb: number): string {
  if (!Number.isFinite(gainDb) || gainDb <= MIN_MIXER_GAIN_DB) {
    return "-∞";
  }
  const rounded = Number(gainDb.toFixed(1));
  if (Math.abs(rounded) < 0.05) {
    return "0.0";
  }
  return `${rounded > 0 ? "+" : ""}${rounded.toFixed(1)}`;
}

/**
 * Formats a stereo pan value (`-100..+100`) as console notation (`L100`, `C`, `R45`).
 */
export function formatMixerPan(pan: number): string {
  const rounded = clampMixerPan(pan);
  if (rounded === 0) return "C";
  return rounded < 0 ? `L${Math.abs(rounded)}` : `R${rounded}`;
}

/**
 * Formats an estimated LUFS or dBFS meter value (`-14.2` or `-∞`).
 */
export function formatMeterDb(db: number): string {
  if (!Number.isFinite(db) || db <= MIXER_METER_FLOOR_DB) {
    return "-∞";
  }
  return db.toFixed(1);
}

/**
 * Computes sidechain ducking attenuation (positive dB reduction) for a trigger bus level.
 */
export function computeSidechainDuckingReductionDb(
  triggerLevelDb: number,
  config: SidechainDuckingConfig,
  isPlaying = true,
): number {
  if (!isPlaying || !config.enabled || !Number.isFinite(triggerLevelDb)) {
    return 0;
  }
  const threshold = clampFinite(config.thresholdDb, -60, 0, -24);
  if (triggerLevelDb <= threshold) {
    return 0;
  }
  const ratio = Math.max(1, clampFinite(config.ratio, 1, 20, 4));
  const maxReduction = Math.max(0, clampFinite(config.maxReductionDb, 0, 36, 12));
  const overshootDb = triggerLevelDb - threshold;
  const slope = 1 - 1 / ratio;
  const rawReduction = overshootDb * slope;
  return Number(Math.min(maxReduction, Math.max(0, rawReduction)).toFixed(2));
}

function buildSilentTelemetry(): StereoMeterTelemetry {
  return {
    leftLinear: 0,
    rightLinear: 0,
    leftDb: Number.NEGATIVE_INFINITY,
    rightDb: Number.NEGATIVE_INFINITY,
    combinedLevelDb: Number.NEGATIVE_INFINITY,
    truePeakDb: Number.NEGATIVE_INFINITY,
    momentaryLufs: Number.NEGATIVE_INFINITY,
    shortTermLufs: Number.NEGATIVE_INFINITY,
    integratedLufs: Number.NEGATIVE_INFINITY,
    vuRatioLeft: 0,
    vuRatioRight: 0,
    clipping: false,
    silent: true,
  };
}

function buildStereoTelemetry(leftLinear: number, rightLinear: number): StereoMeterTelemetry {
  const safeL = Number.isFinite(leftLinear) && leftLinear > MIXER_LINEAR_EPSILON ? leftLinear : 0;
  const safeR =
    Number.isFinite(rightLinear) && rightLinear > MIXER_LINEAR_EPSILON ? rightLinear : 0;
  const combinedLinear = Math.hypot(safeL, safeR);
  if (combinedLinear <= MIXER_LINEAR_EPSILON) {
    return buildSilentTelemetry();
  }

  const leftDb = linearAmplitudeToDb(safeL);
  const rightDb = linearAmplitudeToDb(safeR);
  const combinedLevelDb = linearAmplitudeToDb(combinedLinear);
  const maxSideDb = Math.max(
    Number.isFinite(leftDb) ? leftDb : Number.NEGATIVE_INFINITY,
    Number.isFinite(rightDb) ? rightDb : Number.NEGATIVE_INFINITY,
  );
  const truePeakDb = Number.isFinite(maxSideDb)
    ? Number((maxSideDb + MIXER_CREST_FACTOR_DB).toFixed(1))
    : Number.NEGATIVE_INFINITY;

  const vuRatioLeft =
    Number.isFinite(leftDb) && leftDb > MIXER_METER_FLOOR_DB
      ? dbToMeterRatio(leftDb, MIXER_METER_FLOOR_DB, MIXER_METER_CEILING_DB)
      : 0;
  const vuRatioRight =
    Number.isFinite(rightDb) && rightDb > MIXER_METER_FLOOR_DB
      ? dbToMeterRatio(rightDb, MIXER_METER_FLOOR_DB, MIXER_METER_CEILING_DB)
      : 0;

  const silent = vuRatioLeft === 0 && vuRatioRight === 0 && combinedLevelDb <= MIXER_METER_FLOOR_DB;
  if (silent) {
    return buildSilentTelemetry();
  }

  return {
    leftLinear: safeL,
    rightLinear: safeR,
    leftDb: Number.isFinite(leftDb) ? Number(leftDb.toFixed(2)) : Number.NEGATIVE_INFINITY,
    rightDb: Number.isFinite(rightDb) ? Number(rightDb.toFixed(2)) : Number.NEGATIVE_INFINITY,
    combinedLevelDb: Number(combinedLevelDb.toFixed(2)),
    truePeakDb,
    momentaryLufs: Number((combinedLevelDb - 0.6).toFixed(1)),
    shortTermLufs: Number((combinedLevelDb - 1.0).toFixed(1)),
    integratedLufs: Number((combinedLevelDb - 1.3).toFixed(1)),
    vuRatioLeft,
    vuRatioRight,
    clipping:
      (Number.isFinite(leftDb) && leftDb > MIXER_CLIP_THRESHOLD_DB) ||
      (Number.isFinite(rightDb) && rightDb > MIXER_CLIP_THRESHOLD_DB) ||
      (Number.isFinite(truePeakDb) && truePeakDb > MIXER_CLIP_THRESHOLD_DB),
    silent: false,
  };
}

/**
 * Creates a production-ready default Fairlight mixer console state with
 * 4 audio tracks routed to Dialogue / BGM / SFX sub-buses plus Master bus.
 */
export function createDefaultFairlightMixerState(): FairlightMixerState {
  const buses: Record<MixerBusId, MixerBusStripState> = {
    dialogue: {
      id: "dialogue",
      name: "Dialogue",
      shortLabel: "DLG",
      labelJa: "セリフ",
      colorHex: "#4b8df8",
      gainDb: 0,
      pan: 0,
      muted: false,
      solo: false,
      dspBypassed: false,
    },
    bgm: {
      id: "bgm",
      name: "BGM",
      shortLabel: "BGM",
      labelJa: "音楽",
      colorHex: "#3da072",
      gainDb: 0,
      pan: 0,
      muted: false,
      solo: false,
      dspBypassed: false,
    },
    sfx: {
      id: "sfx",
      name: "SFX",
      shortLabel: "SFX",
      labelJa: "効果音",
      colorHex: "#cc6f3b",
      gainDb: 0,
      pan: 0,
      muted: false,
      solo: false,
      dspBypassed: false,
    },
    master: {
      id: "master",
      name: "Master",
      shortLabel: "MST",
      labelJa: "マスター",
      colorHex: "#3fb97a",
      gainDb: 0,
      pan: 0,
      muted: false,
      solo: false,
      dspBypassed: false,
    },
  };

  const tracks: MixerChannelStripState[] = [
    {
      id: "a1",
      name: "A1 ナレーション",
      shortLabel: "A1",
      colorHex: "#4b8df8",
      gainDb: 0,
      pan: 0,
      muted: false,
      solo: false,
      outputBus: "dialogue",
      fxSends: { reverb: 0.12, delay: 0 },
      dspBypassed: false,
    },
    {
      id: "a2",
      name: "A2 インタビュー",
      shortLabel: "A2",
      colorHex: "#5bbad2",
      gainDb: 0,
      pan: -15,
      muted: false,
      solo: false,
      outputBus: "dialogue",
      fxSends: { reverb: 0.08, delay: 0 },
      dspBypassed: false,
    },
    {
      id: "a3",
      name: "A3 BGM メイン",
      shortLabel: "A3",
      colorHex: "#3da072",
      gainDb: -3,
      pan: 0,
      muted: false,
      solo: false,
      outputBus: "bgm",
      fxSends: { reverb: 0.2, delay: 0.05 },
      dspBypassed: false,
    },
    {
      id: "a4",
      name: "A4 効果音 (SFX)",
      shortLabel: "A4",
      colorHex: "#cc6f3b",
      gainDb: 0,
      pan: 20,
      muted: false,
      solo: false,
      outputBus: "sfx",
      fxSends: { reverb: 0.25, delay: 0.15 },
      dspBypassed: false,
    },
  ];

  return {
    tracks,
    buses,
    ducking: {
      enabled: false,
      triggerBus: "dialogue",
      targetBus: "bgm",
      thresholdDb: -24,
      ratio: 4,
      maxReductionDb: 12,
      attackMs: 25,
      releaseMs: 250,
    },
  };
}

/**
 * Evaluates the full multi-track -> sub-bus -> sidechain ducking -> master mixing graph.
 *
 * Signal flow:
 * 1. Track input level (RMS dBFS) -> Mute / Solo exclusive priority check ->
 *    DSP offset (when !dspBypassed) -> Fader gain (-60..+12 dB) ->
 *    -3 dB constant-power stereo pan law -> Post-fader FX sends + Output bus accumulator.
 * 2. Sub-buses (Dialogue / BGM / SFX) sum routed tracks in stereo RMS power, apply
 *    sub-bus fader gain, balance pan, and sub-bus Mute/Solo rules.
 * 3. Sidechain ducking detects `ducking.triggerBus` (default Dialogue) output level and
 *    applies attenuation to `ducking.targetBus` (default BGM) before Master summing.
 * 4. Master bus sums direct-to-Master tracks + all active sub-buses, applies Master
 *    fader gain, balance pan, and Mute, then outputs stereo VU, True Peak, and LUFS.
 */
export function evaluateFairlightMixer(
  state: FairlightMixerState,
  options: EvaluateFairlightMixerOptions = {},
): FairlightMixerEvaluation {
  const isPlaying = options.isPlaying ?? true;
  const inputLevels = options.trackInputLevelsDb ?? {};

  const hasSoloedTrack = state.tracks.some((track) => track.solo);
  const hasSoloedSubBus = MIXER_SUB_BUS_IDS.some((busId) => state.buses[busId].solo);

  const busPowerL: Record<MixerBusId, number> = {
    dialogue: 0,
    bgm: 0,
    sfx: 0,
    master: 0,
  };
  const busPowerR: Record<MixerBusId, number> = {
    dialogue: 0,
    bgm: 0,
    sfx: 0,
    master: 0,
  };
  const routedTracksByBus: Record<MixerBusId, string[]> = {
    dialogue: [],
    bgm: [],
    sfx: [],
    master: [],
  };

  const evaluatedTracks: Record<string, EvaluatedTrackStrip> = {};
  let reverbSendPower = 0;
  let delaySendPower = 0;

  for (const track of state.tracks) {
    routedTracksByBus[track.outputBus].push(track.id);

    const panGains = computeConstantPowerPanGains(track.pan);
    const faderLinear = faderDbToLinearGain(track.gainDb);

    let muteReason: TrackMuteReason = "none";
    if (track.muted) {
      muteReason = "muted";
    } else if (hasSoloedTrack && !track.solo) {
      muteReason = "solo_other";
    } else if (faderLinear <= 0) {
      muteReason = "fader_cut";
    }
    const effectiveMuted = muteReason !== "none";

    const dspOffsetDb = track.dspBypassed ? 0 : clampFinite(track.dspGainOffsetDb ?? 0, -24, 24, 0);
    const effectiveGainDb = effectiveMuted
      ? Number.NEGATIVE_INFINITY
      : Number((track.gainDb + dspOffsetDb).toFixed(2));

    const rawInputDb = inputLevels[track.id];
    const hasSignal =
      isPlaying &&
      !effectiveMuted &&
      typeof rawInputDb === "number" &&
      Number.isFinite(rawInputDb) &&
      rawInputDb > MIXER_METER_FLOOR_DB;

    if (!hasSignal) {
      evaluatedTracks[track.id] = {
        id: track.id,
        outputBus: track.outputBus,
        effectiveMuted,
        muteReason,
        effectiveGainDb,
        panGains,
        reverbSendLinear: 0,
        delaySendLinear: 0,
        telemetry: buildSilentTelemetry(),
      };
      continue;
    }

    const inputLinear = dbToLinearAmplitude(rawInputDb);
    const totalTrackLinear = inputLinear * faderLinear * dbToLinearAmplitude(dspOffsetDb);
    const leftLinear = totalTrackLinear * panGains.left;
    const rightLinear = totalTrackLinear * panGains.right;

    const revSend = clampFinite(track.fxSends.reverb, 0, 1, 0);
    const dlySend = clampFinite(track.fxSends.delay, 0, 1, 0);
    const reverbSendLinear = totalTrackLinear * revSend;
    const delaySendLinear = totalTrackLinear * dlySend;
    reverbSendPower += reverbSendLinear * reverbSendLinear;
    delaySendPower += delaySendLinear * delaySendLinear;

    busPowerL[track.outputBus] += leftLinear * leftLinear;
    busPowerR[track.outputBus] += rightLinear * rightLinear;

    evaluatedTracks[track.id] = {
      id: track.id,
      outputBus: track.outputBus,
      effectiveMuted,
      muteReason,
      effectiveGainDb,
      panGains,
      reverbSendLinear,
      delaySendLinear,
      telemetry: buildStereoTelemetry(leftLinear, rightLinear),
    };
  }

  // First pass: evaluate each sub-bus pre-ducking output
  const subBusPreL: Record<MixerSubBusId, number> = { dialogue: 0, bgm: 0, sfx: 0 };
  const subBusPreR: Record<MixerSubBusId, number> = { dialogue: 0, bgm: 0, sfx: 0 };
  const subBusMuted: Record<MixerSubBusId, boolean> = { dialogue: false, bgm: false, sfx: false };
  const subBusPreLevelDb: Record<MixerSubBusId, number> = {
    dialogue: Number.NEGATIVE_INFINITY,
    bgm: Number.NEGATIVE_INFINITY,
    sfx: Number.NEGATIVE_INFINITY,
  };

  for (const busId of MIXER_SUB_BUS_IDS) {
    const bus = state.buses[busId];
    const busGainLinear = faderDbToLinearGain(bus.gainDb);
    const muted = bus.muted || (hasSoloedSubBus && !bus.solo) || busGainLinear <= 0;
    subBusMuted[busId] = muted;

    if (!isPlaying || muted) {
      continue;
    }

    const balance = computeStereoBusBalanceGains(bus.pan);
    const preL = Math.sqrt(busPowerL[busId]) * busGainLinear * balance.left;
    const preR = Math.sqrt(busPowerR[busId]) * busGainLinear * balance.right;
    subBusPreL[busId] = preL;
    subBusPreR[busId] = preR;
    subBusPreLevelDb[busId] = linearAmplitudeToDb(Math.hypot(preL, preR));
  }

  // Sidechain ducking: triggerBus (e.g. Dialogue) attenuates targetBus (e.g. BGM)
  const triggerBusId = state.ducking.triggerBus;
  const targetBusId = state.ducking.targetBus;
  const triggerLevelDb = subBusPreLevelDb[triggerBusId];
  const canDuckTarget = triggerBusId !== targetBusId;
  const duckingReductionDb = canDuckTarget
    ? computeSidechainDuckingReductionDb(triggerLevelDb, state.ducking, isPlaying)
    : 0;
  const duckingLinearScale = duckingReductionDb > 0 ? dbToLinearAmplitude(-duckingReductionDb) : 1;

  const evaluatedBuses = {} as Record<MixerBusId, EvaluatedBusStrip>;

  for (const busId of MIXER_SUB_BUS_IDS) {
    const isTarget = canDuckTarget && busId === targetBusId;
    const appliedReduction = isTarget ? duckingReductionDb : 0;
    const scale = isTarget ? duckingLinearScale : 1;
    const outL = subBusPreL[busId] * scale;
    const outR = subBusPreR[busId] * scale;

    busPowerL.master += outL * outL;
    busPowerR.master += outR * outR;

    evaluatedBuses[busId] = {
      id: busId,
      effectiveMuted: subBusMuted[busId],
      routedTrackIds: routedTracksByBus[busId],
      preDuckingLevelDb: Number.isFinite(subBusPreLevelDb[busId])
        ? Number(subBusPreLevelDb[busId].toFixed(2))
        : Number.NEGATIVE_INFINITY,
      duckingGainReductionDb: appliedReduction,
      duckingActive: appliedReduction > 0.05,
      telemetry: isPlaying ? buildStereoTelemetry(outL, outR) : buildSilentTelemetry(),
    };
  }

  // Master bus final stage
  const masterBus = state.buses.master;
  const masterGainLinear = faderDbToLinearGain(masterBus.gainDb);
  const masterDimmed = Boolean(masterBus.dimmed);
  const masterDimLinear = masterDimmed ? dbToLinearAmplitude(-MASTER_DIM_ATTENUATION_DB) : 1;
  const masterMuted = masterBus.muted || masterGainLinear <= 0;
  const masterBalance = computeStereoBusBalanceGains(masterBus.pan);
  const masterL =
    !isPlaying || masterMuted
      ? 0
      : Math.sqrt(busPowerL.master) * masterGainLinear * masterDimLinear * masterBalance.left;
  const masterR =
    !isPlaying || masterMuted
      ? 0
      : Math.sqrt(busPowerR.master) * masterGainLinear * masterDimLinear * masterBalance.right;
  const masterTelemetry = isPlaying
    ? buildStereoTelemetry(masterL, masterR)
    : buildSilentTelemetry();

  evaluatedBuses.master = {
    id: "master",
    effectiveMuted: masterMuted,
    dimmed: masterDimmed,
    routedTrackIds: routedTracksByBus.master,
    preDuckingLevelDb: masterTelemetry.combinedLevelDb,
    duckingGainReductionDb: 0,
    duckingActive: false,
    telemetry: masterTelemetry,
  };

  const totalReverbLinear = isPlaying ? Math.sqrt(reverbSendPower) : 0;
  const totalDelayLinear = isPlaying ? Math.sqrt(delaySendPower) : 0;

  return {
    isPlaying,
    hasSoloedTrack,
    hasSoloedSubBus,
    tracks: evaluatedTracks,
    buses: evaluatedBuses,
    fxSends: {
      reverbLinear: totalReverbLinear,
      delayLinear: totalDelayLinear,
      reverbDb: linearAmplitudeToDb(totalReverbLinear),
      delayDb: linearAmplitudeToDb(totalDelayLinear),
    },
    ducking: {
      enabled: state.ducking.enabled,
      triggerBus: triggerBusId,
      targetBus: targetBusId,
      triggerLevelDb: Number.isFinite(triggerLevelDb)
        ? Number(triggerLevelDb.toFixed(2))
        : Number.NEGATIVE_INFINITY,
      gainReductionDb: duckingReductionDb,
      active: duckingReductionDb > 0.05,
    },
  };
}

/**
 * Immutable update helpers for mixer state management.
 */
export function updateTrackStrip(
  state: FairlightMixerState,
  trackId: string,
  patch: Partial<
    Pick<
      MixerChannelStripState,
      "gainDb" | "pan" | "muted" | "solo" | "outputBus" | "dspBypassed" | "dspGainOffsetDb"
    >
  > & { fxSends?: Partial<MixerFxSends> },
): FairlightMixerState {
  return {
    ...state,
    tracks: state.tracks.map((track) => {
      if (track.id !== trackId) return track;
      return {
        ...track,
        ...(patch.gainDb !== undefined
          ? {
              gainDb: Number(
                clampFinite(patch.gainDb, MIN_MIXER_GAIN_DB, MAX_MIXER_GAIN_DB, 0).toFixed(1),
              ),
            }
          : {}),
        ...(patch.pan !== undefined ? { pan: clampMixerPan(patch.pan) } : {}),
        ...(patch.muted !== undefined ? { muted: patch.muted } : {}),
        ...(patch.solo !== undefined ? { solo: patch.solo } : {}),
        ...(patch.outputBus !== undefined ? { outputBus: patch.outputBus } : {}),
        ...(patch.dspBypassed !== undefined ? { dspBypassed: patch.dspBypassed } : {}),
        ...(patch.dspGainOffsetDb !== undefined
          ? { dspGainOffsetDb: clampFinite(patch.dspGainOffsetDb, -24, 24, 0) }
          : {}),
        ...(patch.fxSends !== undefined
          ? {
              fxSends: {
                reverb: clampFinite(
                  patch.fxSends.reverb ?? track.fxSends.reverb,
                  0,
                  1,
                  track.fxSends.reverb,
                ),
                delay: clampFinite(
                  patch.fxSends.delay ?? track.fxSends.delay,
                  0,
                  1,
                  track.fxSends.delay,
                ),
              },
            }
          : {}),
      };
    }),
  };
}

export function updateBusStrip(
  state: FairlightMixerState,
  busId: MixerBusId,
  patch: Partial<
    Pick<MixerBusStripState, "gainDb" | "pan" | "muted" | "solo" | "dspBypassed" | "dimmed">
  >,
): FairlightMixerState {
  const current = state.buses[busId];
  return {
    ...state,
    buses: {
      ...state.buses,
      [busId]: {
        ...current,
        ...(patch.gainDb !== undefined
          ? {
              gainDb: Number(
                clampFinite(patch.gainDb, MIN_MIXER_GAIN_DB, MAX_MIXER_GAIN_DB, 0).toFixed(1),
              ),
            }
          : {}),
        ...(patch.pan !== undefined ? { pan: clampMixerPan(patch.pan) } : {}),
        ...(patch.muted !== undefined ? { muted: patch.muted } : {}),
        ...(patch.solo !== undefined ? { solo: busId === "master" ? false : patch.solo } : {}),
        ...(patch.dspBypassed !== undefined ? { dspBypassed: patch.dspBypassed } : {}),
        ...(patch.dimmed !== undefined
          ? { dimmed: busId === "master" ? Boolean(patch.dimmed) : false }
          : {}),
      },
    },
  };
}

export function toggleMasterDim(state: FairlightMixerState): FairlightMixerState {
  return updateBusStrip(state, "master", { dimmed: !state.buses.master.dimmed });
}

export function toggleTrackMute(state: FairlightMixerState, trackId: string): FairlightMixerState {
  const target = state.tracks.find((t) => t.id === trackId);
  if (!target) return state;
  return updateTrackStrip(state, trackId, { muted: !target.muted });
}

export function toggleTrackSolo(state: FairlightMixerState, trackId: string): FairlightMixerState {
  const target = state.tracks.find((t) => t.id === trackId);
  if (!target) return state;
  return updateTrackStrip(state, trackId, { solo: !target.solo });
}

export function toggleBusMute(state: FairlightMixerState, busId: MixerBusId): FairlightMixerState {
  return updateBusStrip(state, busId, { muted: !state.buses[busId].muted });
}

export function toggleBusSolo(state: FairlightMixerState, busId: MixerBusId): FairlightMixerState {
  if (busId === "master") return state;
  return updateBusStrip(state, busId, { solo: !state.buses[busId].solo });
}

export function resetTrackGainToUnity(
  state: FairlightMixerState,
  trackId: string,
): FairlightMixerState {
  return updateTrackStrip(state, trackId, { gainDb: 0 });
}

export function resetBusGainToUnity(
  state: FairlightMixerState,
  busId: MixerBusId,
): FairlightMixerState {
  return updateBusStrip(state, busId, { gainDb: 0 });
}

export function updateSidechainDucking(
  state: FairlightMixerState,
  patch: Partial<SidechainDuckingConfig>,
): FairlightMixerState {
  return {
    ...state,
    ducking: {
      ...state.ducking,
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(patch.triggerBus !== undefined ? { triggerBus: patch.triggerBus } : {}),
      ...(patch.targetBus !== undefined ? { targetBus: patch.targetBus } : {}),
      ...(patch.thresholdDb !== undefined
        ? { thresholdDb: Number(clampFinite(patch.thresholdDb, -60, 0, -24).toFixed(1)) }
        : {}),
      ...(patch.ratio !== undefined
        ? { ratio: Number(clampFinite(patch.ratio, 1, 20, 4).toFixed(1)) }
        : {}),
      ...(patch.maxReductionDb !== undefined
        ? { maxReductionDb: Number(clampFinite(patch.maxReductionDb, 0, 36, 12).toFixed(1)) }
        : {}),
      ...(patch.attackMs !== undefined
        ? { attackMs: Math.round(clampFinite(patch.attackMs, 1, 500, 25)) }
        : {}),
      ...(patch.releaseMs !== undefined
        ? { releaseMs: Math.round(clampFinite(patch.releaseMs, 20, 2_000, 250)) }
        : {}),
    },
  };
}

export function clearAllMixerSolos(state: FairlightMixerState): FairlightMixerState {
  return {
    ...state,
    tracks: state.tracks.map((track) => (track.solo ? { ...track, solo: false } : track)),
    buses: {
      dialogue: { ...state.buses.dialogue, solo: false },
      bgm: { ...state.buses.bgm, solo: false },
      sfx: { ...state.buses.sfx, solo: false },
      master: { ...state.buses.master, solo: false },
    },
  };
}

export function clearAllMixerMutes(state: FairlightMixerState): FairlightMixerState {
  return {
    ...state,
    tracks: state.tracks.map((track) => (track.muted ? { ...track, muted: false } : track)),
    buses: {
      dialogue: { ...state.buses.dialogue, muted: false },
      bgm: { ...state.buses.bgm, muted: false },
      sfx: { ...state.buses.sfx, muted: false },
      master: { ...state.buses.master, muted: false },
    },
  };
}

export function resetAllMixerGainsToUnity(state: FairlightMixerState): FairlightMixerState {
  return {
    ...state,
    tracks: state.tracks.map((track) => ({ ...track, gainDb: 0 })),
    buses: {
      dialogue: { ...state.buses.dialogue, gainDb: 0 },
      bgm: { ...state.buses.bgm, gainDb: 0 },
      sfx: { ...state.buses.sfx, gainDb: 0 },
      master: { ...state.buses.master, gainDb: 0 },
    },
  };
}
