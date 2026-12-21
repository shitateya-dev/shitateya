import { useSyncExternalStore } from "react";
import {
  buildDeterministicWaveform,
  computeDuckingGainAtMs,
  isTrackExcludedByMixPreset,
} from "../../app/timecode";
import type {
  AudioMixPresetDto,
  MediaAssetDto_Serialize,
  TimelineClipDto_Serialize,
  TimelineSnapshotDto_Serialize,
  TimelineTrackDto_Serialize,
} from "../../generated/bindings";

export const SHUTTLE_SPEED_PRESETS = [0.5, 1, 2] as const;
export type ShuttleSpeedPreset = (typeof SHUTTLE_SPEED_PRESETS)[number];
export type ShuttleRate = -2 | -1 | -0.5 | 0 | 0.5 | 1 | 2;

export interface PlaybackShuttleState {
  isPlaying: boolean;
  rate: ShuttleRate;
  preferredForwardRate: ShuttleSpeedPreset;
}

export const INITIAL_SHUTTLE_STATE: PlaybackShuttleState = {
  isPlaying: false,
  rate: 0,
  preferredForwardRate: 1,
};

export function applyShuttleKey(
  state: PlaybackShuttleState,
  key: "j" | "k" | "l" | "space",
): PlaybackShuttleState {
  if (key === "k") {
    return {
      ...state,
      isPlaying: false,
      rate: 0,
    };
  }

  if (key === "space") {
    if (state.isPlaying || state.rate !== 0) {
      return {
        ...state,
        isPlaying: false,
        rate: 0,
      };
    }
    return {
      ...state,
      isPlaying: true,
      rate: state.preferredForwardRate,
    };
  }

  if (key === "l") {
    switch (state.rate) {
      case -2:
        return { ...state, isPlaying: true, rate: -1 };
      case -1:
        return { ...state, isPlaying: true, rate: -0.5 };
      case -0.5:
        return { ...state, isPlaying: false, rate: 0 };
      case 0:
        return { isPlaying: true, rate: 1, preferredForwardRate: 1 };
      case 0.5:
        return { isPlaying: true, rate: 1, preferredForwardRate: 1 };
      case 1:
        return { isPlaying: true, rate: 2, preferredForwardRate: 2 };
      case 2:
        return { isPlaying: true, rate: 2, preferredForwardRate: 2 };
    }
  }

  // key === "j": reverse / decelerate
  switch (state.rate) {
    case 2:
      return { isPlaying: true, rate: 1, preferredForwardRate: 1 };
    case 1:
      return { isPlaying: true, rate: 0.5, preferredForwardRate: 0.5 };
    case 0.5:
      return { ...state, isPlaying: false, rate: 0 };
    case 0:
      return { ...state, isPlaying: true, rate: -1 };
    case -0.5:
      return { ...state, isPlaying: true, rate: -1 };
    case -1:
      return { ...state, isPlaying: true, rate: -2 };
    case -2:
      return { ...state, isPlaying: true, rate: -2 };
  }
}

export function setShuttleSpeedPreset(
  state: PlaybackShuttleState,
  preset: ShuttleSpeedPreset,
): PlaybackShuttleState {
  if (!state.isPlaying || state.rate === 0) {
    return {
      ...state,
      preferredForwardRate: preset,
    };
  }
  const signedRate = (state.rate < 0 ? -preset : preset) as ShuttleRate;
  return {
    isPlaying: true,
    rate: signedRate,
    preferredForwardRate: preset,
  };
}

export function formatShuttleRateLabel(rate: ShuttleRate): string {
  if (rate === 0) return "停止";
  const prefix = rate < 0 ? "REV " : "";
  return `${prefix}${Math.abs(rate)}x`;
}

export interface AdvancePlayheadParams {
  currentMs: number;
  deltaMs: number;
  rate: ShuttleRate;
  totalDurationMs: number;
  loopPlayback: boolean;
}

export interface AdvancePlayheadResult {
  nextMs: number;
  reachedBoundary: boolean;
  shouldStop: boolean;
}

