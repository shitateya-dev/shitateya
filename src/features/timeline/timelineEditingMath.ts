import { useSyncExternalStore } from "react";
import { buildDeterministicWaveform } from "../../app/timecode";
import type {
  MediaAssetDto_Serialize,
  SubtitleCueDto,
  TimelineClipDto_Serialize,
  TimelineSnapshotDto_Serialize,
  TimelineTrackDto_Serialize,
} from "../../generated/bindings";
import { computeClipFadeEnvelope, MAX_FADE_MS } from "./playbackEngine";

// ---------------------------------------------------------------------------
// 1. In / Out Point Range (I / O / Alt+X)
// ---------------------------------------------------------------------------

export interface TimelineInOutRange {
  inMs: number | null;
  outMs: number | null;
}

export interface InOutRangeMetrics {
  hasIn: boolean;
  hasOut: boolean;
  isComplete: boolean;
  startMs: number | null;
  endMs: number | null;
  durationMs: number;
}

export const INITIAL_IN_OUT_RANGE: TimelineInOutRange = {
  inMs: null,
  outMs: null,
};

function sanitizeTimeMs(rawMs: number): number {
  if (!Number.isFinite(rawMs)) return 0;
  return Math.max(0, Math.round(rawMs));
}

export function setRangeInPoint(range: TimelineInOutRange, timeMs: number): TimelineInOutRange {
  const nextIn = sanitizeTimeMs(timeMs);
  if (range.outMs !== null && nextIn > range.outMs) {
    return { inMs: nextIn, outMs: null };
  }
  return { inMs: nextIn, outMs: range.outMs };
}

export function setRangeOutPoint(range: TimelineInOutRange, timeMs: number): TimelineInOutRange {
  const nextOut = sanitizeTimeMs(timeMs);
  if (range.inMs !== null && nextOut < range.inMs) {
    return { inMs: null, outMs: nextOut };
  }
  return { inMs: range.inMs, outMs: nextOut };
}

export function clearInOutRange(): TimelineInOutRange {
  return { inMs: null, outMs: null };
}

export function computeInOutRangeMetrics(range: TimelineInOutRange): InOutRangeMetrics {
  const hasIn = range.inMs !== null;
  const hasOut = range.outMs !== null;
  if (range.inMs !== null && range.outMs !== null && range.outMs > range.inMs) {
    return {
      hasIn: true,
      hasOut: true,
      isComplete: true,
      startMs: range.inMs,
      endMs: range.outMs,
      durationMs: range.outMs - range.inMs,
    };
  }
  return {
    hasIn,
    hasOut,
    isComplete: false,
    startMs: range.inMs,
    endMs: range.outMs,
    durationMs: 0,
  };
}

// ---------------------------------------------------------------------------
// 2. Shared Clip Reference & Move Plan Types
// ---------------------------------------------------------------------------

export interface ClipRef {
  trackId: string;
  clipId: string;
}

export interface ClipMoveStep {
  fromTrackId: string;
  toTrackId: string;
  clipId: string;
  origStartMs: number;
  targetStartMs: number;
}

export interface RippleDeletePlan {
  removals: ClipRef[];
  shifts: ClipMoveStep[];
  totalClosedMs: number;
}

export interface TimelineGap {
  id: string;
  trackId: string;
  startMs: number;
  endMs: number;
  durationMs: number;
}

export interface BatchMovePlan {
  clampedDeltaMs: number;
  steps: ClipMoveStep[];
}

function clipRefKey(ref: ClipRef): string {
  return `${ref.trackId}::${ref.clipId}`;
}

export function findClipsIntersectingRange(
  timeline: TimelineSnapshotDto_Serialize,
  range: TimelineInOutRange,
): ClipRef[] {
  const metrics = computeInOutRangeMetrics(range);
  if (!metrics.isComplete || metrics.startMs === null || metrics.endMs === null) {
    return [];
  }
  const rangeStart = metrics.startMs;
  const rangeEnd = metrics.endMs;
  const matched: ClipRef[] = [];
  for (const track of timeline.tracks) {
    if (track.kind === "subtitle") continue;
    for (const clip of track.clips) {
      const clipEnd = clip.startMs + clip.durationMs;
      if (clipEnd > rangeStart && clip.startMs < rangeEnd) {
        matched.push({ trackId: track.id, clipId: clip.id });
      }
    }
  }
  return matched;
}

// ---------------------------------------------------------------------------
// 3. Ripple Delete & Auto-Shift Calculation
// ---------------------------------------------------------------------------

function mergeIntervals(intervals: [number, number][]): [number, number][] {
  if (intervals.length <= 1) return intervals;
  const sorted = [...intervals].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: [number, number][] = [sorted[0]];
  for (let i = 1; i < sorted.length; i += 1) {
    const [start, end] = sorted[i];
    const last = merged[merged.length - 1];
    if (start <= last[1]) {
      last[1] = Math.max(last[1], end);
    } else {
      merged.push([start, end]);
    }
  }
  return merged;
}

/**
 * Computes a collision-safe ripple delete plan for one or more clips.
 * Remaining clips on each affected track are shifted left by the merged
 * duration of removed clips preceding them.
 */
export function computeRippleDeletePlan(
  timeline: TimelineSnapshotDto_Serialize,
  targets: ClipRef[],
  lockedTrackIds?: readonly string[],
): RippleDeletePlan {
  const lockedSet = new Set(lockedTrackIds ?? []);
  const dedup = new Map<string, ClipRef>();
  for (const target of targets) {
    if (lockedSet.has(target.trackId)) continue;
    dedup.set(clipRefKey(target), target);
  }

  const removals: ClipRef[] = [];
  const shifts: ClipMoveStep[] = [];
  let totalClosedMs = 0;

  for (const track of timeline.tracks) {
    if (track.kind === "subtitle" || lockedSet.has(track.id)) continue;
    const removedIds = new Set<string>();
    const removedIntervals: [number, number][] = [];

    for (const clip of track.clips) {
      const key = clipRefKey({ trackId: track.id, clipId: clip.id });
      if (dedup.has(key)) {
        removedIds.add(clip.id);
        removals.push({ trackId: track.id, clipId: clip.id });
        removedIntervals.push([clip.startMs, clip.startMs + Math.max(0, clip.durationMs)]);
      }
    }

    if (removedIds.size === 0) continue;

    const mergedRemoved = mergeIntervals(removedIntervals);
    for (const [start, end] of mergedRemoved) {
      totalClosedMs += Math.max(0, end - start);
    }

    const surviving = track.clips
      .filter((clip) => !removedIds.has(clip.id))
      .slice()
      .sort((a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id));

    for (const clip of surviving) {
      let shiftMs = 0;
      for (const [start, end] of mergedRemoved) {
        if (clip.startMs >= end) {
          shiftMs += end - start;
        } else if (clip.startMs > start) {
          shiftMs += clip.startMs - start;
        }
      }
      const targetStartMs = Math.max(0, Math.round(clip.startMs - shiftMs));
      if (targetStartMs !== clip.startMs) {
        shifts.push({
          fromTrackId: track.id,
          toTrackId: track.id,
          clipId: clip.id,
          origStartMs: clip.startMs,
          targetStartMs,
        });
      }
    }
  }

  return {
    removals,
    shifts,
    totalClosedMs,
  };
}

