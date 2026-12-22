import { useSyncExternalStore } from "react";
import { formatTrackDisplayName } from "../../app/studioTypes";
import type {
  DuckingRuleDto,
  MediaAssetDto_Serialize,
  TimelineSnapshotDto_Serialize,
  TimelineTrackDto_Serialize,
} from "../../generated/bindings";
import {
  type AudioMixerState,
  isAudioTrackKind,
  resolveEffectiveTrackPan,
  resolveEffectiveTrackVolumeDb,
  resolvePersistedTrackVolumeDb,
} from "../timeline/playbackEngine";
import {
  type AudioAutomationCurvePresetId,
  type AudioAutomationPoint,
  type AudioAutomationTrackState,
  type AudioSpeechRange,
  type AutoDuckingCurveOptions,
  automationLaneToPoints,
  buildAudioAutomationPreset,
  createDefaultAudioAutomationTrackState,
  generateAutoDuckingCurve,
  normalizeAutoDuckingOptions,
  normalizeAutomationPoints,
  pointsToAutomationLane,
} from "./audioAutomationEngine";
import {
  clampFinite,
  createDefaultFairlightChain,
  type FairlightAudioChain,
  MAX_OUTPUT_GAIN_DB,
  MIN_OUTPUT_GAIN_DB,
  normalizeAudioPanEasing,
  normalizeBackendReverbPreset,
} from "./audioDspTypes";
import {
  createDefaultFairlightCrossfade,
  type FairlightClipRackState,
  type FairlightCrossfadeState,
} from "./fairlightBackendBridge";
import {
  clampMixerPan,
  createDefaultFairlightMixerState,
  type FairlightMixerState,
  MAX_MIXER_GAIN_DB,
  MIN_MIXER_GAIN_DB,
  type MixerBusId,
  type MixerChannelStripState,
  type MixerSubBusId,
  type SidechainDuckingConfig,
} from "./fairlightMixerModel";
import {
  applyMasteringPresetToChain,
  captureMasteringAbSnapshot,
  cloneFairlightAudioChain,
  cloneMasteringAbState,
  computeLoudnessNormalizePlan,
  createInitialMasteringAbState,
  DEFAULT_LOUDNESS_STANDARD_ID,
  FAIRLIGHT_MASTERING_PRESETS,
  type FairlightMasteringPresetId,
  getLoudnessStandard,
  LOUDNESS_STANDARDS,
  type LoudnessNormalizePlan,
  type LoudnessStandardId,
  type MasteringAbCompareState,
  toggleMasteringAbCompare,
} from "./loudnessMasteringEngine";

export type FairlightWorkspaceView = "dsp" | "mixer";
export type FairlightRackSection = "all" | "eq" | "dynamics" | "fx" | "pitch_auto";

export interface FairlightStudioProjectSession {
  activeView: FairlightWorkspaceView;
  activeSection: FairlightRackSection;
  selectedStripId: string | null;
  ipcDrawerOpen: boolean;
  mixerState: FairlightMixerState;
  lastSyncedTimelineRevision: number | null;
  audioChainsByTarget: Record<string, FairlightAudioChain>;
  volumeAutomationByTarget: Record<string, AudioAutomationTrackState>;
  clipCrossfadeByTarget: Record<string, FairlightCrossfadeState>;
  masteringStandardId: LoudnessStandardId;
  activeMasteringPresetId: FairlightMasteringPresetId | null;
  masteringAbCompare: MasteringAbCompareState;
  lastNormalizeDeltaDb: number | null;
  lastNormalizeCeilingLimited: boolean;
}

export interface FairlightTrackMixSyncItem {
  trackId: string;
  gainDb: number;
  gainDbToPersist: number;
  pan: number;
  panNormalized: number;
}

export interface FairlightMixerTimelineDiff {
  trackMixUpdates: FairlightTrackMixSyncItem[];
  muteToggleTrackIds: string[];
  soloToggleTrackIds: string[];
  masterGainDb: number | null;
  masterMuted: boolean | null;
  duckingRule: DuckingRuleDto | null;
}

const DEFAULT_PROJECT_KEY = "__default__";
const STORAGE_KEY = "shitateya.fairlight.studio.v1";
const AUDIO_VIDEO_EXTENSION_RE = /\.(?:mp4|mov|mkv|webm|avi|m4v|wav|mp3|m4a|aac|flac|ogg)$/i;

/**
 * Creates a clean Fairlight mixer state with all sub-buses & Master initialized
 * at unity gain and ZERO placeholder/fake tracks.
 */
export function createEmptyFairlightMixerState(): FairlightMixerState {
  const base = createDefaultFairlightMixerState();
  return {
    ...base,
    tracks: [],
  };
}

function createDefaultSession(): FairlightStudioProjectSession {
  return {
    activeView: "dsp",
    activeSection: "all",
    selectedStripId: null,
    ipcDrawerOpen: false,
    mixerState: createEmptyFairlightMixerState(),
    lastSyncedTimelineRevision: null,
    audioChainsByTarget: {
      master: createDefaultFairlightChain(),
    },
    volumeAutomationByTarget: {
      master: createDefaultAudioAutomationTrackState(),
    },
    clipCrossfadeByTarget: {
      master: createDefaultFairlightCrossfade(),
    },
    masteringStandardId: DEFAULT_LOUDNESS_STANDARD_ID,
    activeMasteringPresetId: null,
    masteringAbCompare: createInitialMasteringAbState(),
    lastNormalizeDeltaDb: null,
    lastNormalizeCeilingLimited: false,
  };
}

function cloneAudioAutomationTrackState(
  state: AudioAutomationTrackState,
): AudioAutomationTrackState {
  return {
    enabled: Boolean(state.enabled),
    points: normalizeAutomationPoints(state.points).map((pt) => ({ ...pt })),
    duckingOptions: normalizeAutoDuckingOptions(state.duckingOptions),
  };
}

function cloneVolumeAutomationByTarget(
  map: Readonly<Record<string, AudioAutomationTrackState>>,
): Record<string, AudioAutomationTrackState> {
  const out: Record<string, AudioAutomationTrackState> = {};
  for (const [targetId, trackState] of Object.entries(map)) {
    out[targetId] = cloneAudioAutomationTrackState(trackState);
  }
  if (!out.master) {
    out.master = createDefaultAudioAutomationTrackState();
  }
  return out;
}

function sanitizeRestoredAutomationTrackState(
  raw: unknown,
  fallbackChain?: FairlightAudioChain,
): AudioAutomationTrackState {
  const fallback = fallbackChain
    ? {
        enabled: Boolean(fallbackChain.volumeAutomation.enabled),
        points: automationLaneToPoints(fallbackChain.volumeAutomation),
        duckingOptions: normalizeAutoDuckingOptions(),
      }
    : createDefaultAudioAutomationTrackState();

  if (!raw || typeof raw !== "object") {
    return fallback;
  }
  const candidate = raw as Partial<AudioAutomationTrackState>;
  const rawPoints = Array.isArray(candidate.points) ? candidate.points : fallback.points;
  const normalizedPoints = normalizeAutomationPoints(rawPoints);
  return {
    enabled: typeof candidate.enabled === "boolean" ? candidate.enabled : fallback.enabled,
    points: normalizedPoints.length > 0 ? normalizedPoints : fallback.points,
    duckingOptions: normalizeAutoDuckingOptions(candidate.duckingOptions),
  };
}

function cloneChainsByTarget(
  chains: Readonly<Record<string, FairlightAudioChain>>,
): Record<string, FairlightAudioChain> {
  const out: Record<string, FairlightAudioChain> = {};
  for (const [targetId, chain] of Object.entries(chains)) {
    out[targetId] = cloneFairlightAudioChain(chain);
  }
  if (!out.master) {
    out.master = createDefaultFairlightChain();
  }
  return out;
}

function isValidLoudnessStandardId(value: unknown): value is LoudnessStandardId {
  return LOUDNESS_STANDARDS.some((std) => std.id === value);
}

