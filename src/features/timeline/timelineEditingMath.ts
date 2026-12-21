import { useSyncExternalStore } from "react";
import { buildDeterministicWaveform } from "../../app/timecode";
import type {
  MediaAssetDto_Serialize,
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
): RippleDeletePlan {
  const dedup = new Map<string, ClipRef>();
  for (const target of targets) {
    dedup.set(clipRefKey(target), target);
  }

  const removals: ClipRef[] = [];
  const shifts: ClipMoveStep[] = [];
  let totalClosedMs = 0;

  for (const track of timeline.tracks) {
    if (track.kind === "subtitle") continue;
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
): ClipMoveStep[] {
  const threshold = Math.max(1, Math.round(minGapMs));
  const targetTracks = trackId
    ? timeline.tracks.filter((item) => item.id === trackId && item.kind !== "subtitle")
    : timeline.tracks.filter((item) => item.kind !== "subtitle");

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
}

const INITIAL_SESSION_STATE: TimelineEditingSessionState = {
  inOutRange: INITIAL_IN_OUT_RANGE,
  selectedClips: [],
  selectedGap: null,
};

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

  resetTimelineEditingSession(): void {
    sharedEditingSession = INITIAL_SESSION_STATE;
    emitSessionChange();
  },
};
