import { useSyncExternalStore } from "react";
import { buildDeterministicWaveform, isTrackExcludedByMixPreset } from "../../app/timecode";
import type {
  AudioMixPresetDto,
  DuckingRuleDto,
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
// Frame Lookahead Ring / LRU Cache (Zero-Flicker Preview Preloading)
// ---------------------------------------------------------------------------

export const DEFAULT_FRAME_CACHE_CAPACITY = 48;
export const DEFAULT_LOOKAHEAD_FRAME_COUNT = 4;

export interface TimelineFrameCacheKeyParams {
  projectId: string;
  revision: number;
  timeMs: number;
  maxWidth: number;
}

export function buildTimelineFrameCacheKey({
  projectId,
  revision,
  timeMs,
  maxWidth,
}: TimelineFrameCacheKeyParams): string {
  return `${projectId}:r${revision}:t${Math.max(0, Math.round(timeMs))}:w${Math.max(1, Math.round(maxWidth))}`;
}

export function buildTimelineFrameUri({
  projectId,
  revision,
  timeMs,
  maxWidth,
}: TimelineFrameCacheKeyParams): string {
  const safeTime = Math.max(0, Math.round(timeMs));
  const safeWidth = Math.max(1, Math.round(maxWidth));
  return `shitateya-media://localhost/timeline-frame/${projectId}?timeMs=${safeTime}&rev=${revision}&maxWidth=${safeWidth}`;
}

export interface LookaheadPlanParams {
  currentTimeMs: number;
  fps: number;
  totalDurationMs: number;
  isPlaying: boolean;
  rate: ShuttleRate;
  loopPlayback: boolean;
  lookaheadCount?: number;
}

/**
 * Computes an ordered list of quantized frame timestamps (ms) to preload around
 * the current playhead. Always begins with the current quantized frame, followed
 * by upcoming frames in the active playback direction (or +/- 1 frame when paused).
 */
export function planLookaheadFrameTimesMs({
  currentTimeMs,
  fps,
  totalDurationMs,
  isPlaying,
  rate,
  loopPlayback,
  lookaheadCount = DEFAULT_LOOKAHEAD_FRAME_COUNT,
}: LookaheadPlanParams): number[] {
  const safeTotal = Math.max(0, Math.round(totalDurationMs));
  const safeFps = Math.max(1, Math.round(fps || 30));
  const safeCount = Math.max(0, Math.min(24, Math.floor(lookaheadCount)));

  const clampedCurrent = Math.max(0, Math.min(safeTotal, currentTimeMs));
  const currentQuantized = Math.min(
    safeTotal,
    quantizePreviewFrameTimeMs(clampedCurrent, safeFps, isPlaying, rate),
  );

  const ordered: number[] = [currentQuantized];
  const seen = new Set<number>(ordered);

  if (safeTotal <= 0 || safeCount === 0) {
    return ordered;
  }

  const pushUnique = (rawMs: number) => {
    let resolved = rawMs;
    if (resolved > safeTotal) {
      if (!loopPlayback) return;
      resolved = resolved % safeTotal;
    } else if (resolved < 0) {
      if (!loopPlayback) return;
      resolved = ((resolved % safeTotal) + safeTotal) % safeTotal;
    }
    const quantized = Math.min(
      safeTotal,
      quantizePreviewFrameTimeMs(resolved, safeFps, isPlaying, rate),
    );
    if (!seen.has(quantized)) {
      seen.add(quantized);
      ordered.push(quantized);
    }
  };

  if (isPlaying && rate !== 0) {
    const strideMs = computePreviewFrameThrottleMs(true, rate);
    const direction = rate < 0 ? -1 : 1;
    for (let step = 1; step <= safeCount; step += 1) {
      pushUnique(currentQuantized + direction * step * strideMs);
    }
    return ordered;
  }

  // Paused / scrubbing: prefetch immediate forward and backward frame neighbors for instant stepping
  const frameStepMs = 1000 / safeFps;
  const forwardSteps = Math.max(1, Math.ceil(safeCount / 2));
  const backwardSteps = Math.max(0, safeCount - forwardSteps);
  for (let step = 1; step <= forwardSteps; step += 1) {
    pushUnique(clampedCurrent + step * frameStepMs);
  }
  for (let step = 1; step <= backwardSteps; step += 1) {
    pushUnique(clampedCurrent - step * frameStepMs);
  }
  return ordered;
}

export interface FrameCacheStats {
  size: number;
  capacity: number;
  hits: number;
  misses: number;
  evictions: number;
  hitRate: number;
}

export interface FrameCacheSetResult<T> {
  evictedKey: string | null;
  evictedValue: T | undefined;
}

/**
 * Bounded LRU ring cache for decoded timeline preview frames.
 * Uses Map insertion order for O(1) hit promotion and oldest-entry eviction.
 */
export class FrameLruCache<T = string> {
  private readonly maxEntries: number;
  private readonly store = new Map<string, T>();
  private hits = 0;
  private misses = 0;
  private evictions = 0;

  constructor(capacity = DEFAULT_FRAME_CACHE_CAPACITY) {
    this.maxEntries = Math.max(1, Math.floor(capacity));
  }

  get capacity(): number {
    return this.maxEntries;
  }

  get size(): number {
    return this.store.size;
  }

  has(key: string): boolean {
    return this.store.has(key);
  }

  peek(key: string): T | undefined {
    return this.store.get(key);
  }

  get(key: string): T | undefined {
    const value = this.store.get(key);
    if (value === undefined) {
      this.misses += 1;
      return undefined;
    }
    // Promote to most-recently-used position
    this.store.delete(key);
    this.store.set(key, value);
    this.hits += 1;
    return value;
  }

  set(key: string, value: T): FrameCacheSetResult<T> {
    if (this.store.has(key)) {
      this.store.delete(key);
      this.store.set(key, value);
      return { evictedKey: null, evictedValue: undefined };
    }

    let evictedKey: string | null = null;
    let evictedValue: T | undefined;

    if (this.store.size >= this.maxEntries) {
      const oldest = this.store.keys().next();
      if (!oldest.done) {
        evictedKey = oldest.value;
        evictedValue = this.store.get(evictedKey);
        this.store.delete(evictedKey);
        this.evictions += 1;
      }
    }

    this.store.set(key, value);
    return { evictedKey, evictedValue };
  }

  delete(key: string): boolean {
    return this.store.delete(key);
  }

  prune(predicate: (key: string, value: T) => boolean): number {
    let removed = 0;
    for (const [key, value] of this.store.entries()) {
      if (predicate(key, value)) {
        this.store.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  invalidateStaleRevisions(projectId: string, keepRevision: number): number {
    const expectedPrefix = `${projectId}:r${keepRevision}:`;
    return this.prune((key) => !key.startsWith(expectedPrefix));
  }

  clear(): void {
    this.store.clear();
  }

  keys(): string[] {
    return Array.from(this.store.keys());
  }

  getStats(): FrameCacheStats {
    const lookups = this.hits + this.misses;
    return {
      size: this.store.size,
      capacity: this.maxEntries,
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
      hitRate: lookups > 0 ? this.hits / lookups : 0,
    };
  }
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
  duckingAttenuationDb: number;
  fadeGain: number;
  effectiveDb: number;
}

export interface LiveAudioMeterSnapshot {
  tracks: Record<string, TrackVuMeterReading>;
  master: StereoVuLevel;
  activeDuckingCount?: number;
  maxDuckingAttenuationDb?: number;
}

export interface TrackDuckingEvaluation {
  active: boolean;
  attenuationDb: number;
  linearGain: number;
  appliedRuleIds: string[];
}

export interface TrackAudioMixEvaluation {
  trackId: string;
  trackKind: TimelineTrackDto_Serialize["kind"];
  audible: boolean;
  excludedByPreset: boolean;
  muted: boolean;
  solo: boolean;
  activeClipId: string | null;
  activeClipName: string | null;
  activeClipSourcePath: string | null;
  activeClipSourceInMs: number;
  clipElapsedMs: number;
  clipDurationMs: number;
  trackVolumeDb: number;
  clipVolumeDb: number;
  ducking: TrackDuckingEvaluation;
  fadeInMs: number;
  fadeOutMs: number;
  fadeEnvelope: number;
  fadeAttenuationDb: number;
  pan: number;
  panGains: { left: number; right: number };
  effectiveLinearGain: number;
  effectiveDb: number;
  leftLinearGain: number;
  rightLinearGain: number;
}

export interface TimelineAudioMixEvaluation {
  playheadMs: number;
  mixPreset: AudioMixPresetDto;
  masterVolumeDb: number;
  masterMuted: boolean;
  masterLinearGain: number;
  tracks: Record<string, TrackAudioMixEvaluation>;
  activeDuckingCount: number;
  maxDuckingAttenuationDb: number;
}

export function resolveEffectiveTrackVolumeDb(
  track: TimelineTrackDto_Serialize,
  mixerState: AudioMixerState,
): number {
  const override = mixerState.tracks[track.id]?.volumeDb;
  if (typeof override === "number") {
    return clampMixerDb(override);
  }
  return clampMixerDb(track.gainDb ?? track.volumeDb ?? 0);
}

export function resolveEffectiveTrackPan(
  trackId: string,
  mixerState: AudioMixerState,
  fallbackPan?: number | null,
): number {
  const override = mixerState.tracks[trackId]?.pan;
  if (typeof override === "number") {
    return clampPan(override);
  }
  return clampPan(fallbackPan ?? 0);
}

export function resolveClipAudioFade(
  clipId: string,
  mixerState: AudioMixerState,
  fallbackFade?: { fadeInMs?: number | null; fadeOutMs?: number | null },
): ClipAudioFadeSpec {
  const override = mixerState.clipFades[clipId];
  if (override) {
    return override;
  }
  return {
    fadeInMs: clampFadeMs(fallbackFade?.fadeInMs ?? 0),
    fadeOutMs: clampFadeMs(fallbackFade?.fadeOutMs ?? 0),
  };
}

function findActiveAudioClipAtMs(
  clips: TimelineClipDto_Serialize[],
  playheadMs: number,
): TimelineClipDto_Serialize | undefined {
  // Prefer a clip strictly covering [startMs, endMs) so abutting clips transition cleanly at boundary
  const halfOpen = clips.find(
    (clip) =>
      !clip.muted &&
      clip.durationMs > 0 &&
      playheadMs >= clip.startMs &&
      playheadMs < clip.startMs + clip.durationMs,
  );
  if (halfOpen) return halfOpen;
  return clips.find(
    (clip) =>
      !clip.muted &&
      clip.durationMs > 0 &&
      playheadMs >= clip.startMs &&
      playheadMs <= clip.startMs + clip.durationMs,
  );
}

function computeTriggerEnvelopeFactor(
  clip: TimelineClipDto_Serialize,
  timeMs: number,
  attackMs: number,
  releaseMs: number,
): number {
  if (clip.muted || clip.durationMs <= 0) return 0;
  const clipStart = clip.startMs;
  const clipEnd = clip.startMs + clip.durationMs;
  const safeAttack = Math.max(0, attackMs);
  const safeRelease = Math.max(0, releaseMs);

  if (timeMs < clipStart) return 0;

  if (timeMs <= clipEnd) {
    const elapsed = timeMs - clipStart;
    if (safeAttack <= 0 || elapsed >= safeAttack) {
      return 1;
    }
    return Math.max(0, Math.min(1, elapsed / safeAttack));
  }

  if (safeRelease <= 0) return 0;
  const afterEnd = timeMs - clipEnd;
  if (afterEnd >= safeRelease) return 0;

  const peakFactor = safeAttack > 0 ? Math.min(1, clip.durationMs / safeAttack) : 1;
  return Math.max(0, Math.min(1, peakFactor * (1 - afterEnd / safeRelease)));
}

/**
 * Pure real-time ducking evaluator with attack/release envelope shaping and mix-preset awareness.
 * In `music_only` mode (or when the trigger track is muted/excluded), ducking does not engage.
 */
export function evaluateTrackDuckingAtMs(
  targetTrackId: string,
  timeMs: number,
  tracks: TimelineTrackDto_Serialize[],
  rules: DuckingRuleDto[],
  mixPreset: AudioMixPresetDto,
): TrackDuckingEvaluation {
  if (mixPreset === "music_only") {
    return {
      active: false,
      attenuationDb: 0,
      linearGain: 1,
      appliedRuleIds: [],
    };
  }

  let deepestAttenuationDb = 0;
  const appliedRuleIds: string[] = [];

  for (const rule of rules) {
    if (!rule.enabled || rule.targetTrackId !== targetTrackId) {
      continue;
    }
    const triggerTrack = tracks.find((item) => item.id === rule.triggerTrackId);
    if (
      !triggerTrack ||
      triggerTrack.muted ||
      isTrackExcludedByMixPreset(triggerTrack, mixPreset)
    ) {
      continue;
    }

    let maxTriggerFactor = 0;
    for (const clip of triggerTrack.clips) {
      const factor = computeTriggerEnvelopeFactor(clip, timeMs, rule.attackMs, rule.releaseMs);
      if (factor > maxTriggerFactor) {
        maxTriggerFactor = factor;
      }
    }

    if (maxTriggerFactor <= 0) {
      continue;
    }

    const targetAttenuationDb = Math.max(MIN_MIXER_DB, Math.min(0, rule.attenuationDb ?? -12));
    const currentAttenuationDb = Math.round(targetAttenuationDb * maxTriggerFactor * 100) / 100;
    if (currentAttenuationDb < -0.05) {
      appliedRuleIds.push(rule.id);
      if (currentAttenuationDb < deepestAttenuationDb) {
        deepestAttenuationDb = currentAttenuationDb;
      }
    }
  }

  if (deepestAttenuationDb >= -0.05) {
    return {
      active: false,
      attenuationDb: 0,
      linearGain: 1,
      appliedRuleIds: [],
    };
  }

  const clampedAttDb = Math.max(MIN_MIXER_DB, Math.min(0, deepestAttenuationDb));
  const linearGain = clampedAttDb <= MIN_MIXER_DB ? 0 : 10 ** (clampedAttDb / 20);
  return {
    active: true,
    attenuationDb: Math.round(clampedAttDb * 10) / 10,
    linearGain,
    appliedRuleIds,
  };
}

/**
 * Pure multi-track audio mix evaluator at a given playhead timestamp.
 * Computes exact per-track gain, clip gain, ducking dB reduction, fade IN/OUT envelope,
 * stereo pan law, mute/solo/mix-preset audibility, and master bus gain.
 */
export function evaluateTimelineAudioMixAtMs(params: {
  timeline: TimelineSnapshotDto_Serialize;
  playheadMs: number;
  mixerState: AudioMixerState;
}): TimelineAudioMixEvaluation {
  const { timeline, playheadMs, mixerState } = params;
  const trackEvals: Record<string, TrackAudioMixEvaluation> = {};
  let activeDuckingCount = 0;
  let maxDuckingAttenuationDb = 0;

  for (const track of timeline.tracks) {
    if (!isAudioTrackKind(track.kind)) continue;

    const excludedByPreset = isTrackExcludedByMixPreset(track, timeline.activeMixPreset);
    const audible = isAudioTrackAudible(track, timeline.tracks, timeline.activeMixPreset);
    const trackVolumeDb = resolveEffectiveTrackVolumeDb(track, mixerState);
    const trackLinearGain = dbToLinearGain(trackVolumeDb);
    const pan = resolveEffectiveTrackPan(track.id, mixerState, track.pan);
    const panGains = computeStereoPanGains(pan);
    const ducking = evaluateTrackDuckingAtMs(
      track.id,
      playheadMs,
      timeline.tracks,
      timeline.duckingRules,
      timeline.activeMixPreset,
    );

    const activeClip = findActiveAudioClipAtMs(track.clips, playheadMs);
    if (audible && activeClip && ducking.active) {
      activeDuckingCount += 1;
      if (ducking.attenuationDb < maxDuckingAttenuationDb) {
        maxDuckingAttenuationDb = ducking.attenuationDb;
      }
    }

    if (!activeClip) {
      trackEvals[track.id] = {
        trackId: track.id,
        trackKind: track.kind,
        audible,
        excludedByPreset,
        muted: track.muted,
        solo: track.solo,
        activeClipId: null,
        activeClipName: null,
        activeClipSourcePath: null,
        activeClipSourceInMs: 0,
        clipElapsedMs: 0,
        clipDurationMs: 0,
        trackVolumeDb,
        clipVolumeDb: 0,
        ducking,
        fadeInMs: 0,
        fadeOutMs: 0,
        fadeEnvelope: 0,
        fadeAttenuationDb: MIN_MIXER_DB,
        pan,
        panGains,
        effectiveLinearGain: 0,
        effectiveDb: MIN_MIXER_DB,
        leftLinearGain: 0,
        rightLinearGain: 0,
      };
      continue;
    }

    const clipElapsedMs = Math.max(0, playheadMs - activeClip.startMs);
    const clipVolumeDb = clampMixerDb(activeClip.audioGainDb ?? activeClip.volumeDb ?? 0);
    const clipLinearGain = dbToLinearGain(clipVolumeDb);
    const fadeSpec = resolveClipAudioFade(activeClip.id, mixerState, activeClip);
    const fadeEnvelope = computeClipFadeEnvelope(
      clipElapsedMs,
      activeClip.durationMs,
      fadeSpec.fadeInMs,
      fadeSpec.fadeOutMs,
    );
    const fadeAttenuationDb = fadeEnvelope <= 0 ? MIN_MIXER_DB : linearToDb(fadeEnvelope);

    const effectiveLinearGain =
      audible && trackLinearGain > 0
        ? trackLinearGain * clipLinearGain * ducking.linearGain * fadeEnvelope
        : 0;
    const effectiveDb = effectiveLinearGain <= 0 ? MIN_MIXER_DB : linearToDb(effectiveLinearGain);

    trackEvals[track.id] = {
      trackId: track.id,
      trackKind: track.kind,
      audible,
      excludedByPreset,
      muted: track.muted,
      solo: track.solo,
      activeClipId: activeClip.id,
      activeClipName: activeClip.name,
      activeClipSourcePath: activeClip.sourcePath,
      activeClipSourceInMs: activeClip.sourceInMs,
      clipElapsedMs,
      clipDurationMs: activeClip.durationMs,
      trackVolumeDb,
      clipVolumeDb,
      ducking,
      fadeInMs: fadeSpec.fadeInMs,
      fadeOutMs: fadeSpec.fadeOutMs,
      fadeEnvelope,
      fadeAttenuationDb,
      pan,
      panGains,
      effectiveLinearGain,
      effectiveDb,
      leftLinearGain: effectiveLinearGain * panGains.left,
      rightLinearGain: effectiveLinearGain * panGains.right,
    };
  }

  const masterVolumeDb = clampMixerDb(mixerState.masterVolumeDb);
  const masterLinearGain = mixerState.masterMuted ? 0 : dbToLinearGain(masterVolumeDb);

  return {
    playheadMs,
    mixPreset: timeline.activeMixPreset,
    masterVolumeDb,
    masterMuted: mixerState.masterMuted,
    masterLinearGain,
    tracks: trackEvals,
    activeDuckingCount,
    maxDuckingAttenuationDb,
  };
}

export function computeLiveAudioMeters(params: {
  timeline: TimelineSnapshotDto_Serialize;
  mediaAssets: MediaAssetDto_Serialize[];
  playheadMs: number;
  isPlaying: boolean;
  mixerState: AudioMixerState;
}): LiveAudioMeterSnapshot {
  const { timeline, mediaAssets, playheadMs, isPlaying, mixerState } = params;
  const evaluation = evaluateTimelineAudioMixAtMs({ timeline, playheadMs, mixerState });
  const trackReadings: Record<string, TrackVuMeterReading> = {};

  let masterLeftLinear = 0;
  let masterRightLinear = 0;

  const activityScale = isPlaying ? 1 : 0.45;

  for (const track of timeline.tracks) {
    if (!isAudioTrackKind(track.kind)) continue;

    const evalTrack = evaluation.tracks[track.id];
    if (!evalTrack) continue;

    const activeClip = evalTrack.activeClipId
      ? track.clips.find((clip) => clip.id === evalTrack.activeClipId)
      : undefined;

    if (!evalTrack.audible || !activeClip || evalTrack.effectiveLinearGain <= 0) {
      trackReadings[track.id] = {
        trackId: track.id,
        left: 0,
        right: 0,
        peakDb: MIN_MIXER_DB,
        clipping: false,
        audible: evalTrack.audible,
        ducked: evalTrack.ducking.active,
        duckingAttenuationDb: evalTrack.ducking.attenuationDb,
        fadeGain: evalTrack.fadeEnvelope,
        effectiveDb: evalTrack.trackVolumeDb,
      };
      continue;
    }

    const asset = mediaAssets.find((item) => item.path === activeClip.sourcePath);
    const waveformPeak = sampleClipWaveformPeak(activeClip, asset, playheadMs);

    // Subtle stereo spread when panned near center so L/R meters feel natural without distortion
    const stereoDecorrelation = Math.abs(evalTrack.pan) < 0.05 ? 0.96 : 1;
    const leftLinear = waveformPeak * evalTrack.leftLinearGain * activityScale;
    const rightLinear =
      waveformPeak * evalTrack.rightLinearGain * activityScale * stereoDecorrelation;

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
      audible: evalTrack.audible,
      ducked: evalTrack.ducking.active,
      duckingAttenuationDb: evalTrack.ducking.attenuationDb,
      fadeGain: evalTrack.fadeEnvelope,
      effectiveDb: evalTrack.effectiveDb,
    };
  }

  const finalLeftLinear = masterLeftLinear * evaluation.masterLinearGain;
  const finalRightLinear = masterRightLinear * evaluation.masterLinearGain;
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
    activeDuckingCount: evaluation.activeDuckingCount,
    maxDuckingAttenuationDb: evaluation.maxDuckingAttenuationDb,
  };
}

// ---------------------------------------------------------------------------
// Web Audio API Real-Time Mixing Engine (Safe Fallback When Unavailable)
// ---------------------------------------------------------------------------

export type WebAudioEngineMode = "web_audio" | "fallback";

export interface WebAudioEngineStatus {
  mode: WebAudioEngineMode;
  state: "running" | "suspended" | "closed" | "interrupted" | "unavailable";
  activeSourceCount: number;
  decodedAssetCount: number;
}

export interface TimelineWebAudioSyncParams {
  evaluation: TimelineAudioMixEvaluation;
  isPlaying: boolean;
  rate: ShuttleRate;
}

export interface TimelineWebAudioEngine {
  resume: () => Promise<void>;
  suspend: () => Promise<void>;
  sync: (params: TimelineWebAudioSyncParams) => void;
  getStatus: () => WebAudioEngineStatus;
  dispose: () => void;
}

interface TrackAudioNodeStrip {
  gainNode: GainNode;
  pannerNode: StereoPannerNode | null;
  activeSource: AudioBufferSourceNode | null;
  activeClipId: string | null;
  activeSourcePath: string | null;
  startedAtContextSec: number;
  startedAtOffsetSec: number;
  lastRate: number;
}

function isFetchableAudioSourceUrl(sourcePath: string | null): sourcePath is string {
  if (!sourcePath) return false;
  return /^(blob:|data:audio\/|https?:\/\/|shitateya-media:\/\/)/i.test(sourcePath);
}

function applyAudioParamSmooth(param: AudioParam, value: number, now: number): void {
  const safeVal = Number.isFinite(value) ? value : 0;
  if (typeof param.setTargetAtTime === "function") {
    param.setTargetAtTime(safeVal, now, 0.015);
  } else {
    param.value = safeVal;
  }
}

function resolveGlobalAudioContextCtor(): (new () => AudioContext) | null {
  if (typeof globalThis === "undefined") return null;
  const g = globalThis as unknown as {
    AudioContext?: new () => AudioContext;
    webkitAudioContext?: new () => AudioContext;
  };
  return g.AudioContext ?? g.webkitAudioContext ?? null;
}

export function createTimelineWebAudioEngine(options?: {
  createAudioContext?: () => AudioContext | null;
}): TimelineWebAudioEngine {
  let ctx: AudioContext | null = null;
  let masterGain: GainNode | null = null;
  let limiter: DynamicsCompressorNode | null = null;
  let mode: WebAudioEngineMode = "fallback";
  let initialized = false;
  let disposed = false;

  const trackStrips = new Map<string, TrackAudioNodeStrip>();
  const decodedBuffers = new Map<string, AudioBuffer>();
  const pendingDecodes = new Set<string>();
  const failedSources = new Set<string>();

  const ensureInitialized = (): boolean => {
    if (disposed) return false;
    if (initialized) return mode === "web_audio" && ctx !== null;
    initialized = true;

    try {
      const created = options?.createAudioContext
        ? options.createAudioContext()
        : (() => {
            const Ctor = resolveGlobalAudioContextCtor();
            return Ctor ? new Ctor() : null;
          })();

      if (!created) {
        mode = "fallback";
        return false;
      }

      ctx = created;
      masterGain = ctx.createGain();
      masterGain.gain.value = 1;

      if (typeof ctx.createDynamicsCompressor === "function") {
        limiter = ctx.createDynamicsCompressor();
        limiter.threshold.value = -1;
        limiter.knee.value = 6;
        limiter.ratio.value = 12;
        limiter.attack.value = 0.003;
        limiter.release.value = 0.15;
        masterGain.connect(limiter);
        limiter.connect(ctx.destination);
      } else {
        masterGain.connect(ctx.destination);
      }

      mode = "web_audio";
      return true;
    } catch {
      ctx = null;
      masterGain = null;
      limiter = null;
      mode = "fallback";
      return false;
    }
  };

  const ensureTrackStrip = (trackId: string): TrackAudioNodeStrip | null => {
    if (!ctx || !masterGain) return null;
    const existing = trackStrips.get(trackId);
    if (existing) return existing;

    const gainNode = ctx.createGain();
    gainNode.gain.value = 0;

    let pannerNode: StereoPannerNode | null = null;
    if (typeof ctx.createStereoPanner === "function") {
      try {
        pannerNode = ctx.createStereoPanner();
        pannerNode.pan.value = 0;
        gainNode.connect(pannerNode);
        pannerNode.connect(masterGain);
      } catch {
        pannerNode = null;
        gainNode.connect(masterGain);
      }
    } else {
      gainNode.connect(masterGain);
    }

    const strip: TrackAudioNodeStrip = {
      gainNode,
      pannerNode,
      activeSource: null,
      activeClipId: null,
      activeSourcePath: null,
      startedAtContextSec: 0,
      startedAtOffsetSec: 0,
      lastRate: 1,
    };
    trackStrips.set(trackId, strip);
    return strip;
  };

  const stopStripSource = (strip: TrackAudioNodeStrip): void => {
    if (!strip.activeSource) return;
    try {
      strip.activeSource.stop();
      strip.activeSource.disconnect();
    } catch {
      // Source may already be stopped
    }
    strip.activeSource = null;
    strip.activeClipId = null;
    strip.activeSourcePath = null;
  };

  const requestDecodeAudio = (sourcePath: string): void => {
    if (
      !ctx ||
      disposed ||
      decodedBuffers.has(sourcePath) ||
      pendingDecodes.has(sourcePath) ||
      failedSources.has(sourcePath) ||
      typeof fetch !== "function"
    ) {
      return;
    }
    pendingDecodes.add(sourcePath);
    const localCtx = ctx;
    void fetch(sourcePath)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.arrayBuffer();
      })
      .then((raw) => localCtx.decodeAudioData(raw.slice(0)))
      .then((decoded) => {
        if (!disposed) {
          if (decodedBuffers.size >= 24) {
            const oldestKey = decodedBuffers.keys().next();
            if (!oldestKey.done) decodedBuffers.delete(oldestKey.value);
          }
          decodedBuffers.set(sourcePath, decoded);
        }
      })
      .catch(() => {
        failedSources.add(sourcePath);
      })
      .finally(() => {
        pendingDecodes.delete(sourcePath);
      });
  };

  return {
    async resume(): Promise<void> {
      if (!ensureInitialized() || !ctx) return;
      if (ctx.state === "suspended" && typeof ctx.resume === "function") {
        try {
          await ctx.resume();
        } catch {
          // Ignore browser autoplay rejection; fallback metering continues uninterrupted
        }
      }
    },

    async suspend(): Promise<void> {
      for (const strip of trackStrips.values()) {
        stopStripSource(strip);
      }
      if (!ctx || disposed) return;
      if (ctx.state === "running" && typeof ctx.suspend === "function") {
        try {
          await ctx.suspend();
        } catch {
          // Safe ignore
        }
      }
    },

    sync({ evaluation, isPlaying, rate }: TimelineWebAudioSyncParams): void {
      if (!ensureInitialized() || !ctx || !masterGain) return;
      const now = ctx.currentTime ?? 0;
      const forwardAudible = isPlaying && rate > 0 && !evaluation.masterMuted;

      applyAudioParamSmooth(masterGain.gain, forwardAudible ? evaluation.masterLinearGain : 0, now);

      for (const [trackId, trackEval] of Object.entries(evaluation.tracks)) {
        const strip = ensureTrackStrip(trackId);
        if (!strip) continue;

        applyAudioParamSmooth(
          strip.gainNode.gain,
          forwardAudible ? trackEval.effectiveLinearGain : 0,
          now,
        );
        if (strip.pannerNode) {
          applyAudioParamSmooth(strip.pannerNode.pan, trackEval.pan, now);
        }

        const sourcePath = trackEval.activeClipSourcePath;
        if (!forwardAudible || !trackEval.audible || !trackEval.activeClipId || !sourcePath) {
          stopStripSource(strip);
          continue;
        }

        if (!isFetchableAudioSourceUrl(sourcePath)) {
          stopStripSource(strip);
          continue;
        }

        const buffer = decodedBuffers.get(sourcePath);
        if (!buffer) {
          requestDecodeAudio(sourcePath);
          stopStripSource(strip);
          continue;
        }

        const desiredOffsetSec = Math.max(
          0,
          (trackEval.activeClipSourceInMs + trackEval.clipElapsedMs) / 1000,
        );
        if (desiredOffsetSec >= buffer.duration) {
          stopStripSource(strip);
          continue;
        }

        const expectedPlayingSec =
          strip.startedAtOffsetSec + (now - strip.startedAtContextSec) * strip.lastRate;
        const needsRestart =
          !strip.activeSource ||
          strip.activeClipId !== trackEval.activeClipId ||
          strip.activeSourcePath !== sourcePath ||
          Math.abs(expectedPlayingSec - desiredOffsetSec) > 0.14;

        if (needsRestart) {
          stopStripSource(strip);
          try {
            const src = ctx.createBufferSource();
            src.buffer = buffer;
            src.playbackRate.value = Math.max(0.25, Math.min(4, Math.abs(rate)));
            src.connect(strip.gainNode);
            const remainingClipSec = Math.max(
              0.02,
              (trackEval.clipDurationMs - trackEval.clipElapsedMs) / 1000,
            );
            src.start(now, desiredOffsetSec, remainingClipSec);
            strip.activeSource = src;
            strip.activeClipId = trackEval.activeClipId;
            strip.activeSourcePath = sourcePath;
            strip.startedAtContextSec = now;
            strip.startedAtOffsetSec = desiredOffsetSec;
            strip.lastRate = rate;
          } catch {
            stopStripSource(strip);
          }
        } else if (strip.activeSource && strip.lastRate !== rate) {
          strip.activeSource.playbackRate.value = Math.max(0.25, Math.min(4, Math.abs(rate)));
          strip.startedAtOffsetSec = desiredOffsetSec;
          strip.startedAtContextSec = now;
          strip.lastRate = rate;
        }
      }

      // Stop sources for tracks removed from timeline
      for (const [trackId, strip] of trackStrips.entries()) {
        if (!(trackId in evaluation.tracks)) {
          stopStripSource(strip);
        }
      }
    },

    getStatus(): WebAudioEngineStatus {
      let activeSourceCount = 0;
      for (const strip of trackStrips.values()) {
        if (strip.activeSource) activeSourceCount += 1;
      }
      if (mode !== "web_audio" || !ctx) {
        return {
          mode: "fallback",
          state: "unavailable",
          activeSourceCount: 0,
          decodedAssetCount: decodedBuffers.size,
        };
      }
      return {
        mode: "web_audio",
        state: ctx.state,
        activeSourceCount,
        decodedAssetCount: decodedBuffers.size,
      };
    },

    dispose(): void {
      disposed = true;
      for (const strip of trackStrips.values()) {
        stopStripSource(strip);
        try {
          strip.gainNode.disconnect();
          strip.pannerNode?.disconnect();
        } catch {
          // Ignore disconnect errors on shutdown
        }
      }
      trackStrips.clear();
      decodedBuffers.clear();
      pendingDecodes.clear();
      failedSources.clear();
      try {
        masterGain?.disconnect();
        limiter?.disconnect();
        if (ctx && typeof ctx.close === "function" && ctx.state !== "closed") {
          void ctx.close();
        }
      } catch {
        // Safe cleanup
      }
      ctx = null;
      masterGain = null;
      limiter = null;
      mode = "fallback";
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