function isValidMasteringPresetId(value: unknown): value is FairlightMasteringPresetId {
  return FAIRLIGHT_MASTERING_PRESETS.some((preset) => preset.id === value);
}

function sanitizeRestoredChain(raw: unknown): FairlightAudioChain | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Partial<FairlightAudioChain>;
  if (
    !candidate.eq ||
    !Array.isArray(candidate.eq.bands) ||
    candidate.eq.bands.length !== 6 ||
    !candidate.dynamics ||
    !candidate.dynamics.compressor ||
    !candidate.dynamics.limiter
  ) {
    return null;
  }
  const base = createDefaultFairlightChain();
  return cloneFairlightAudioChain({
    ...base,
    ...candidate,
    eq: {
      enabled: Boolean(candidate.eq.enabled),
      bands: candidate.eq.bands.map((band, idx) => ({
        ...base.eq.bands[idx],
        ...band,
      })) as FairlightAudioChain["eq"]["bands"],
    },
    dynamics: {
      compressor: { ...base.dynamics.compressor, ...candidate.dynamics.compressor },
      limiter: { ...base.dynamics.limiter, ...candidate.dynamics.limiter },
      noiseGate: { ...base.dynamics.noiseGate, ...(candidate.dynamics.noiseGate ?? {}) },
    },
    denoise: { ...base.denoise, ...(candidate.denoise ?? {}) },
    spatial: {
      reverb: {
        ...base.spatial.reverb,
        ...(candidate.spatial?.reverb ?? {}),
        ...(candidate.spatial?.reverb?.backendPreset
          ? { backendPreset: normalizeBackendReverbPreset(candidate.spatial.reverb.backendPreset) }
          : {}),
      },
      delay: { ...base.spatial.delay, ...(candidate.spatial?.delay ?? {}) },
    },
    pitchTime: { ...base.pitchTime, ...(candidate.pitchTime ?? {}) },
    volumeAutomation: candidate.volumeAutomation ?? base.volumeAutomation,
    panAutomation: candidate.panAutomation
      ? {
          enabled: Boolean(candidate.panAutomation.enabled),
          points: Array.isArray(candidate.panAutomation.points)
            ? candidate.panAutomation.points
                .filter((pt) => pt && Number.isFinite(pt.timeMs) && Number.isFinite(pt.value))
                .map((pt) => ({
                  timeMs: Math.max(0, Math.round(pt.timeMs)),
                  value: clampFinite(pt.value, -1, 1, 0),
                  easing: normalizeAudioPanEasing(pt.easing),
                }))
            : base.panAutomation.points,
        }
      : base.panAutomation,
    outputGainDb: clampFinite(
      typeof candidate.outputGainDb === "number" ? candidate.outputGainDb : 0,
      MIN_OUTPUT_GAIN_DB,
      MAX_OUTPUT_GAIN_DB,
      0,
    ),
  });
}

function cloneMixerState(state: FairlightMixerState): FairlightMixerState {
  return {
    tracks: state.tracks.map((track) => ({
      ...track,
      fxSends: { ...track.fxSends },
    })),
    buses: {
      dialogue: { ...state.buses.dialogue },
      bgm: { ...state.buses.bgm },
      sfx: { ...state.buses.sfx },
      master: { ...state.buses.master },
    },
    ducking: { ...state.ducking },
  };
}

function cloneCrossfadeByTarget(
  map: Readonly<Record<string, FairlightCrossfadeState>> | undefined,
): Record<string, FairlightCrossfadeState> {
  const out: Record<string, FairlightCrossfadeState> = {};
  if (map) {
    for (const [targetId, xf] of Object.entries(map)) {
      out[targetId] = {
        crossfadeInMs: Math.max(
          0,
          Math.round(Number.isFinite(xf?.crossfadeInMs) ? xf.crossfadeInMs : 0),
        ),
        crossfadeOutMs: Math.max(
          0,
          Math.round(Number.isFinite(xf?.crossfadeOutMs) ? xf.crossfadeOutMs : 0),
        ),
      };
    }
  }
  if (!out.master) {
    out.master = createDefaultFairlightCrossfade();
  }
  return out;
}

function cloneSession(session: FairlightStudioProjectSession): FairlightStudioProjectSession {
  return {
    ...session,
    mixerState: cloneMixerState(session.mixerState),
    audioChainsByTarget: cloneChainsByTarget(session.audioChainsByTarget),
    volumeAutomationByTarget: cloneVolumeAutomationByTarget(session.volumeAutomationByTarget),
    clipCrossfadeByTarget: cloneCrossfadeByTarget(session.clipCrossfadeByTarget),
    masteringAbCompare: cloneMasteringAbState(session.masteringAbCompare),
  };
}

function inferDefaultOutputBusForTrack(track: TimelineTrackDto_Serialize): MixerBusId {
  switch (track.kind) {
    case "audio_ambient":
      return "dialogue";
    case "audio_bgm":
      return "bgm";
    case "audio_sfx":
      return "sfx";
    default:
      return "master";
  }
}

function inferTrackColorHex(track: TimelineTrackDto_Serialize): string {
  switch (track.kind) {
    case "audio_ambient":
      return "#4b8df8";
    case "audio_bgm":
      return "#3da072";
    case "audio_sfx":
      return "#cc6f3b";
    case "video":
      return "#3b82c4";
    default:
      return "#7d8596";
  }
}

function inferTrackShortLabel(
  track: TimelineTrackDto_Serialize,
  displayName: string,
  audioIndex: number,
  videoIndex: number,
): string {
  const prefixMatch = /^([AV]\d+)\b/i.exec(displayName.trim());
  if (prefixMatch) {
    return prefixMatch[1].toUpperCase();
  }
  if (track.id === "a_bgm" || track.id === "a1") return "A1";
  if (track.id === "a_ambient" || track.id === "a2") return "A2";
  if (track.id === "a_sfx" || track.id === "a3") return "A3";
  if (track.id === "v1") return "V1";
  if (track.id === "v2") return "V2";
  if (track.kind === "video") {
    return `V${videoIndex + 1}`;
  }
  return `A${audioIndex + 1}`;
}

/**
 * Determines whether a `video` track carries at least one clip with embedded audio
 * (as opposed to still images or PSD layers).
 */
export function isVideoTrackWithAudio(
  track: TimelineTrackDto_Serialize,
  mediaAssets: readonly MediaAssetDto_Serialize[] = [],
): boolean {
  if (track.kind !== "video" || track.clips.length === 0) {
    return false;
  }
  const assetsByPath = new Map(mediaAssets.map((asset) => [asset.path, asset]));
  return track.clips.some((clip) => {
    const asset = assetsByPath.get(clip.sourcePath);
    if (asset) {
      return (
        asset.kind === "video" ||
        asset.kind === "audio" ||
        (asset.waveformPeaks && asset.waveformPeaks.length > 0)
      );
    }
    return AUDIO_VIDEO_EXTENSION_RE.test(clip.sourcePath);
  });
}

/**
 * Derives real Fairlight Mixer channel strips directly from the active Timeline's
 * audio tracks plus any video track containing clips with audio.
 */
