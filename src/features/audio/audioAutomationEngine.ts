/**
 * Fairlight-grade pure audio volume automation envelope & speech auto-ducking curve engine.
 *
 * Strictly pure TypeScript (no DOM / React side effects) so curve interpolation,
 * keyframe editing, breath-gap merging, and studio presets can be shared across
 * UI rendering, persistent store state, and deterministic scenario tests.
 */

import { type AutomationLane, clampFinite } from "./audioDspTypes";

export const MIN_AUTOMATION_GAIN_DB = -48;
export const MAX_AUTOMATION_GAIN_DB = 12;
export const AUTOMATION_DB_GRID_TICKS = [12, 0, -12, -24, -36, -48] as const;

export const DEFAULT_DUCK_BASE_DB = 0;
export const DEFAULT_DUCK_DEPTH_DB = -14;
export const DEFAULT_DUCK_ATTACK_MS = 200;
export const DEFAULT_DUCK_RELEASE_MS = 400;
export const DEFAULT_DUCK_HOLD_MS = 180;
export const DEFAULT_AUDIO_AUTOMATION_DURATION_MS = 30_000;

export interface AudioAutomationPoint {
  id: string;
  timeMs: number;
  gainDb: number;
}

export interface AudioSpeechRange {
  startMs: number;
  endMs: number;
}

export interface AutoDuckingCurveOptions {
  baseDb?: number;
  duckDepthDb?: number;
  attackMs?: number;
  releaseMs?: number;
  holdMs?: number;
}

export type AudioAutomationCurvePresetId =
  "fade_in_out" | "talk_ducking" | "chorus_swell" | "flat_reset";

export interface AudioAutomationCurvePresetDefinition {
  id: AudioAutomationCurvePresetId;
  label: string;
  description: string;
}

export interface AudioAutomationTrackState {
  enabled: boolean;
  points: AudioAutomationPoint[];
  duckingOptions: Required<AutoDuckingCurveOptions>;
}

export interface TimelineSpeechSourceClip {
  startMs: number;
  durationMs: number;
}

export interface TimelineSpeechSourceCue {
  startMs: number;
  endMs: number;
}

export interface TimelineSpeechSourceTrack {
  id: string;
  kind: string;
  name?: string;
  muted?: boolean;
  clips?: readonly TimelineSpeechSourceClip[];
  subtitleCues?: readonly TimelineSpeechSourceCue[];
}

export interface TimelineSpeechSourceSnapshot {
  tracks: readonly TimelineSpeechSourceTrack[];
}

export const DEFAULT_AUTO_DUCKING_OPTIONS: Required<AutoDuckingCurveOptions> = {
  baseDb: DEFAULT_DUCK_BASE_DB,
  duckDepthDb: DEFAULT_DUCK_DEPTH_DB,
  attackMs: DEFAULT_DUCK_ATTACK_MS,
  releaseMs: DEFAULT_DUCK_RELEASE_MS,
  holdMs: DEFAULT_DUCK_HOLD_MS,
};

export const AUDIO_AUTOMATION_CURVE_PRESETS: readonly AudioAutomationCurvePresetDefinition[] = [
  {
    id: "fade_in_out",
    label: "フェードイン・アウト",
    description: "緩やかフェードイン・アウト（冒頭/末尾 1.5秒）",
  },
  {
    id: "talk_ducking",
    label: "トーク自動ダッキング",
    description: "トーク中 -14dB 自動ダッキング",
  },
  {
    id: "chorus_swell",
    label: "サビ盛り上げ +3dB",
    description: "サビ盛り上げ +3dB カーブ",
  },
  {
    id: "flat_reset",
    label: "フラット 0dB",
    description: "フラット 0dB へ初期化",
  },
] as const;

const VOICE_TRACK_NAME_RE =
  /(?:声|ナレ|トーク|セリフ|対話|会話|ボーカル|voice|dialogue|dialog|narration|speech|vocal|talk|mic)/i;

export function clampAutomationGainDb(gainDb: number, fallback = 0): number {
  return clampFinite(gainDb, MIN_AUTOMATION_GAIN_DB, MAX_AUTOMATION_GAIN_DB, fallback);
}

