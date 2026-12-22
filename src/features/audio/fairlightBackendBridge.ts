/**
 * Pure bidirectional bridge between Fairlight Audio Studio UI state
 * (`FairlightAudioChain` + `AudioAutomationTrackState` + equal-power crossfade)
 * and the Rust backend per-clip audio DSP schema (`ClipAudioDspSpecDto` / `SetClipAudioMixInput`).
 *
 * Strictly pure TypeScript (no DOM / React side effects) so both Tauri desktop mode,
 * browser studioClient mode, and deterministic Vitest scenarios share one source of truth.
 */

import type { ExtendedStudioClient } from "../../app/studioClient";
import type {
  AudioCompressorSpecDto,
  AudioEqSpecDto_Serialize,
  AudioNoiseReductionSpecDto,
  AudioVolumeInterpolationDto,
  AudioVolumeKeyframeDto_Serialize,
  ClipAudioDspSpecDto,
  ClipAudioDspSpecDto_Serialize,
  MediaAssetDto_Serialize,
  SetClipAudioMixInput_Deserialize,
  TimelineClipDto_Serialize,
  TimelineSnapshotDto_Serialize,
  TimelineTrackDto_Serialize,
} from "../../generated/bindings";
import { isAudioTrackKind } from "../timeline/playbackEngine";
import {
  type AudioAutomationPoint,
  type AudioAutomationTrackState,
  automationLaneToPoints,
  buildAudioAutomationPreset,
  clampAutomationGainDb,
  normalizeAutoDuckingOptions,
  normalizeAutomationPoints,
  pointsToAutomationLane,
  resolveAutomationDurationMs,
} from "./audioAutomationEngine";
import {
  BUTTERWORTH_Q,
  clampFinite,
  createDefaultEqBands,
  createDefaultFairlightChain,
  type EqBandConfig,
  type FairlightAudioChain,
  MAX_OUTPUT_GAIN_DB,
  MIN_OUTPUT_GAIN_DB,
} from "./audioDspTypes";
import { cloneFairlightAudioChain } from "./loudnessMasteringEngine";

/** Exact parameter bounds mirrored from `crates/shitateya-core/src/features/timeline/domain/audio_dsp.rs`. */
export const BACKEND_CLIP_DSP_LIMITS = {
  MIN_VOLUME_KEYFRAME_DB: -96,
  MAX_VOLUME_KEYFRAME_DB: 24,
  MIN_EQ_LOW_CUT_HZ: 20,
  MAX_EQ_LOW_CUT_HZ: 500,
  MIN_EQ_BAND_GAIN_DB: -24,
  MAX_EQ_BAND_GAIN_DB: 24,
  EQ_LOW_SHELF_HZ: 120,
  EQ_MID_PEAK_HZ: 1_200,
  EQ_HIGH_SHELF_HZ: 6_500,
  MIN_COMPRESSOR_THRESHOLD_DB: -60,
  MAX_COMPRESSOR_THRESHOLD_DB: 0,
  MIN_COMPRESSOR_RATIO: 1,
  MAX_COMPRESSOR_RATIO: 20,
  MIN_COMPRESSOR_ATTACK_MS: 0.1,
  MAX_COMPRESSOR_ATTACK_MS: 500,
  MIN_COMPRESSOR_RELEASE_MS: 5,
  MAX_COMPRESSOR_RELEASE_MS: 5_000,
  MIN_COMPRESSOR_MAKEUP_DB: 0,
  MAX_COMPRESSOR_MAKEUP_DB: 24,
  MIN_NOISE_REDUCTION_FLOOR_DB: -80,
  MAX_NOISE_REDUCTION_FLOOR_DB: -10,
  MAX_DENOISE_REDUCTION_DB: 48,
} as const;

const AUDIO_VIDEO_EXTENSION_RE = /\.(?:mp4|mov|mkv|webm|avi|m4v|wav|mp3|m4a|aac|flac|ogg)$/i;

export interface FairlightCrossfadeState {
  crossfadeInMs: number;
  crossfadeOutMs: number;
}

export interface FairlightClipRackState {
  chain: FairlightAudioChain;
  volumeAutomation: AudioAutomationTrackState;
  crossfade: FairlightCrossfadeState;
}

export interface FairlightRackSyncState {
  chain: FairlightAudioChain;
  crossfade?: FairlightCrossfadeState | null;
}

export interface ClipDspHydrationOptions {
  baseChain?: FairlightAudioChain;
  baseAutomation?: AudioAutomationTrackState;
  clipAudioGainDb?: number | null;
}