export function deriveFairlightMixerTracksFromTimeline(
  timeline: TimelineSnapshotDto_Serialize | null,
  mediaAssets: readonly MediaAssetDto_Serialize[] = [],
  playbackMixerState?: AudioMixerState | null,
): MixerChannelStripState[] {
  if (!timeline) {
    return [];
  }
  const strips: MixerChannelStripState[] = [];
  let audioIndex = 0;
  let videoIndex = 0;

  for (const track of timeline.tracks) {
    const includeAsAudio = isAudioTrackKind(track.kind);
    const includeAsVideoAudio = !includeAsAudio && isVideoTrackWithAudio(track, mediaAssets);
    if (!includeAsAudio && !includeAsVideoAudio) {
      continue;
    }

    const displayName = formatTrackDisplayName(track, false);
    const shortLabel = inferTrackShortLabel(track, displayName, audioIndex, videoIndex);
    if (includeAsAudio) {
      audioIndex += 1;
    } else {
      videoIndex += 1;
    }

    const effectiveDb = playbackMixerState
      ? resolveEffectiveTrackVolumeDb(track, playbackMixerState)
      : resolvePersistedTrackVolumeDb(track);
    const effectivePanNorm = playbackMixerState
      ? resolveEffectiveTrackPan(track.id, playbackMixerState, track.pan)
      : typeof track.pan === "number" && Number.isFinite(track.pan)
        ? track.pan
        : 0;

    strips.push({
      id: track.id,
      name: displayName,
      shortLabel,
      colorHex: inferTrackColorHex(track),
      gainDb: Number(clampFinite(effectiveDb, MIN_MIXER_GAIN_DB, MAX_MIXER_GAIN_DB, 0).toFixed(1)),
      pan: clampMixerPan(effectivePanNorm * 100),
      muted: Boolean(track.muted),
      solo: Boolean(track.solo),
      outputBus: inferDefaultOutputBusForTrack(track),
      fxSends: { reverb: 0, delay: 0 },
      dspBypassed: false,
    });
  }

  return strips;
}

function hydrateDuckingFromTimelineRule(
  current: SidechainDuckingConfig,
  rule: DuckingRuleDto | undefined,
): SidechainDuckingConfig {
  if (!rule) {
    return current;
  }
  const rawAttenuation =
    typeof rule.attenuationDb === "number" && Number.isFinite(rule.attenuationDb)
      ? Math.abs(rule.attenuationDb)
      : current.maxReductionDb;
  return {
    ...current,
    enabled: Boolean(rule.enabled),
    maxReductionDb: Number(clampFinite(rawAttenuation, 0, 36, current.maxReductionDb).toFixed(1)),
    attackMs: Math.round(clampFinite(rule.attackMs, 1, 500, current.attackMs)),
    releaseMs: Math.round(clampFinite(rule.releaseMs, 20, 2_000, current.releaseMs)),
  };
}

/**
 * Synchronizes a stored Fairlight mixer state with the real Timeline snapshot:
 * - Track list ALWAYS mirrors the real Timeline audio tracks (+ video tracks with audio).
 * - Preserves user-edited mixer-only metadata (`outputBus`, `fxSends`, `dspBypassed`,
 *   sub-bus faders/pan/mute/solo, and ducking tuning).
 * - Reflects live Timeline `gainDb`, `pan`, `muted`, `solo` and `playbackMixerState`.
 */
export function syncFairlightMixerWithTimeline(
  currentState: FairlightMixerState,
  timeline: TimelineSnapshotDto_Serialize | null,
  mediaAssets: readonly MediaAssetDto_Serialize[] = [],
  playbackMixerState?: AudioMixerState | null,
  options?: { hydrateDuckingFromTimeline?: boolean },
): FairlightMixerState {
  const derivedTracks = deriveFairlightMixerTracksFromTimeline(
    timeline,
    mediaAssets,
    playbackMixerState,
  );
  const existingById = new Map(currentState.tracks.map((track) => [track.id, track]));

  const mergedTracks: MixerChannelStripState[] = derivedTracks.map((derived) => {
    const existing = existingById.get(derived.id);
    if (!existing) {
      return derived;
    }
    return {
      ...derived,
      outputBus: existing.outputBus,
      fxSends: { ...existing.fxSends },
      dspBypassed: existing.dspBypassed,
      ...(existing.dspGainOffsetDb !== undefined
        ? { dspGainOffsetDb: existing.dspGainOffsetDb }
        : {}),
    };
  });

  const nextMasterGainDb = playbackMixerState
    ? Number(
        clampFinite(
          playbackMixerState.masterVolumeDb,
          MIN_MIXER_GAIN_DB,
          MAX_MIXER_GAIN_DB,
          currentState.buses.master.gainDb,
        ).toFixed(1),
      )
    : currentState.buses.master.gainDb;
  const nextMasterMuted = playbackMixerState
    ? Boolean(playbackMixerState.masterMuted)
    : currentState.buses.master.muted;

  const primaryRule = timeline?.duckingRules[0];
  const nextDucking =
    options?.hydrateDuckingFromTimeline && primaryRule
      ? hydrateDuckingFromTimelineRule(currentState.ducking, primaryRule)
      : { ...currentState.ducking };

  return {
    tracks: mergedTracks,
    buses: {
      dialogue: { ...currentState.buses.dialogue },
      bgm: { ...currentState.buses.bgm },
      sfx: { ...currentState.buses.sfx },
      master: {
        ...currentState.buses.master,
        gainDb: nextMasterGainDb,
        muted: nextMasterMuted,
      },
    },
    ducking: nextDucking,
  };
}

function resolveBusRepresentativeTrackId(
  busId: MixerSubBusId,
  tracks: readonly MixerChannelStripState[],
  timeline: TimelineSnapshotDto_Serialize | null,
): string | null {
  const routed = tracks.find((track) => track.outputBus === busId);
  if (routed) return routed.id;
  if (!timeline) return null;
  if (busId === "dialogue") {
    return (
      timeline.tracks.find((track) => track.kind === "audio_ambient")?.id ??
      timeline.tracks.find((track) => isAudioTrackKind(track.kind))?.id ??
      null
    );
  }
  if (busId === "bgm") {
    return timeline.tracks.find((track) => track.kind === "audio_bgm")?.id ?? null;
  }
  return timeline.tracks.find((track) => track.kind === "audio_sfx")?.id ?? null;
}

/**
 * Computes the minimal set of Timeline/PlaybackEngine mutations caused by a user
 * edit in `FairlightMixerConsole`.
 */
export function computeFairlightMixerTimelineDiff(
  prevState: FairlightMixerState,
  nextState: FairlightMixerState,
  timeline: TimelineSnapshotDto_Serialize | null,
): FairlightMixerTimelineDiff {
  const prevById = new Map(prevState.tracks.map((track) => [track.id, track]));
  const timelineById = new Map((timeline?.tracks ?? []).map((track) => [track.id, track]));

  const trackMixUpdates: FairlightTrackMixSyncItem[] = [];
  const muteToggleTrackIds: string[] = [];
  const soloToggleTrackIds: string[] = [];

  for (const nextTrack of nextState.tracks) {
    const prevTrack = prevById.get(nextTrack.id);
    const tlTrack = timelineById.get(nextTrack.id);
    if (!tlTrack) continue;

    const gainChanged = !prevTrack || Math.abs(prevTrack.gainDb - nextTrack.gainDb) > 1e-4;
    const panChanged = !prevTrack || prevTrack.pan !== nextTrack.pan;
    if (gainChanged || panChanged) {
      const baseVolumeDb =
        typeof tlTrack.volumeDb === "number" && Number.isFinite(tlTrack.volumeDb)
          ? tlTrack.volumeDb
          : 0;
      const gainDbToPersist = Math.max(-60, Math.min(24, nextTrack.gainDb - baseVolumeDb));
      const panNormalized = Number(Math.max(-1, Math.min(1, nextTrack.pan / 100)).toFixed(3));
      trackMixUpdates.push({
        trackId: nextTrack.id,
        gainDb: nextTrack.gainDb,
        gainDbToPersist,
        pan: nextTrack.pan,
        panNormalized,
      });
    }

    if (prevTrack && prevTrack.muted !== nextTrack.muted && nextTrack.muted !== tlTrack.muted) {
      muteToggleTrackIds.push(nextTrack.id);
    }
    if (prevTrack && prevTrack.solo !== nextTrack.solo && nextTrack.solo !== tlTrack.solo) {
      soloToggleTrackIds.push(nextTrack.id);
    }
  }

  const masterGainDb =
    Math.abs(prevState.buses.master.gainDb - nextState.buses.master.gainDb) > 1e-4
      ? nextState.buses.master.gainDb
      : null;
  const masterMuted =
    prevState.buses.master.muted !== nextState.buses.master.muted
      ? nextState.buses.master.muted
      : null;

  let duckingRule: DuckingRuleDto | null = null;
  const prevDuck = prevState.ducking;
  const nextDuck = nextState.ducking;
  const duckingTimelineFieldsChanged =
    prevDuck.enabled !== nextDuck.enabled ||
    Math.abs(prevDuck.maxReductionDb - nextDuck.maxReductionDb) > 1e-4 ||
    prevDuck.attackMs !== nextDuck.attackMs ||
    prevDuck.releaseMs !== nextDuck.releaseMs ||
    prevDuck.triggerBus !== nextDuck.triggerBus ||
    prevDuck.targetBus !== nextDuck.targetBus;

  if (duckingTimelineFieldsChanged && timeline) {
    const triggerTrackId = resolveBusRepresentativeTrackId(
      nextDuck.triggerBus,
      nextState.tracks,
      timeline,
    );
    const targetTrackId = resolveBusRepresentativeTrackId(
      nextDuck.targetBus,
      nextState.tracks,
      timeline,
    );
    if (triggerTrackId && targetTrackId && triggerTrackId !== targetTrackId) {
      const existingRule = timeline.duckingRules[0];
      duckingRule = {
        id: existingRule?.id ?? "duck_1",
        triggerTrackId,
        targetTrackId,
        attenuationDb: -Math.abs(nextDuck.maxReductionDb),
        attackMs: nextDuck.attackMs,
        releaseMs: nextDuck.releaseMs,
        enabled: nextDuck.enabled,
      };
    }
  }

  return {
    trackMixUpdates,
    muteToggleTrackIds,
    soloToggleTrackIds,
    masterGainDb,
    masterMuted,
    duckingRule,
  };
}