// ---------------------------------------------------------------------------
// 4. Track Gap Detection & Close-Gap Move Planning
// ---------------------------------------------------------------------------

export function detectTrackGaps(track: TimelineTrackDto_Serialize, minGapMs = 50): TimelineGap[] {
  if (track.kind === "subtitle" || track.clips.length === 0) {
    return [];
  }
  const threshold = Math.max(1, Math.round(minGapMs));
  const sorted = track.clips
    .slice()
    .sort((a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id));

  const gaps: TimelineGap[] = [];
  let cursorMs = 0;

  for (const clip of sorted) {
    const startMs = Math.max(0, Math.round(clip.startMs));
    const endMs = startMs + Math.max(0, Math.round(clip.durationMs));
    if (startMs - cursorMs >= threshold) {
      gaps.push({
        id: `${track.id}:${cursorMs}:${startMs}`,
        trackId: track.id,
        startMs: cursorMs,
        endMs: startMs,
        durationMs: startMs - cursorMs,
      });
    }
    cursorMs = Math.max(cursorMs, endMs);
  }

  return gaps;
}

export function detectAllTimelineGaps(
  timeline: TimelineSnapshotDto_Serialize,
  minGapMs = 50,
): TimelineGap[] {
  const allGaps: TimelineGap[] = [];
  for (const track of timeline.tracks) {
    allGaps.push(...detectTrackGaps(track, minGapMs));
  }
  return allGaps;
}

export function computeCloseGapPlan(
  timeline: TimelineSnapshotDto_Serialize,
  gap: TimelineGap,
): ClipMoveStep[] {
  const track = timeline.tracks.find((item) => item.id === gap.trackId);
  if (!track || track.kind === "subtitle" || gap.durationMs <= 0) {
    return [];
  }
  const sorted = track.clips
    .slice()
    .sort((a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id));

  const steps: ClipMoveStep[] = [];
  for (const clip of sorted) {
    if (clip.startMs >= gap.endMs) {
      const targetStartMs = Math.max(0, Math.round(clip.startMs - gap.durationMs));
      if (targetStartMs !== clip.startMs) {
        steps.push({
          fromTrackId: track.id,
          toTrackId: track.id,
          clipId: clip.id,
          origStartMs: clip.startMs,
          targetStartMs,
        });
      }
    }
  }
  return steps;
}

export function computeCloseAllTrackGapsPlan(
  timeline: TimelineSnapshotDto_Serialize,
  trackId?: string,
  minGapMs = 50,
  lockedTrackIds?: readonly string[],
): ClipMoveStep[] {
  const lockedSet = new Set(lockedTrackIds ?? []);
  const threshold = Math.max(1, Math.round(minGapMs));
  const targetTracks = trackId
    ? timeline.tracks.filter(
        (item) => item.id === trackId && item.kind !== "subtitle" && !lockedSet.has(item.id),
      )
    : timeline.tracks.filter((item) => item.kind !== "subtitle" && !lockedSet.has(item.id));

  const steps: ClipMoveStep[] = [];
  for (const track of targetTracks) {
    if (track.clips.length === 0) continue;
    const sorted = track.clips
      .slice()
      .sort((a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id));

    let cursorMs = 0;
    for (const clip of sorted) {
      const gapBefore = clip.startMs - cursorMs;
      const targetStartMs = gapBefore >= threshold ? cursorMs : Math.min(clip.startMs, cursorMs);
      const clampedTarget = Math.max(0, Math.round(targetStartMs));
      if (clampedTarget !== clip.startMs) {
        steps.push({
          fromTrackId: track.id,
          toTrackId: track.id,
          clipId: clip.id,
          origStartMs: clip.startMs,
          targetStartMs: clampedTarget,
        });
      }
      cursorMs = Math.max(cursorMs, clampedTarget + Math.max(0, Math.round(clip.durationMs)));
    }
  }
  return steps;
}

// ---------------------------------------------------------------------------
// 5. Multi-Clip Selection & Batch Delta Move Planning
// ---------------------------------------------------------------------------

export function isClipInSelection(selection: ClipRef[], trackId: string, clipId: string): boolean {
  return selection.some((item) => item.trackId === trackId && item.clipId === clipId);
}

export function toggleMultiClipSelection(
  current: ClipRef[],
  target: ClipRef,
  additive: boolean,
): ClipRef[] {
  if (!additive) {
    return [target];
  }
  const exists = isClipInSelection(current, target.trackId, target.clipId);
  if (exists) {
    return current.filter(
      (item) => !(item.trackId === target.trackId && item.clipId === target.clipId),
    );
  }
  return [...current, target];
}

export function selectClipRangeOnTrack(
  track: TimelineTrackDto_Serialize,
  anchorClipId: string,
  targetClipId: string,
): ClipRef[] {
  const sorted = track.clips
    .slice()
    .sort((a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id));
  const anchorIdx = sorted.findIndex((clip) => clip.id === anchorClipId);
  const targetIdx = sorted.findIndex((clip) => clip.id === targetClipId);
  if (anchorIdx < 0 || targetIdx < 0) {
    return [{ trackId: track.id, clipId: targetClipId }];
  }
  const low = Math.min(anchorIdx, targetIdx);
  const high = Math.max(anchorIdx, targetIdx);
  return sorted.slice(low, high + 1).map((clip) => ({
    trackId: track.id,
    clipId: clip.id,
  }));
}

export function pruneClipSelection(
  selection: ClipRef[],
  timeline: TimelineSnapshotDto_Serialize | null,
): ClipRef[] {
  if (!timeline || selection.length === 0) return [];
  const seen = new Set<string>();
  const valid: ClipRef[] = [];
  for (const ref of selection) {
    const key = clipRefKey(ref);
    if (seen.has(key)) continue;
    const track = timeline.tracks.find((item) => item.id === ref.trackId);
    if (track?.clips.some((clip) => clip.id === ref.clipId)) {
      seen.add(key);
      valid.push(ref);
    }
  }
  return valid;
}

/**
 * Computes a collision-safe batch delta move plan for multiple selected clips.
 * Clamps delta so the earliest selected clip never moves before 0ms while keeping
 * exact relative offsets between all selected clips.
 * Orders steps descending when shifting right and ascending when shifting left.
 */