export function advancePlayheadMs({
  currentMs,
  deltaMs,
  rate,
  totalDurationMs,
  loopPlayback,
}: AdvancePlayheadParams): AdvancePlayheadResult {
  const safeTotal = Math.max(0, totalDurationMs);
  const clampedCurrent = Math.max(0, Math.min(safeTotal, currentMs));
  if (safeTotal <= 0 || rate === 0) {
    return {
      nextMs: clampedCurrent,
      reachedBoundary: safeTotal <= 0,
      shouldStop: safeTotal <= 0,
    };
  }

  // Cap single frame delta to avoid huge jumps when window regains focus
  const clampedDelta = Math.max(0, Math.min(100, deltaMs));
  const rawNext = clampedCurrent + clampedDelta * rate;

  if (rate > 0 && rawNext >= safeTotal) {
    if (loopPlayback) {
      return {
        nextMs: rawNext % safeTotal,
        reachedBoundary: true,
        shouldStop: false,
      };
    }
    return {
      nextMs: safeTotal,
      reachedBoundary: true,
      shouldStop: true,
    };
  }

  if (rate < 0 && rawNext <= 0) {
    if (loopPlayback) {
      const wrapped = ((rawNext % safeTotal) + safeTotal) % safeTotal;
      return {
        nextMs: wrapped === 0 ? safeTotal : wrapped,
        reachedBoundary: true,
        shouldStop: false,
      };
    }
    return {
      nextMs: 0,
      reachedBoundary: true,
      shouldStop: true,
    };
  }

  return {
    nextMs: Math.max(0, Math.min(safeTotal, rawNext)),
    reachedBoundary: false,
    shouldStop: false,
  };
}

export function computePreviewFrameThrottleMs(isPlaying: boolean, rate: ShuttleRate): number {
  if (!isPlaying) return 45;
  const speed = Math.abs(rate);
  if (speed >= 2) return 90;
  if (speed <= 0.5) return 55;
  return 66;
}

export function quantizePreviewFrameTimeMs(
  timeMs: number,
  fps: number,
  isPlaying: boolean,
  rate: ShuttleRate,
): number {
  const safeFps = Math.max(1, Math.round(fps || 30));
  const clamped = Math.max(0, timeMs);
  if (!isPlaying) {
    const frameStep = 1000 / safeFps;
    return Math.round(Math.round(clamped / frameStep) * frameStep);
  }
  const strideMs = computePreviewFrameThrottleMs(true, rate);
  return Math.round(Math.floor(clamped / strideMs) * strideMs);
}

// ---------------------------------------------------------------------------
// Audio Mixer dB / Pan / Fade / Live Stereo VU Calculation
// ---------------------------------------------------------------------------

export const MIN_MIXER_DB = -48;
export const MAX_MIXER_DB = 12;
export const MAX_FADE_MS = 10000;

export function clampMixerDb(db: number): number {
  if (!Number.isFinite(db)) return MIN_MIXER_DB;
  return Math.max(MIN_MIXER_DB, Math.min(MAX_MIXER_DB, Math.round(db * 10) / 10));
}

export function dbToLinearGain(db: number): number {
  if (!Number.isFinite(db) || db <= MIN_MIXER_DB) {
    return 0;
  }
  const clamped = clampMixerDb(db);
  return 10 ** (clamped / 20);
}

export function linearToDb(linear: number): number {
  if (!Number.isFinite(linear) || linear <= 0.0001) {
    return MIN_MIXER_DB;
  }
  const raw = 20 * Math.log10(linear);
  return clampMixerDb(raw);
}

export function formatMixerDb(db: number): string {
  if (!Number.isFinite(db) || db <= MIN_MIXER_DB) {
    return "-∞ dB";
  }
  const clamped = clampMixerDb(db);
  const sign = clamped > 0 ? "+" : "";
  return `${sign}${clamped.toFixed(1)} dB`;
}

export function dbToFaderRatio(db: number): number {
  const clamped = clampMixerDb(db);
  return (clamped - MIN_MIXER_DB) / (MAX_MIXER_DB - MIN_MIXER_DB);
}

export function faderRatioToDb(ratio: number): number {
  const clampedRatio = Math.max(0, Math.min(1, ratio));
  return clampMixerDb(MIN_MIXER_DB + clampedRatio * (MAX_MIXER_DB - MIN_MIXER_DB));
}

export function clampPan(pan: number): number {
  if (!Number.isFinite(pan)) return 0;
  return Math.max(-1, Math.min(1, Math.round(pan * 100) / 100));
}

export function formatPanLabel(pan: number): string {
  const clamped = clampPan(pan);
  if (Math.abs(clamped) < 0.03) return "C";
  const pct = Math.round(Math.abs(clamped) * 100);
  return clamped < 0 ? `L${pct}` : `R${pct}`;
}