// ---------------------------------------------------------------------------
// Persistent External Store (survives studio mode switches & panel unmounts)
// ---------------------------------------------------------------------------

export interface CustomAudioDspPreset {
  readonly id: string;
  readonly name: string;
  readonly chain: FairlightAudioChain;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface FairlightHistoryStatus {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly undoCount: number;
  readonly redoCount: number;
  readonly lastUndoLabel: string | null;
  readonly lastRedoLabel: string | null;
}

export interface FairlightDspClipboardStatus {
  readonly hasClipboard: boolean;
  readonly sourceTargetId: string | null;
  readonly sourceLabel: string | null;
}

const MAX_FAIRLIGHT_HISTORY = 60;

interface FairlightHistoryEntry {
  readonly label: string;
  readonly session: FairlightStudioProjectSession;
}

interface PersistedStoragePayload {
  sessions: Record<string, FairlightStudioProjectSession>;
  customDspPresets?: CustomAudioDspPreset[];
}

const sessionsByProject = new Map<string, FairlightStudioProjectSession>();
const pastByProject = new Map<string, FairlightHistoryEntry[]>();
const futureByProject = new Map<string, FairlightHistoryEntry[]>();
const transactionByProject = new Map<string, FairlightHistoryEntry>();
const historyStatusCacheByProject = new Map<string, FairlightHistoryStatus>();
let customDspPresets: CustomAudioDspPreset[] = [];
let dspClipboard: {
  sourceTargetId: string;
  sourceLabel: string;
  chain: FairlightAudioChain;
} | null = null;
let cachedClipboardStatus: FairlightDspClipboardStatus = {
  hasClipboard: false,
  sourceTargetId: null,
  sourceLabel: null,
};
let peakClearRevision = 0;
const EMPTY_HISTORY_STATUS: FairlightHistoryStatus = {
  canUndo: false,
  canRedo: false,
  undoCount: 0,
  redoCount: 0,
  lastUndoLabel: null,
  lastRedoLabel: null,
};
const listeners = new Set<() => void>();
let hydratedFromStorage = false;

function refreshHistoryStatus(key: string): void {
  const past = pastByProject.get(key) ?? [];
  const future = futureByProject.get(key) ?? [];
  historyStatusCacheByProject.set(key, {
    canUndo: past.length > 0,
    canRedo: future.length > 0,
    undoCount: past.length,
    redoCount: future.length,
    lastUndoLabel: past[past.length - 1]?.label ?? null,
    lastRedoLabel: future[future.length - 1]?.label ?? null,
  });
}

function pushHistoryEntry(
  key: string,
  label: string,
  beforeSession: FairlightStudioProjectSession,
): void {
  const prevPast = pastByProject.get(key) ?? [];
  const nextPast = [
    ...prevPast.slice(-(MAX_FAIRLIGHT_HISTORY - 1)),
    { label, session: beforeSession },
  ];
  pastByProject.set(key, nextPast);
  futureByProject.set(key, []);
  refreshHistoryStatus(key);
}

function resolveDspTargetLabel(session: FairlightStudioProjectSession, targetId: string): string {
  if (targetId === "master") return "マスターバス";
  if (targetId === "dialogue") return "セリフバス";
  if (targetId === "bgm") return "BGM バス";
  if (targetId === "sfx") return "効果音バス";
  const track = session.mixerState.tracks.find((t) => t.id === targetId);
  return track?.name || "選択トラック";
}

function normalizeProjectKey(projectId: string | null | undefined): string {
  const trimmed = projectId?.trim();
  return trimmed ? trimmed : DEFAULT_PROJECT_KEY;
}

function getSafeLocalStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function hydrateFromStorageOnce(): void {
  if (hydratedFromStorage) return;
  hydratedFromStorage = true;
  const storage = getSafeLocalStorage();
  if (!storage) return;
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Partial<PersistedStoragePayload> | null;
    if (!parsed || typeof parsed !== "object" || !parsed.sessions) return;
    for (const [key, session] of Object.entries(parsed.sessions)) {
      if (!session || typeof session !== "object") continue;
      const base = createDefaultSession();
      const restoredView: FairlightWorkspaceView =
        session.activeView === "mixer" || session.activeView === "dsp" ? session.activeView : "dsp";
      const restoredSection: FairlightRackSection =
        session.activeSection === "all" ||
        session.activeSection === "eq" ||
        session.activeSection === "dynamics" ||
        session.activeSection === "fx" ||
        session.activeSection === "pitch_auto"
          ? session.activeSection
          : "all";
      const restoredMixer = session.mixerState
        ? {
            tracks: Array.isArray(session.mixerState.tracks) ? session.mixerState.tracks : [],
            buses: {
              ...base.mixerState.buses,
              ...(session.mixerState.buses ?? {}),
            },
            ducking: {
              ...base.mixerState.ducking,
              ...(session.mixerState.ducking ?? {}),
            },
          }
        : base.mixerState;
      const restoredChains: Record<string, FairlightAudioChain> = {
        master: createDefaultFairlightChain(),
      };
      if (session.audioChainsByTarget && typeof session.audioChainsByTarget === "object") {
        for (const [targetId, rawChain] of Object.entries(session.audioChainsByTarget)) {
          const sanitized = sanitizeRestoredChain(rawChain);
          if (sanitized) {
            restoredChains[targetId] = sanitized;
          }
        }
      }
      const restoredVolumeAutomation: Record<string, AudioAutomationTrackState> = {
        master: sanitizeRestoredAutomationTrackState(
          session.volumeAutomationByTarget?.master,
          restoredChains.master,
        ),
      };
      if (
        session.volumeAutomationByTarget &&
        typeof session.volumeAutomationByTarget === "object"
      ) {
        for (const [targetId, rawAuto] of Object.entries(session.volumeAutomationByTarget)) {
          restoredVolumeAutomation[targetId] = sanitizeRestoredAutomationTrackState(
            rawAuto,
            restoredChains[targetId],
          );
        }
      }
      for (const [targetId, restoredChain] of Object.entries(restoredChains)) {
        if (!restoredVolumeAutomation[targetId]) {
          restoredVolumeAutomation[targetId] = sanitizeRestoredAutomationTrackState(
            undefined,
            restoredChain,
          );
        } else {
          restoredChains[targetId] = {
            ...restoredChain,
            volumeAutomation: pointsToAutomationLane(
              restoredVolumeAutomation[targetId].points,
              restoredVolumeAutomation[targetId].enabled,
            ),
          };
        }
      }

      const restoredAbRaw = session.masteringAbCompare as
        | Partial<MasteringAbCompareState>
        | undefined;
      const restoredAb: MasteringAbCompareState = {
        mode: restoredAbRaw?.mode === "original" ? "original" : "mastered",
        originalChain: sanitizeRestoredChain(restoredAbRaw?.originalChain),
        masteredChain: sanitizeRestoredChain(restoredAbRaw?.masteredChain),
      };

      sessionsByProject.set(key, {
        activeView: restoredView,
        activeSection: restoredSection,
        selectedStripId:
          typeof session.selectedStripId === "string" ? session.selectedStripId : null,
        ipcDrawerOpen: Boolean(session.ipcDrawerOpen),
        mixerState: cloneMixerState(restoredMixer),
        lastSyncedTimelineRevision:
          typeof session.lastSyncedTimelineRevision === "number"
            ? session.lastSyncedTimelineRevision
            : null,
        audioChainsByTarget: restoredChains,
        volumeAutomationByTarget: restoredVolumeAutomation,
        clipCrossfadeByTarget: cloneCrossfadeByTarget(session.clipCrossfadeByTarget),
        masteringStandardId: isValidLoudnessStandardId(session.masteringStandardId)
          ? session.masteringStandardId
          : DEFAULT_LOUDNESS_STANDARD_ID,
        activeMasteringPresetId: isValidMasteringPresetId(session.activeMasteringPresetId)
          ? session.activeMasteringPresetId
          : null,
        masteringAbCompare: restoredAb,
        lastNormalizeDeltaDb:
          typeof session.lastNormalizeDeltaDb === "number" &&
          Number.isFinite(session.lastNormalizeDeltaDb)
            ? session.lastNormalizeDeltaDb
            : null,
        lastNormalizeCeilingLimited: Boolean(session.lastNormalizeCeilingLimited),
      });
    }
    if (Array.isArray(parsed.customDspPresets)) {
      const seenNames = new Set<string>();
      const restoredPresets: CustomAudioDspPreset[] = [];
      for (const item of parsed.customDspPresets) {
        if (!item || typeof item !== "object") continue;
        const name = typeof item.name === "string" ? item.name.trim() : "";
        if (!name || seenNames.has(name)) continue;
        const chain = sanitizeRestoredChain(item.chain);
        if (!chain) continue;
        seenNames.add(name);
        restoredPresets.push({
          id:
            typeof item.id === "string" && item.id.trim()
              ? item.id.trim()
              : `custom_${restoredPresets.length + 1}`,
          name,
          chain,
          createdAt:
            typeof item.createdAt === "string" && item.createdAt.trim()
              ? item.createdAt
              : "2026-12-23T00:00:00.000Z",
          updatedAt:
            typeof item.updatedAt === "string" && item.updatedAt.trim()
              ? item.updatedAt
              : "2026-12-23T00:00:00.000Z",
        });
      }
      customDspPresets = restoredPresets;
    }
  } catch {
    // Ignore malformed persisted drafts safely
  }
}

