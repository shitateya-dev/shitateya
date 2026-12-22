import type {
  AudioMixPresetDto,
  DuckingRuleDto,
  TimelineSnapshotDto_Serialize,
  TimelineTrackDto_Serialize,
} from "../generated/bindings";

export interface RationalFpsSpec {
  num: number;
  den: number;
}

export interface RationalFpsPreset {
  key: string;
  label: string;
  shortLabel: string;
  fractionLabel: string;
  fps: number;
  num: number;
  den: number;
  supportsDropFrame: boolean;
}

export const STANDARD_RATIONAL_FPS_PRESETS: readonly RationalFpsPreset[] = [
  {
    key: "23.976",
    label: "23.976 fps",
    shortLabel: "23.976",
    fractionLabel: "24000/1001",
    fps: 24,
    num: 24_000,
    den: 1_001,
    supportsDropFrame: false,
  },
  {
    key: "24",
    label: "24 fps",
    shortLabel: "24",
    fractionLabel: "24/1",
    fps: 24,
    num: 24,
    den: 1,
    supportsDropFrame: false,
  },
  {
    key: "25",
    label: "25 fps",
    shortLabel: "25",
    fractionLabel: "25/1",
    fps: 25,
    num: 25,
    den: 1,
    supportsDropFrame: false,
  },
  {
    key: "29.97",
    label: "29.97 fps",
    shortLabel: "29.97",
    fractionLabel: "30000/1001",
    fps: 30,
    num: 30_000,
    den: 1_001,
    supportsDropFrame: true,
  },
  {
    key: "30",
    label: "30 fps",
    shortLabel: "30",
    fractionLabel: "30/1",
    fps: 30,
    num: 30,
    den: 1,
    supportsDropFrame: false,
  },
  {
    key: "50",
    label: "50 fps",
    shortLabel: "50",
    fractionLabel: "50/1",
    fps: 50,
    num: 50,
    den: 1,
    supportsDropFrame: false,
  },
  {
    key: "59.94",
    label: "59.94 fps",
    shortLabel: "59.94",
    fractionLabel: "60000/1001",
    fps: 60,
    num: 60_000,
    den: 1_001,
    supportsDropFrame: true,
  },
  {
    key: "60",
    label: "60 fps",
    shortLabel: "60",
    fractionLabel: "60/1",
    fps: 60,
    num: 60,
    den: 1,
    supportsDropFrame: false,
  },
] as const;