export function computeStereoPanGains(pan: number): { left: number; right: number } {
  const clamped = clampPan(pan);
  const angle = ((clamped + 1) / 2) * (Math.PI / 2);
  return {
    left: Math.min(1, Math.cos(angle) * Math.SQRT2),
    right: Math.min(1, Math.sin(angle) * Math.SQRT2),
  };
}

export function clampFadeMs(ms: number, maxDurationMs = MAX_FADE_MS): number {
  if (!Number.isFinite(ms)) return 0;
  const ceiling = Math.max(0, Math.min(MAX_FADE_MS, Math.round(maxDurationMs)));
  return Math.max(0, Math.min(ceiling, Math.round(ms)));
}

export function computeClipFadeEnvelope(
  elapsedMs: number,
  durationMs: number,
  fadeInMs: number,
  fadeOutMs: number,
): number {
  if (durationMs <= 0) return 0;
  if (elapsedMs < 0 || elapsedMs > durationMs) return 0;
  let gain = 1;
  const safeFadeIn = clampFadeMs(fadeInMs, durationMs);
  const safeFadeOut = clampFadeMs(fadeOutMs, durationMs);
  if (safeFadeIn > 0 && elapsedMs < safeFadeIn) {
    gain = Math.min(gain, Math.max(0, elapsedMs / safeFadeIn));
  }
  const remaining = durationMs - elapsedMs;
  if (safeFadeOut > 0 && remaining < safeFadeOut) {
    gain = Math.min(gain, Math.max(0, remaining / safeFadeOut));
  }
  return Math.max(0, Math.min(1, gain));
}

export function isAudioTrackKind(kind: TimelineTrackDto_Serialize["kind"]): boolean {
  return kind === "audio_bgm" || kind === "audio_ambient" || kind === "audio_sfx";
}

export function isAudioTrackAudible(
  track: TimelineTrackDto_Serialize,
  allTracks: TimelineTrackDto_Serialize[],
  mixPreset: AudioMixPresetDto,
): boolean {
  if (!isAudioTrackKind(track.kind)) return false;
  if (track.muted) return false;
  if (isTrackExcludedByMixPreset(track, mixPreset)) return false;

  const anySolo = allTracks.some(
    (item) =>
      isAudioTrackKind(item.kind) &&
      item.solo &&
      !item.muted &&
      !isTrackExcludedByMixPreset(item, mixPreset),
  );
  if (anySolo) {
    return track.solo;
  }
  return true;
}

export function sampleClipWaveformPeak(
  clip: TimelineClipDto_Serialize,
  asset: MediaAssetDto_Serialize | undefined,
  playheadMs: number,
): number {
  if (clip.durationMs <= 0) return 0;
  const elapsed = playheadMs - clip.startMs;
  if (elapsed < 0 || elapsed > clip.durationMs) return 0;

  const realPeaks = asset?.waveformPeaks.filter((v): v is number => typeof v === "number") ?? [];
  if (realPeaks.length > 0) {
    const totalDur = Math.max(clip.durationMs, asset?.durationMs ?? clip.durationMs, 1);
    const sourcePos = Math.max(0, clip.sourceInMs + elapsed);
    const ratio = Math.max(0, Math.min(1, sourcePos / totalDur));
    const exactPos = ratio * (realPeaks.length - 1);
    const lo = Math.floor(exactPos);
    const hi = Math.min(realPeaks.length - 1, lo + 1);
    const frac = exactPos - lo;
    const interpolated = realPeaks[lo] * (1 - frac) + realPeaks[hi] * frac;
    return Math.max(0, Math.min(1, interpolated));
  }

  const fallbackBars = buildDeterministicWaveform(clip.id, 64);
  const ratio = Math.max(0, Math.min(1, elapsed / clip.durationMs));
  const idx = Math.min(fallbackBars.length - 1, Math.floor(ratio * fallbackBars.length));
  return fallbackBars[idx]?.amp ?? 0.5;
}

export interface AudioMixerChannelOverride {
  volumeDb?: number;
  pan?: number;
}

export interface ClipAudioFadeSpec {
  fadeInMs: number;
  fadeOutMs: number;
}

export interface AudioMixerState {
  tracks: Record<string, AudioMixerChannelOverride>;
  masterVolumeDb: number;
  masterMuted: boolean;
  clipFades: Record<string, ClipAudioFadeSpec>;
}

export const INITIAL_AUDIO_MIXER_STATE: AudioMixerState = {
  tracks: {},
  masterVolumeDb: 0,
  masterMuted: false,
  clipFades: {},
};

export interface StereoVuLevel {
  left: number;
  right: number;
  peakDb: number;
  clipping: boolean;
}