export function computeBatchMovePlan(
  timeline: TimelineSnapshotDto_Serialize,
  selected: ClipRef[],
  deltaMs: number,
): BatchMovePlan {
  const validRefs = pruneClipSelection(selected, timeline);
  const roundedDelta = Number.isFinite(deltaMs) ? Math.round(deltaMs) : 0;
  if (validRefs.length === 0 || roundedDelta === 0) {
    return { clampedDeltaMs: 0, steps: [] };
  }

  const resolved: { trackId: string; clip: TimelineClipDto_Serialize }[] = [];
  for (const ref of validRefs) {
    const track = timeline.tracks.find((item) => item.id === ref.trackId);
    const clip = track?.clips.find((item) => item.id === ref.clipId);
    if (track && clip) {
      resolved.push({ trackId: track.id, clip });
    }
  }
  if (resolved.length === 0) {
    return { clampedDeltaMs: 0, steps: [] };
  }

  const minStartMs = Math.min(...resolved.map((entry) => entry.clip.startMs));
  const clampedDeltaMs = Math.max(-minStartMs, roundedDelta);
  if (clampedDeltaMs === 0) {
    return { clampedDeltaMs: 0, steps: [] };
  }

  const ordered = resolved
    .slice()
    .sort((a, b) =>
      clampedDeltaMs > 0
        ? b.clip.startMs - a.clip.startMs || b.clip.id.localeCompare(a.clip.id)
        : a.clip.startMs - b.clip.startMs || a.clip.id.localeCompare(b.clip.id),
    );

  const steps: ClipMoveStep[] = ordered.map(({ trackId, clip }) => ({
    fromTrackId: trackId,
    toTrackId: trackId,
    clipId: clip.id,
    origStartMs: clip.startMs,
    targetStartMs: Math.max(0, Math.round(clip.startMs + clampedDeltaMs)),
  }));

  return { clampedDeltaMs, steps };
}

// ---------------------------------------------------------------------------
// 6. Real 64-Point Audio Waveform SVG & Fade Handle Drag Math
// ---------------------------------------------------------------------------

export const WAVEFORM_SAMPLE_COUNT = 64;

export interface WaveformSvgParams {
  peaks: number[];
  width: number;
  height: number;
  clipDurationMs: number;
  fadeInMs: number;
  fadeOutMs: number;
  duckingGains?: number[];
}

export interface WaveformDuckedSegment {
  x: number;
  width: number;
}

export interface WaveformSvgGeometry {
  mirrorPath: string;
  topEnvelopePath: string;
  fadeInCurvePath: string;
  fadeOutCurvePath: string;
  fadeInWidthPx: number;
  fadeOutWidthPx: number;
  duckedSegments: WaveformDuckedSegment[];
  pointCount: number;
}

export function sampleAudioClipPeaks64(
  clip: Pick<TimelineClipDto_Serialize, "id" | "sourceInMs" | "durationMs">,
  asset: Pick<MediaAssetDto_Serialize, "waveformPeaks" | "durationMs"> | undefined,
  sampleCount = WAVEFORM_SAMPLE_COUNT,
): number[] {
  const count = Math.max(8, Math.round(sampleCount));
  const realPeaks =
    asset?.waveformPeaks?.filter((v): v is number => typeof v === "number" && Number.isFinite(v)) ??
    [];

  if (realPeaks.length > 0) {
    const totalAssetDur = Math.max(1, asset?.durationMs ?? Math.max(clip.durationMs, 1000));
    const startRatio = Math.min(0.95, Math.max(0, clip.sourceInMs / totalAssetDur));
    const spanRatio = Math.min(1 - startRatio, Math.max(0.05, clip.durationMs / totalAssetDur));
    const sampled: number[] = [];
    for (let i = 0; i < count; i += 1) {
      const t = count > 1 ? i / (count - 1) : 0;
      const peakPos = (startRatio + t * spanRatio) * (realPeaks.length - 1);
      const lowIdx = Math.max(0, Math.min(realPeaks.length - 1, Math.floor(peakPos)));
      const highIdx = Math.max(0, Math.min(realPeaks.length - 1, Math.ceil(peakPos)));
      const frac = peakPos - lowIdx;
      const interp = realPeaks[lowIdx] * (1 - frac) + realPeaks[highIdx] * frac;
      sampled.push(Math.max(0.06, Math.min(1, Number(interp.toFixed(4)))));
    }
    return sampled;
  }

  return buildDeterministicWaveform(clip.id, count).map((bar) =>
    Math.max(0.06, Math.min(1, Number(bar.amp.toFixed(4)))),
  );
}

export function buildWaveformSvgGeometry({
  peaks,
  width,
  height,
  clipDurationMs,
  fadeInMs,
  fadeOutMs,
  duckingGains,
}: WaveformSvgParams): WaveformSvgGeometry {
  const safeWidth = Math.max(16, width);
  const safeHeight = Math.max(8, height);
  const safeDur = Math.max(1, clipDurationMs);
  const count = peaks.length;

  if (count === 0) {
    return {
      mirrorPath: "",
      topEnvelopePath: "",
      fadeInCurvePath: "",
      fadeOutCurvePath: "",
      fadeInWidthPx: 0,
      fadeOutWidthPx: 0,
      duckedSegments: [],
      pointCount: 0,
    };
  }

  const cy = safeHeight / 2;
  const maxHalfAmp = Math.max(2, cy - 1.5);
  const upperPoints: string[] = [];
  const lowerPoints: string[] = [];
  const duckedSegments: WaveformDuckedSegment[] = [];
  const stepWidth = safeWidth / Math.max(1, count - 1);

  let activeDuckStart: number | null = null;

  for (let i = 0; i < count; i += 1) {
    const ratio = count > 1 ? i / (count - 1) : 0;
    const x = ratio * safeWidth;
    const elapsedMs = ratio * safeDur;
    const fadeGain = computeClipFadeEnvelope(elapsedMs, safeDur, fadeInMs, fadeOutMs);
    const duckGain =
      duckingGains && i < duckingGains.length ? Math.max(0.08, Math.min(1, duckingGains[i])) : 1;

    if (duckGain < 0.92) {
      if (activeDuckStart === null) activeDuckStart = x;
    } else if (activeDuckStart !== null) {
      duckedSegments.push({
        x: Number(activeDuckStart.toFixed(2)),
        width: Number(Math.max(stepWidth, x - activeDuckStart).toFixed(2)),
      });
      activeDuckStart = null;
    }

    const baseAmp = Math.max(0.04, Math.min(1, peaks[i]));
    const effectiveAmp = Math.max(0.03, baseAmp * fadeGain * duckGain);
    const halfH = effectiveAmp * maxHalfAmp;
    const topY = cy - halfH;
    const botY = cy + halfH;

    upperPoints.push(`${x.toFixed(2)} ${topY.toFixed(2)}`);
    lowerPoints.push(`${x.toFixed(2)} ${botY.toFixed(2)}`);
  }

  if (activeDuckStart !== null) {
    duckedSegments.push({
      x: Number(activeDuckStart.toFixed(2)),
      width: Number(Math.max(stepWidth, safeWidth - activeDuckStart).toFixed(2)),
    });
  }

  const topEnvelopePath = `M ${upperPoints.join(" L ")}`;
  const mirrorPath = `M ${upperPoints.join(" L ")} L ${lowerPoints.reverse().join(" L ")} Z`;

  const clampedFadeIn = Math.max(0, Math.min(safeDur, fadeInMs));
  const clampedFadeOut = Math.max(0, Math.min(safeDur, fadeOutMs));
  const fadeInWidthPx = Number(((clampedFadeIn / safeDur) * safeWidth).toFixed(2));
  const fadeOutWidthPx = Number(((clampedFadeOut / safeDur) * safeWidth).toFixed(2));

  const fadeInCurvePath =
    fadeInWidthPx > 0.5
      ? `M 0 ${safeHeight.toFixed(2)} Q ${(fadeInWidthPx * 0.45).toFixed(2)} ${(safeHeight * 0.15).toFixed(2)} ${fadeInWidthPx.toFixed(2)} 0`
      : "";

  const fadeOutStartX = Math.max(0, safeWidth - fadeOutWidthPx);
  const fadeOutCurvePath =
    fadeOutWidthPx > 0.5
      ? `M ${fadeOutStartX.toFixed(2)} 0 Q ${(fadeOutStartX + fadeOutWidthPx * 0.55).toFixed(2)} ${(safeHeight * 0.15).toFixed(2)} ${safeWidth.toFixed(2)} ${safeHeight.toFixed(2)}`
      : "";

  return {
    mirrorPath,
    topEnvelopePath,
    fadeInCurvePath,
    fadeOutCurvePath,
    fadeInWidthPx,
    fadeOutWidthPx,
    duckedSegments,
    pointCount: count,
  };
}