export function clampAutomationTimeMs(timeMs: number, maxDurationMs?: number): number {
  const safeMax =
    maxDurationMs !== undefined && Number.isFinite(maxDurationMs)
      ? Math.max(1, Math.round(maxDurationMs))
      : Number.POSITIVE_INFINITY;
  const clamped = clampFinite(timeMs, 0, safeMax, 0);
  return Math.round(clamped);
}

/**
 * Resolves the effective timeline duration (ms) for volume automation and auto-ducking.
 * When the timeline is empty (`0ms`) or invalid, falls back to `DEFAULT_AUDIO_AUTOMATION_DURATION_MS`
 * (30s) rather than clamping `0ms` to `1_000ms` so sample speech ranges and attack/hold/release
 * envelopes always render and recover cleanly.
 */
export function resolveAutomationDurationMs(
  totalDurationMs: number | null | undefined,
  minDurationMs = 1_000,
): number {
  if (
    typeof totalDurationMs === "number" &&
    Number.isFinite(totalDurationMs) &&
    totalDurationMs > 0
  ) {
    return Math.max(minDurationMs, Math.round(totalDurationMs));
  }
  return DEFAULT_AUDIO_AUTOMATION_DURATION_MS;
}

export function normalizeAutoDuckingOptions(
  options?: AutoDuckingCurveOptions,
): Required<AutoDuckingCurveOptions> {
  const baseDb = clampAutomationGainDb(
    options?.baseDb ?? DEFAULT_DUCK_BASE_DB,
    DEFAULT_DUCK_BASE_DB,
  );
  const rawDepth = clampFinite(
    options?.duckDepthDb ?? DEFAULT_DUCK_DEPTH_DB,
    -48,
    48,
    DEFAULT_DUCK_DEPTH_DB,
  );
  const duckDepthDb = rawDepth <= 0 ? rawDepth : -rawDepth;
  const attackMs = Math.round(
    clampFinite(options?.attackMs ?? DEFAULT_DUCK_ATTACK_MS, 10, 2_000, DEFAULT_DUCK_ATTACK_MS),
  );
  const releaseMs = Math.round(
    clampFinite(options?.releaseMs ?? DEFAULT_DUCK_RELEASE_MS, 10, 5_000, DEFAULT_DUCK_RELEASE_MS),
  );
  const holdMs = Math.round(
    clampFinite(options?.holdMs ?? DEFAULT_DUCK_HOLD_MS, 0, 3_000, DEFAULT_DUCK_HOLD_MS),
  );
  return {
    baseDb,
    duckDepthDb,
    attackMs,
    releaseMs,
    holdMs,
  };
}

function generateUniquePointId(
  existingIds: ReadonlySet<string>,
  prefix: string,
  timeMs: number,
): string {
  const base = `${prefix}-${Math.round(timeMs)}`;
  if (!existingIds.has(base)) {
    return base;
  }
  let suffix = 2;
  while (existingIds.has(`${base}-${suffix}`)) {
    suffix += 1;
  }
  return `${base}-${suffix}`;
}

/**
 * Normalizes automation points so `gainDb` is clamped to `[-48, +12]`, `timeMs` is
 * non-negative (and bounded by `maxDurationMs` if provided), and all points are sorted
 * strictly ascending by `timeMs`.
 */
export function normalizeAutomationPoints(
  points: readonly AudioAutomationPoint[],
  maxDurationMs?: number,
): AudioAutomationPoint[] {
  const cleaned = points
    .filter((pt) => pt && Number.isFinite(pt.timeMs) && Number.isFinite(pt.gainDb))
    .map((pt, index) => ({
      id: pt.id && pt.id.trim().length > 0 ? pt.id.trim() : `auto-pt-${index}`,
      timeMs: clampAutomationTimeMs(pt.timeMs, maxDurationMs),
      gainDb: clampAutomationGainDb(pt.gainDb, 0),
    }))
    .sort((a, b) => a.timeMs - b.timeMs);

  const deduped: AudioAutomationPoint[] = [];
  for (const pt of cleaned) {
    const prev = deduped[deduped.length - 1];
    if (prev && prev.timeMs === pt.timeMs) {
      deduped[deduped.length - 1] = pt;
    } else {
      deduped.push(pt);
    }
  }
  return deduped;
}

/**
 * Evaluates exact piecewise-linear volume gain (dB) at `timeMs`, clamped at endpoints.
 */