export interface TrackVuMeterReading extends StereoVuLevel {
  trackId: string;
  audible: boolean;
  ducked: boolean;
  effectiveDb: number;
}

export interface LiveAudioMeterSnapshot {
  tracks: Record<string, TrackVuMeterReading>;
  master: StereoVuLevel;
}

export function resolveEffectiveTrackVolumeDb(
  track: TimelineTrackDto_Serialize,
  mixerState: AudioMixerState,
): number {
  const override = mixerState.tracks[track.id]?.volumeDb;
  if (typeof override === "number") {
    return clampMixerDb(override);
  }
  return clampMixerDb(track.volumeDb ?? 0);
}

export function resolveEffectiveTrackPan(trackId: string, mixerState: AudioMixerState): number {
  return clampPan(mixerState.tracks[trackId]?.pan ?? 0);
}

export function resolveClipAudioFade(
  clipId: string,
  mixerState: AudioMixerState,
): ClipAudioFadeSpec {
  return mixerState.clipFades[clipId] ?? { fadeInMs: 0, fadeOutMs: 0 };
}

export function computeLiveAudioMeters(params: {
  timeline: TimelineSnapshotDto_Serialize;
  mediaAssets: MediaAssetDto_Serialize[];
  playheadMs: number;
  isPlaying: boolean;
  mixerState: AudioMixerState;
}): LiveAudioMeterSnapshot {
  const { timeline, mediaAssets, playheadMs, isPlaying, mixerState } = params;
  const trackReadings: Record<string, TrackVuMeterReading> = {};

  let masterLeftLinear = 0;
  let masterRightLinear = 0;

  const activityScale = isPlaying ? 1 : 0.45;

  for (const track of timeline.tracks) {
    if (!isAudioTrackKind(track.kind)) continue;

    const audible = isAudioTrackAudible(track, timeline.tracks, timeline.activeMixPreset);
    const effectiveDb = resolveEffectiveTrackVolumeDb(track, mixerState);
    const trackGain = dbToLinearGain(effectiveDb);
    const pan = resolveEffectiveTrackPan(track.id, mixerState);
    const panGains = computeStereoPanGains(pan);

    const duckGain = computeDuckingGainAtMs(
      track.id,
      playheadMs,
      timeline.tracks,
      timeline.duckingRules,
      timeline.activeMixPreset,
    );
    const ducked = duckGain < 0.96;

    const activeClip = track.clips.find(
      (clip) =>
        !clip.muted && playheadMs >= clip.startMs && playheadMs <= clip.startMs + clip.durationMs,
    );

    if (!audible || !activeClip || trackGain <= 0) {
      trackReadings[track.id] = {
        trackId: track.id,
        left: 0,
        right: 0,
        peakDb: MIN_MIXER_DB,
        clipping: false,
        audible,
        ducked,
        effectiveDb,
      };
      continue;
    }

    const asset = mediaAssets.find((item) => item.path === activeClip.sourcePath);
    const waveformPeak = sampleClipWaveformPeak(activeClip, asset, playheadMs);
    const clipGain = dbToLinearGain(activeClip.volumeDb ?? 0);
    const fadeSpec = resolveClipAudioFade(activeClip.id, mixerState);
    const fadeGain = computeClipFadeEnvelope(
      playheadMs - activeClip.startMs,
      activeClip.durationMs,
      fadeSpec.fadeInMs,
      fadeSpec.fadeOutMs,
    );

    // Subtle stereo spread when panned near center so L/R meters feel natural without distortion
    const baseLinear = waveformPeak * trackGain * clipGain * duckGain * fadeGain * activityScale;
    const stereoDecorrelation = Math.abs(pan) < 0.05 ? 0.96 : 1;
    const leftLinear = baseLinear * panGains.left;
    const rightLinear = baseLinear * panGains.right * stereoDecorrelation;

    masterLeftLinear += leftLinear;
    masterRightLinear += rightLinear;

    const trackPeakLinear = Math.max(leftLinear, rightLinear);
    const trackPeakDb = linearToDb(trackPeakLinear);
    trackReadings[track.id] = {
      trackId: track.id,
      left: Math.max(0, Math.min(1, dbToFaderRatio(linearToDb(leftLinear)))),
      right: Math.max(0, Math.min(1, dbToFaderRatio(linearToDb(rightLinear)))),
      peakDb: trackPeakDb,
      clipping: trackPeakLinear > 1.0,
      audible,
      ducked,
      effectiveDb,
    };
  }

  const masterGain = mixerState.masterMuted ? 0 : dbToLinearGain(mixerState.masterVolumeDb);
  const finalLeftLinear = masterLeftLinear * masterGain;
  const finalRightLinear = masterRightLinear * masterGain;
  const masterPeakLinear = Math.max(finalLeftLinear, finalRightLinear);

  return {
    tracks: trackReadings,
    master: {
      left:
        finalLeftLinear <= 0
          ? 0
          : Math.max(0, Math.min(1, dbToFaderRatio(linearToDb(finalLeftLinear)))),
      right:
        finalRightLinear <= 0
          ? 0
          : Math.max(0, Math.min(1, dbToFaderRatio(linearToDb(finalRightLinear)))),
      peakDb: linearToDb(masterPeakLinear),
      clipping: masterPeakLinear > 1.0,
    },
  };
}