export interface FadeHandleDragParams {
  edge: "in" | "out";
  origFadeMs: number;
  deltaPx: number;
  pxPerSecond: number;
  clipDurationMs: number;
  oppositeFadeMs?: number;
}

export function computeFadeHandleDragMs({
  edge,
  origFadeMs,
  deltaPx,
  pxPerSecond,
  clipDurationMs,
  oppositeFadeMs = 0,
}: FadeHandleDragParams): number {
  const safePxPerSec = Math.max(1, pxPerSecond);
  const deltaMs = (deltaPx / safePxPerSec) * 1000;
  const signedDelta = edge === "in" ? deltaMs : -deltaMs;
  const maxAllowed = Math.max(
    0,
    Math.min(MAX_FADE_MS, Math.round(clipDurationMs - Math.max(0, oppositeFadeMs))),
  );
  return Math.max(0, Math.min(maxAllowed, Math.round(origFadeMs + signedDelta)));
}

// ---------------------------------------------------------------------------
// 7. Cross-Panel Timeline Editing Session Store (I/O Range + Multi-Select + Gap)
// ---------------------------------------------------------------------------

export interface TimelineEditingSessionState {
  inOutRange: TimelineInOutRange;
  selectedClips: ClipRef[];
  selectedGap: TimelineGap | null;
  lockedTrackIds: readonly string[];
}

const INITIAL_SESSION_STATE: TimelineEditingSessionState = {
  inOutRange: INITIAL_IN_OUT_RANGE,
  selectedClips: [],
  selectedGap: null,
  lockedTrackIds: [],
};

export function isTrackLocked(lockedTrackIds: readonly string[], trackId: string): boolean {
  return lockedTrackIds.includes(trackId);
}

let sharedEditingSession: TimelineEditingSessionState = INITIAL_SESSION_STATE;
const sessionListeners = new Set<() => void>();

function emitSessionChange(): void {
  for (const listener of sessionListeners) {
    listener();
  }
}

export function getTimelineEditingSession(): TimelineEditingSessionState {
  return sharedEditingSession;
}

export function subscribeTimelineEditingSession(listener: () => void): () => void {
  sessionListeners.add(listener);
  return () => {
    sessionListeners.delete(listener);
  };
}

export function useTimelineEditingSession(): TimelineEditingSessionState {
  return useSyncExternalStore(
    subscribeTimelineEditingSession,
    getTimelineEditingSession,
    getTimelineEditingSession,
  );
}

export const timelineEditingStoreActions = {
  setInPoint(timeMs: number): TimelineInOutRange {
    const nextRange = setRangeInPoint(sharedEditingSession.inOutRange, timeMs);
    sharedEditingSession = {
      ...sharedEditingSession,
      inOutRange: nextRange,
    };
    emitSessionChange();
    return nextRange;
  },

  setOutPoint(timeMs: number): TimelineInOutRange {
    const nextRange = setRangeOutPoint(sharedEditingSession.inOutRange, timeMs);
    sharedEditingSession = {
      ...sharedEditingSession,
      inOutRange: nextRange,
    };
    emitSessionChange();
    return nextRange;
  },

  setInOutRange(range: TimelineInOutRange): void {
    sharedEditingSession = {
      ...sharedEditingSession,
      inOutRange: {
        inMs: range.inMs === null ? null : sanitizeTimeMs(range.inMs),
        outMs: range.outMs === null ? null : sanitizeTimeMs(range.outMs),
      },
    };
    emitSessionChange();
  },

  clearInOutRange(): void {
    sharedEditingSession = {
      ...sharedEditingSession,
      inOutRange: clearInOutRange(),
    };
    emitSessionChange();
  },

  setSelectedClips(clips: ClipRef[]): void {
    sharedEditingSession = {
      ...sharedEditingSession,
      selectedClips: clips,
      selectedGap: clips.length > 0 ? null : sharedEditingSession.selectedGap,
    };
    emitSessionChange();
  },

  toggleClipSelection(target: ClipRef, additive: boolean): ClipRef[] {
    const next = toggleMultiClipSelection(sharedEditingSession.selectedClips, target, additive);
    sharedEditingSession = {
      ...sharedEditingSession,
      selectedClips: next,
      selectedGap: null,
    };
    emitSessionChange();
    return next;
  },

  clearClipSelection(): void {
    sharedEditingSession = {
      ...sharedEditingSession,
      selectedClips: [],
    };
    emitSessionChange();
  },

  selectGap(gap: TimelineGap | null): void {
    sharedEditingSession = {
      ...sharedEditingSession,
      selectedGap: gap,
      selectedClips: gap ? [] : sharedEditingSession.selectedClips,
    };
    emitSessionChange();
  },

  toggleTrackLock(trackId: string): readonly string[] {
    const exists = sharedEditingSession.lockedTrackIds.includes(trackId);
    const nextLocked = exists
      ? sharedEditingSession.lockedTrackIds.filter((id) => id !== trackId)
      : [...sharedEditingSession.lockedTrackIds, trackId];
    sharedEditingSession = {
      ...sharedEditingSession,
      lockedTrackIds: nextLocked,
      selectedClips: exists
        ? sharedEditingSession.selectedClips
        : sharedEditingSession.selectedClips.filter((ref) => ref.trackId !== trackId),
      selectedGap:
        !exists && sharedEditingSession.selectedGap?.trackId === trackId
          ? null
          : sharedEditingSession.selectedGap,
    };
    emitSessionChange();
    return nextLocked;
  },

  setTrackLocked(trackId: string, locked: boolean): readonly string[] {
    const exists = sharedEditingSession.lockedTrackIds.includes(trackId);
    if (exists === locked) {
      return sharedEditingSession.lockedTrackIds;
    }
    return timelineEditingStoreActions.toggleTrackLock(trackId);
  },

  setLockedTrackIds(trackIds: readonly string[]): void {
    const dedup = Array.from(new Set(trackIds));
    const lockedSet = new Set(dedup);
    sharedEditingSession = {
      ...sharedEditingSession,
      lockedTrackIds: dedup,
      selectedClips: sharedEditingSession.selectedClips.filter(
        (ref) => !lockedSet.has(ref.trackId),
      ),
      selectedGap:
        sharedEditingSession.selectedGap && lockedSet.has(sharedEditingSession.selectedGap.trackId)
          ? null
          : sharedEditingSession.selectedGap,
    };
    emitSessionChange();
  },

  clearTrackLocks(): void {
    if (sharedEditingSession.lockedTrackIds.length === 0) return;
    sharedEditingSession = {
      ...sharedEditingSession,
      lockedTrackIds: [],
    };
    emitSessionChange();
  },

  resetTimelineEditingSession(): void {
    sharedEditingSession = INITIAL_SESSION_STATE;
    emitSessionChange();
  },
};