function persistToStorage(): void {
  const storage = getSafeLocalStorage();
  if (!storage) return;
  try {
    const sessions: Record<string, FairlightStudioProjectSession> = {};
    for (const [key, value] of sessionsByProject.entries()) {
      sessions[key] = value;
    }
    const payload: PersistedStoragePayload = { sessions, customDspPresets };
    storage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore quota or storage security errors
  }
}

function emitChange(): void {
  persistToStorage();
  for (const listener of listeners) {
    listener();
  }
}

function ensureSession(projectId: string | null | undefined): FairlightStudioProjectSession {
  hydrateFromStorageOnce();
  const key = normalizeProjectKey(projectId);
  let existing = sessionsByProject.get(key);
  if (!existing) {
    existing = createDefaultSession();
    sessionsByProject.set(key, existing);
  }
  return existing;
}

function updateSession(
  projectId: string | null | undefined,
  updater: (current: FairlightStudioProjectSession) => FairlightStudioProjectSession,
  historyLabel?: string,
): FairlightStudioProjectSession {
  const key = normalizeProjectKey(projectId);
  const current = ensureSession(key);
  const shouldRecord = Boolean(historyLabel) && !transactionByProject.has(key);
  const beforeSnapshot = shouldRecord ? cloneSession(current) : null;
  const next = updater(current);
  if (next === current) {
    return current;
  }
  if (shouldRecord && historyLabel && beforeSnapshot) {
    pushHistoryEntry(key, historyLabel, beforeSnapshot);
  }
  sessionsByProject.set(key, next);
  emitChange();
  return next;
}

