import { useSyncExternalStore } from "react";
import { resolveMediaUrl } from "../../app/mediaUrl";
import {
  buildDeterministicWaveform,
  frameCountForDurationMs,
  frameCountForDurationMsRational,
  frameIndexForTimeMs,
  frameIndexForTimeMsRational,
  isTrackExcludedByMixPreset,
  type RationalFpsSpec,
  resolveRationalFps,
  timeMsForFrameIndexRational,
} from "../../app/timecode";
import type {
  AudioMixPresetDto,
  DuckingRuleDto,
  MediaAssetDto_Serialize,
  StyledTransitionSpecDto_Serialize,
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

export function computePreviewFrameThrottleMs(
  isPlaying: boolean,
  rate: ShuttleRate,
  fps = 30,
): number {
  const safeFps = Math.max(24, Math.round(fps || 30));
  const frameIntervalMs = Math.max(16, Math.floor(1000 / safeFps));
  if (!isPlaying) return 33;
  const speed = Math.abs(rate);
  if (speed <= 0) return 33;
  // Never cap playback below timeline frame rate (removes legacy 15fps/66ms cap).
  return frameIntervalMs;
}

export function quantizePreviewFrameTimeMs(
  timeMs: number,
  fps: number,
  isPlaying: boolean,
  _rate: ShuttleRate,
): number {
  const safeFps = Math.max(1, Math.round(fps || 30));
  const clamped = Math.max(0, timeMs);
  const frameStep = 1000 / safeFps;
  if (!isPlaying) {
    return Math.round(Math.round((clamped * safeFps) / 1000) * frameStep);
  }
  return Math.round(Math.floor((clamped * safeFps) / 1000 + 1e-6) * frameStep);
}

export interface MonotonicPlaybackClockParams {
  readonly anchorPlayheadMs: number;
  readonly anchorWallMs: number;
  readonly nowWallMs: number;
  readonly rate: ShuttleRate;
  readonly totalDurationMs: number;
  readonly loopPlayback: boolean;
}

/**
 * Computes exact real-time playhead position from a monotonic wall/audio clock anchor
 * so a 44,000 ms timeline finishes in exact 44,000 ms without per-frame delta drift.
 */
export function evaluateMonotonicPlaybackMs({
  anchorPlayheadMs,
  anchorWallMs,
  nowWallMs,
  rate,
  totalDurationMs,
  loopPlayback,
}: MonotonicPlaybackClockParams): AdvancePlayheadResult {
  const safeTotal = Math.max(0, totalDurationMs);
  const clampedAnchor = Math.max(0, Math.min(safeTotal, anchorPlayheadMs));
  if (safeTotal <= 0 || rate === 0) {
    return {
      nextMs: clampedAnchor,
      reachedBoundary: safeTotal <= 0,
      shouldStop: safeTotal <= 0,
    };
  }
  const elapsedWallMs = Math.max(0, nowWallMs - anchorWallMs);
  const rawNext = clampedAnchor + elapsedWallMs * rate;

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
  frameIndex?: number;
  format?: "png" | "jpeg";
  quality?: number;
}

export function buildTimelineFrameCacheKey({
  projectId,
  revision,
  timeMs,
  maxWidth,
  frameIndex,
}: TimelineFrameCacheKeyParams): string {
  const framePart =
    frameIndex !== undefined && Number.isFinite(frameIndex)
      ? `:f${Math.max(0, Math.floor(frameIndex))}`
      : "";
  return `${projectId}:r${revision}:t${Math.max(0, Math.round(timeMs))}${framePart}:w${Math.max(1, Math.round(maxWidth))}`;
}

export const UNIFIED_AUDIO_SAMPLE_RATE = 48_000;
export const UNIFIED_AUDIO_CHANNELS = 2;
export const UNIFIED_AUDIO_CHUNK_FRAMES = 2_048;
export const UNIFIED_AUDIO_LOOKAHEAD_CHUNKS = 6;
const AUDIO_CHUNK_HEADER_BYTES = 32;
const AUDIO_CHUNK_FLAG_CLIPPING = 1 << 0;
const AUDIO_CHUNK_FLAG_HAS_AUDIO = 1 << 1;

export interface TimelineAudioChunkUriParams {
  projectId: string;
  revision: number;
  startFrame: number;
  frames?: number;
  mixPreset?: AudioMixPresetDto;
}

export function buildTimelineAudioChunkUri({
  projectId,
  revision,
  startFrame,
  frames = UNIFIED_AUDIO_CHUNK_FRAMES,
  mixPreset,
}: TimelineAudioChunkUriParams): string {
  const safeStart = Math.max(0, Math.floor(startFrame));
  const safeFrames = Math.max(1, Math.floor(frames));
  const presetParam = mixPreset ? `&preset=${mixPreset}` : "";
  return resolveMediaUrl(
    `shitateya-media://localhost/timeline-audio/${projectId}?startFrame=${safeStart}&frames=${safeFrames}&rev=${revision}${presetParam}`,
  );
}

export interface DecodedAudioChunkPacket {
  sampleRate: number;
  channels: number;
  frameCount: number;
  masterPeakLeft: number;
  masterPeakRight: number;
  masterClipping: boolean;
  hasAudioOutput: boolean;
  revision: number;
  left: Float32Array<ArrayBuffer>;
  right: Float32Array<ArrayBuffer>;
}

/**
 * Parses the compact `SHAU` binary packet returned by the unified Rust audio engine
 * (32-byte little-endian header + interleaved 48 kHz stereo f32le PCM).
 */
export function parseTimelineAudioChunkBinary(buffer: ArrayBuffer): DecodedAudioChunkPacket | null {
  if (buffer.byteLength < AUDIO_CHUNK_HEADER_BYTES) {
    return null;
  }
  const view = new DataView(buffer);
  if (
    view.getUint8(0) !== 0x53 || // 'S'
    view.getUint8(1) !== 0x48 || // 'H'
    view.getUint8(2) !== 0x41 || // 'A'
    view.getUint8(3) !== 0x55 // 'U'
  ) {
    return null;
  }

  const sampleRate = view.getUint32(4, true);
  const channels = view.getUint32(8, true);
  const frameCount = view.getUint32(12, true);
  const masterPeakLeft = view.getFloat32(16, true);
  const masterPeakRight = view.getFloat32(20, true);
  const flags = view.getUint32(24, true);
  const revision = view.getUint32(28, true);

  if (channels < 1 || sampleRate < 8_000) {
    return null;
  }
  const expectedPayloadBytes = frameCount * channels * 4;
  if (buffer.byteLength < AUDIO_CHUNK_HEADER_BYTES + expectedPayloadBytes) {
    return null;
  }

  const left = new Float32Array(new ArrayBuffer(frameCount * 4));
  const right = new Float32Array(new ArrayBuffer(frameCount * 4));
  let byteOffset = AUDIO_CHUNK_HEADER_BYTES;
  for (let i = 0; i < frameCount; i += 1) {
    const l = view.getFloat32(byteOffset, true);
    const r = channels >= 2 ? view.getFloat32(byteOffset + 4, true) : l;
    left[i] = l;
    right[i] = r;
    byteOffset += channels * 4;
  }

  return {
    sampleRate,
    channels,
    frameCount,
    masterPeakLeft,
    masterPeakRight,
    masterClipping: (flags & AUDIO_CHUNK_FLAG_CLIPPING) !== 0,
    hasAudioOutput: (flags & AUDIO_CHUNK_FLAG_HAS_AUDIO) !== 0,
    revision,
    left,
    right,
  };
}

export function buildTimelineFrameUri({
  projectId,
  revision,
  timeMs,
  maxWidth,
  frameIndex,
  format,
  quality,
}: TimelineFrameCacheKeyParams): string {
  const safeTime = Math.max(0, Math.round(timeMs));
  const safeWidth = Math.max(1, Math.round(maxWidth));
  const frameParam =
    frameIndex !== undefined && Number.isFinite(frameIndex)
      ? `&frameIndex=${Math.max(0, Math.floor(frameIndex))}`
      : "";
  const formatParam = format ? `&format=${format}` : "";
  const qualityParam =
    format === "jpeg" && quality !== undefined && Number.isFinite(quality)
      ? `&quality=${Math.max(10, Math.min(95, Math.round(quality)))}`
      : "";
  return resolveMediaUrl(
    `shitateya-media://localhost/timeline-frame/${projectId}?timeMs=${safeTime}${frameParam}&rev=${revision}&maxWidth=${safeWidth}${formatParam}${qualityParam}`,
  );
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
    const frameStepMs = 1000 / safeFps;
    const direction = rate < 0 ? -1 : 1;
    const stepMultiplier = Math.max(1, Math.round(Math.abs(rate)));
    for (let step = 1; step <= safeCount; step += 1) {
      pushUnique(currentQuantized + direction * step * stepMultiplier * frameStepMs);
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
  return {
    left: Math.max(0, Math.min(1, 1 - clamped)),
    right: Math.max(0, Math.min(1, 1 + clamped)),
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

export interface ActiveAudioClipMixEvaluation {
  clipId: string;
  clipName: string;
  sourcePath: string;
  sourceInMs: number;
  clipElapsedMs: number;
  clipDurationMs: number;
  speed: number;
  clipVolumeDb: number;
  fadeInMs: number;
  fadeOutMs: number;
  fadeEnvelope: number;
  fadeAttenuationDb: number;
  effectiveLinearGain: number;
  effectiveDb: number;
  leftLinearGain: number;
  rightLinearGain: number;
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
  activeClips: ActiveAudioClipMixEvaluation[];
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

export function resolvePersistedTrackVolumeDb(track: TimelineTrackDto_Serialize): number {
  const baseVol =
    typeof track.volumeDb === "number" && Number.isFinite(track.volumeDb) ? track.volumeDb : 0;
  const extraGain =
    typeof track.gainDb === "number" && Number.isFinite(track.gainDb) ? track.gainDb : 0;
  return clampMixerDb(baseVol + extraGain);
}

export function resolveEffectiveTrackVolumeDb(
  track: TimelineTrackDto_Serialize,
  mixerState: AudioMixerState,
): number {
  const override = mixerState.tracks[track.id]?.volumeDb;
  if (typeof override === "number") {
    return clampMixerDb(override);
  }
  return resolvePersistedTrackVolumeDb(track);
}

export function resolveClipSpeedMultiplier(clip: TimelineClipDto_Serialize): number {
  let speed = 1;
  for (const eff of clip.effects ?? []) {
    if (
      eff.enabled &&
      eff.kind === "speed" &&
      typeof eff.intensity === "number" &&
      Number.isFinite(eff.intensity)
    ) {
      speed = Math.max(0.1, Math.min(8, eff.intensity));
    }
  }
  return speed;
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

function findActiveAudioClipsAtMs(
  clips: TimelineClipDto_Serialize[],
  playheadMs: number,
): TimelineClipDto_Serialize[] {
  // Collect ALL non-muted clips covering [startMs, endMs) so overlapping clips on the
  // same track all sound simultaneously (matching export amix=normalize=0).
  const halfOpen = clips.filter(
    (clip) =>
      !clip.muted &&
      clip.durationMs > 0 &&
      playheadMs >= clip.startMs &&
      playheadMs < clip.startMs + clip.durationMs,
  );
  if (halfOpen.length > 0) return halfOpen;
  return clips.filter(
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

    const overlappingClips = findActiveAudioClipsAtMs(track.clips, playheadMs);
    const activeClip = overlappingClips[0];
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
        activeClips: [],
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

    const activeClipEvals: ActiveAudioClipMixEvaluation[] = overlappingClips.map((clip) => {
      const clipElapsedMs = Math.max(0, playheadMs - clip.startMs);
      const baseClipVol =
        typeof clip.volumeDb === "number" && Number.isFinite(clip.volumeDb) ? clip.volumeDb : 0;
      const extraClipGain =
        typeof clip.audioGainDb === "number" && Number.isFinite(clip.audioGainDb)
          ? clip.audioGainDb
          : 0;
      const clipVolumeDb = clampMixerDb(baseClipVol + extraClipGain);
      const clipLinearGain = dbToLinearGain(clipVolumeDb);
      const fadeSpec = resolveClipAudioFade(clip.id, mixerState, clip);
      const fadeEnvelope = computeClipFadeEnvelope(
        clipElapsedMs,
        clip.durationMs,
        fadeSpec.fadeInMs,
        fadeSpec.fadeOutMs,
      );
      const fadeAttenuationDb = fadeEnvelope <= 0 ? MIN_MIXER_DB : linearToDb(fadeEnvelope);
      const effectiveLinearGain =
        audible && trackLinearGain > 0
          ? trackLinearGain * clipLinearGain * ducking.linearGain * fadeEnvelope
          : 0;
      const effectiveDb = effectiveLinearGain <= 0 ? MIN_MIXER_DB : linearToDb(effectiveLinearGain);
      return {
        clipId: clip.id,
        clipName: clip.name,
        sourcePath: clip.sourcePath,
        sourceInMs: clip.sourceInMs,
        clipElapsedMs,
        clipDurationMs: clip.durationMs,
        speed: resolveClipSpeedMultiplier(clip),
        clipVolumeDb,
        fadeInMs: fadeSpec.fadeInMs,
        fadeOutMs: fadeSpec.fadeOutMs,
        fadeEnvelope,
        fadeAttenuationDb,
        effectiveLinearGain,
        effectiveDb,
        leftLinearGain: effectiveLinearGain * panGains.left,
        rightLinearGain: effectiveLinearGain * panGains.right,
      };
    });

    const primary = activeClipEvals[0];

    trackEvals[track.id] = {
      trackId: track.id,
      trackKind: track.kind,
      audible,
      excludedByPreset,
      muted: track.muted,
      solo: track.solo,
      activeClipId: primary.clipId,
      activeClipName: primary.clipName,
      activeClipSourcePath: primary.sourcePath,
      activeClipSourceInMs: primary.sourceInMs,
      clipElapsedMs: primary.clipElapsedMs,
      clipDurationMs: primary.clipDurationMs,
      activeClips: activeClipEvals,
      trackVolumeDb,
      clipVolumeDb: primary.clipVolumeDb,
      ducking,
      fadeInMs: primary.fadeInMs,
      fadeOutMs: primary.fadeOutMs,
      fadeEnvelope: primary.fadeEnvelope,
      fadeAttenuationDb: primary.fadeAttenuationDb,
      pan,
      panGains,
      effectiveLinearGain: primary.effectiveLinearGain,
      effectiveDb: primary.effectiveDb,
      leftLinearGain: primary.leftLinearGain,
      rightLinearGain: primary.rightLinearGain,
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

export interface LiveEngineAudioMeter {
  peakLeft: number;
  peakRight: number;
  clipping: boolean;
  revision: number;
  active: boolean;
}

export function computeLiveAudioMeters(params: {
  timeline: TimelineSnapshotDto_Serialize;
  mediaAssets: MediaAssetDto_Serialize[];
  playheadMs: number;
  isPlaying: boolean;
  mixerState: AudioMixerState;
  liveEngineMeter?: LiveEngineAudioMeter | null;
  suppressFallbackMeter?: boolean;
}): LiveAudioMeterSnapshot {
  const {
    timeline,
    mediaAssets,
    playheadMs,
    isPlaying,
    mixerState,
    liveEngineMeter,
    suppressFallbackMeter = false,
  } = params;
  const evaluation = evaluateTimelineAudioMixAtMs({ timeline, playheadMs, mixerState });
  const trackReadings: Record<string, TrackVuMeterReading> = {};

  let masterLeftLinear = 0;
  let masterRightLinear = 0;

  const activityScale = isPlaying ? 1 : 0.45;

  for (const track of timeline.tracks) {
    if (!isAudioTrackKind(track.kind)) continue;

    const evalTrack = evaluation.tracks[track.id];
    if (!evalTrack) continue;

    if (!evalTrack.audible || evalTrack.activeClips.length === 0) {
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

    // Sum ALL overlapping active clips on the same track
    const stereoDecorrelation = Math.abs(evalTrack.pan) < 0.05 ? 0.96 : 1;
    let leftLinear = 0;
    let rightLinear = 0;
    for (const clipEval of evalTrack.activeClips) {
      if (clipEval.effectiveLinearGain <= 0) continue;
      const clipObj = track.clips.find((c) => c.id === clipEval.clipId);
      if (!clipObj) continue;
      const asset = mediaAssets.find((item) => item.path === clipObj.sourcePath);
      const waveformPeak = sampleClipWaveformPeak(clipObj, asset, playheadMs);
      leftLinear += waveformPeak * clipEval.leftLinearGain * activityScale;
      rightLinear += waveformPeak * clipEval.rightLinearGain * activityScale * stereoDecorrelation;
    }

    if (leftLinear <= 0 && rightLinear <= 0) {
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

  // When native/unified audio fails or is unavailable in desktop runtime, strictly keep
  // meters inactive (0 / -96 dB) instead of animating waveform estimates with no real sound.
  if (suppressFallbackMeter && !(liveEngineMeter?.active && isPlaying)) {
    const zeroTracks: Record<string, TrackVuMeterReading> = {};
    for (const [trackId, reading] of Object.entries(trackReadings)) {
      zeroTracks[trackId] = {
        ...reading,
        left: 0,
        right: 0,
        peakDb: MIN_MIXER_DB,
        clipping: false,
      };
    }
    return {
      tracks: zeroTracks,
      master: {
        left: 0,
        right: 0,
        peakDb: MIN_MIXER_DB,
        clipping: false,
      },
      activeDuckingCount: evaluation.activeDuckingCount,
      maxDuckingAttenuationDb: evaluation.maxDuckingAttenuationDb,
    };
  }

  // When the unified Rust audio engine is actively streaming real mixed PCM,
  // master level & clipping (> 0 dBFS) come directly from the mixed samples
  // rather than waveform estimates. Note: project clipping reflects the actual
  // mixed signal before hand-held monitoring volume (masterVolumeDb).
  if (liveEngineMeter?.active && isPlaying) {
    const projectLeft = liveEngineMeter.peakLeft;
    const projectRight = liveEngineMeter.peakRight;
    const displayedLeft = mixerState.masterMuted ? 0 : projectLeft * evaluation.masterLinearGain;
    const displayedRight = mixerState.masterMuted ? 0 : projectRight * evaluation.masterLinearGain;
    const projectPeak = Math.max(projectLeft, projectRight);
    return {
      tracks: trackReadings,
      master: {
        left:
          displayedLeft <= 0
            ? 0
            : Math.max(0, Math.min(1, dbToFaderRatio(linearToDb(displayedLeft)))),
        right:
          displayedRight <= 0
            ? 0
            : Math.max(0, Math.min(1, dbToFaderRatio(linearToDb(displayedRight)))),
        peakDb: mixerState.masterMuted ? MIN_MIXER_DB : linearToDb(projectPeak),
        clipping: liveEngineMeter.clipping,
      },
      activeDuckingCount: evaluation.activeDuckingCount,
      maxDuckingAttenuationDb: evaluation.maxDuckingAttenuationDb,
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

export interface UnifiedAudioStreamSource {
  projectId: string;
  revision: number;
  mixPreset: AudioMixPresetDto;
  totalDurationMs: number;
  playheadMs: number;
}

export interface TimelineWebAudioSyncParams {
  evaluation: TimelineAudioMixEvaluation;
  isPlaying: boolean;
  rate: ShuttleRate;
  unifiedSource?: UnifiedAudioStreamSource | null;
}

export interface TimelineWebAudioEngine {
  resume: () => Promise<void>;
  suspend: () => Promise<void>;
  sync: (params: TimelineWebAudioSyncParams) => void;
  getMasterClockMs?: () => number | null;
  getStatus: () => WebAudioEngineStatus;
  dispose: () => void;
}

interface ActiveClipSourceEntry {
  source: AudioBufferSourceNode;
  sourcePath: string;
  startedAtContextSec: number;
  startedAtOffsetSec: number;
  lastPlaybackRate: number;
}

interface TrackAudioNodeStrip {
  gainNode: GainNode;
  pannerNode: StereoPannerNode | null;
  activeSources: Map<string, ActiveClipSourceEntry>;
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
  fetchAudioChunk?: (uri: string) => Promise<ArrayBuffer>;
  onMeterUpdate?: (meter: LiveEngineAudioMeter) => void;
  onError?: (message: string | null) => void;
}): TimelineWebAudioEngine {
  let ctx: AudioContext | null = null;
  let masterGain: GainNode | null = null;
  let mode: WebAudioEngineMode = "fallback";
  let initialized = false;
  let disposed = false;

  const trackStrips = new Map<string, TrackAudioNodeStrip>();
  const decodedBuffers = new Map<string, AudioBuffer>();
  const pendingDecodes = new Set<string>();
  const failedSources = new Set<string>();

  // Unified Rust PCM chunk streaming state (zero limiter, exact export parity)
  let streamGeneration = 0;
  let streamProjectId: string | null = null;
  let streamRevision = -1;
  let streamMixPreset: AudioMixPresetDto | null = null;
  let streamRate = 0;
  let streamNextFrame = 0;
  let streamNextScheduleSec = 0;
  let streamAnchorCtxSec = 0;
  let streamAnchorFrame = 0;
  let streamInFlight = 0;
  const scheduledChunkSources = new Set<AudioBufferSourceNode>();

  const publishMeter = (meter: LiveEngineAudioMeter): void => {
    if (options?.onMeterUpdate) {
      options.onMeterUpdate(meter);
    } else {
      setLiveEngineAudioMeter(meter);
    }
  };

  const publishError = (message: string | null): void => {
    options?.onError?.(message);
  };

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
      // Direct connection without any hidden DynamicsCompressorNode limiter so
      // preview playback clips identically to exported video (Issue #81).
      masterGain.connect(ctx.destination);

      mode = "web_audio";
      return true;
    } catch {
      ctx = null;
      masterGain = null;
      mode = "fallback";
      return false;
    }
  };

  const flushUnifiedStream = (): void => {
    streamGeneration += 1;
    streamInFlight = 0;
    for (const src of scheduledChunkSources) {
      try {
        src.stop();
        src.disconnect();
      } catch {
        // Source may already have ended
      }
    }
    scheduledChunkSources.clear();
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
      activeSources: new Map(),
    };
    trackStrips.set(trackId, strip);
    return strip;
  };

  const stopClipSource = (entry: ActiveClipSourceEntry): void => {
    try {
      entry.source.stop();
      entry.source.disconnect();
    } catch {
      // Source may already be stopped
    }
  };

  const stopStripSources = (strip: TrackAudioNodeStrip): void => {
    for (const entry of strip.activeSources.values()) {
      stopClipSource(entry);
    }
    strip.activeSources.clear();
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

  const pumpUnifiedChunks = (source: UnifiedAudioStreamSource, rate: number): void => {
    if (!ctx || !masterGain || disposed) return;
    if (typeof ctx.createBuffer !== "function" || typeof ctx.createBufferSource !== "function") {
      return;
    }
    const fetchChunk =
      options?.fetchAudioChunk ??
      (typeof fetch === "function"
        ? async (uri: string) => {
            const res = await fetch(uri);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return res.arrayBuffer();
          }
        : null);
    if (!fetchChunk) return;

    const totalFrames = Math.max(
      UNIFIED_AUDIO_SAMPLE_RATE,
      Math.round((source.totalDurationMs / 1_000) * UNIFIED_AUDIO_SAMPLE_RATE),
    );
    const playbackRate = Math.max(0.25, Math.min(4, Math.abs(rate)));
    const chunkWallDurSec = UNIFIED_AUDIO_CHUNK_FRAMES / (UNIFIED_AUDIO_SAMPLE_RATE * playbackRate);
    const lookaheadHorizonSec =
      (ctx.currentTime ?? 0) + UNIFIED_AUDIO_LOOKAHEAD_CHUNKS * chunkWallDurSec;

    const generation = streamGeneration;
    while (
      streamNextFrame < totalFrames &&
      streamNextScheduleSec < lookaheadHorizonSec &&
      streamInFlight < UNIFIED_AUDIO_LOOKAHEAD_CHUNKS
    ) {
      const startFrame = streamNextFrame;
      const frames = Math.min(UNIFIED_AUDIO_CHUNK_FRAMES, totalFrames - startFrame);
      const scheduleAt = Math.max(ctx.currentTime ?? 0, streamNextScheduleSec);
      const durSec = frames / (UNIFIED_AUDIO_SAMPLE_RATE * playbackRate);
      streamNextFrame += frames;
      streamNextScheduleSec = scheduleAt + durSec;
      streamInFlight += 1;

      const uri = buildTimelineAudioChunkUri({
        projectId: source.projectId,
        revision: source.revision,
        startFrame,
        frames,
        mixPreset: source.mixPreset,
      });

      const localCtx = ctx;
      const localMaster = masterGain;
      void fetchChunk(uri)
        .then((raw) => {
          if (disposed || generation !== streamGeneration) return;
          const packet = parseTimelineAudioChunkBinary(raw);
          if (!packet || packet.frameCount === 0) return;

          publishError(null);
          publishMeter({
            peakLeft: packet.masterPeakLeft,
            peakRight: packet.masterPeakRight,
            clipping: packet.masterClipping,
            revision: packet.revision,
            active: localCtx.state === "running",
          });

          const audioBuf = localCtx.createBuffer(
            UNIFIED_AUDIO_CHANNELS,
            packet.frameCount,
            packet.sampleRate,
          );
          if (typeof audioBuf.copyToChannel === "function") {
            audioBuf.copyToChannel(packet.left, 0);
            audioBuf.copyToChannel(packet.right, 1);
          } else {
            audioBuf.getChannelData(0).set(packet.left);
            audioBuf.getChannelData(1).set(packet.right);
          }

          const node = localCtx.createBufferSource();
          node.buffer = audioBuf;
          node.playbackRate.value = playbackRate;
          node.connect(localMaster);
          const now = localCtx.currentTime ?? 0;
          const startWhen = Math.max(now, scheduleAt);
          scheduledChunkSources.add(node);
          node.onended = () => {
            scheduledChunkSources.delete(node);
            try {
              node.disconnect();
            } catch {
              // Already disconnected
            }
          };
          node.start(startWhen);
        })
        .catch((err: unknown) => {
          if (generation !== streamGeneration) return;
          const message = err instanceof Error ? err.message : String(err);
          publishError(`音声チャンクの取得に失敗しました: ${message}`);
          publishMeter({
            peakLeft: 0,
            peakRight: 0,
            clipping: false,
            revision: source.revision,
            active: false,
          });
        })
        .finally(() => {
          if (generation === streamGeneration) {
            streamInFlight = Math.max(0, streamInFlight - 1);
          }
        });
    }
  };

  return {
    async resume(): Promise<void> {
      if (!ensureInitialized() || !ctx) {
        publishError("ブラウザの音声再生機能（Web Audio）が利用できません。");
        publishMeter({
          peakLeft: 0,
          peakRight: 0,
          clipping: false,
          revision: 0,
          active: false,
        });
        return;
      }
      if (ctx.state === "suspended" && typeof ctx.resume === "function") {
        try {
          await ctx.resume();
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : String(err);
          publishError(`音声再生の再開に失敗しました: ${message}`);
          publishMeter({
            peakLeft: 0,
            peakRight: 0,
            clipping: false,
            revision: 0,
            active: false,
          });
          return;
        }
      }
      if (ctx.state !== "running") {
        publishError("音声コンテキストが一時停止中のため、再生操作後に音が出ない場合があります。");
        publishMeter({
          peakLeft: 0,
          peakRight: 0,
          clipping: false,
          revision: 0,
          active: false,
        });
      } else {
        publishError(null);
      }
    },

    async suspend(): Promise<void> {
      flushUnifiedStream();
      publishMeter({
        peakLeft: 0,
        peakRight: 0,
        clipping: false,
        revision: 0,
        active: false,
      });
      for (const strip of trackStrips.values()) {
        stopStripSources(strip);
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

    sync({ evaluation, isPlaying, rate, unifiedSource }: TimelineWebAudioSyncParams): void {
      if (!ensureInitialized() || !ctx || !masterGain) return;
      const now = ctx.currentTime ?? 0;
      const forwardAudible = isPlaying && rate > 0 && !evaluation.masterMuted;

      applyAudioParamSmooth(masterGain.gain, forwardAudible ? evaluation.masterLinearGain : 0, now);

      // Unified Rust PCM chunk streaming mode (Tauri desktop app / unified engine)
      if (unifiedSource) {
        for (const strip of trackStrips.values()) {
          stopStripSources(strip);
        }
        if (!isPlaying || rate <= 0) {
          flushUnifiedStream();
          streamRate = 0;
          publishMeter({
            peakLeft: 0,
            peakRight: 0,
            clipping: false,
            revision: unifiedSource.revision,
            active: false,
          });
          return;
        }

        const currentFrame = Math.max(
          0,
          Math.round((unifiedSource.playheadMs / 1_000) * UNIFIED_AUDIO_SAMPLE_RATE),
        );
        const expectedFrame =
          streamAnchorFrame +
          Math.round((now - streamAnchorCtxSec) * UNIFIED_AUDIO_SAMPLE_RATE * streamRate);
        const driftFrames = Math.abs(currentFrame - expectedFrame);
        const needsReset =
          streamProjectId !== unifiedSource.projectId ||
          streamRevision !== unifiedSource.revision ||
          streamMixPreset !== unifiedSource.mixPreset ||
          streamRate !== rate ||
          driftFrames > UNIFIED_AUDIO_SAMPLE_RATE * 0.18;

        if (needsReset) {
          flushUnifiedStream();
          streamProjectId = unifiedSource.projectId;
          streamRevision = unifiedSource.revision;
          streamMixPreset = unifiedSource.mixPreset;
          streamRate = rate;
          streamAnchorFrame = currentFrame;
          streamAnchorCtxSec = now;
          streamNextFrame = currentFrame;
          streamNextScheduleSec = now + 0.015;
        }
        pumpUnifiedChunks(unifiedSource, rate);
        return;
      }

      // Browser / fallback multi-clip Web Audio mixing (supports overlapping clips & clip speed)
      flushUnifiedStream();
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

        if (!forwardAudible || !trackEval.audible || trackEval.activeClips.length === 0) {
          stopStripSources(strip);
          continue;
        }

        const activeIds = new Set(trackEval.activeClips.map((c) => c.clipId));
        for (const [clipId, entry] of strip.activeSources.entries()) {
          if (!activeIds.has(clipId)) {
            stopClipSource(entry);
            strip.activeSources.delete(clipId);
          }
        }

        for (const clipEval of trackEval.activeClips) {
          const sourcePath = clipEval.sourcePath;
          if (!isFetchableAudioSourceUrl(sourcePath)) {
            const existing = strip.activeSources.get(clipEval.clipId);
            if (existing) {
              stopClipSource(existing);
              strip.activeSources.delete(clipEval.clipId);
            }
            continue;
          }

          const buffer = decodedBuffers.get(sourcePath);
          if (!buffer) {
            requestDecodeAudio(sourcePath);
            continue;
          }

          const clipPlaybackRate = Math.max(0.25, Math.min(4, Math.abs(rate) * clipEval.speed));
          const desiredOffsetSec = Math.max(
            0,
            (clipEval.sourceInMs + clipEval.clipElapsedMs * clipEval.speed) / 1000,
          );
          if (desiredOffsetSec >= buffer.duration) {
            const existing = strip.activeSources.get(clipEval.clipId);
            if (existing) {
              stopClipSource(existing);
              strip.activeSources.delete(clipEval.clipId);
            }
            continue;
          }

          const existing = strip.activeSources.get(clipEval.clipId);
          const expectedPlayingSec = existing
            ? existing.startedAtOffsetSec +
              (now - existing.startedAtContextSec) * existing.lastPlaybackRate
            : -1;
          const needsRestart =
            !existing ||
            existing.sourcePath !== sourcePath ||
            Math.abs(expectedPlayingSec - desiredOffsetSec) > 0.14;

          if (needsRestart) {
            if (existing) {
              stopClipSource(existing);
              strip.activeSources.delete(clipEval.clipId);
            }
            try {
              const src = ctx.createBufferSource();
              src.buffer = buffer;
              src.playbackRate.value = clipPlaybackRate;
              src.connect(strip.gainNode);
              const remainingClipSec = Math.max(
                0.02,
                ((clipEval.clipDurationMs - clipEval.clipElapsedMs) * clipEval.speed) / 1000,
              );
              src.start(now, desiredOffsetSec, remainingClipSec);
              strip.activeSources.set(clipEval.clipId, {
                source: src,
                sourcePath,
                startedAtContextSec: now,
                startedAtOffsetSec: desiredOffsetSec,
                lastPlaybackRate: clipPlaybackRate,
              });
            } catch {
              strip.activeSources.delete(clipEval.clipId);
            }
          } else if (existing && existing.lastPlaybackRate !== clipPlaybackRate) {
            existing.source.playbackRate.value = clipPlaybackRate;
            existing.startedAtOffsetSec = desiredOffsetSec;
            existing.startedAtContextSec = now;
            existing.lastPlaybackRate = clipPlaybackRate;
          }
        }
      }

      // Stop sources for tracks removed from timeline
      for (const [trackId, strip] of trackStrips.entries()) {
        if (!(trackId in evaluation.tracks)) {
          stopStripSources(strip);
        }
      }
    },

    getMasterClockMs(): number | null {
      if (
        mode !== "web_audio" ||
        !ctx ||
        ctx.state !== "running" ||
        streamRate <= 0 ||
        streamProjectId === null
      ) {
        return null;
      }
      const now = ctx.currentTime ?? 0;
      const elapsedSec = Math.max(0, now - streamAnchorCtxSec);
      const currentFrame = streamAnchorFrame + elapsedSec * UNIFIED_AUDIO_SAMPLE_RATE * streamRate;
      return (currentFrame / UNIFIED_AUDIO_SAMPLE_RATE) * 1_000;
    },

    getStatus(): WebAudioEngineStatus {
      let activeSourceCount = scheduledChunkSources.size;
      for (const strip of trackStrips.values()) {
        activeSourceCount += strip.activeSources.size;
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
      flushUnifiedStream();
      for (const strip of trackStrips.values()) {
        stopStripSources(strip);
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
        if (ctx && typeof ctx.close === "function" && ctx.state !== "closed") {
          void ctx.close();
        }
      } catch {
        // Safe cleanup
      }
      ctx = null;
      masterGain = null;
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

export function clearMixerTrackOverride(trackId: string): void {
  if (!(trackId in sharedAudioMixerState.tracks)) return;
  const nextTracks = { ...sharedAudioMixerState.tracks };
  delete nextTracks[trackId];
  sharedAudioMixerState = {
    ...sharedAudioMixerState,
    tracks: nextTracks,
  };
  emitMixerChange();
}

export function clearClipAudioFadeOverride(clipId: string): void {
  if (!(clipId in sharedAudioMixerState.clipFades)) return;
  const nextFades = { ...sharedAudioMixerState.clipFades };
  delete nextFades[clipId];
  sharedAudioMixerState = {
    ...sharedAudioMixerState,
    clipFades: nextFades,
  };
  emitMixerChange();
}

/**
 * Clears all transient per-project track & clip mixer overrides while preserving
 * the hand-held monitoring volume (`masterVolumeDb` / `masterMuted`).
 * Called on project switch, AI live sync, and undo/redo so persisted project data
 * always remains the single source of truth (Issue #81).
 */
export function clearProjectMixerOverrides(): void {
  if (
    Object.keys(sharedAudioMixerState.tracks).length === 0 &&
    Object.keys(sharedAudioMixerState.clipFades).length === 0
  ) {
    return;
  }
  sharedAudioMixerState = {
    ...sharedAudioMixerState,
    tracks: {},
    clipFades: {},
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

const INITIAL_LIVE_ENGINE_METER: LiveEngineAudioMeter = {
  peakLeft: 0,
  peakRight: 0,
  clipping: false,
  revision: 0,
  active: false,
};

let sharedLiveEngineMeter: LiveEngineAudioMeter = INITIAL_LIVE_ENGINE_METER;
const liveEngineMeterListeners = new Set<() => void>();

export function getLiveEngineAudioMeter(): LiveEngineAudioMeter {
  return sharedLiveEngineMeter;
}

export function setLiveEngineAudioMeter(meter: LiveEngineAudioMeter): void {
  if (
    sharedLiveEngineMeter.active === meter.active &&
    sharedLiveEngineMeter.clipping === meter.clipping &&
    sharedLiveEngineMeter.revision === meter.revision &&
    Math.abs(sharedLiveEngineMeter.peakLeft - meter.peakLeft) < 0.002 &&
    Math.abs(sharedLiveEngineMeter.peakRight - meter.peakRight) < 0.002
  ) {
    return;
  }
  sharedLiveEngineMeter = meter;
  for (const listener of liveEngineMeterListeners) {
    listener();
  }
}

export function clearLiveEngineAudioMeter(): void {
  setLiveEngineAudioMeter(INITIAL_LIVE_ENGINE_METER);
}

export function subscribeLiveEngineAudioMeter(listener: () => void): () => void {
  liveEngineMeterListeners.add(listener);
  return () => {
    liveEngineMeterListeners.delete(listener);
  };
}

export function useLiveEngineAudioMeter(): LiveEngineAudioMeter {
  return useSyncExternalStore(
    subscribeLiveEngineAudioMeter,
    getLiveEngineAudioMeter,
    () => INITIAL_LIVE_ENGINE_METER,
  );
}

// ---------------------------------------------------------------------------
// Visual Clip Visibility Single Source of Truth (TS mirror of timeline/domain/visibility.rs)
// ---------------------------------------------------------------------------

export interface RenderableVisualClipRef {
  track: TimelineTrackDto_Serialize;
  clip: TimelineClipDto_Serialize;
  videoTrackOrder: number;
}

export interface VisibleVisualClipRef {
  track: TimelineTrackDto_Serialize;
  clip: TimelineClipDto_Serialize;
  videoTrackOrder: number;
  /** True when held past nominal end during a same-track overlap transition. */
  isTransitionOutgoing: boolean;
  /** Active same-track overlap transition progress in [0, 1] for incoming clips, else null. */
  transitionProgress: number | null;
}

interface SameTrackBlendTransitionPair {
  trackId: string;
  outgoingClipId: string;
  incomingClipId: string;
  windowStartMs: number;
  windowEndMs: number;
}

/**
 * Mirrors `is_visual_track_renderable` in `crates/shitateya-core/src/features/timeline/domain/visibility.rs`.
 * Video track mute hides picture as well; audio/subtitle tracks are never visual.
 */
export function isVisualTrackRenderable(track: TimelineTrackDto_Serialize): boolean {
  return track.kind === "video" && track.visible && !track.muted;
}

/**
 * Mirrors `is_visual_clip_renderable` in `crates/shitateya-core/src/features/timeline/domain/visibility.rs`.
 * `clip.muted` is audio-only and NEVER hides a clip's picture (Issue #60).
 */
export function isVisualClipRenderable(
  track: TimelineTrackDto_Serialize,
  clip: TimelineClipDto_Serialize,
): boolean {
  return isVisualTrackRenderable(track) && clip.durationMs > 0 && clip.sourcePath.trim().length > 0;
}

/**
 * Mirrors `is_subtitle_track_renderable` in `crates/shitateya-core/src/features/timeline/domain/visibility.rs`.
 */
export function isSubtitleTrackRenderable(track: TimelineTrackDto_Serialize): boolean {
  return track.kind === "subtitle" && track.visible && !track.muted;
}

function resolveBlendingTransitionDurationMs(
  clip: TimelineClipDto_Serialize,
  styledTransition: StyledTransitionSpecDto_Serialize | undefined,
): number {
  if (clip.durationMs <= 0) return 0;

  if (styledTransition) {
    const durMs = Math.min(styledTransition.durationMs, clip.durationMs);
    if (durMs <= 0) return 0;
    if (styledTransition.style === "dip_black" || styledTransition.style === "white_flash") {
      return 0;
    }
    return durMs;
  }

  const tr = clip.transitionIn;
  if (!tr) return 0;
  const durMs = Math.min(tr.durationMs, clip.durationMs);
  if (durMs <= 0 || tr.kind === "dip_to_black") {
    return 0;
  }
  return durMs;
}

function compareVisualClipOrder(
  a: TimelineClipDto_Serialize,
  b: TimelineClipDto_Serialize,
): number {
  if (a.startMs !== b.startMs) return a.startMs - b.startMs;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

/**
 * Mirrors `collect_renderable_visual_clips` in `crates/shitateya-core/src/features/timeline/domain/visibility.rs`.
 * Returns all renderable visual clips strictly back-to-front (`tracks` order, then `(startMs, id)`).
 */
export function collectRenderableVisualClips(
  timeline: TimelineSnapshotDto_Serialize,
): RenderableVisualClipRef[] {
  const clips: RenderableVisualClipRef[] = [];
  let videoTrackOrder = 0;

  for (const track of timeline.tracks) {
    if (!isVisualTrackRenderable(track)) {
      continue;
    }
    const sorted = track.clips
      .filter((clip) => isVisualClipRenderable(track, clip))
      .slice()
      .sort(compareVisualClipOrder);

    for (const clip of sorted) {
      clips.push({ track, clip, videoTrackOrder });
    }
    videoTrackOrder += 1;
  }

  return clips;
}

function planSameTrackBlendTransitions(
  renderable: RenderableVisualClipRef[],
  styledTransitions: StyledTransitionSpecDto_Serialize[] | undefined,
): SameTrackBlendTransitionPair[] {
  const styledByClipId = new Map<string, StyledTransitionSpecDto_Serialize>();
  if (styledTransitions) {
    for (const spec of styledTransitions) {
      styledByClipId.set(spec.clipId, spec);
    }
  }

  const byTrack = new Map<string, RenderableVisualClipRef[]>();
  for (const entry of renderable) {
    const list = byTrack.get(entry.track.id);
    if (list) {
      list.push(entry);
    } else {
      byTrack.set(entry.track.id, [entry]);
    }
  }

  const pairs: SameTrackBlendTransitionPair[] = [];
  for (const [trackId, trackEntries] of byTrack.entries()) {
    for (let idx = 1; idx < trackEntries.length; idx += 1) {
      const incoming = trackEntries[idx].clip;
      const blendDurMs = resolveBlendingTransitionDurationMs(
        incoming,
        styledByClipId.get(incoming.id),
      );
      if (blendDurMs <= 0) continue;

      let outgoing: TimelineClipDto_Serialize | null = null;
      for (let prevIdx = idx - 1; prevIdx >= 0; prevIdx -= 1) {
        const prev = trackEntries[prevIdx].clip;
        if (prev.startMs < incoming.startMs && prev.startMs + prev.durationMs >= incoming.startMs) {
          outgoing = prev;
          break;
        }
      }
      if (!outgoing) continue;

      const windowStartMs = incoming.startMs;
      const windowEndMs = incoming.startMs + blendDurMs;
      if (windowEndMs <= windowStartMs) continue;

      pairs.push({
        trackId,
        outgoingClipId: outgoing.id,
        incomingClipId: incoming.id,
        windowStartMs,
        windowEndMs,
      });
    }
  }

  return pairs;
}

function transitionPairProgressAt(
  pair: SameTrackBlendTransitionPair,
  timeMs: number,
): number | null {
  if (timeMs < pair.windowStartMs || timeMs >= pair.windowEndMs) {
    return null;
  }
  const span = pair.windowEndMs - pair.windowStartMs;
  if (span <= 0) return null;
  return Math.max(0, Math.min(1, (timeMs - pair.windowStartMs) / span));
}

/**
 * Returns the half-open integer frame range `[startFrame, endFrame)` for frame-based
 * video clips, or `null` for legacy millisecond-based clips (mirrors `TimelineClip::effective_frame_range`).
 */
export function clipEffectiveFrameRange(
  clip: TimelineClipDto_Serialize,
  fps: number,
  rationalFps?: RationalFpsSpec | null,
): [number, number] | null {
  const hasStart = clip.startFrame !== undefined && clip.startFrame !== null;
  const hasDur = clip.durationFrames !== undefined && clip.durationFrames !== null;
  if (!hasStart && !hasDur) {
    return null;
  }
  const sf = hasStart
    ? Math.max(0, Math.floor(clip.startFrame as number))
    : rationalFps
      ? frameIndexForTimeMsRational(clip.startMs, rationalFps)
      : frameIndexForTimeMs(clip.startMs, fps);
  const df = hasDur
    ? Math.max(1, Math.floor(clip.durationFrames as number))
    : rationalFps
      ? frameCountForDurationMsRational(clip.durationMs, rationalFps)
      : frameCountForDurationMs(clip.durationMs, fps);
  return [sf, sf + df];
}

/**
 * Mirrors Rust `clip_is_active_at_frame` in `visibility.rs`:
 * - Frame-based video clips use integer half-open `[startFrame, startFrame + durationFrames)`.
 * - Legacy millisecond-based clips use `[startMs, startMs + durationMs)`.
 */
export function clipIsActiveAtFrame(
  clip: TimelineClipDto_Serialize,
  frameIndex: number,
  timeMs: number,
  fps: number,
  rationalFps?: RationalFpsSpec | null,
): boolean {
  const range = clipEffectiveFrameRange(clip, fps, rationalFps);
  if (range) {
    return frameIndex >= range[0] && frameIndex < range[1];
  }
  return timeMs >= clip.startMs && timeMs < clip.startMs + clip.durationMs;
}

/**
 * Single TypeScript source of truth for "which visual clips are visible at `timeMs`",
 * mirroring `resolve_visible_visual_clips_at` in `crates/shitateya-core/src/features/timeline/domain/visibility.rs`.
 *
 * Rules:
 * - Only renderable video tracks (`kind === "video" && visible && !muted`).
 * - Only renderable clips (`durationMs > 0 && sourcePath.trim().length > 0`); `clip.muted` NEVER hides video.
 * - Frame-based clips use integer half-open `[startFrame, startFrame + durationFrames)`;
 *   legacy ms-based clips use half-open `[startMs, startMs + durationMs)`, plus held outgoing clips
 *   during active same-track overlap transitions (`[outgoing, incoming]`).
 * - Ordered strictly back-to-front (`v1` -> `v2` -> ..., then `(startMs, id)`).
 */
export function resolveVisibleVisualClipsAt(
  timeline: TimelineSnapshotDto_Serialize,
  timeMs: number,
): VisibleVisualClipRef[] {
  const rate = resolveRationalFps(timeline.fps, timeline.fpsNum, timeline.fpsDen);
  const frameIndex = frameIndexForTimeMsRational(timeMs, rate);
  return resolveVisibleVisualClipsAtFrame(timeline, frameIndex, timeMs);
}

export function resolveVisibleVisualClipsAtFrame(
  timeline: TimelineSnapshotDto_Serialize,
  frameIndex: number,
  timeMs?: number,
): VisibleVisualClipRef[] {
  const rate = resolveRationalFps(timeline.fps, timeline.fpsNum, timeline.fpsDen);
  const resolvedTimeMs = timeMs ?? timeMsForFrameIndexRational(frameIndex, rate);
  const renderable = collectRenderableVisualClips(timeline);
  const sameTrackPairs = planSameTrackBlendTransitions(renderable, timeline.styledTransitions);
  const visible: VisibleVisualClipRef[] = [];

  for (const entry of renderable) {
    const clip = entry.clip;
    const pairedAsOutgoingNow = sameTrackPairs.some(
      (pair) =>
        pair.trackId === entry.track.id &&
        pair.outgoingClipId === clip.id &&
        transitionPairProgressAt(pair, resolvedTimeMs) !== null,
    );
    if (pairedAsOutgoingNow) {
      continue;
    }

    if (!clipIsActiveAtFrame(clip, frameIndex, resolvedTimeMs, timeline.fps, rate)) {
      continue;
    }

    let activePair: SameTrackBlendTransitionPair | null = null;
    let activeProgress: number | null = null;
    for (const pair of sameTrackPairs) {
      if (pair.trackId === entry.track.id && pair.incomingClipId === clip.id) {
        const progress = transitionPairProgressAt(pair, resolvedTimeMs);
        if (progress !== null) {
          activePair = pair;
          activeProgress = progress;
          break;
        }
      }
    }

    if (activePair && activeProgress !== null) {
      const outgoingEntry = renderable.find(
        (candidate) =>
          candidate.track.id === entry.track.id && candidate.clip.id === activePair.outgoingClipId,
      );
      if (outgoingEntry) {
        visible.push({
          track: outgoingEntry.track,
          clip: outgoingEntry.clip,
          videoTrackOrder: outgoingEntry.videoTrackOrder,
          isTransitionOutgoing: true,
          transitionProgress: null,
        });
      }
      visible.push({
        track: entry.track,
        clip,
        videoTrackOrder: entry.videoTrackOrder,
        isTransitionOutgoing: false,
        transitionProgress: activeProgress,
      });
    } else {
      visible.push({
        track: entry.track,
        clip,
        videoTrackOrder: entry.videoTrackOrder,
        isTransitionOutgoing: false,
        transitionProgress: null,
      });
    }
  }

  return visible;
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