// ---------------------------------------------------------------------------
// 8. Subtitle Cue Direct Drag Move, Edge Trim & Blade Split Math (Issue #129)
// ---------------------------------------------------------------------------

export const MIN_SUBTITLE_CUE_DURATION_MS = 200;

export interface SubtitleCueMoveParams {
  origStartMs: number;
  origEndMs: number;
  deltaMs: number;
  snapPointsMs?: readonly number[];
  snapEnabled?: boolean;
  snapThresholdMs?: number;
}

export interface SubtitleCueMoveResult {
  startMs: number;
  endMs: number;
  durationMs: number;
  snapGuideMs: number | null;
}

export interface SubtitleCueTrimParams {
  origStartMs: number;
  origEndMs: number;
  deltaMs: number;
  minDurationMs?: number;
  snapPointsMs?: readonly number[];
  snapEnabled?: boolean;
  snapThresholdMs?: number;
}

export interface SubtitleCueTrimResult {
  startMs: number;
  endMs: number;
  durationMs: number;
  snapGuideMs: number | null;
}

export interface SubtitleCueSplitOptions {
  minSegmentMs?: number;
  secondCueId?: string;
  existingCueIds?: ReadonlySet<string>;
}

export interface SubtitleCueSplitResult {
  firstCue: SubtitleCueDto;
  secondCue: SubtitleCueDto;
  splitMs: number;
}

/**
 * Collects magnetic snap targets for subtitle cue drag/trim operations,
 * including 0ms, playhead, all media clips, extra timeline points (markers/adjustment clips),
 * and other subtitle cues while excluding the cue currently being edited.
 */
export function collectSubtitleSnapPoints(
  timeline: TimelineSnapshotDto_Serialize,
  playheadMs: number,
  extraSnapPoints: readonly number[] = [],
  ignoreCueId?: string,
): number[] {
  const points = new Set<number>([0, sanitizeTimeMs(playheadMs)]);

  for (const pt of extraSnapPoints) {
    if (Number.isFinite(pt)) {
      points.add(sanitizeTimeMs(pt));
    }
  }

  for (const track of timeline.tracks) {
    for (const clip of track.clips) {
      const start = sanitizeTimeMs(clip.startMs);
      const end = start + Math.max(0, Math.round(clip.durationMs));
      points.add(start);
      points.add(end);
    }
    for (const cue of track.subtitleCues) {
      if (ignoreCueId && cue.id === ignoreCueId) continue;
      points.add(sanitizeTimeMs(cue.startMs));
      points.add(sanitizeTimeMs(cue.endMs));
    }
  }

  return [...points];
}

/**
 * Computes next start/end timestamps when dragging a subtitle cue bar horizontally,
 * clamping start to >= 0ms and applying optional magnetic snap to both start and end edges.
 */
export function computeSubtitleCueMove({
  origStartMs,
  origEndMs,
  deltaMs,
  snapPointsMs = [],
  snapEnabled = false,
  snapThresholdMs = 120,
}: SubtitleCueMoveParams): SubtitleCueMoveResult {
  const safeOrigStart = sanitizeTimeMs(origStartMs);
  const rawDuration = Math.round(origEndMs - origStartMs);
  const durationMs =
    Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : MIN_SUBTITLE_CUE_DURATION_MS;
  const roundedDelta = Number.isFinite(deltaMs) ? Math.round(deltaMs) : 0;
  const rawStartMs = Math.max(0, safeOrigStart + roundedDelta);

  if (!snapEnabled || snapPointsMs.length === 0) {
    return {
      startMs: rawStartMs,
      endMs: rawStartMs + durationMs,
      durationMs,
      snapGuideMs: null,
    };
  }

  const threshold = Math.max(1, Math.round(snapThresholdMs));
  let bestDist = threshold + 1;
  let snappedStartMs = rawStartMs;
  let snapGuideMs: number | null = null;

  for (const rawPt of snapPointsMs) {
    if (!Number.isFinite(rawPt)) continue;
    const pt = sanitizeTimeMs(rawPt);

    const startDist = Math.abs(rawStartMs - pt);
    if (startDist < bestDist) {
      bestDist = startDist;
      snappedStartMs = pt;
      snapGuideMs = pt;
    }

    const endDist = Math.abs(rawStartMs + durationMs - pt);
    if (endDist < bestDist && pt >= durationMs) {
      bestDist = endDist;
      snappedStartMs = pt - durationMs;
      snapGuideMs = pt;
    }
  }

  const finalStartMs = Math.max(0, snappedStartMs);
  return {
    startMs: finalStartMs,
    endMs: finalStartMs + durationMs,
    durationMs,
    snapGuideMs,
  };
}

/**
 * Computes next start/end timestamps when trimming a subtitle cue's left edge,
 * keeping endMs fixed and guaranteeing startMs >= 0 and duration >= minDurationMs (default 200ms).
 */
export function computeSubtitleCueTrimLeft({
  origStartMs,
  origEndMs,
  deltaMs,
  minDurationMs = MIN_SUBTITLE_CUE_DURATION_MS,
  snapPointsMs = [],
  snapEnabled = false,
  snapThresholdMs = 120,
}: SubtitleCueTrimParams): SubtitleCueTrimResult {
  const minDur = Math.max(1, Math.round(minDurationMs));
  const safeOrigStart = sanitizeTimeMs(origStartMs);
  const fixedEndMs = Math.max(minDur, sanitizeTimeMs(origEndMs));
  const maxStartMs = Math.max(0, fixedEndMs - minDur);
  const roundedDelta = Number.isFinite(deltaMs) ? Math.round(deltaMs) : 0;
  const rawStartMs = Math.max(0, Math.min(maxStartMs, safeOrigStart + roundedDelta));

  let finalStartMs = rawStartMs;
  let snapGuideMs: number | null = null;

  if (snapEnabled && snapPointsMs.length > 0) {
    const threshold = Math.max(1, Math.round(snapThresholdMs));
    let bestDist = threshold + 1;
    for (const rawPt of snapPointsMs) {
      if (!Number.isFinite(rawPt)) continue;
      const pt = sanitizeTimeMs(rawPt);
      if (pt < 0 || pt > maxStartMs) continue;
      const dist = Math.abs(rawStartMs - pt);
      if (dist < bestDist) {
        bestDist = dist;
        finalStartMs = pt;
        snapGuideMs = pt;
      }
    }
  }

  return {
    startMs: finalStartMs,
    endMs: fixedEndMs,
    durationMs: fixedEndMs - finalStartMs,
    snapGuideMs,
  };
}