export function evaluateAutomationGainDb(
  points: readonly AudioAutomationPoint[],
  timeMs: number,
  fallbackDb = 0,
): number {
  const safeFallback = clampAutomationGainDb(fallbackDb, 0);
  if (points.length === 0) {
    return safeFallback;
  }
  const sorted = normalizeAutomationPoints(points);
  if (sorted.length === 0) {
    return safeFallback;
  }
  const safeTime = Number.isFinite(timeMs) ? timeMs : sorted[0].timeMs;
  if (sorted.length === 1 || safeTime <= sorted[0].timeMs) {
    return sorted[0].gainDb;
  }
  const last = sorted[sorted.length - 1];
  if (safeTime >= last.timeMs) {
    return last.gainDb;
  }
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (safeTime >= a.timeMs && safeTime <= b.timeMs) {
      const span = b.timeMs - a.timeMs;
      if (span <= 0) return b.gainDb;
      const ratio = (safeTime - a.timeMs) / span;
      return clampAutomationGainDb(a.gainDb + (b.gainDb - a.gainDb) * ratio, safeFallback);
    }
  }
  return last.gainDb;
}

/**
 * Immutably inserts or updates a keyframe point while keeping all points sorted
 * strictly ascending by `timeMs`.
 */
export function upsertAutomationPoint(
  points: readonly AudioAutomationPoint[],
  candidate: Omit<AudioAutomationPoint, "id"> & { id?: string },
  maxDurationMs?: number,
): AudioAutomationPoint[] {
  const base = normalizeAutomationPoints(points, maxDurationMs);
  const clampedTime = clampAutomationTimeMs(candidate.timeMs, maxDurationMs);
  const clampedGain = clampAutomationGainDb(candidate.gainDb, 0);

  if (candidate.id) {
    const byIdIndex = base.findIndex((pt) => pt.id === candidate.id);
    if (byIdIndex >= 0) {
      const next = base.map((pt, idx) =>
        idx === byIdIndex ? { id: pt.id, timeMs: clampedTime, gainDb: clampedGain } : pt,
      );
      return normalizeAutomationPoints(next, maxDurationMs);
    }
  }

  const sameTimeIndex = base.findIndex((pt) => pt.timeMs === clampedTime);
  if (sameTimeIndex >= 0) {
    const existing = base[sameTimeIndex];
    const next = base.map((pt, idx) =>
      idx === sameTimeIndex
        ? { id: candidate.id?.trim() || existing.id, timeMs: clampedTime, gainDb: clampedGain }
        : pt,
    );
    return normalizeAutomationPoints(next, maxDurationMs);
  }

  const existingIds = new Set(base.map((pt) => pt.id));
  const id =
    candidate.id && candidate.id.trim().length > 0 && !existingIds.has(candidate.id.trim())
      ? candidate.id.trim()
      : generateUniquePointId(existingIds, "auto-pt", clampedTime);

  return normalizeAutomationPoints(
    [...base, { id, timeMs: clampedTime, gainDb: clampedGain }],
    maxDurationMs,
  );
}

/**
 * Immutably moves an existing keyframe point by `id`, avoiding timestamp collisions
 * with sibling keyframes so points stay strictly ascending by `timeMs`.
 */
export function moveAutomationPoint(
  points: readonly AudioAutomationPoint[],
  id: string,
  patch: { timeMs?: number; gainDb?: number },
  maxDurationMs?: number,
): AudioAutomationPoint[] {
  const base = normalizeAutomationPoints(points, maxDurationMs);
  const target = base.find((pt) => pt.id === id);
  if (!target) {
    return base;
  }

  const nextGain =
    patch.gainDb !== undefined ? clampAutomationGainDb(patch.gainDb, target.gainDb) : target.gainDb;
  let nextTime =
    patch.timeMs !== undefined ? clampAutomationTimeMs(patch.timeMs, maxDurationMs) : target.timeMs;

  const siblingTimes = new Set(base.filter((pt) => pt.id !== id).map((pt) => pt.timeMs));
  if (siblingTimes.has(nextTime)) {
    const safeMax =
      maxDurationMs !== undefined && Number.isFinite(maxDurationMs)
        ? Math.max(1, Math.round(maxDurationMs))
        : Number.MAX_SAFE_INTEGER;
    let resolved = nextTime;
    for (let offset = 1; offset <= 10_000; offset += 1) {
      if (nextTime + offset <= safeMax && !siblingTimes.has(nextTime + offset)) {
        resolved = nextTime + offset;
        break;
      }
      if (nextTime - offset >= 0 && !siblingTimes.has(nextTime - offset)) {
        resolved = nextTime - offset;
        break;
      }
    }
    nextTime = resolved;
  }

  const next = base.map((pt) =>
    pt.id === id ? { id: pt.id, timeMs: nextTime, gainDb: nextGain } : pt,
  );
  return normalizeAutomationPoints(next, maxDurationMs);
}