export function subscribeFairlightStudio(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getFairlightStudioSession(
  projectId: string | null | undefined,
): FairlightStudioProjectSession {
  return ensureSession(projectId);
}

export function getFairlightHistoryStatus(
  projectId: string | null | undefined,
): FairlightHistoryStatus {
  const key = normalizeProjectKey(projectId);
  return historyStatusCacheByProject.get(key) ?? EMPTY_HISTORY_STATUS;
}

export function getFairlightDspClipboardStatus(): FairlightDspClipboardStatus {
  return cachedClipboardStatus;
}

export function getCustomDspPresets(): readonly CustomAudioDspPreset[] {
  hydrateFromStorageOnce();
  return customDspPresets;
}

export function getFairlightPeakClearRevision(): number {
  return peakClearRevision;
}

export function useFairlightStudioSession(
  projectId: string | null | undefined,
): FairlightStudioProjectSession {
  const key = normalizeProjectKey(projectId);
  return useSyncExternalStore(
    subscribeFairlightStudio,
    () => ensureSession(key),
    () => ensureSession(key),
  );
}

export function useFairlightHistoryStatus(
  projectId: string | null | undefined,
): FairlightHistoryStatus {
  const key = normalizeProjectKey(projectId);
  return useSyncExternalStore(
    subscribeFairlightStudio,
    () => getFairlightHistoryStatus(key),
    () => getFairlightHistoryStatus(key),
  );
}

export function useFairlightDspClipboardStatus(): FairlightDspClipboardStatus {
  return useSyncExternalStore(
    subscribeFairlightStudio,
    getFairlightDspClipboardStatus,
    getFairlightDspClipboardStatus,
  );
}

export function useCustomDspPresets(): readonly CustomAudioDspPreset[] {
  return useSyncExternalStore(subscribeFairlightStudio, getCustomDspPresets, getCustomDspPresets);
}

export function useFairlightPeakClearRevision(): number {
  return useSyncExternalStore(
    subscribeFairlightStudio,
    getFairlightPeakClearRevision,
    getFairlightPeakClearRevision,
  );
}

export const fairlightStudioActions = {
  getSession(projectId: string | null | undefined): FairlightStudioProjectSession {
    return cloneSession(ensureSession(projectId));
  },

  setActiveView(
    projectId: string | null | undefined,
    activeView: FairlightWorkspaceView,
  ): FairlightStudioProjectSession {
    return updateSession(projectId, (current) =>
      current.activeView === activeView ? current : { ...current, activeView },
    );
  },

  setActiveSection(
    projectId: string | null | undefined,
    activeSection: FairlightRackSection,
  ): FairlightStudioProjectSession {
    return updateSession(projectId, (current) =>
      current.activeSection === activeSection ? current : { ...current, activeSection },
    );
  },

  setSelectedStripId(
    projectId: string | null | undefined,
    selectedStripId: string | null,
  ): FairlightStudioProjectSession {
    return updateSession(projectId, (current) =>
      current.selectedStripId === selectedStripId ? current : { ...current, selectedStripId },
    );
  },

  setIpcDrawerOpen(
    projectId: string | null | undefined,
    ipcDrawerOpen: boolean,
  ): FairlightStudioProjectSession {
    return updateSession(projectId, (current) =>
      current.ipcDrawerOpen === ipcDrawerOpen ? current : { ...current, ipcDrawerOpen },
    );
  },

  beginHistoryTransaction(projectId: string | null | undefined, label: string): void {
    const key = normalizeProjectKey(projectId);
    if (!transactionByProject.has(key)) {
      transactionByProject.set(key, {
        label,
        session: cloneSession(ensureSession(key)),
      });
    }
  },

  endHistoryTransaction(projectId: string | null | undefined): void {
    const key = normalizeProjectKey(projectId);
    const tx = transactionByProject.get(key);
    if (!tx) return;
    transactionByProject.delete(key);
    const current = ensureSession(key);
    if (JSON.stringify(tx.session) !== JSON.stringify(current)) {
      pushHistoryEntry(key, tx.label, tx.session);
      emitChange();
    }
  },

  undo(projectId: string | null | undefined): boolean {
    const key = normalizeProjectKey(projectId);
    transactionByProject.delete(key);
    const past = pastByProject.get(key) ?? [];
    if (past.length === 0) return false;
    const entry = past[past.length - 1];
    pastByProject.set(key, past.slice(0, -1));
    const current = ensureSession(key);
    const prevFuture = futureByProject.get(key) ?? [];
    futureByProject.set(key, [
      ...prevFuture.slice(-(MAX_FAIRLIGHT_HISTORY - 1)),
      { label: entry.label, session: cloneSession(current) },
    ]);
    sessionsByProject.set(key, cloneSession(entry.session));
    refreshHistoryStatus(key);
    emitChange();
    return true;
  },

  redo(projectId: string | null | undefined): boolean {
    const key = normalizeProjectKey(projectId);
    transactionByProject.delete(key);
    const future = futureByProject.get(key) ?? [];
    if (future.length === 0) return false;
    const entry = future[future.length - 1];
    futureByProject.set(key, future.slice(0, -1));
    const current = ensureSession(key);
    const prevPast = pastByProject.get(key) ?? [];
    pastByProject.set(key, [
      ...prevPast.slice(-(MAX_FAIRLIGHT_HISTORY - 1)),
      { label: entry.label, session: cloneSession(current) },
    ]);
    sessionsByProject.set(key, cloneSession(entry.session));
    refreshHistoryStatus(key);
    emitChange();
    return true;
  },

  copyDspChain(projectId: string | null | undefined, sourceTargetId: string): FairlightAudioChain {
    const resolvedTarget = sourceTargetId.trim() || "master";
    const session = ensureSession(projectId);
    const chain = cloneFairlightAudioChain(
      session.audioChainsByTarget[resolvedTarget] ?? createDefaultFairlightChain(),
    );
    const sourceLabel = resolveDspTargetLabel(session, resolvedTarget);
    dspClipboard = {
      sourceTargetId: resolvedTarget,
      sourceLabel,
      chain,
    };
    cachedClipboardStatus = {
      hasClipboard: true,
      sourceTargetId: resolvedTarget,
      sourceLabel,
    };
    emitChange();
    return cloneFairlightAudioChain(chain);
  },

  pasteDspChain(
    projectId: string | null | undefined,
    destTargetId: string,
  ): { readonly applied: boolean; readonly reason?: "empty_clipboard" | "same_target" } {
    if (!dspClipboard) {
      return { applied: false, reason: "empty_clipboard" };
    }
    const resolvedDest = destTargetId.trim() || "master";
    if (dspClipboard.sourceTargetId === resolvedDest) {
      return { applied: false, reason: "same_target" };
    }
    const copiedChain = cloneFairlightAudioChain(dspClipboard.chain);
    updateSession(
      projectId,
      (current) => ({
        ...current,
        audioChainsByTarget: {
          ...cloneChainsByTarget(current.audioChainsByTarget),
          [resolvedDest]: copiedChain,
        },
      }),
      "DSP 設定の貼り付け",
    );
    return { applied: true };
  },

  saveCustomDspPreset(
    projectId: string | null | undefined,
    rawName: string,
    sourceTargetId: string,
  ): {
    readonly saved: boolean;
    readonly overwritten: boolean;
    readonly preset: CustomAudioDspPreset | null;
    readonly message: string;
  } {
    hydrateFromStorageOnce();
    const name = rawName.trim();
    if (!name) {
      return {
        saved: false,
        overwritten: false,
        preset: null,
        message: "プリセット名を入力してください",
      };
    }
    const resolvedTarget = sourceTargetId.trim() || "master";
    const session = ensureSession(projectId);
    const sourceChain = cloneFairlightAudioChain(
      session.audioChainsByTarget[resolvedTarget] ?? createDefaultFairlightChain(),
    );
    const now = new Date().toISOString();
    const existingIdx = customDspPresets.findIndex((p) => p.name === name);
    if (existingIdx >= 0) {
      const updated: CustomAudioDspPreset = {
        ...customDspPresets[existingIdx],
        chain: sourceChain,
        updatedAt: now,
      };
      customDspPresets = customDspPresets.map((p, i) => (i === existingIdx ? updated : p));
      emitChange();
      return {
        saved: true,
        overwritten: true,
        preset: updated,
        message: `カスタムプリセット「${name}」を上書き更新しました`,
      };
    }
    const created: CustomAudioDspPreset = {
      id: `custom_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      name,
      chain: sourceChain,
      createdAt: now,
      updatedAt: now,
    };
    customDspPresets = [...customDspPresets, created];
    emitChange();
    return {
      saved: true,
      overwritten: false,
      preset: created,
      message: `カスタムプリセット「${name}」を保存しました`,
    };
  },

  applyCustomDspPreset(
    projectId: string | null | undefined,
    presetId: string,
    destTargetId: string,
  ): boolean {
    hydrateFromStorageOnce();
    const preset = customDspPresets.find((p) => p.id === presetId);
    if (!preset) return false;
    const resolvedDest = destTargetId.trim() || "master";
    const nextChain = cloneFairlightAudioChain(preset.chain);
    updateSession(
      projectId,
      (current) => ({
        ...current,
        audioChainsByTarget: {
          ...cloneChainsByTarget(current.audioChainsByTarget),
          [resolvedDest]: nextChain,
        },
      }),
      `プリセット「${preset.name}」適用`,
    );
    return true;
  },

  deleteCustomDspPreset(presetId: string): boolean {
    hydrateFromStorageOnce();
    const exists = customDspPresets.some((p) => p.id === presetId);
    if (!exists) return false;
    customDspPresets = customDspPresets.filter((p) => p.id !== presetId);
    emitChange();
    return true;
  },

  clearAllPeaks(): number {
    peakClearRevision += 1;
    emitChange();
    return peakClearRevision;
  },

  setMixerState(
    projectId: string | null | undefined,
    nextMixerState: FairlightMixerState,
    historyLabel = "ミキサー調整",
  ): FairlightStudioProjectSession {
    return updateSession(
      projectId,
      (current) => ({
        ...current,
        mixerState: cloneMixerState(nextMixerState),
      }),
      historyLabel,
    );
  },

  setAudioChain(
    projectId: string | null | undefined,
    targetId: string,
    nextChain: FairlightAudioChain,
    historyLabel = "DSP 設定調整",
  ): FairlightStudioProjectSession {
    const resolvedTarget = targetId.trim() || "master";
    return updateSession(
      projectId,
      (current) => {
        const clonedChain = cloneFairlightAudioChain(nextChain);
        const prevAuto =
          current.volumeAutomationByTarget[resolvedTarget] ??
          createDefaultAudioAutomationTrackState();
        const nextAuto: AudioAutomationTrackState = {
          enabled: Boolean(clonedChain.volumeAutomation.enabled),
          points: automationLaneToPoints(clonedChain.volumeAutomation),
          duckingOptions: normalizeAutoDuckingOptions(prevAuto.duckingOptions),
        };
        return {
          ...current,
          audioChainsByTarget: {
            ...cloneChainsByTarget(current.audioChainsByTarget),
            [resolvedTarget]: clonedChain,
          },
          volumeAutomationByTarget: {
            ...cloneVolumeAutomationByTarget(current.volumeAutomationByTarget),
            [resolvedTarget]: nextAuto,
          },
        };
      },
      historyLabel,
    );
  },

  setAudioChainsByTarget(
    projectId: string | null | undefined,
    nextChains: Readonly<Record<string, FairlightAudioChain>>,
  ): FairlightStudioProjectSession {
    return updateSession(projectId, (current) => {
      const clonedChains = cloneChainsByTarget(nextChains);
      const nextAutoMap = cloneVolumeAutomationByTarget(current.volumeAutomationByTarget);
      for (const [targetId, chain] of Object.entries(clonedChains)) {
        const prevAuto = nextAutoMap[targetId] ?? createDefaultAudioAutomationTrackState();
        nextAutoMap[targetId] = {
          enabled: Boolean(chain.volumeAutomation.enabled),
          points: automationLaneToPoints(chain.volumeAutomation),
          duckingOptions: normalizeAutoDuckingOptions(prevAuto.duckingOptions),
        };
      }
      return {
        ...current,
        audioChainsByTarget: clonedChains,
        volumeAutomationByTarget: nextAutoMap,
      };
    });
  },

  setVolumeAutomationCurve(
    projectId: string | null | undefined,
    targetId: string,
    points: readonly AudioAutomationPoint[],
    options?: { enabled?: boolean; duckingOptions?: Partial<AutoDuckingCurveOptions> },
  ): FairlightStudioProjectSession {
    const resolvedTarget = targetId.trim() || "master";
    return updateSession(projectId, (current) => {
      const existingChain =
        current.audioChainsByTarget[resolvedTarget] ?? createDefaultFairlightChain();
      const prevAuto =
        current.volumeAutomationByTarget[resolvedTarget] ??
        createDefaultAudioAutomationTrackState();
      const normalizedPoints = normalizeAutomationPoints(points);
      const nextEnabled =
        options?.enabled !== undefined ? Boolean(options.enabled) : prevAuto.enabled;
      const nextDuckingOptions = normalizeAutoDuckingOptions({
        ...prevAuto.duckingOptions,
        ...(options?.duckingOptions ?? {}),
      });
      const nextChain: FairlightAudioChain = {
        ...cloneFairlightAudioChain(existingChain),
        activePresetId: null,
        volumeAutomation: pointsToAutomationLane(normalizedPoints, nextEnabled),
      };
      return {
        ...current,
        audioChainsByTarget: {
          ...cloneChainsByTarget(current.audioChainsByTarget),
          [resolvedTarget]: nextChain,
        },
        volumeAutomationByTarget: {
          ...cloneVolumeAutomationByTarget(current.volumeAutomationByTarget),
          [resolvedTarget]: {
            enabled: nextEnabled,
            points: normalizedPoints,
            duckingOptions: nextDuckingOptions,
          },
        },
      };
    });
  },

  setClipCrossfade(
    projectId: string | null | undefined,
    targetId: string,
    crossfade: FairlightCrossfadeState,
  ): FairlightStudioProjectSession {
    const resolvedTarget = targetId.trim() || "master";
    const nextCrossfade: FairlightCrossfadeState = {
      crossfadeInMs: Math.max(0, Math.round(crossfade.crossfadeInMs)),
      crossfadeOutMs: Math.max(0, Math.round(crossfade.crossfadeOutMs)),
    };
    return updateSession(projectId, (current) => {
      const prev = current.clipCrossfadeByTarget[resolvedTarget];
      if (
        prev &&
        prev.crossfadeInMs === nextCrossfade.crossfadeInMs &&
        prev.crossfadeOutMs === nextCrossfade.crossfadeOutMs
      ) {
        return current;
      }
      return {
        ...current,
        clipCrossfadeByTarget: {
          ...cloneCrossfadeByTarget(current.clipCrossfadeByTarget),
          [resolvedTarget]: nextCrossfade,
        },
      };
    });
  },

  hydrateTargetFromClipDsp(
    projectId: string | null | undefined,
    targetId: string,
    hydrated: FairlightClipRackState,
  ): FairlightStudioProjectSession {
    const resolvedTarget = targetId.trim() || "master";
    return updateSession(projectId, (current) => {
      const nextChain = cloneFairlightAudioChain(hydrated.chain);
      const nextAuto = cloneAudioAutomationTrackState(hydrated.volumeAutomation);
      const nextCrossfade: FairlightCrossfadeState = {
        crossfadeInMs: Math.max(0, Math.round(hydrated.crossfade.crossfadeInMs)),
        crossfadeOutMs: Math.max(0, Math.round(hydrated.crossfade.crossfadeOutMs)),
      };
      const prevChain = current.audioChainsByTarget[resolvedTarget];
      const prevAuto = current.volumeAutomationByTarget[resolvedTarget];
      const prevCrossfade = current.clipCrossfadeByTarget[resolvedTarget];
      if (
        prevChain &&
        prevAuto &&
        prevCrossfade &&
        JSON.stringify(prevChain) === JSON.stringify(nextChain) &&
        JSON.stringify(prevAuto) === JSON.stringify(nextAuto) &&
        prevCrossfade.crossfadeInMs === nextCrossfade.crossfadeInMs &&
        prevCrossfade.crossfadeOutMs === nextCrossfade.crossfadeOutMs
      ) {
        return current;
      }
      return {
        ...current,
        audioChainsByTarget: {
          ...cloneChainsByTarget(current.audioChainsByTarget),
          [resolvedTarget]: nextChain,
        },
        volumeAutomationByTarget: {
          ...cloneVolumeAutomationByTarget(current.volumeAutomationByTarget),
          [resolvedTarget]: nextAuto,
        },
        clipCrossfadeByTarget: {
          ...cloneCrossfadeByTarget(current.clipCrossfadeByTarget),
          [resolvedTarget]: nextCrossfade,
        },
      };
    });
  },

  setVolumeAutomationDuckingOptions(
    projectId: string | null | undefined,
    targetId: string,
    patch: Partial<AutoDuckingCurveOptions>,
  ): FairlightStudioProjectSession {
    const resolvedTarget = targetId.trim() || "master";
    return updateSession(projectId, (current) => {
      const prevAuto =
        current.volumeAutomationByTarget[resolvedTarget] ??
        createDefaultAudioAutomationTrackState();
      return {
        ...current,
        volumeAutomationByTarget: {
          ...cloneVolumeAutomationByTarget(current.volumeAutomationByTarget),
          [resolvedTarget]: {
            ...cloneAudioAutomationTrackState(prevAuto),
            duckingOptions: normalizeAutoDuckingOptions({
              ...prevAuto.duckingOptions,
              ...patch,
            }),
          },
        },
      };
    });
  },

  applyVolumeAutomationPreset(
    projectId: string | null | undefined,
    targetId: string,
    presetId: AudioAutomationCurvePresetId,
    totalDurationMs: number,
    speechRanges?: readonly AudioSpeechRange[],
  ): FairlightStudioProjectSession {
    const points = buildAudioAutomationPreset(presetId, totalDurationMs, speechRanges);
    return fairlightStudioActions.setVolumeAutomationCurve(projectId, targetId, points, {
      enabled: presetId !== "flat_reset",
    });
  },

  generateVolumeAutoDucking(
    projectId: string | null | undefined,
    targetId: string,
    speechRanges: readonly AudioSpeechRange[],
    totalDurationMs: number,
    options?: AutoDuckingCurveOptions,
  ): FairlightStudioProjectSession {
    const resolvedTarget = targetId.trim() || "master";
    const current = ensureSession(projectId);
    const prevAuto =
      current.volumeAutomationByTarget[resolvedTarget] ??
      createDefaultAudioAutomationTrackState(totalDurationMs);
    const mergedOptions = normalizeAutoDuckingOptions({
      ...prevAuto.duckingOptions,
      ...(options ?? {}),
    });
    const points = generateAutoDuckingCurve(speechRanges, totalDurationMs, mergedOptions);
    return fairlightStudioActions.setVolumeAutomationCurve(projectId, resolvedTarget, points, {
      enabled: true,
      duckingOptions: mergedOptions,
    });
  },

  setMasteringStandard(
    projectId: string | null | undefined,
    standardId: LoudnessStandardId,
  ): FairlightStudioProjectSession {
    return updateSession(projectId, (current) =>
      current.masteringStandardId === standardId
        ? current
        : {
            ...current,
            masteringStandardId: standardId,
          },
    );
  },

  applyMasteringPreset(
    projectId: string | null | undefined,
    presetId: FairlightMasteringPresetId,
    targetId = "master",
  ): FairlightStudioProjectSession {
    const resolvedTarget = targetId.trim() || "master";
    return updateSession(
      projectId,
      (current) => {
        const existingChain =
          current.audioChainsByTarget[resolvedTarget] ?? createDefaultFairlightChain();
        const baseForPreset =
          current.masteringAbCompare.mode === "original" && current.masteringAbCompare.originalChain
            ? current.masteringAbCompare.originalChain
            : existingChain;
        const nextChain = applyMasteringPresetToChain(baseForPreset, presetId);
        const nextAb = captureMasteringAbSnapshot(
          current.masteringAbCompare,
          existingChain,
          nextChain,
        );
        return {
          ...current,
          activeMasteringPresetId: presetId,
          masteringAbCompare: nextAb,
          lastNormalizeDeltaDb: null,
          lastNormalizeCeilingLimited: false,
          audioChainsByTarget: {
            ...cloneChainsByTarget(current.audioChainsByTarget),
            [resolvedTarget]: nextChain,
          },
        };
      },
      "マスタリングプリセット適用",
    );
  },

  toggleMasteringAbCompare(
    projectId: string | null | undefined,
    targetId = "master",
  ): FairlightStudioProjectSession {
    const resolvedTarget = targetId.trim() || "master";
    return updateSession(
      projectId,
      (current) => {
        const existingChain =
          current.audioChainsByTarget[resolvedTarget] ?? createDefaultFairlightChain();
        const { nextAb, nextChain } = toggleMasteringAbCompare(
          current.masteringAbCompare,
          existingChain,
        );
        return {
          ...current,
          masteringAbCompare: nextAb,
          audioChainsByTarget: {
            ...cloneChainsByTarget(current.audioChainsByTarget),
            [resolvedTarget]: nextChain,
          },
        };
      },
      "A/B バイパス切替",
    );
  },

  applyAutoLoudnessNormalize(
    projectId: string | null | undefined,
    params: {
      integratedLufs: number;
      truePeakDbtp: number;
      targetId?: string;
      standardId?: LoudnessStandardId;
    },
  ): { session: FairlightStudioProjectSession; plan: LoudnessNormalizePlan } {
    const resolvedTarget = params.targetId?.trim() || "master";
    let computedPlan: LoudnessNormalizePlan = {
      gainDb: 0,
      rawGainDb: 0,
      ceilingLimited: false,
      predictedIntegratedLufs: params.integratedLufs,
      predictedTruePeakDbtp: params.truePeakDbtp,
    };

    const session = updateSession(
      projectId,
      (current) => {
        const standardId = params.standardId ?? current.masteringStandardId;
        const standard = getLoudnessStandard(standardId);
        const plan = computeLoudnessNormalizePlan(
          params.integratedLufs,
          standard.targetLufs,
          params.truePeakDbtp,
          standard.maxTruePeakDbtp,
        );
        computedPlan = plan;

        const existingChain =
          current.audioChainsByTarget[resolvedTarget] ?? createDefaultFairlightChain();
        const nextOutputGainDb = Number(
          clampFinite(
            existingChain.outputGainDb + plan.gainDb,
            MIN_OUTPUT_GAIN_DB,
            MAX_OUTPUT_GAIN_DB,
            existingChain.outputGainDb,
          ).toFixed(2),
        );
        const nextChain: FairlightAudioChain = {
          ...cloneFairlightAudioChain(existingChain),
          enabled: true,
          outputGainDb: nextOutputGainDb,
        };
        const nextAb = captureMasteringAbSnapshot(
          current.masteringAbCompare,
          existingChain,
          nextChain,
        );

        // Also apply gain delta cleanly to matching mixer bus/track strip
        const nextMixer = cloneMixerState(current.mixerState);
        if (resolvedTarget === "master") {
          nextMixer.buses.master.gainDb = Number(
            clampFinite(
              nextMixer.buses.master.gainDb + plan.gainDb,
              MIN_MIXER_GAIN_DB,
              MAX_MIXER_GAIN_DB,
              nextMixer.buses.master.gainDb,
            ).toFixed(1),
          );
        } else {
          const trackStrip = nextMixer.tracks.find((track) => track.id === resolvedTarget);
          if (trackStrip) {
            trackStrip.gainDb = Number(
              clampFinite(
                trackStrip.gainDb + plan.gainDb,
                MIN_MIXER_GAIN_DB,
                MAX_MIXER_GAIN_DB,
                trackStrip.gainDb,
              ).toFixed(1),
            );
          }
        }

        return {
          ...current,
          masteringStandardId: standardId,
          masteringAbCompare: nextAb,
          lastNormalizeDeltaDb: plan.gainDb,
          lastNormalizeCeilingLimited: plan.ceilingLimited,
          mixerState: nextMixer,
          audioChainsByTarget: {
            ...cloneChainsByTarget(current.audioChainsByTarget),
            [resolvedTarget]: nextChain,
          },
        };
      },
      "ラウドネス正規化",
    );

    return { session, plan: computedPlan };
  },

  clearNormalizeFeedback(projectId: string | null | undefined): FairlightStudioProjectSession {
    return updateSession(projectId, (current) =>
      current.lastNormalizeDeltaDb === null && !current.lastNormalizeCeilingLimited
        ? current
        : {
            ...current,
            lastNormalizeDeltaDb: null,
            lastNormalizeCeilingLimited: false,
          },
    );
  },

  reloadFromStorageForTesting(): void {
    sessionsByProject.clear();
    customDspPresets = [];
    hydratedFromStorage = false;
    hydrateFromStorageOnce();
    for (const listener of listeners) {
      listener();
    }
  },

  syncFromTimeline(
    projectId: string | null | undefined,
    timeline: TimelineSnapshotDto_Serialize | null,
    mediaAssets: readonly MediaAssetDto_Serialize[] = [],
    playbackMixerState?: AudioMixerState | null,
  ): FairlightStudioProjectSession {
    return updateSession(projectId, (current) => {
      const nextRev = timeline?.revision ?? null;
      const shouldHydrateDucking =
        nextRev !== null &&
        nextRev !== current.lastSyncedTimelineRevision &&
        Boolean(timeline?.duckingRules.length);
      const nextMixer = syncFairlightMixerWithTimeline(
        current.mixerState,
        timeline,
        mediaAssets,
        playbackMixerState,
        { hydrateDuckingFromTimeline: shouldHydrateDucking },
      );
      if (
        nextRev === current.lastSyncedTimelineRevision &&
        JSON.stringify(nextMixer) === JSON.stringify(current.mixerState)
      ) {
        return current;
      }
      return {
        ...current,
        mixerState: nextMixer,
        lastSyncedTimelineRevision: nextRev,
      };
    });
  },

  resetForTesting(): void {
    sessionsByProject.clear();
    pastByProject.clear();
    futureByProject.clear();
    transactionByProject.clear();
    historyStatusCacheByProject.clear();
    customDspPresets = [];
    dspClipboard = null;
    cachedClipboardStatus = {
      hasClipboard: false,
      sourceTargetId: null,
      sourceLabel: null,
    };
    peakClearRevision = 0;
    hydratedFromStorage = true;
    const storage = getSafeLocalStorage();
    if (storage) {
      try {
        storage.removeItem(STORAGE_KEY);
      } catch {
        // Ignore
      }
    }
    for (const listener of listeners) {
      listener();
    }
  },
};