/**
 * Computes next start/end timestamps when trimming a subtitle cue's right edge,
 * keeping startMs fixed and guaranteeing duration >= minDurationMs (default 200ms).
 */
export function computeSubtitleCueTrimRight({
  origStartMs,
  origEndMs,
  deltaMs,
  minDurationMs = MIN_SUBTITLE_CUE_DURATION_MS,
  snapPointsMs = [],
  snapEnabled = false,
  snapThresholdMs = 120,
}: SubtitleCueTrimParams): SubtitleCueTrimResult {
  const minDur = Math.max(1, Math.round(minDurationMs));
  const fixedStartMs = sanitizeTimeMs(origStartMs);
  const minEndMs = fixedStartMs + minDur;
  const safeOrigEnd = Math.max(minEndMs, sanitizeTimeMs(origEndMs));
  const roundedDelta = Number.isFinite(deltaMs) ? Math.round(deltaMs) : 0;
  const rawEndMs = Math.max(minEndMs, safeOrigEnd + roundedDelta);

  let finalEndMs = rawEndMs;
  let snapGuideMs: number | null = null;

  if (snapEnabled && snapPointsMs.length > 0) {
    const threshold = Math.max(1, Math.round(snapThresholdMs));
    let bestDist = threshold + 1;
    for (const rawPt of snapPointsMs) {
      if (!Number.isFinite(rawPt)) continue;
      const pt = sanitizeTimeMs(rawPt);
      if (pt < minEndMs) continue;
      const dist = Math.abs(rawEndMs - pt);
      if (dist < bestDist) {
        bestDist = dist;
        finalEndMs = pt;
        snapGuideMs = pt;
      }
    }
  }

  return {
    startMs: fixedStartMs,
    endMs: finalEndMs,
    durationMs: finalEndMs - fixedStartMs,
    snapGuideMs,
  };
}

const SUBTITLE_PUNCTUATION_BREAKS = new Set(["。", "、", "！", "？", "!", "?", "・", "，", "．"]);
const SUBTITLE_SPACE_BREAKS = new Set([" ", "\u3000", "\t"]);

function splitSubtitleTextAtRatio(text: string, ratio: number): [string, string] {
  const normalized = text.replace(/\r\n?/g, "\n");
  const trimmed = normalized.trim();
  if (trimmed.length === 0) {
    return ["", ""];
  }

  const lines = trimmed
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length >= 2) {
    const lineBreakIdx = Math.max(1, Math.min(lines.length - 1, Math.round(lines.length * ratio)));
    return [lines.slice(0, lineBreakIdx).join("\n"), lines.slice(lineBreakIdx).join("\n")];
  }

  const chars = Array.from(trimmed);
  if (chars.length <= 1) {
    return [trimmed, trimmed];
  }

  const targetIdx = Math.max(1, Math.min(chars.length - 1, Math.round(chars.length * ratio)));
  const searchRadius = Math.max(2, Math.floor(chars.length * 0.25));

  let bestBreakIdx: number | null = null;
  let bestDistance = searchRadius + 1;

  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i];
    let candidateBreak: number | null = null;
    if (SUBTITLE_PUNCTUATION_BREAKS.has(ch)) {
      candidateBreak = i + 1;
    } else if (SUBTITLE_SPACE_BREAKS.has(ch)) {
      candidateBreak = i;
    }
    if (candidateBreak === null || candidateBreak <= 0 || candidateBreak >= chars.length) {
      continue;
    }
    const dist = Math.abs(candidateBreak - targetIdx);
    if (dist < bestDistance) {
      const left = chars.slice(0, candidateBreak).join("").trim();
      const right = chars.slice(candidateBreak).join("").trim();
      if (left.length > 0 && right.length > 0) {
        bestDistance = dist;
        bestBreakIdx = candidateBreak;
      }
    }
  }

  const finalBreakIdx = bestBreakIdx ?? targetIdx;
  const firstText = chars.slice(0, finalBreakIdx).join("").trim();
  const secondText = chars.slice(finalBreakIdx).join("").trim();
  if (firstText.length === 0 || secondText.length === 0) {
    return [trimmed, trimmed];
  }
  return [firstText, secondText];
}

function buildSplitSubtitleCueId(
  baseId: string,
  splitMs: number,
  explicitId?: string,
  existingCueIds?: ReadonlySet<string>,
): string {
  if (explicitId && !existingCueIds?.has(explicitId)) {
    return explicitId;
  }
  const stem = `${baseId}_split_${splitMs}`;
  if (!existingCueIds?.has(stem)) {
    return stem;
  }
  let suffix = 2;
  while (existingCueIds?.has(`${stem}_${suffix}`)) {
    suffix += 1;
  }
  return `${stem}_${suffix}`;
}

/**
 * Splits a subtitle cue into two contiguous cues at `rawSplitMs`,
 * guarding minimum duration on both halves (default 200ms) and splitting text cleanly.
 * Returns null if `rawSplitMs` is outside the splittable interior of the cue.
 */
export function splitSubtitleCueAtTime(
  cue: SubtitleCueDto,
  rawSplitMs: number,
  options: SubtitleCueSplitOptions = {},
): SubtitleCueSplitResult | null {
  if (!Number.isFinite(rawSplitMs)) return null;
  const minSeg = Math.max(1, Math.round(options.minSegmentMs ?? MIN_SUBTITLE_CUE_DURATION_MS));
  const startMs = sanitizeTimeMs(cue.startMs);
  const endMs = sanitizeTimeMs(cue.endMs);
  const splitMs = Math.round(rawSplitMs);

  if (splitMs < startMs + minSeg || splitMs > endMs - minSeg) {
    return null;
  }

  const ratio = (splitMs - startMs) / Math.max(1, endMs - startMs);
  const [firstText, secondText] = splitSubtitleTextAtRatio(cue.text, ratio);
  const secondCueId = buildSplitSubtitleCueId(
    cue.id,
    splitMs,
    options.secondCueId,
    options.existingCueIds,
  );

  const firstCue: SubtitleCueDto = {
    ...cue,
    startMs,
    endMs: splitMs,
    text: firstText,
    style: { ...cue.style },
  };

  const secondCue: SubtitleCueDto = {
    ...cue,
    id: secondCueId,
    startMs: splitMs,
    endMs,
    text: secondText,
    style: { ...cue.style },
  };

  return {
    firstCue,
    secondCue,
    splitMs,
  };
}

// ---------------------------------------------------------------------------
// 9. Pro Rough-Cut Editing: Q/W Ripple Trim to Playhead & I/O Lift / Extract
// ---------------------------------------------------------------------------

export const MIN_ROUGHCUT_CLIP_DURATION_MS = 100;

export type RippleTrimDirection = "head" | "tail";

export interface RippleTrimClipStep {
  trackId: string;
  clipId: string;
  startMs: number;
  durationMs: number;
  sourceInMs: number;
  trimmedMs: number;
}

