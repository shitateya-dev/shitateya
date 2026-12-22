import type {
  AudioMixPresetDto,
  DuckingRuleDto,
  TimelineTrackDto_Serialize,
} from "../generated/bindings";

/**
 * Converts a 0-based integer frame index into its nearest integer millisecond timestamp
 * (`round(frameIndex * 1000 / fps)`), matching Rust `TimelineSequence::time_ms_for_frame_index`.
 */
export function timeMsForFrameIndex(frameIndex: number, fps: number): number {
  const safeFps = Math.max(1, Math.round(fps || 30));
  const clamped = Math.max(0, Math.floor(frameIndex));
  return Math.floor((clamped * 1000 + Math.floor(safeFps / 2)) / safeFps);
}

/**
 * Converts an integer millisecond timestamp into its nearest 0-based integer frame index
 * (`round(timeMs * fps / 1000)`), matching Rust `TimelineSequence::frame_index_for_time_ms`.
 * Guaranteed exact inverse of `timeMsForFrameIndex` for every `fps` in `1..=240`.
 */
export function frameIndexForTimeMs(timeMs: number, fps: number): number {
  const safeFps = Math.max(1, Math.round(fps || 30));
  const clamped = Math.max(0, Math.round(timeMs));
  return Math.floor((clamped * safeFps + 500) / 1000);
}

/**
 * Converts a positive millisecond duration into a positive integer frame count (`>= 1`).
 */
export function frameCountForDurationMs(durationMs: number, fps: number): number {
  return Math.max(1, frameIndexForTimeMs(durationMs, fps));
}

/**
 * Computes the synchronized millisecond duration for a frame-based span
 * `[startFrame, startFrame + durationFrames)` so adjacent frame-based clips never overlap.
 */
export function durationMsForFrameSpan(
  startFrame: number,
  durationFrames: number,
  fps: number,
): number {
  const sf = Math.max(0, Math.floor(startFrame));
  const df = Math.max(1, Math.floor(durationFrames));
  const startMs = timeMsForFrameIndex(sf, fps);
  const endMs = timeMsForFrameIndex(sf + df, fps);
  return Math.max(1, endMs - startMs);
}

export function formatTimecode(ms: number, fps: number): string {
  const safeFps = Math.max(1, Math.round(fps || 30));
  const totalFrames = frameIndexForTimeMs(ms, safeFps);
  const frames = totalFrames % safeFps;
  const totalSeconds = Math.floor(totalFrames / safeFps);
  const seconds = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const minutes = totalMinutes % 60;
  const hours = Math.floor(totalMinutes / 60);

  return [
    String(hours).padStart(2, "0"),
    String(minutes).padStart(2, "0"),
    String(seconds).padStart(2, "0"),
    String(frames).padStart(2, "0"),
  ].join(":");
}

export function formatRulerLabel(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

export function stepTimecodeByFrames(
  currentMs: number,
  frameDelta: number,
  fps: number,
  maxMs: number,
): number {
  const safeFps = Math.max(1, Math.round(fps || 30));
  const currentFrame = frameIndexForTimeMs(currentMs, safeFps);
  const nextFrame = Math.max(0, currentFrame + Math.trunc(frameDelta));
  const nextMs = timeMsForFrameIndex(nextFrame, safeFps);
  return Math.max(0, Math.min(maxMs, nextMs));
}

export function isTrackExcludedByMixPreset(
  track: TimelineTrackDto_Serialize,
  preset: AudioMixPresetDto,
): boolean {
  if (track.kind === "video" || track.kind === "subtitle") {
    return false;
  }
  if (preset === "full_mix") {
    return false;
  }
  if (preset === "music_only") {
    return track.kind !== "audio_bgm";
  }
  if (preset === "voice_only") {
    return track.kind !== "audio_ambient";
  }
  return false;
}

export function computeDuckingGainAtMs(
  targetTrackId: string,
  timeMs: number,
  tracks: TimelineTrackDto_Serialize[],
  rules: DuckingRuleDto[],
  preset: AudioMixPresetDto,
): number {
  if (preset === "music_only") {
    return 1;
  }
  let gain = 1;
  for (const rule of rules) {
    if (!rule.enabled || rule.targetTrackId !== targetTrackId) {
      continue;
    }
    const triggerTrack = tracks.find((item) => item.id === rule.triggerTrackId);
    if (!triggerTrack || triggerTrack.muted) {
      continue;
    }
    const activeClip = triggerTrack.clips.find(
      (clip) => !clip.muted && timeMs >= clip.startMs && timeMs <= clip.startMs + clip.durationMs,
    );
    if (activeClip) {
      const attDb = rule.attenuationDb ?? -12;
      const linear = 10 ** (attDb / 20);
      gain = Math.min(gain, Math.max(0.08, Math.min(1, linear)));
    }
  }
  return gain;
}

export interface WaveformBar {
  id: string;
  amp: number;
  ratio: number;
}

export function buildDeterministicWaveform(seedText: string, barCount: number): WaveformBar[] {
  let hash = 2166136261;
  for (let i = 0; i < seedText.length; i += 1) {
    hash ^= seedText.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const bars: WaveformBar[] = [];
  for (let i = 0; i < barCount; i += 1) {
    hash ^= hash << 13;
    hash ^= hash >>> 17;
    hash ^= hash << 5;
    const norm = (Math.abs(hash) % 1000) / 1000;
    const envelope = Math.sin(((i + 0.5) / barCount) * Math.PI);
    bars.push({
      id: `${seedText}-${i}`,
      amp: Math.max(0.14, Math.min(0.95, 0.22 + norm * 0.68 * (0.45 + 0.55 * envelope))),
      ratio: i / Math.max(1, barCount),
    });
  }
  return bars;
}

export function audioMixPresetLabel(preset: AudioMixPresetDto): string {
  switch (preset) {
    case "full_mix":
      return "標準（現場音あり）";
    case "music_only":
      return "音楽のみ";
    case "voice_only":
      return "声のみ";
  }
}