/**
 * Immutably removes a keyframe point by `id`, preserving ascending `timeMs` order.
 */
export function removeAutomationPoint(
  points: readonly AudioAutomationPoint[],
  id: string,
): AudioAutomationPoint[] {
  return normalizeAutomationPoints(points.filter((pt) => pt.id !== id));
}

/**
 * Merges overlapping or close speech intervals separated by at most `mergeGapMs`
 * so BGM never pumps awkwardly between quick breaths.
 */
export function mergeCloseSpeechRanges(
  speechRanges: readonly AudioSpeechRange[],
  totalDurationMs: number,
  mergeGapMs: number,
): AudioSpeechRange[] {
  const safeTotal = resolveAutomationDurationMs(totalDurationMs, 100);
  const safeGap = Math.max(0, Math.round(mergeGapMs));
  const cleaned = speechRanges
    .filter((range) => range && Number.isFinite(range.startMs) && Number.isFinite(range.endMs))
    .map((range) => ({
      startMs: Math.round(clampFinite(range.startMs, 0, safeTotal, 0)),
      endMs: Math.round(clampFinite(range.endMs, 0, safeTotal, safeTotal)),
    }))
    .filter((range) => range.endMs > range.startMs)
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);

  if (cleaned.length === 0) {
    return [];
  }

  const merged: AudioSpeechRange[] = [{ ...cleaned[0] }];
  for (let i = 1; i < cleaned.length; i += 1) {
    const current = cleaned[i];
    const prev = merged[merged.length - 1];
    if (current.startMs - prev.endMs <= safeGap) {
      prev.endMs = Math.max(prev.endMs, current.endMs);
    } else {
      merged.push({ ...current });
    }
  }
  return merged;
}

/**
 * Generates a smooth trapezoidal BGM auto-ducking volume automation curve from speech intervals.
 *
 * Speech spans separated by `<= holdMs + attackMs + releaseMs` are merged first to eliminate
 * awkward pumping between quick breaths. Each merged span drops smoothly from `baseDb` to
 * `baseDb + duckDepthDb` over `attackMs`, holds for `holdMs` after speech ends, and recovers
 * smoothly back to `baseDb` over `releaseMs`.
 */
export function generateAutoDuckingCurve(
  speechRanges: readonly AudioSpeechRange[],
  totalDurationMs: number,
  options?: AutoDuckingCurveOptions,
): AudioAutomationPoint[] {
  const safeTotal = resolveAutomationDurationMs(totalDurationMs, 100);
  const resolved = normalizeAutoDuckingOptions(options);
  const { baseDb, duckDepthDb, attackMs, releaseMs, holdMs } = resolved;
  const duckedDb = clampAutomationGainDb(baseDb + duckDepthDb, baseDb);

  const mergeGapMs = holdMs + attackMs + releaseMs;
  const mergedSpans = mergeCloseSpeechRanges(speechRanges, safeTotal, mergeGapMs);

  if (mergedSpans.length === 0 || Math.abs(duckedDb - baseDb) < 1e-6) {
    return [
      { id: "duck-start", timeMs: 0, gainDb: baseDb },
      { id: "duck-end", timeMs: safeTotal, gainDb: baseDb },
    ];
  }

  const points: AudioAutomationPoint[] = [];
  const pushPoint = (id: string, timeMs: number, gainDb: number) => {
    const t = Math.round(clampFinite(timeMs, 0, safeTotal, 0));
    const g = clampAutomationGainDb(gainDb, baseDb);
    const prev = points[points.length - 1];
    if (prev && prev.timeMs === t) {
      points[points.length - 1] = { id, timeMs: t, gainDb: g };
    } else if (!prev || t > prev.timeMs) {
      points.push({ id, timeMs: t, gainDb: g });
    }
  };

  const firstAttackStart = Math.max(0, mergedSpans[0].startMs - attackMs);
  if (firstAttackStart > 0) {
    pushPoint("duck-start", 0, baseDb);
  }

  mergedSpans.forEach((span, index) => {
    const attackStart = Math.max(0, span.startMs - attackMs);
    const duckStart = span.startMs;
    const holdEnd = Math.min(safeTotal, span.endMs + holdMs);
    const rawReleaseEnd = holdEnd + releaseMs;
    const releaseEnd = Math.min(safeTotal, rawReleaseEnd);

    if (attackStart < duckStart) {
      pushPoint(`duck-${index}-pre`, attackStart, baseDb);
    }
    pushPoint(`duck-${index}-in`, duckStart, duckedDb);

    if (holdEnd > duckStart) {
      pushPoint(`duck-${index}-hold`, holdEnd, duckedDb);
    }

    if (releaseEnd > holdEnd) {
      const progress = Math.min(1, (releaseEnd - holdEnd) / Math.max(1, releaseMs));
      const endGain = duckedDb + (baseDb - duckedDb) * progress;
      pushPoint(`duck-${index}-out`, releaseEnd, Number(endGain.toFixed(2)));
    }
  });

  const last = points[points.length - 1];
  if (!last || last.timeMs < safeTotal) {
    pushPoint("duck-end", safeTotal, baseDb);
  }

  return normalizeAutomationPoints(points, safeTotal);
}