function gcdInt(a: number, b: number): number {
  let x = Math.abs(Math.trunc(a));
  let y = Math.abs(Math.trunc(b));
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

export function normalizeRationalFps(num: number, den: number): RationalFpsSpec {
  const safeNum = Math.max(1, Math.round(num));
  const safeDen = Math.max(1, Math.round(den));
  const g = gcdInt(safeNum, safeDen);
  return { num: safeNum / g, den: safeDen / g };
}

export function resolveRationalFps(
  fps: number,
  fpsNum?: number | null,
  fpsDen?: number | null,
): RationalFpsSpec {
  if (fpsNum && fpsDen && fpsNum > 0 && fpsDen > 0) {
    return normalizeRationalFps(fpsNum, fpsDen);
  }
  const safeInt = Math.max(1, Math.round(fps || 30));
  return { num: safeInt, den: 1 };
}

export function isFractionalFps(rate: RationalFpsSpec): boolean {
  return rate.den !== 1;
}

export function supportsDropFrame(rate: RationalFpsSpec): boolean {
  const norm = normalizeRationalFps(rate.num, rate.den);
  return (norm.num === 30_000 && norm.den === 1_001) || (norm.num === 60_000 && norm.den === 1_001);
}

export function nominalIntFps(rate: RationalFpsSpec): number {
  return Math.max(1, Math.floor((rate.num + Math.floor(rate.den / 2)) / Math.max(1, rate.den)));
}

export function rationalFpsEquals(a: RationalFpsSpec, b: RationalFpsSpec): boolean {
  const na = normalizeRationalFps(a.num, a.den);
  const nb = normalizeRationalFps(b.num, b.den);
  return na.num === nb.num && na.den === nb.den;
}

export function formatRationalFpsLabel(rate: RationalFpsSpec, dropFrame = false): string {
  const norm = normalizeRationalFps(rate.num, rate.den);
  let base: string;
  if (norm.num === 24_000 && norm.den === 1_001) {
    base = "23.976 fps";
  } else if (norm.num === 30_000 && norm.den === 1_001) {
    base = "29.97 fps";
  } else if (norm.num === 60_000 && norm.den === 1_001) {
    base = "59.94 fps";
  } else if (norm.den === 1) {
    base = `${norm.num} fps`;
  } else {
    base = `${(norm.num / norm.den).toFixed(3)} fps`;
  }
  return dropFrame && supportsDropFrame(norm) ? `${base} DF` : base;
}

export function formatRationalFpsCompact(rate: RationalFpsSpec, dropFrame = false): string {
  const norm = normalizeRationalFps(rate.num, rate.den);
  const useDf = dropFrame && supportsDropFrame(norm);
  if (norm.num === 24_000 && norm.den === 1_001) {
    return "23.976fps";
  }
  if (norm.num === 30_000 && norm.den === 1_001) {
    return useDf ? "29.97 DF" : "29.97fps";
  }
  if (norm.num === 60_000 && norm.den === 1_001) {
    return useDf ? "59.94 DF" : "59.94fps";
  }
  if (norm.den === 1) {
    return `${norm.num}fps`;
  }
  return `${(norm.num / norm.den).toFixed(2)}fps`;
}

/**
 * Exact BigInt rational frame -> millisecond conversion matching Rust
 * `RationalFps::frame_to_time_ms` (`round(frameIndex * den * 1000 / num)`).
 */
export function timeMsForFrameIndexRational(frameIndex: number, rate: RationalFpsSpec): number {
  const norm = normalizeRationalFps(rate.num, rate.den);
  const clamped = BigInt(Math.max(0, Math.floor(frameIndex)));
  const num = BigInt(norm.num);
  const den = BigInt(norm.den);
  return Number((clamped * den * 1_000n + num / 2n) / num);
}

/**
 * Exact BigInt rational millisecond -> frame conversion matching Rust
 * `RationalFps::time_ms_to_frame` (`round(timeMs * num / (den * 1000))`).
 */
export function frameIndexForTimeMsRational(timeMs: number, rate: RationalFpsSpec): number {
  const norm = normalizeRationalFps(rate.num, rate.den);
  const clamped = BigInt(Math.max(0, Math.round(timeMs)));
  const num = BigInt(norm.num);
  const denMs = BigInt(norm.den) * 1_000n;
  return Number((clamped * num + denMs / 2n) / denMs);
}

export function frameCountForDurationMsRational(durationMs: number, rate: RationalFpsSpec): number {
  return Math.max(1, frameIndexForTimeMsRational(durationMs, rate));
}

export function durationMsForFrameSpanRational(
  startFrame: number,
  durationFrames: number,
  rate: RationalFpsSpec,
): number {
  const sf = Math.max(0, Math.floor(startFrame));
  const df = Math.max(1, Math.floor(durationFrames));
  const startMs = timeMsForFrameIndexRational(sf, rate);
  const endMs = timeMsForFrameIndexRational(sf + df, rate);
  return Math.max(1, endMs - startMs);
}

export function frameDurationMsRational(rate: RationalFpsSpec): number {
  const norm = normalizeRationalFps(rate.num, rate.den);
  return (norm.den * 1_000) / norm.num;
}

export function formatTimecodeForFrameRational(
  frameIndex: number,
  rate: RationalFpsSpec,
  dropFrame = false,
): string {
  const norm = normalizeRationalFps(rate.num, rate.den);
  const nominal = nominalIntFps(norm);
  const clampedFrame = Math.max(0, Math.floor(frameIndex));
  const useDf = dropFrame && supportsDropFrame(norm);

  let displayFrame = clampedFrame;
  if (useDf) {
    const dropFrames = nominal >= 60 ? 4 : 2;
    const framesPerMinute = nominal * 60 - dropFrames;
    const framesPer10Minutes = nominal * 600 - dropFrames * 9;
    const tenMinBlocks = Math.floor(clampedFrame / framesPer10Minutes);
    const remIn10Min = clampedFrame % framesPer10Minutes;
    const extraDrops =
      remIn10Min < dropFrames
        ? 0
        : Math.floor((remIn10Min - dropFrames) / framesPerMinute) * dropFrames;
    displayFrame = clampedFrame + tenMinBlocks * dropFrames * 9 + extraDrops;
  }

  const frames = displayFrame % nominal;
  const totalSeconds = Math.floor(displayFrame / nominal);
  const seconds = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const minutes = totalMinutes % 60;
  const hours = Math.floor(totalMinutes / 60);
  const sep = useDf ? ";" : ":";

  return [
    String(hours).padStart(2, "0"),
    String(minutes).padStart(2, "0"),
    String(seconds).padStart(2, "0"),
    String(frames).padStart(2, "0"),
  ].join(sep);
}

export function formatTimecodeRational(
  ms: number,
  rate: RationalFpsSpec,
  dropFrame = false,
): string {
  const frameIndex = frameIndexForTimeMsRational(ms, rate);
  return formatTimecodeForFrameRational(frameIndex, rate, dropFrame);
}

export interface MixedSourceFpsClipEntry {
  clipId: string;
  clipName: string;
  trackName: string;
  sourceFps: RationalFpsSpec | null;
  sourceFpsLabel: string;
  matchesSequenceFps: boolean;
}

export interface SequenceTimebaseSummary {
  sequenceFps: RationalFpsSpec;
  dropFrameTimecode: boolean;
  displayLabel: string;
  compactLabel: string;
  fractionLabel: string;
  frameDurationMs: number;
  totalFrames: number;
  totalDurationMs: number;
  exactDurationSec: number;
  durationTimecode: string;
  hasMixedFrameRates: boolean;
  mismatchedClipCount: number;
  videoClips: MixedSourceFpsClipEntry[];
}

export function computeSequenceTimebaseSummary(
  timeline: TimelineSnapshotDto_Serialize,
): SequenceTimebaseSummary {
  const seqFps = resolveRationalFps(timeline.fps, timeline.fpsNum, timeline.fpsDen);
  const useDf = Boolean(timeline.dropFrameTimecode) && supportsDropFrame(seqFps);

  let maxVideoEndFrame = 0;
  const videoClips: MixedSourceFpsClipEntry[] = [];
  let mismatchedClipCount = 0;

  for (const track of timeline.tracks) {
    if (track.kind !== "video") continue;
    for (const clip of track.clips) {
      if (clip.startFrame != null || clip.durationFrames != null) {
        const sf = clip.startFrame ?? frameIndexForTimeMsRational(clip.startMs, seqFps);
        const df = Math.max(
          1,
          clip.durationFrames ?? frameCountForDurationMsRational(clip.durationMs, seqFps),
        );
        maxVideoEndFrame = Math.max(maxVideoEndFrame, sf + df);
      }
      const sourceFps =
        clip.sourceFpsNum && clip.sourceFpsDen
          ? normalizeRationalFps(clip.sourceFpsNum, clip.sourceFpsDen)
          : null;
      const matchesSequenceFps = sourceFps === null || rationalFpsEquals(sourceFps, seqFps);
      if (!matchesSequenceFps) {
        mismatchedClipCount += 1;
      }
      videoClips.push({
        clipId: clip.id,
        clipName: clip.name?.trim() || "映像クリップ",
        trackName: track.name?.trim() || "映像トラック",
        sourceFps,
        sourceFpsLabel: sourceFps ? formatRationalFpsLabel(sourceFps, false) : "納品速度に追従",
        matchesSequenceFps,
      });
    }
  }

  const fromDurationFrames = frameIndexForTimeMsRational(timeline.totalDurationMs, seqFps);
  const totalFrames = Math.max(maxVideoEndFrame, fromDurationFrames);
  const exactDurationSec =
    totalFrames > 0 ? (totalFrames * seqFps.den) / seqFps.num : timeline.totalDurationMs / 1_000;

  return {
    sequenceFps: seqFps,
    dropFrameTimecode: useDf,
    displayLabel: formatRationalFpsLabel(seqFps, useDf),
    compactLabel: formatRationalFpsCompact(seqFps, useDf),
    fractionLabel: `${seqFps.num}/${seqFps.den}`,
    frameDurationMs: frameDurationMsRational(seqFps),
    totalFrames,
    totalDurationMs: timeline.totalDurationMs,
    exactDurationSec,
    durationTimecode: formatTimecodeForFrameRational(totalFrames, seqFps, useDf),
    hasMixedFrameRates: mismatchedClipCount > 0,
    mismatchedClipCount,
    videoClips,
  };
}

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

export function formatTimecode(
  ms: number,
  fps: number,
  rationalFps?: RationalFpsSpec | null,
  dropFrame = false,
): string {
  if (rationalFps) {
    return formatTimecodeRational(ms, rationalFps, dropFrame);
  }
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