export interface FairlightClipTargetContext {
  projectId: string;
  clip: Pick<
    TimelineClipDto_Serialize,
    "id" | "durationMs" | "audioGainDb" | "fadeInMs" | "fadeOutMs"
  >;
}

export interface ClipAudioDspPatch {
  volumeKeyframes?: SetClipAudioMixInput_Deserialize["volumeKeyframes"];
  eq?: SetClipAudioMixInput_Deserialize["eq"];
  compressor?: SetClipAudioMixInput_Deserialize["compressor"];
  noiseReduction?: SetClipAudioMixInput_Deserialize["noiseReduction"];
  crossfadeInMs?: SetClipAudioMixInput_Deserialize["crossfadeInMs"];
  crossfadeOutMs?: SetClipAudioMixInput_Deserialize["crossfadeOutMs"];
}

export interface BoundBackendAudioClip {
  clip: TimelineClipDto_Serialize;
  track: TimelineTrackDto_Serialize;
  targetId: string;
  displayName: string;
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function createDefaultFairlightCrossfade(): FairlightCrossfadeState {
  return {
    crossfadeInMs: 0,
    crossfadeOutMs: 0,
  };
}

export function createDefaultClipAudioDspSpec(): ClipAudioDspSpecDto_Serialize {
  return {
    volumeKeyframes: [],
    eq: {
      enabled: false,
      lowCutHz: null,
      lowGainDb: 0,
      midGainDb: 0,
      highGainDb: 0,
    },
    compressor: {
      enabled: false,
      thresholdDb: -18,
      ratio: 4,
      attackMs: 10,
      releaseMs: 120,
      makeupGainDb: 0,
    },
    noiseReduction: {
      enabled: false,
      strength: 0.5,
      floorDb: -40,
    },
    crossfadeInMs: 0,
    crossfadeOutMs: 0,
  };
}

/**
 * Clamps equal-power crossfade in/out durations (ms) so both are non-negative integers
 * and `crossfadeInMs + crossfadeOutMs <= clipDurationMs` (matching Rust validation).
 */
export function normalizeCrossfadeForDuration(
  crossfadeInMs: number,
  crossfadeOutMs: number,
  clipDurationMs?: number | null,
  priority: "in" | "out" = "in",
): FairlightCrossfadeState {
  const safeIn = Math.max(0, Math.round(Number.isFinite(crossfadeInMs) ? crossfadeInMs : 0));
  const safeOut = Math.max(0, Math.round(Number.isFinite(crossfadeOutMs) ? crossfadeOutMs : 0));

  if (
    typeof clipDurationMs !== "number" ||
    !Number.isFinite(clipDurationMs) ||
    clipDurationMs <= 0
  ) {
    return { crossfadeInMs: safeIn, crossfadeOutMs: safeOut };
  }

  const maxTotal = Math.max(0, Math.round(clipDurationMs));
  if (priority === "out") {
    const clampedOut = Math.min(safeOut, maxTotal);
    const clampedIn = Math.min(safeIn, Math.max(0, maxTotal - clampedOut));
    return { crossfadeInMs: clampedIn, crossfadeOutMs: clampedOut };
  }

  const clampedIn = Math.min(safeIn, maxTotal);
  const clampedOut = Math.min(safeOut, Math.max(0, maxTotal - clampedIn));
  return { crossfadeInMs: clampedIn, crossfadeOutMs: clampedOut };
}

function normalizeVolumeKeyframesForBackend(
  keyframes: readonly {
    timeMs: number;
    gainDb: number | null;
    interpolation?: AudioVolumeInterpolationDto | null;
  }[],
  clipDurationMs?: number | null,
): AudioVolumeKeyframeDto_Serialize[] {
  const hasMaxDuration =
    typeof clipDurationMs === "number" && Number.isFinite(clipDurationMs) && clipDurationMs > 0;
  const maxDurationMs = hasMaxDuration ? Math.round(clipDurationMs) : Number.POSITIVE_INFINITY;

  const sorted = keyframes
    .filter((kf) => kf && Number.isFinite(kf.timeMs))
    .map((kf) => {
      const clampedTime = Math.max(0, Math.min(maxDurationMs, Math.round(kf.timeMs)));
      const clampedGain = roundTo(
        clampFinite(
          typeof kf.gainDb === "number" ? kf.gainDb : 0,
          BACKEND_CLIP_DSP_LIMITS.MIN_VOLUME_KEYFRAME_DB,
          BACKEND_CLIP_DSP_LIMITS.MAX_VOLUME_KEYFRAME_DB,
          0,
        ),
        2,
      );
      const interpolation: AudioVolumeInterpolationDto =
        kf.interpolation === "smooth" ? "smooth" : "linear";
      return {
        timeMs: clampedTime,
        gainDb: clampedGain,
        interpolation,
      };
    })
    .sort((a, b) => a.timeMs - b.timeMs);

  const deduped: AudioVolumeKeyframeDto_Serialize[] = [];
  for (const kf of sorted) {
    const prev = deduped[deduped.length - 1];
    if (prev && prev.timeMs === kf.timeMs) {
      deduped[deduped.length - 1] = kf;
    } else {
      deduped.push(kf);
    }
  }
  return deduped;
}

/**
 * Normalizes any persisted/partial `ClipAudioDspSpecDto` into a strictly valid,
 * canonical `ClipAudioDspSpecDto_Serialize` matching Rust domain bounds.
 */
export function normalizeClipAudioDspSpec(
  dsp: ClipAudioDspSpecDto | null | undefined,
  clipDurationMs?: number | null,
): ClipAudioDspSpecDto_Serialize {
  const defaults = createDefaultClipAudioDspSpec();
  if (!dsp) {
    return defaults;
  }

  const rawEq = dsp.eq ?? defaults.eq;
  const lowCutHz =
    typeof rawEq.lowCutHz === "number" && Number.isFinite(rawEq.lowCutHz)
      ? roundTo(
          clampFinite(
            rawEq.lowCutHz,
            BACKEND_CLIP_DSP_LIMITS.MIN_EQ_LOW_CUT_HZ,
            BACKEND_CLIP_DSP_LIMITS.MAX_EQ_LOW_CUT_HZ,
            80,
          ),
          1,
        )
      : null;

  const eq: AudioEqSpecDto_Serialize = {
    enabled: Boolean(rawEq.enabled),
    lowCutHz,
    lowGainDb: roundTo(
      clampFinite(
        rawEq.lowGainDb ?? 0,
        BACKEND_CLIP_DSP_LIMITS.MIN_EQ_BAND_GAIN_DB,
        BACKEND_CLIP_DSP_LIMITS.MAX_EQ_BAND_GAIN_DB,
        0,
      ),
      2,
    ),
    midGainDb: roundTo(
      clampFinite(
        rawEq.midGainDb ?? 0,
        BACKEND_CLIP_DSP_LIMITS.MIN_EQ_BAND_GAIN_DB,
        BACKEND_CLIP_DSP_LIMITS.MAX_EQ_BAND_GAIN_DB,
        0,
      ),
      2,
    ),
    highGainDb: roundTo(
      clampFinite(
        rawEq.highGainDb ?? 0,
        BACKEND_CLIP_DSP_LIMITS.MIN_EQ_BAND_GAIN_DB,
        BACKEND_CLIP_DSP_LIMITS.MAX_EQ_BAND_GAIN_DB,
        0,
      ),
      2,
    ),
  };

  const rawComp = dsp.compressor ?? defaults.compressor;
  const compressor: AudioCompressorSpecDto = {
    enabled: Boolean(rawComp.enabled),
    thresholdDb: roundTo(
      clampFinite(
        rawComp.thresholdDb ?? -18,
        BACKEND_CLIP_DSP_LIMITS.MIN_COMPRESSOR_THRESHOLD_DB,
        BACKEND_CLIP_DSP_LIMITS.MAX_COMPRESSOR_THRESHOLD_DB,
        -18,
      ),
      2,
    ),
    ratio: roundTo(
      clampFinite(
        rawComp.ratio ?? 4,
        BACKEND_CLIP_DSP_LIMITS.MIN_COMPRESSOR_RATIO,
        BACKEND_CLIP_DSP_LIMITS.MAX_COMPRESSOR_RATIO,
        4,
      ),
      2,
    ),
    attackMs: roundTo(
      clampFinite(
        rawComp.attackMs ?? 10,
        BACKEND_CLIP_DSP_LIMITS.MIN_COMPRESSOR_ATTACK_MS,
        BACKEND_CLIP_DSP_LIMITS.MAX_COMPRESSOR_ATTACK_MS,
        10,
      ),
      2,
    ),
    releaseMs: roundTo(
      clampFinite(
        rawComp.releaseMs ?? 120,
        BACKEND_CLIP_DSP_LIMITS.MIN_COMPRESSOR_RELEASE_MS,
        BACKEND_CLIP_DSP_LIMITS.MAX_COMPRESSOR_RELEASE_MS,
        120,
      ),
      1,
    ),
    makeupGainDb: roundTo(
      clampFinite(
        rawComp.makeupGainDb ?? 0,
        BACKEND_CLIP_DSP_LIMITS.MIN_COMPRESSOR_MAKEUP_DB,
        BACKEND_CLIP_DSP_LIMITS.MAX_COMPRESSOR_MAKEUP_DB,
        0,
      ),
      2,
    ),
  };

  const rawNr = dsp.noiseReduction ?? defaults.noiseReduction;
  const noiseReduction: AudioNoiseReductionSpecDto = {
    enabled: Boolean(rawNr.enabled),
    strength: roundTo(clampFinite(rawNr.strength ?? 0.5, 0, 1, 0.5), 3),
    floorDb: roundTo(
      clampFinite(
        rawNr.floorDb ?? -40,
        BACKEND_CLIP_DSP_LIMITS.MIN_NOISE_REDUCTION_FLOOR_DB,
        BACKEND_CLIP_DSP_LIMITS.MAX_NOISE_REDUCTION_FLOOR_DB,
        -40,
      ),
      1,
    ),
  };

  const crossfade = normalizeCrossfadeForDuration(
    dsp.crossfadeInMs ?? 0,
    dsp.crossfadeOutMs ?? 0,
    clipDurationMs,
  );

  const volumeKeyframes = normalizeVolumeKeyframesForBackend(
    Array.isArray(dsp.volumeKeyframes) ? dsp.volumeKeyframes : [],
    clipDurationMs,
  );

  return {
    volumeKeyframes,
    eq,
    compressor,
    noiseReduction,
    crossfadeInMs: crossfade.crossfadeInMs,
    crossfadeOutMs: crossfade.crossfadeOutMs,
  };
}

/**
 * Converts persisted backend `ClipAudioDspSpecDto` into Fairlight Rack + Volume Automation +
 * Equal-Power Crossfade UI state while preserving non-backend UI settings from `options.baseChain`.
 */
export function clipDspToFairlightRackState(
  dsp: ClipAudioDspSpecDto | null | undefined,
  clipDurationMs: number,
  options?: ClipDspHydrationOptions,
): FairlightClipRackState {
  const normalized = normalizeClipAudioDspSpec(dsp, clipDurationMs);
  const safeDurationMs = resolveAutomationDurationMs(clipDurationMs);
  const baseChain = cloneFairlightAudioChain(options?.baseChain ?? createDefaultFairlightChain());
  const defaultBands = createDefaultEqBands();

  const bands: FairlightAudioChain["eq"]["bands"] = [
    {
      ...defaultBands[0],
      enabled: normalized.eq.lowCutHz !== null && normalized.eq.lowCutHz !== undefined,
      filterType: "high_pass",
      frequencyHz: normalized.eq.lowCutHz ?? 80,
      gainDb: 0,
      q: BUTTERWORTH_Q,
    },
    {
      ...defaultBands[1],
      enabled: true,
      filterType: "low_shelf",
      frequencyHz: BACKEND_CLIP_DSP_LIMITS.EQ_LOW_SHELF_HZ,
      gainDb: normalized.eq.lowGainDb ?? 0,
      q: BUTTERWORTH_Q,
    },
    {
      ...defaultBands[2],
      enabled: true,
      filterType: "peaking",
      frequencyHz: 400,
      gainDb: 0,
      q: 1.0,
    },
    {
      ...defaultBands[3],
      enabled: true,
      filterType: "peaking",
      frequencyHz: BACKEND_CLIP_DSP_LIMITS.EQ_MID_PEAK_HZ,
      gainDb: normalized.eq.midGainDb ?? 0,
      q: 1.0,
    },
    {
      ...defaultBands[4],
      enabled: true,
      filterType: "peaking",
      frequencyHz: 4_500,
      gainDb: 0,
      q: 1.0,
    },
    {
      ...defaultBands[5],
      enabled: true,
      filterType: "high_shelf",
      frequencyHz: BACKEND_CLIP_DSP_LIMITS.EQ_HIGH_SHELF_HZ,
      gainDb: normalized.eq.highGainDb ?? 0,
      q: BUTTERWORTH_Q,
    },
  ];

  const hasVolumeKeyframes = normalized.volumeKeyframes.length > 0;
  const volumePoints: AudioAutomationPoint[] = hasVolumeKeyframes
    ? normalizeAutomationPoints(
        normalized.volumeKeyframes.map((kf, idx) => ({
          id: `clip-kf-${kf.timeMs}-${idx}`,
          timeMs: kf.timeMs,
          gainDb: clampAutomationGainDb(kf.gainDb ?? 0, 0),
        })),
        safeDurationMs,
      )
    : buildAudioAutomationPreset("flat_reset", safeDurationMs);

  const volumeAutomation: AudioAutomationTrackState = {
    enabled: hasVolumeKeyframes,
    points: volumePoints,
    duckingOptions: normalizeAutoDuckingOptions(options?.baseAutomation?.duckingOptions),
  };

  const outputGainDb =
    typeof options?.clipAudioGainDb === "number" && Number.isFinite(options.clipAudioGainDb)
      ? roundTo(clampFinite(options.clipAudioGainDb, MIN_OUTPUT_GAIN_DB, MAX_OUTPUT_GAIN_DB, 0), 2)
      : baseChain.outputGainDb;

  const chain: FairlightAudioChain = {
    ...baseChain,
    enabled: true,
    activePresetId: null,
    eq: {
      enabled: normalized.eq.enabled,
      bands,
    },
    dynamics: {
      ...baseChain.dynamics,
      compressor: {
        ...baseChain.dynamics.compressor,
        enabled: normalized.compressor.enabled,
        thresholdDb: normalized.compressor.thresholdDb ?? -18,
        ratio: normalized.compressor.ratio ?? 4,
        attackMs: normalized.compressor.attackMs ?? 10,
        releaseMs: normalized.compressor.releaseMs ?? 120,
        makeupGainDb: normalized.compressor.makeupGainDb ?? 0,
      },
    },
    denoise: {
      ...baseChain.denoise,
      enabled: normalized.noiseReduction.enabled,
      reductionDb: roundTo(
        clampFinite(
          (normalized.noiseReduction.strength ?? 0.5) *
            BACKEND_CLIP_DSP_LIMITS.MAX_DENOISE_REDUCTION_DB,
          0,
          BACKEND_CLIP_DSP_LIMITS.MAX_DENOISE_REDUCTION_DB,
          24,
        ),
        1,
      ),
      noiseFloorDb: normalized.noiseReduction.floorDb ?? -40,
    },
    volumeAutomation: pointsToAutomationLane(volumeAutomation.points, volumeAutomation.enabled),
    outputGainDb,
  };

  return {
    chain,
    volumeAutomation,
    crossfade: {
      crossfadeInMs: normalized.crossfadeInMs,
      crossfadeOutMs: normalized.crossfadeOutMs,
    },
  };
}

function extractBandGainDb(band: EqBandConfig | undefined): number {
  if (!band?.enabled) return 0;
  if (band.filterType === "high_pass" || band.filterType === "low_pass") return 0;
  return clampFinite(
    band.gainDb,
    BACKEND_CLIP_DSP_LIMITS.MIN_EQ_BAND_GAIN_DB,
    BACKEND_CLIP_DSP_LIMITS.MAX_EQ_BAND_GAIN_DB,
    0,
  );
}

function extractMidBandGainDb(bands: readonly EqBandConfig[]): number {
  const midCandidates = [bands[2], bands[3], bands[4]].filter((band): band is EqBandConfig =>
    Boolean(band),
  );
  const activeNonZero = midCandidates
    .map((band) => extractBandGainDb(band))
    .filter((gain) => Math.abs(gain) > 1e-4);
  if (activeNonZero.length === 0) {
    return 0;
  }
  const avg = activeNonZero.reduce((sum, val) => sum + val, 0) / activeNonZero.length;
  return roundTo(
    clampFinite(
      avg,
      BACKEND_CLIP_DSP_LIMITS.MIN_EQ_BAND_GAIN_DB,
      BACKEND_CLIP_DSP_LIMITS.MAX_EQ_BAND_GAIN_DB,
      0,
    ),
    2,
  );
}

/**
 * Converts Fairlight GUI edits (6-band EQ / HPF, Compressor, Noise Reduction, Equal-Power
 * Crossfade, and Volume Automation / Auto-Ducking points) into the exact typed
 * `SetClipAudioMixInput_Deserialize` payload expected by `studioClient.setClipAudioMix(...)`.
 */
export function fairlightStateToClipAudioMixPatch(
  rackState: FairlightRackSyncState,
  automationState: Pick<AudioAutomationTrackState, "enabled" | "points"> | null | undefined,
  clipContext: FairlightClipTargetContext,
): SetClipAudioMixInput_Deserialize {
  const { chain } = rackState;
  const { projectId, clip } = clipContext;
  const clipDurationMs = Math.max(0, Math.round(clip.durationMs));
  const chainActive = Boolean(chain.enabled);

  const hpfBand = chain.eq.bands[0];
  const lowCutHz =
    hpfBand?.enabled && hpfBand.filterType === "high_pass"
      ? roundTo(
          clampFinite(
            hpfBand.frequencyHz,
            BACKEND_CLIP_DSP_LIMITS.MIN_EQ_LOW_CUT_HZ,
            BACKEND_CLIP_DSP_LIMITS.MAX_EQ_LOW_CUT_HZ,
            80,
          ),
          1,
        )
      : null;

  const eq: AudioEqSpecDto_Serialize = {
    enabled: chainActive && Boolean(chain.eq.enabled),
    lowCutHz,
    lowGainDb: roundTo(extractBandGainDb(chain.eq.bands[1]), 2),
    midGainDb: extractMidBandGainDb(chain.eq.bands),
    highGainDb: roundTo(extractBandGainDb(chain.eq.bands[5]), 2),
  };

  const compressor: AudioCompressorSpecDto = {
    enabled: chainActive && Boolean(chain.dynamics.compressor.enabled),
    thresholdDb: roundTo(
      clampFinite(
        chain.dynamics.compressor.thresholdDb,
        BACKEND_CLIP_DSP_LIMITS.MIN_COMPRESSOR_THRESHOLD_DB,
        BACKEND_CLIP_DSP_LIMITS.MAX_COMPRESSOR_THRESHOLD_DB,
        -18,
      ),
      2,
    ),
    ratio: roundTo(
      clampFinite(
        chain.dynamics.compressor.ratio,
        BACKEND_CLIP_DSP_LIMITS.MIN_COMPRESSOR_RATIO,
        BACKEND_CLIP_DSP_LIMITS.MAX_COMPRESSOR_RATIO,
        4,
      ),
      2,
    ),
    attackMs: roundTo(
      clampFinite(
        chain.dynamics.compressor.attackMs,
        BACKEND_CLIP_DSP_LIMITS.MIN_COMPRESSOR_ATTACK_MS,
        BACKEND_CLIP_DSP_LIMITS.MAX_COMPRESSOR_ATTACK_MS,
        10,
      ),
      2,
    ),
    releaseMs: roundTo(
      clampFinite(
        chain.dynamics.compressor.releaseMs,
        BACKEND_CLIP_DSP_LIMITS.MIN_COMPRESSOR_RELEASE_MS,
        BACKEND_CLIP_DSP_LIMITS.MAX_COMPRESSOR_RELEASE_MS,
        120,
      ),
      1,
    ),
    makeupGainDb: roundTo(
      clampFinite(
        chain.dynamics.compressor.makeupGainDb,
        BACKEND_CLIP_DSP_LIMITS.MIN_COMPRESSOR_MAKEUP_DB,
        BACKEND_CLIP_DSP_LIMITS.MAX_COMPRESSOR_MAKEUP_DB,
        0,
      ),
      2,
    ),
  };

  const noiseReduction: AudioNoiseReductionSpecDto = {
    enabled: chainActive && Boolean(chain.denoise.enabled),
    strength: roundTo(
      clampFinite(
        chain.denoise.reductionDb / BACKEND_CLIP_DSP_LIMITS.MAX_DENOISE_REDUCTION_DB,
        0,
        1,
        0.5,
      ),
      3,
    ),
    floorDb: roundTo(
      clampFinite(
        chain.denoise.noiseFloorDb,
        BACKEND_CLIP_DSP_LIMITS.MIN_NOISE_REDUCTION_FLOOR_DB,
        BACKEND_CLIP_DSP_LIMITS.MAX_NOISE_REDUCTION_FLOOR_DB,
        -40,
      ),
      1,
    ),
  };

  const effectiveAutoEnabled =
    automationState !== undefined && automationState !== null
      ? Boolean(automationState.enabled)
      : Boolean(chain.volumeAutomation.enabled);
  const rawAutoPoints: AudioAutomationPoint[] =
    automationState !== undefined && automationState !== null
      ? automationState.points
      : automationLaneToPoints(chain.volumeAutomation, clipDurationMs);

  const volumeKeyframes: AudioVolumeKeyframeDto_Serialize[] =
    chainActive && effectiveAutoEnabled && rawAutoPoints.length > 0
      ? normalizeVolumeKeyframesForBackend(
          rawAutoPoints.map((pt) => ({
            timeMs: pt.timeMs,
            gainDb: pt.gainDb,
            interpolation: "linear" as const,
          })),
          clipDurationMs,
        )
      : [];

  const crossfade = normalizeCrossfadeForDuration(
    rackState.crossfade?.crossfadeInMs ?? 0,
    rackState.crossfade?.crossfadeOutMs ?? 0,
    clipDurationMs,
  );

  const audioGainDb = chainActive
    ? roundTo(clampFinite(chain.outputGainDb, MIN_OUTPUT_GAIN_DB, MAX_OUTPUT_GAIN_DB, 0), 2)
    : roundTo(
        clampFinite(
          typeof clip.audioGainDb === "number" ? clip.audioGainDb : 0,
          -60,
          MAX_OUTPUT_GAIN_DB,
          0,
        ),
        2,
      );

  return {
    projectId,
    clipId: clip.id,
    audioGainDb,
    fadeInMs: Math.max(0, Math.round(clip.fadeInMs ?? 0)),
    fadeOutMs: Math.max(0, Math.round(clip.fadeOutMs ?? 0)),
    volumeKeyframes,
    eq,
    compressor,
    noiseReduction,
    crossfadeInMs: crossfade.crossfadeInMs,
    crossfadeOutMs: crossfade.crossfadeOutMs,
  };
}

/**
 * Produces a deterministic canonical string for a persisted clip's backend audio DSP state.
 * Identical to `serializeSetClipAudioMixPayload` for the same logical values so GUI <-> Backend
 * live sync can detect real external changes without triggering React render loops.
 */
export function serializeClipAudioDspSnapshot(
  clip: Pick<TimelineClipDto_Serialize, "id" | "durationMs" | "audioGainDb" | "audioDsp">,
): string {
  const normalizedDsp = normalizeClipAudioDspSpec(clip.audioDsp, clip.durationMs);
  const audioGainDb = roundTo(
    clampFinite(
      typeof clip.audioGainDb === "number" ? clip.audioGainDb : 0,
      -60,
      MAX_OUTPUT_GAIN_DB,
      0,
    ),
    2,
  );
  return JSON.stringify({
    clipId: clip.id,
    audioGainDb,
    dsp: normalizedDsp,
  });
}

export function serializeSetClipAudioMixPayload(
  payload: SetClipAudioMixInput_Deserialize,
  clipDurationMs?: number | null,
): string {
  const defaults = createDefaultClipAudioDspSpec();
  const normalizedDsp = normalizeClipAudioDspSpec(
    {
      volumeKeyframes: payload.volumeKeyframes ?? defaults.volumeKeyframes,
      eq: payload.eq ?? defaults.eq,
      compressor: payload.compressor ?? defaults.compressor,
      noiseReduction: payload.noiseReduction ?? defaults.noiseReduction,
      crossfadeInMs: payload.crossfadeInMs ?? defaults.crossfadeInMs,
      crossfadeOutMs: payload.crossfadeOutMs ?? defaults.crossfadeOutMs,
    },
    clipDurationMs,
  );
  const audioGainDb = roundTo(
    clampFinite(
      typeof payload.audioGainDb === "number" ? payload.audioGainDb : 0,
      -60,
      MAX_OUTPUT_GAIN_DB,
      0,
    ),
    2,
  );
  return JSON.stringify({
    clipId: payload.clipId,
    audioGainDb,
    dsp: normalizedDsp,
  });
}

export function isAudioBearingTimelineClip(
  clip: TimelineClipDto_Serialize,
  track: TimelineTrackDto_Serialize,
  mediaAssets: readonly MediaAssetDto_Serialize[] = [],
): boolean {
  if (isAudioTrackKind(track.kind)) {
    return true;
  }
  if (track.kind !== "video") {
    return false;
  }
  const asset = mediaAssets.find((item) => item.path === clip.sourcePath);
  if (asset) {
    return (
      asset.kind === "audio" ||
      asset.kind === "video" ||
      Boolean(asset.waveformPeaks && asset.waveformPeaks.length > 0)
    );
  }
  return AUDIO_VIDEO_EXTENSION_RE.test(clip.sourcePath);
}

/**
 * Lists all audio-bearing clips in the timeline (audio tracks first, then video tracks with audio).
 */
export function listAudioBearingTimelineClips(
  timeline: TimelineSnapshotDto_Serialize | null,
  mediaAssets: readonly MediaAssetDto_Serialize[] = [],
): BoundBackendAudioClip[] {
  if (!timeline) return [];
  const audioTrackClips: BoundBackendAudioClip[] = [];
  const videoAudioClips: BoundBackendAudioClip[] = [];

  for (const track of timeline.tracks) {
    for (const clip of track.clips) {
      if (!isAudioBearingTimelineClip(clip, track, mediaAssets)) continue;
      const entry: BoundBackendAudioClip = {
        clip,
        track,
        targetId: `clip:${clip.id}`,
        displayName: clip.name || clip.id,
      };
      if (isAudioTrackKind(track.kind)) {
        audioTrackClips.push(entry);
      } else {
        videoAudioClips.push(entry);
      }
    }
  }

  return [...audioTrackClips, ...videoAudioClips];
}

function findClipInTimelineById(
  timeline: TimelineSnapshotDto_Serialize,
  clipId: string,
): BoundBackendAudioClip | null {
  for (const track of timeline.tracks) {
    const clip = track.clips.find((item) => item.id === clipId);
    if (clip) {
      return {
        clip,
        track,
        targetId: `clip:${clip.id}`,
        displayName: clip.name || clip.id,
      };
    }
  }
  return null;
}

/**
 * Resolves which backend timeline clip Fairlight is currently synced to:
 * 1. Explicit `clip:<clipId>` target selection
 * 2. Explicit `track:<trackId>` target selection (prefers selected clip on that track, else first clip)
 * 3. `null` / auto target: currently selected timeline clip -> first audio-bearing clip
 * 4. Explicit `"master"` target: unbound (local master bus preview)
 */
export function resolveBoundBackendAudioClip(
  timeline: TimelineSnapshotDto_Serialize | null,
  selectedTargetId: string | null | undefined,
  selectedTrackId: string | null | undefined,
  selectedClipId: string | null | undefined,
  mediaAssets: readonly MediaAssetDto_Serialize[] = [],
): BoundBackendAudioClip | null {
  if (!timeline) return null;

  if (selectedTargetId?.startsWith("clip:")) {
    const clipId = selectedTargetId.slice("clip:".length);
    const matched = findClipInTimelineById(timeline, clipId);
    if (matched) return matched;
  }

  if (selectedTargetId?.startsWith("track:")) {
    const trackId = selectedTargetId.slice("track:".length);
    const track = timeline.tracks.find((item) => item.id === trackId);
    if (track && track.clips.length > 0) {
      const selectedOnTrack = selectedClipId
        ? track.clips.find((item) => item.id === selectedClipId)
        : undefined;
      const clip = selectedOnTrack ?? track.clips[0];
      return {
        clip,
        track,
        targetId: `track:${track.id}`,
        displayName: clip.name || clip.id,
      };
    }
    return null;
  }

  if (selectedTargetId === "master") {
    return null;
  }

  if (selectedClipId) {
    const selectedTrack = selectedTrackId
      ? timeline.tracks.find((item) => item.id === selectedTrackId)
      : undefined;
    const clipOnSelectedTrack = selectedTrack?.clips.find((item) => item.id === selectedClipId);
    if (selectedTrack && clipOnSelectedTrack) {
      return {
        clip: clipOnSelectedTrack,
        track: selectedTrack,
        targetId: `clip:${clipOnSelectedTrack.id}`,
        displayName: clipOnSelectedTrack.name || clipOnSelectedTrack.id,
      };
    }
    const foundById = findClipInTimelineById(timeline, selectedClipId);
    if (foundById) return foundById;
  }

  const audioClips = listAudioBearingTimelineClips(timeline, mediaAssets);
  return audioClips[0] ?? null;
}

/**
 * Persists a typed `SetClipAudioMixInput_Deserialize` patch via either Tauri or Browser
 * `ExtendedStudioClient` seamlessly.
 */
export async function syncClipAudioDspViaClient(
  client: Pick<ExtendedStudioClient, "setClipAudioMix">,
  input: SetClipAudioMixInput_Deserialize,
): Promise<TimelineSnapshotDto_Serialize | null> {
  if (!client.setClipAudioMix) {
    return null;
  }
  return client.setClipAudioMix(input);
}