/**
 * Builds representative two-phrase speech intervals scaled to `totalDurationMs`
 * when a project does not yet contain voice clips on the timeline.
 */
export function buildFallbackSpeechSampleRanges(totalDurationMs: number): AudioSpeechRange[] {
  const safeTotal = resolveAutomationDurationMs(totalDurationMs);
  const firstStart = Math.round(safeTotal * 0.1);
  const firstEnd = Math.round(safeTotal * 0.34);
  const secondStart = Math.round(safeTotal * 0.56);
  const secondEnd = Math.round(safeTotal * 0.82);
  return [
    { startMs: firstStart, endMs: Math.max(firstStart + 200, firstEnd) },
    { startMs: secondStart, endMs: Math.max(secondStart + 200, secondEnd) },
  ];
}

/**
 * Builds one of the 4 studio volume automation presets.
 */
export function buildAudioAutomationPreset(
  presetId: AudioAutomationCurvePresetId,
  totalDurationMs: number,
  speechRanges?: readonly AudioSpeechRange[],
): AudioAutomationPoint[] {
  const safeTotal = resolveAutomationDurationMs(totalDurationMs);

  switch (presetId) {
    case "fade_in_out": {
      const fadeMs = Math.min(1_500, Math.round(safeTotal * 0.35));
      const fadeOutStart = Math.max(fadeMs + 1, safeTotal - fadeMs);
      return normalizeAutomationPoints(
        [
          { id: "fade-start", timeMs: 0, gainDb: MIN_AUTOMATION_GAIN_DB },
          { id: "fade-in-end", timeMs: fadeMs, gainDb: 0 },
          { id: "fade-out-start", timeMs: fadeOutStart, gainDb: 0 },
          { id: "fade-end", timeMs: safeTotal, gainDb: MIN_AUTOMATION_GAIN_DB },
        ],
        safeTotal,
      );
    }

    case "talk_ducking": {
      const effectiveRanges =
        speechRanges && speechRanges.length > 0
          ? speechRanges
          : buildFallbackSpeechSampleRanges(safeTotal);
      return generateAutoDuckingCurve(effectiveRanges, safeTotal, DEFAULT_AUTO_DUCKING_OPTIONS);
    }

    case "chorus_swell": {
      const pre = Math.round(safeTotal * 0.32);
      const peakStart = Math.round(safeTotal * 0.44);
      const peakEnd = Math.round(safeTotal * 0.74);
      const post = Math.round(safeTotal * 0.86);
      return normalizeAutomationPoints(
        [
          { id: "swell-start", timeMs: 0, gainDb: 0 },
          { id: "swell-pre", timeMs: pre, gainDb: 0 },
          { id: "swell-in", timeMs: peakStart, gainDb: 3 },
          { id: "swell-out", timeMs: peakEnd, gainDb: 3 },
          { id: "swell-post", timeMs: post, gainDb: 0 },
          { id: "swell-end", timeMs: safeTotal, gainDb: 0 },
        ],
        safeTotal,
      );
    }

    case "flat_reset": {
      return [
        { id: "flat-start", timeMs: 0, gainDb: 0 },
        { id: "flat-end", timeMs: safeTotal, gainDb: 0 },
      ];
    }
  }
}