export interface RippleTrimToPlayheadPlan {
  direction: RippleTrimDirection;
  trims: RippleTrimClipStep[];
  shifts: ClipMoveStep[];
  nextPlayheadMs: number;
  totalTrimmedMs: number;
}

export type InOutRangeEditMode = "lift" | "extract";

export interface RangeTrimClipStep {
  trackId: string;
  clipId: string;
  startMs: number;
  durationMs: number;
  sourceInMs: number;
}

export interface RangeSplitClipStep {
  trackId: string;
  clipId: string;
  splitAtMs: number;
  leftDurationMs: number;
  rightTargetStartMs: number;
  rightDurationMs: number;
  rightSourceInMs: number;
}

export interface InOutRangeEditPlan {
  mode: InOutRangeEditMode;
  rangeStartMs: number;
  rangeEndMs: number;
  rangeDurationMs: number;
  removals: ClipRef[];
  trims: RangeTrimClipStep[];
  splits: RangeSplitClipStep[];
  shifts: ClipMoveStep[];
  nextPlayheadMs: number;
  affectedCount: number;
}

function getClipPlaybackSpeed(clip: TimelineClipDto_Serialize): number {
  const speedEffect = clip.effects.find((effect) => effect.enabled && effect.kind === "speed");
  const raw = speedEffect?.intensity ?? 1;
  return Number.isFinite(raw) && raw > 0 ? raw : 1;
}

/**
 * Computes a Premiere Pro / DaVinci Resolve style Q/W ripple trim to playhead plan.
 * - "head" (Q): trims clip head up to playheadMs, advances sourceInMs, pulls clip & following clips left, moves playhead to clip start.
 * - "tail" (W): trims clip tail after playheadMs, pulls following clips left, keeps playhead at cut point.
 * Respects locked tracks and enforces minimum surviving clip duration.
 */
export function computeRippleTrimToPlayheadPlan(
  timeline: TimelineSnapshotDto_Serialize,
  playheadMs: number,
  direction: RippleTrimDirection,
  options?: {
    selectedClips?: readonly ClipRef[];
    lockedTrackIds?: readonly string[];
    minDurationMs?: number;
  },
): RippleTrimToPlayheadPlan {
  const targetMs = sanitizeTimeMs(playheadMs);
  const minDur = Math.max(1, Math.round(options?.minDurationMs ?? MIN_ROUGHCUT_CLIP_DURATION_MS));
  const lockedSet = new Set(options?.lockedTrackIds ?? []);

  const canTrimClip = (clip: TimelineClipDto_Serialize): boolean => {
    const start = Math.max(0, Math.round(clip.startMs));
    const dur = Math.max(0, Math.round(clip.durationMs));
    const end = start + dur;
    if (targetMs <= start || targetMs >= end) return false;
    if (direction === "head") {
      return end - targetMs >= minDur;
    }
    return targetMs - start >= minDur;
  };

  const trackTargets = new Map<
    string,
    { track: TimelineTrackDto_Serialize; clip: TimelineClipDto_Serialize }
  >();

  // 1. Prefer explicitly selected unlocked clips that strictly span playheadMs
  for (const ref of options?.selectedClips ?? []) {
    if (lockedSet.has(ref.trackId) || trackTargets.has(ref.trackId)) continue;
    const track = timeline.tracks.find((item) => item.id === ref.trackId);
    if (!track || track.kind === "subtitle") continue;
    const clip = track.clips.find((item) => item.id === ref.clipId);
    if (clip && canTrimClip(clip)) {
      trackTargets.set(track.id, { track, clip });
    }
  }

  // 2. Otherwise target all unlocked non-subtitle tracks with a clip spanning playheadMs
  if (trackTargets.size === 0) {
    for (const track of timeline.tracks) {
      if (track.kind === "subtitle" || lockedSet.has(track.id)) continue;
      const hit = track.clips.find((clip) => canTrimClip(clip));
      if (hit) {
        trackTargets.set(track.id, { track, clip: hit });
      }
    }
  }

  if (trackTargets.size === 0) {
    return {
      direction,
      trims: [],
      shifts: [],
      nextPlayheadMs: targetMs,
      totalTrimmedMs: 0,
    };
  }

  const trims: RippleTrimClipStep[] = [];
  const shifts: ClipMoveStep[] = [];
  let totalTrimmedMs = 0;
  let headCutAnchorMs: number | null = null;

  for (const { track, clip } of trackTargets.values()) {
    const origStart = Math.max(0, Math.round(clip.startMs));
    const origDur = Math.max(0, Math.round(clip.durationMs));
    const origEnd = origStart + origDur;
    const speed = getClipPlaybackSpeed(clip);

    let trimmedMs = 0;
    let nextDur = origDur;
    let nextSourceInMs = clip.sourceInMs;

    if (direction === "head") {
      trimmedMs = targetMs - origStart;
      nextDur = origDur - trimmedMs;
      nextSourceInMs = Math.max(0, Math.round(clip.sourceInMs + trimmedMs * speed));
      headCutAnchorMs = headCutAnchorMs === null ? origStart : Math.min(headCutAnchorMs, origStart);
    } else {
      nextDur = targetMs - origStart;
      trimmedMs = origDur - nextDur;
    }

    if (trimmedMs <= 0 || nextDur < minDur) continue;
    totalTrimmedMs += trimmedMs;

    trims.push({
      trackId: track.id,
      clipId: clip.id,
      startMs: origStart,
      durationMs: nextDur,
      sourceInMs: nextSourceInMs,
      trimmedMs,
    });

    const followers = track.clips
      .filter((other) => other.id !== clip.id && other.startMs >= origEnd)
      .slice()
      .sort((a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id));

    for (const follower of followers) {
      const targetStartMs = Math.max(0, Math.round(follower.startMs - trimmedMs));
      if (targetStartMs !== follower.startMs) {
        shifts.push({
          fromTrackId: track.id,
          toTrackId: track.id,
          clipId: follower.id,
          origStartMs: follower.startMs,
          targetStartMs,
        });
      }
    }
  }

  return {
    direction,
    trims,
    shifts,
    nextPlayheadMs: direction === "head" && headCutAnchorMs !== null ? headCutAnchorMs : targetMs,
    totalTrimmedMs,
  };
}

/**
 * Computes a collision-safe In/Out range Lift (;) or Extract (') edit plan across unlocked tracks.
 * - "lift": removes/trims/splits clips within [inMs, outMs], leaving a gap to preserve downstream sync.
 * - "extract": performs the same cut and shifts all downstream clips (including split right halves) left by (outMs - inMs).
 */