// ---------------------------------------------------------------------------
// Cross-Panel External Store (Mixer State + Shuttle Stop Coordination)
// ---------------------------------------------------------------------------

let sharedAudioMixerState: AudioMixerState = INITIAL_AUDIO_MIXER_STATE;
const mixerListeners = new Set<() => void>();

function emitMixerChange(): void {
  for (const listener of mixerListeners) {
    listener();
  }
}

export function getAudioMixerState(): AudioMixerState {
  return sharedAudioMixerState;
}

export function subscribeAudioMixerState(listener: () => void): () => void {
  mixerListeners.add(listener);
  return () => {
    mixerListeners.delete(listener);
  };
}

export function setMixerTrackVolumeDb(trackId: string, volumeDb: number): void {
  const prevTrack = sharedAudioMixerState.tracks[trackId] ?? {};
  sharedAudioMixerState = {
    ...sharedAudioMixerState,
    tracks: {
      ...sharedAudioMixerState.tracks,
      [trackId]: {
        ...prevTrack,
        volumeDb: clampMixerDb(volumeDb),
      },
    },
  };
  emitMixerChange();
}

export function setMixerTrackPan(trackId: string, pan: number): void {
  const prevTrack = sharedAudioMixerState.tracks[trackId] ?? {};
  sharedAudioMixerState = {
    ...sharedAudioMixerState,
    tracks: {
      ...sharedAudioMixerState.tracks,
      [trackId]: {
        ...prevTrack,
        pan: clampPan(pan),
      },
    },
  };
  emitMixerChange();
}

export function setMixerMasterVolumeDb(volumeDb: number): void {
  sharedAudioMixerState = {
    ...sharedAudioMixerState,
    masterVolumeDb: clampMixerDb(volumeDb),
  };
  emitMixerChange();
}

export function toggleMixerMasterMute(): void {
  sharedAudioMixerState = {
    ...sharedAudioMixerState,
    masterMuted: !sharedAudioMixerState.masterMuted,
  };
  emitMixerChange();
}

export function setClipAudioFade(
  clipId: string,
  patch: Partial<ClipAudioFadeSpec>,
  maxDurationMs?: number,
): void {
  const prev = sharedAudioMixerState.clipFades[clipId] ?? { fadeInMs: 0, fadeOutMs: 0 };
  const next: ClipAudioFadeSpec = {
    fadeInMs:
      patch.fadeInMs !== undefined ? clampFadeMs(patch.fadeInMs, maxDurationMs) : prev.fadeInMs,
    fadeOutMs:
      patch.fadeOutMs !== undefined ? clampFadeMs(patch.fadeOutMs, maxDurationMs) : prev.fadeOutMs,
  };
  sharedAudioMixerState = {
    ...sharedAudioMixerState,
    clipFades: {
      ...sharedAudioMixerState.clipFades,
      [clipId]: next,
    },
  };
  emitMixerChange();
}

export function resetAudioMixerState(): void {
  sharedAudioMixerState = INITIAL_AUDIO_MIXER_STATE;
  emitMixerChange();
}

export function useAudioMixerState(): AudioMixerState {
  return useSyncExternalStore(
    subscribeAudioMixerState,
    getAudioMixerState,
    () => INITIAL_AUDIO_MIXER_STATE,
  );
}

const shuttleStopListeners = new Set<() => void>();

export function subscribeShuttleStop(listener: () => void): () => void {
  shuttleStopListeners.add(listener);
  return () => {
    shuttleStopListeners.delete(listener);
  };
}

export function notifyShuttleStop(): void {
  for (const listener of shuttleStopListeners) {
    listener();
  }
}