/**
 * Extracts real speech/voice intervals from the active Timeline tracks.
 *
 * Prioritizes dialogue/narration audio tracks (`audio_ambient` or tracks whose name
 * indicates voice/narration), then falls back to subtitle cues when present.
 */
export function extractSpeechRangesFromTimeline(
  timeline: TimelineSpeechSourceSnapshot | null | undefined,
  excludeTrackId?: string | null,
): AudioSpeechRange[] {
  if (!timeline || !Array.isArray(timeline.tracks)) {
    return [];
  }

  const normalizedExclude = excludeTrackId?.replace(/^track:/, "").trim() || null;
  const voiceAudioRanges: AudioSpeechRange[] = [];
  const subtitleRanges: AudioSpeechRange[] = [];

  for (const track of timeline.tracks) {
    if (!track || track.muted) continue;
    if (normalizedExclude && track.id === normalizedExclude) continue;

    const isVoiceNamed = Boolean(track.name && VOICE_TRACK_NAME_RE.test(track.name));
    const isDialogueTrack =
      track.kind === "audio_ambient" ||
      (track.kind !== "audio_bgm" && track.kind !== "audio_sfx" && isVoiceNamed);

    if (isDialogueTrack && Array.isArray(track.clips)) {
      for (const clip of track.clips) {
        if (
          Number.isFinite(clip.startMs) &&
          Number.isFinite(clip.durationMs) &&
          clip.durationMs > 0
        ) {
          voiceAudioRanges.push({
            startMs: Math.max(0, Math.round(clip.startMs)),
            endMs: Math.max(0, Math.round(clip.startMs + clip.durationMs)),
          });
        }
      }
    }

    if (track.kind === "subtitle" && Array.isArray(track.subtitleCues)) {
      for (const cue of track.subtitleCues) {
        if (Number.isFinite(cue.startMs) && Number.isFinite(cue.endMs) && cue.endMs > cue.startMs) {
          subtitleRanges.push({
            startMs: Math.max(0, Math.round(cue.startMs)),
            endMs: Math.max(0, Math.round(cue.endMs)),
          });
        }
      }
    }
  }

  const chosen = voiceAudioRanges.length > 0 ? voiceAudioRanges : subtitleRanges;
  return chosen.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
}

/**
 * Converts a DSP `AutomationLane` into normalized `AudioAutomationPoint[]`.
 */
export function automationLaneToPoints(
  lane: AutomationLane | null | undefined,
  totalDurationMs = DEFAULT_AUDIO_AUTOMATION_DURATION_MS,
): AudioAutomationPoint[] {
  const safeTotal = resolveAutomationDurationMs(totalDurationMs);
  if (!lane || !Array.isArray(lane.points) || lane.points.length === 0) {
    return [
      { id: "flat-start", timeMs: 0, gainDb: 0 },
      { id: "flat-end", timeMs: safeTotal, gainDb: 0 },
    ];
  }
  return normalizeAutomationPoints(
    lane.points.map((pt, idx) => ({
      id: `vol-pt-${idx}-${Math.round(pt.timeMs)}`,
      timeMs: pt.timeMs,
      gainDb: pt.value,
    })),
  );
}

/**
 * Converts `AudioAutomationPoint[]` back to a DSP `AutomationLane` for Rust/WebAudio sync.
 */
export function pointsToAutomationLane(
  points: readonly AudioAutomationPoint[],
  enabled: boolean,
): AutomationLane {
  const normalized = normalizeAutomationPoints(points);
  return {
    enabled: Boolean(enabled),
    points: normalized.map((pt) => ({
      timeMs: pt.timeMs,
      value: pt.gainDb,
    })),
  };
}

export function createDefaultAudioAutomationTrackState(
  totalDurationMs = DEFAULT_AUDIO_AUTOMATION_DURATION_MS,
): AudioAutomationTrackState {
  const safeTotal = resolveAutomationDurationMs(totalDurationMs);
  return {
    enabled: false,
    points: [
      { id: "flat-start", timeMs: 0, gainDb: 0 },
      { id: "flat-end", timeMs: safeTotal, gainDb: 0 },
    ],
    duckingOptions: { ...DEFAULT_AUTO_DUCKING_OPTIONS },
  };
}