export function computeInOutRangeEditPlan(
  timeline: TimelineSnapshotDto_Serialize,
  range: TimelineInOutRange,
  mode: InOutRangeEditMode,
  options?: {
    lockedTrackIds?: readonly string[];
    minDurationMs?: number;
  },
): InOutRangeEditPlan {
  const metrics = computeInOutRangeMetrics(range);
  if (!metrics.isComplete || metrics.startMs === null || metrics.endMs === null) {
    return {
      mode,
      rangeStartMs: metrics.startMs ?? 0,
      rangeEndMs: metrics.endMs ?? 0,
      rangeDurationMs: 0,
      removals: [],
      trims: [],
      splits: [],
      shifts: [],
      nextPlayheadMs: metrics.startMs ?? 0,
      affectedCount: 0,
    };
  }

  const inMs = metrics.startMs;
  const outMs = metrics.endMs;
  const rangeDurationMs = metrics.durationMs;
  const minDur = Math.max(1, Math.round(options?.minDurationMs ?? MIN_ROUGHCUT_CLIP_DURATION_MS));
  const lockedSet = new Set(options?.lockedTrackIds ?? []);

  const removals: ClipRef[] = [];
  const trims: RangeTrimClipStep[] = [];
  const splits: RangeSplitClipStep[] = [];
  const shifts: ClipMoveStep[] = [];

  for (const track of timeline.tracks) {
    if (track.kind === "subtitle" || lockedSet.has(track.id)) continue;
    const sorted = track.clips
      .slice()
      .sort((a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id));

    for (const clip of sorted) {
      const clipStart = Math.max(0, Math.round(clip.startMs));
      const clipDur = Math.max(0, Math.round(clip.durationMs));
      const clipEnd = clipStart + clipDur;
      const speed = getClipPlaybackSpeed(clip);

      if (clipEnd <= inMs) {
        continue;
      }

      if (clipStart >= outMs) {
        if (mode === "extract") {
          const targetStartMs = Math.max(0, Math.round(clipStart - rangeDurationMs));
          if (targetStartMs !== clipStart) {
            shifts.push({
              fromTrackId: track.id,
              toTrackId: track.id,
              clipId: clip.id,
              origStartMs: clipStart,
              targetStartMs,
            });
          }
        }
        continue;
      }

      // Wholly inside [inMs, outMs]
      if (clipStart >= inMs && clipEnd <= outMs) {
        removals.push({ trackId: track.id, clipId: clip.id });
        continue;
      }

      // Spans across entire [inMs, outMs]
      if (clipStart < inMs && clipEnd > outMs) {
        const leftDurationMs = inMs - clipStart;
        const rightDurationMs = clipEnd - outMs;
        const rightSourceInMs = Math.max(
          0,
          Math.round(clip.sourceInMs + (outMs - clipStart) * speed),
        );
        const rightTargetStartMs = mode === "extract" ? inMs : outMs;

        if (leftDurationMs < minDur && rightDurationMs < minDur) {
          removals.push({ trackId: track.id, clipId: clip.id });
        } else if (leftDurationMs < minDur) {
          trims.push({
            trackId: track.id,
            clipId: clip.id,
            startMs: rightTargetStartMs,
            durationMs: rightDurationMs,
            sourceInMs: rightSourceInMs,
          });
        } else if (rightDurationMs < minDur) {
          trims.push({
            trackId: track.id,
            clipId: clip.id,
            startMs: clipStart,
            durationMs: leftDurationMs,
            sourceInMs: clip.sourceInMs,
          });
        } else {
          splits.push({
            trackId: track.id,
            clipId: clip.id,
            splitAtMs: outMs,
            leftDurationMs,
            rightTargetStartMs,
            rightDurationMs,
            rightSourceInMs,
          });
        }
        continue;
      }

      // Straddles inMs only
      if (clipStart < inMs && clipEnd > inMs && clipEnd <= outMs) {
        const leftDurationMs = inMs - clipStart;
        if (leftDurationMs < minDur) {
          removals.push({ trackId: track.id, clipId: clip.id });
        } else {
          trims.push({
            trackId: track.id,
            clipId: clip.id,
            startMs: clipStart,
            durationMs: leftDurationMs,
            sourceInMs: clip.sourceInMs,
          });
        }
        continue;
      }

      // Straddles outMs only
      if (clipStart >= inMs && clipStart < outMs && clipEnd > outMs) {
        const rightDurationMs = clipEnd - outMs;
        const rightSourceInMs = Math.max(
          0,
          Math.round(clip.sourceInMs + (outMs - clipStart) * speed),
        );
        if (rightDurationMs < minDur) {
          removals.push({ trackId: track.id, clipId: clip.id });
        } else {
          trims.push({
            trackId: track.id,
            clipId: clip.id,
            startMs: mode === "extract" ? inMs : outMs,
            durationMs: rightDurationMs,
            sourceInMs: rightSourceInMs,
          });
        }
      }
    }
  }

  return {
    mode,
    rangeStartMs: inMs,
    rangeEndMs: outMs,
    rangeDurationMs,
    removals,
    trims,
    splits,
    shifts,
    nextPlayheadMs: inMs,
    affectedCount: removals.length + trims.length + splits.length + shifts.length,
  };
}

/**
 * Pure helper applying an InOutRangeEditPlan directly to track arrays (used for client-local sequences / tests).
 */
export function applyInOutRangeEditPlanToTracks(
  tracks: readonly TimelineTrackDto_Serialize[],
  plan: InOutRangeEditPlan,
): TimelineTrackDto_Serialize[] {
  if (plan.affectedCount === 0) return tracks.slice();
  const removeKeys = new Set(plan.removals.map((r) => clipRefKey(r)));
  const trimByKey = new Map(
    plan.trims.map((t) => [clipRefKey({ trackId: t.trackId, clipId: t.clipId }), t]),
  );
  const splitByKey = new Map(
    plan.splits.map((s) => [clipRefKey({ trackId: s.trackId, clipId: s.clipId }), s]),
  );
  const shiftByKey = new Map(
    plan.shifts.map((m) => [clipRefKey({ trackId: m.fromTrackId, clipId: m.clipId }), m]),
  );

  return tracks.map((track) => {
    if (track.kind === "subtitle") return track;
    const nextClips: TimelineClipDto_Serialize[] = [];
    for (const clip of track.clips) {
      const key = clipRefKey({ trackId: track.id, clipId: clip.id });
      if (removeKeys.has(key)) continue;
      const splitStep = splitByKey.get(key);
      if (splitStep) {
        const leftClip: TimelineClipDto_Serialize = {
          ...clip,
          durationMs: splitStep.leftDurationMs,
        };
        const rightClip: TimelineClipDto_Serialize = {
          ...clip,
          id: `${clip.id}_r_${splitStep.splitAtMs}`,
          startMs: splitStep.rightTargetStartMs,
          durationMs: splitStep.rightDurationMs,
          sourceInMs: splitStep.rightSourceInMs,
        };
        nextClips.push(leftClip, rightClip);
        continue;
      }
      const trimStep = trimByKey.get(key);
      if (trimStep) {
        nextClips.push({
          ...clip,
          startMs: trimStep.startMs,
          durationMs: trimStep.durationMs,
          sourceInMs: trimStep.sourceInMs,
        });
        continue;
      }
      const shiftStep = shiftByKey.get(key);
      if (shiftStep) {
        nextClips.push({
          ...clip,
          startMs: shiftStep.targetStartMs,
        });
        continue;
      }
      nextClips.push(clip);
    }
    nextClips.sort((a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id));
    return { ...track, clips: nextClips };
  });
}
