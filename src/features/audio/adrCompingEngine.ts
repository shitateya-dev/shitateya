/**
 * Pure TypeScript domain engine for Fairlight-class ADR Recording Cue Management
 * and Multi-Take Swipe Comping (Issue #1255).
 *
 * Strictly side-effect free (zero DOM / storage / Tauri / WebAudio I/O).
 */

export type AdrCueStatus = "pending" | "recorded" | "approved" | "rejected";
export type AdrCuePriority = "required" | "optional";

export type AdrTimebaseId =
  "24" | "23.976" | "25" | "29.97_ndf" | "29.97_df" | "30" | "59.94_df" | "60";

export interface AdrTimebasePreset {
  readonly id: AdrTimebaseId;
  readonly label: string;
  readonly fpsNum: number;
  readonly fpsDen: number;
  readonly nominalFps: number;
  readonly supportsDropFrame: boolean;
  readonly defaultDropFrame: boolean;
  readonly dropFramesPerMinute: number;
}

export interface AdrTimebaseConfig {
  readonly presetId: AdrTimebaseId;
  readonly dropFrame: boolean;
}

export interface AdrTake {
  readonly id: string;
  readonly takeNumber: number;
  readonly label: string;
  readonly starRating: number; // integer 1..5
  readonly memo: string;
  readonly durationMs: number;
  readonly pitchHz: number;
  readonly energyDb: number;
  readonly seed: number;
}

export interface AdrCompSegment {
  readonly id: string;
  readonly startMs: number; // relative to cue start [0, durationMs)
  readonly endMs: number; // relative to cue start (startMs, durationMs]
  readonly takeId: string | null; // null only when cue has 0 takes
  readonly crossfadeMs: number; // 0 for segment[0], clamped 0..min(200, min(prevLen, nextLen)/2)
}

export interface AdrCue {
  readonly id: string;
  readonly character: string;
  readonly startMs: number; // 0 <= startMs < endMs <= 86_400_000
  readonly endMs: number;
  readonly dialogue: string;
  readonly directionNote: string;
  readonly priority: AdrCuePriority;
  readonly status: AdrCueStatus;
  readonly takes: readonly AdrTake[];
  readonly segments: readonly AdrCompSegment[];
}

export interface AdrProgressSummary {
  readonly totalCount: number;
  readonly approvedCount: number;
  readonly recordedCount: number;
  readonly rejectedCount: number;
  readonly pendingCount: number;
  readonly requiredRemainingCount: number;
  readonly approvalPercent: number; // 0..100, never NaN (0 when totalCount === 0)
}

export interface AdrCompPlanSegment {
  readonly segmentId: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
  readonly takeId: string | null;
  readonly takeLabel: string;
  readonly crossfadeMs: number;
  readonly clampedCrossfade: boolean;
  readonly takeDurationMs: number;
  readonly paddedSilenceMs: number;
}

export interface AdrCompingPlan {
  readonly cueId: string;
  readonly durationMs: number;
  readonly hasGapOrOverlap: boolean;
  readonly totalCrossfadeMs: number;
  readonly segments: readonly AdrCompPlanSegment[];
}

export type AdrGuidePhase = "idle" | "preroll" | "rec" | "complete";

export interface AdrPrerollGuideState {
  readonly phase: AdrGuidePhase;
  readonly clampedElapsedMs: number;
  readonly countdownNumber: 3 | 2 | 1 | null;
  readonly streamerProgress: number; // 0..1 across preroll
  readonly recProgress: number; // 0..1 across cue guide duration
  readonly guideDurationMs: number;
  readonly totalDurationMs: number;
  readonly finished: boolean;
}

export interface AdrValidationResult<T> {
  readonly ok: boolean;
  readonly value?: T;
  readonly error: string | null;
}

export const MAX_ADR_CUES = 256;
export const MAX_ADR_TAKES_PER_CUE = 32;
export const MAX_ADR_SEGMENTS_PER_CUE = 64;
export const MAX_ADR_TIMECODE_MS = 86_400_000; // 24h
export const MAX_ADR_CROSSFADE_MS = 200;
export const MIN_ADR_SEGMENT_MS = 2;
export const ADR_PREROLL_MS = 3_000;
export const MAX_ADR_GUIDE_REC_MS = 10_000;
export const MAX_ADR_PREVIEW_PCM_SEC = 10;
export const ADR_DEFAULT_SAMPLE_RATE_HZ = 48_000;
export const ADR_MAX_TEXT_FIELD_LEN = 2_000;
export const ADR_MAX_ID_LEN = 96;

export const ADR_CUE_STATUSES: readonly AdrCueStatus[] = [
  "pending",
  "recorded",
  "approved",
  "rejected",
] as const;

export const ADR_CUE_STATUS_LABELS: Readonly<Record<AdrCueStatus, string>> = {
  pending: "未収録",
  recorded: "収録済",
  approved: "採用",
  rejected: "やり直し",
};

export const ADR_CUE_PRIORITIES: readonly AdrCuePriority[] = ["required", "optional"] as const;

export const ADR_CUE_PRIORITY_LABELS: Readonly<Record<AdrCuePriority, string>> = {
  required: "必須",
  optional: "任意",
};

export const ADR_TIMEBASE_PRESETS: readonly AdrTimebasePreset[] = [
  {
    id: "24",
    label: "24 fps",
    fpsNum: 24,
    fpsDen: 1,
    nominalFps: 24,
    supportsDropFrame: false,
    defaultDropFrame: false,
    dropFramesPerMinute: 0,
  },
  {
    id: "23.976",
    label: "23.976 fps",
    fpsNum: 24000,
    fpsDen: 1001,
    nominalFps: 24,
    supportsDropFrame: false,
    defaultDropFrame: false,
    dropFramesPerMinute: 0,
  },
  {
    id: "25",
    label: "25 fps",
    fpsNum: 25,
    fpsDen: 1,
    nominalFps: 25,
    supportsDropFrame: false,
    defaultDropFrame: false,
    dropFramesPerMinute: 0,
  },
  {
    id: "29.97_ndf",
    label: "29.97 NDF",
    fpsNum: 30000,
    fpsDen: 1001,
    nominalFps: 30,
    supportsDropFrame: false,
    defaultDropFrame: false,
    dropFramesPerMinute: 0,
  },
  {
    id: "29.97_df",
    label: "29.97 DF",
    fpsNum: 30000,
    fpsDen: 1001,
    nominalFps: 30,
    supportsDropFrame: true,
    defaultDropFrame: true,
    dropFramesPerMinute: 2,
  },
  {
    id: "30",
    label: "30 fps",
    fpsNum: 30,
    fpsDen: 1,
    nominalFps: 30,
    supportsDropFrame: false,
    defaultDropFrame: false,
    dropFramesPerMinute: 0,
  },
  {
    id: "59.94_df",
    label: "59.94 DF",
    fpsNum: 60000,
    fpsDen: 1001,
    nominalFps: 60,
    supportsDropFrame: true,
    defaultDropFrame: true,
    dropFramesPerMinute: 4,
  },
  {
    id: "60",
    label: "60 fps",
    fpsNum: 60,
    fpsDen: 1,
    nominalFps: 60,
    supportsDropFrame: false,
    defaultDropFrame: false,
    dropFramesPerMinute: 0,
  },
] as const;

const TIMEBASE_MAP: ReadonlyMap<AdrTimebaseId, AdrTimebasePreset> = new Map(
  ADR_TIMEBASE_PRESETS.map((p) => [p.id, p]),
);

export const DEFAULT_ADR_TIMEBASE: AdrTimebaseConfig = Object.freeze({
  presetId: "24",
  dropFrame: false,
});

export function getTimebasePreset(presetId: AdrTimebaseId): AdrTimebasePreset | null {
  return TIMEBASE_MAP.get(presetId) ?? null;
}

export function validateTimebaseConfig(
  config: AdrTimebaseConfig,
): AdrValidationResult<AdrTimebaseConfig> {
  const preset = getTimebasePreset(config.presetId);
  if (!preset) {
    return { ok: false, error: `未対応のフレームレート設定です: ${String(config.presetId)}` };
  }
  if (typeof config.dropFrame !== "boolean") {
    return { ok: false, error: "ドロップフレーム指定は真偽値である必要があります。" };
  }
  if (config.dropFrame && !preset.supportsDropFrame) {
    return {
      ok: false,
      error: `${preset.label} はドロップフレーム（DF）に対応していません。`,
    };
  }
  return { ok: true, value: { presetId: preset.id, dropFrame: config.dropFrame }, error: null };
}

function pad2(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(2, "0");
}

/**
 * Formats milliseconds into exact SMPTE rational FPS / Drop-Frame timecode.
 * Drop-frame follows SMPTE 12M: skip 2 frames (29.97 DF) or 4 frames (59.94 DF)
 * at the start of every minute except multiples of 10 minutes.
 */
export function formatAdrTimecode(timeMs: number, timebase: AdrTimebaseConfig): string {
  const preset = getTimebasePreset(timebase.presetId) ?? ADR_TIMEBASE_PRESETS[0];
  const useDf = timebase.dropFrame && preset.supportsDropFrame;
  const safeMs =
    typeof timeMs === "number" && Number.isFinite(timeMs)
      ? Math.max(0, Math.min(MAX_ADR_TIMECODE_MS, timeMs))
      : 0;

  // Compute integer frame count using rational fpsNum / fpsDen
  let frameNumber = Math.floor((safeMs * preset.fpsNum) / (1000 * preset.fpsDen) + 1e-9);
  const nominal = preset.nominalFps;

  if (useDf) {
    const drop = preset.dropFramesPerMinute;
    const framesPerMin = nominal * 60 - drop;
    const framesPer10Min = nominal * 600 - drop * 9;
    const d = Math.floor(frameNumber / framesPer10Min);
    const m = frameNumber % framesPer10Min;
    if (m >= drop) {
      frameNumber += drop * 9 * d + drop * Math.floor((m - drop) / framesPerMin);
    } else {
      frameNumber += drop * 9 * d;
    }
  }

  const framesPerHour = nominal * 3600;
  const framesPerMinute = nominal * 60;
  const ff = frameNumber % nominal;
  const ss = Math.floor(frameNumber / nominal) % 60;
  const mm = Math.floor(frameNumber / framesPerMinute) % 60;
  const hh = Math.floor(frameNumber / framesPerHour) % 100;
  const sep = useDf ? ";" : ":";
  return `${pad2(hh)}:${pad2(mm)}:${pad2(ss)}${sep}${pad2(ff)}`;
}

export function validateCueTiming(
  startMs: number,
  endMs: number,
): AdrValidationResult<{ startMs: number; endMs: number; durationMs: number }> {
  if (typeof startMs !== "number" || typeof endMs !== "number") {
    return { ok: false, error: "開始・終了時刻は数値で指定してください。" };
  }
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    return { ok: false, error: "開始・終了時刻に NaN や無限大は指定できません。" };
  }
  if (startMs < 0 || endMs < 0) {
    return { ok: false, error: "開始・終了時刻に負の値は指定できません。" };
  }
  if (startMs > MAX_ADR_TIMECODE_MS || endMs > MAX_ADR_TIMECODE_MS) {
    return { ok: false, error: "時刻は 24 時間（86,400,000 ms）以内で指定してください。" };
  }
  const s = Math.round(startMs);
  const e = Math.round(endMs);
  if (s >= e) {
    return { ok: false, error: "終了時刻は開始時刻より後（startMs < endMs）にしてください。" };
  }
  return {
    ok: true,
    value: { startMs: s, endMs: e, durationMs: e - s },
    error: null,
  };
}

export function cueDurationMs(cue: Pick<AdrCue, "startMs" | "endMs">): number {
  if (!Number.isFinite(cue.startMs) || !Number.isFinite(cue.endMs)) return 0;
  return Math.max(0, Math.round(cue.endMs) - Math.round(cue.startMs));
}

export function computeAdrProgress(cues: readonly AdrCue[]): AdrProgressSummary {
  const totalCount = cues.length;
  let approvedCount = 0;
  let recordedCount = 0;
  let rejectedCount = 0;
  let pendingCount = 0;
  let requiredRemainingCount = 0;

  for (const cue of cues) {
    if (cue.status === "approved") approvedCount += 1;
    else if (cue.status === "recorded") recordedCount += 1;
    else if (cue.status === "rejected") rejectedCount += 1;
    else pendingCount += 1;

    if (cue.priority === "required" && cue.status !== "approved") {
      requiredRemainingCount += 1;
    }
  }

  const approvalPercent =
    totalCount === 0 ? 0 : Math.round((approvedCount / totalCount) * 1000) / 10;

  return {
    totalCount,
    approvedCount,
    recordedCount,
    rejectedCount,
    pendingCount,
    requiredRemainingCount,
    approvalPercent,
  };
}

export function clampCrossfadeForBoundary(
  rawMs: number,
  prevLenMs: number,
  nextLenMs: number,
): { value: number; clamped: boolean } {
  const safePrev = Number.isFinite(prevLenMs) ? Math.max(0, prevLenMs) : 0;
  const safeNext = Number.isFinite(nextLenMs) ? Math.max(0, nextLenMs) : 0;
  const maxAllowed = Math.max(
    0,
    Math.min(MAX_ADR_CROSSFADE_MS, Math.floor(Math.min(safePrev, safeNext) / 2)),
  );
  const safeRaw = Number.isFinite(rawMs) ? Math.max(0, Math.round(rawMs)) : 0;
  const value = Math.min(safeRaw, maxAllowed);
  return { value, clamped: value !== rawMs };
}

/**
 * Deterministic fallback take selection when a take is deleted:
 * highest star rating first, then smallest takeNumber. Returns null if none remain.
 */
export function pickFallbackTakeAfterDelete(remainingTakes: readonly AdrTake[]): AdrTake | null {
  if (remainingTakes.length === 0) return null;
  let best = remainingTakes[0];
  for (let i = 1; i < remainingTakes.length; i += 1) {
    const candidate = remainingTakes[i];
    if (
      candidate.starRating > best.starRating ||
      (candidate.starRating === best.starRating && candidate.takeNumber < best.takeNumber)
    ) {
      best = candidate;
    }
  }
  return best;
}

export function normalizeCompSegments(
  rawSegments: readonly AdrCompSegment[],
  durationMs: number,
  validTakes: readonly AdrTake[],
): AdrCompSegment[] {
  const safeDuration = Math.max(1, Math.round(Number.isFinite(durationMs) ? durationMs : 1));
  const takeIds = new Set(validTakes.map((t) => t.id));
  const fallback = pickFallbackTakeAfterDelete(validTakes);

  if (validTakes.length === 0) {
    return [
      {
        id: "seg-0",
        startMs: 0,
        endMs: safeDuration,
        takeId: null,
        crossfadeMs: 0,
      },
    ];
  }

  if (rawSegments.length === 0) {
    return [
      {
        id: "seg-0",
        startMs: 0,
        endMs: safeDuration,
        takeId: fallback ? fallback.id : null,
        crossfadeMs: 0,
      },
    ];
  }

  const boundedCount = Math.min(rawSegments.length, MAX_ADR_SEGMENTS_PER_CUE);
  const clamped: AdrCompSegment[] = [];
  let cursor = 0;

  for (let i = 0; i < boundedCount; i += 1) {
    const seg = rawSegments[i];
    const remainingSlots = boundedCount - i - 1;
    const isLast = i === boundedCount - 1;
    const maxEnd = Math.max(cursor + 1, safeDuration - remainingSlots);
    const rawEnd = Number.isFinite(seg.endMs) ? Math.round(seg.endMs) : maxEnd;
    const endMs = isLast ? safeDuration : Math.max(cursor + 1, Math.min(maxEnd, rawEnd));
    if (cursor >= safeDuration) break;
    const resolvedTakeId =
      seg.takeId !== null && takeIds.has(seg.takeId) ? seg.takeId : (fallback?.id ?? null);
    clamped.push({
      id: seg.id.trim() || `seg-${i}`,
      startMs: cursor,
      endMs: Math.min(safeDuration, Math.max(cursor + 1, endMs)),
      takeId: resolvedTakeId,
      crossfadeMs:
        i === 0
          ? 0
          : Number.isFinite(seg.crossfadeMs)
            ? Math.max(0, Math.round(seg.crossfadeMs))
            : 0,
    });
    cursor = clamped[clamped.length - 1].endMs;
  }

  if (clamped.length === 0) {
    return [
      {
        id: "seg-0",
        startMs: 0,
        endMs: safeDuration,
        takeId: fallback?.id ?? null,
        crossfadeMs: 0,
      },
    ];
  }

  // Ensure exact end coverage
  const lastIdx = clamped.length - 1;
  if (clamped[lastIdx].endMs !== safeDuration) {
    clamped[lastIdx] = {
      ...clamped[lastIdx],
      endMs: safeDuration,
    };
  }

  // Clamp every seam crossfade to 0..min(200, min(prevLen, nextLen)/2)
  for (let i = 1; i < clamped.length; i += 1) {
    const prevLen = clamped[i - 1].endMs - clamped[i - 1].startMs;
    const nextLen = clamped[i].endMs - clamped[i].startMs;
    const { value } = clampCrossfadeForBoundary(clamped[i].crossfadeMs, prevLen, nextLen);
    clamped[i] = { ...clamped[i], crossfadeMs: value };
  }

  return clamped;
}

export function rescaleCompSegmentsForDuration(
  segments: readonly AdrCompSegment[],
  prevDurationMs: number,
  nextDurationMs: number,
  validTakes: readonly AdrTake[],
): AdrCompSegment[] {
  const safePrev = Math.max(1, prevDurationMs);
  const safeNext = Math.max(1, Math.round(nextDurationMs));
  if (safePrev === safeNext) {
    return normalizeCompSegments(segments, safeNext, validTakes);
  }
  const scale = safeNext / safePrev;
  const maxSegs = Math.max(1, Math.min(segments.length, safeNext));
  const scaled = segments.slice(0, maxSegs).map((seg, i) => ({
    ...seg,
    startMs: i === 0 ? 0 : Math.round(seg.startMs * scale),
    endMs: i === maxSegs - 1 ? safeNext : Math.round(seg.endMs * scale),
  }));
  return normalizeCompSegments(scaled, safeNext, validTakes);
}

export function splitCompSegmentAt(
  segments: readonly AdrCompSegment[],
  splitMs: number,
  durationMs: number,
  newSegmentId: string,
): AdrValidationResult<AdrCompSegment[]> {
  if (segments.length >= MAX_ADR_SEGMENTS_PER_CUE) {
    return {
      ok: false,
      error: `コンピング区間は 1 キューあたり最大 ${MAX_ADR_SEGMENTS_PER_CUE} 区間までです。`,
    };
  }
  if (!Number.isFinite(splitMs)) {
    return { ok: false, error: "分割位置は有限の数値で指定してください。" };
  }
  const targetMs = Math.round(splitMs);
  if (targetMs <= 0 || targetMs >= durationMs) {
    return { ok: false, error: "分割位置はセリフ尺の内側（0 < 位置 < 尺）で指定してください。" };
  }

  const idx = segments.findIndex((s) => targetMs > s.startMs && targetMs < s.endMs);
  if (idx < 0) {
    return { ok: false, error: "既存の区間境界と同じ位置では分割できません。" };
  }
  const seg = segments[idx];
  if (targetMs - seg.startMs < MIN_ADR_SEGMENT_MS || seg.endMs - targetMs < MIN_ADR_SEGMENT_MS) {
    return {
      ok: false,
      error: `分割後の各区間は最低 ${MIN_ADR_SEGMENT_MS}ms 以上の長さが必要です。`,
    };
  }

  const left: AdrCompSegment = {
    ...seg,
    endMs: targetMs,
  };
  const right: AdrCompSegment = {
    id: newSegmentId,
    startMs: targetMs,
    endMs: seg.endMs,
    takeId: seg.takeId,
    crossfadeMs: clampCrossfadeForBoundary(20, targetMs - seg.startMs, seg.endMs - targetMs).value,
  };

  const next = [...segments];
  next.splice(idx, 1, left, right);
  // Re-clamp seam of left (if idx > 0) and seam after right (if idx + 2 < next.length)
  if (idx > 0) {
    next[idx] = {
      ...next[idx],
      crossfadeMs: clampCrossfadeForBoundary(
        next[idx].crossfadeMs,
        next[idx - 1].endMs - next[idx - 1].startMs,
        next[idx].endMs - next[idx].startMs,
      ).value,
    };
  }
  if (idx + 2 < next.length) {
    next[idx + 2] = {
      ...next[idx + 2],
      crossfadeMs: clampCrossfadeForBoundary(
        next[idx + 2].crossfadeMs,
        next[idx + 1].endMs - next[idx + 1].startMs,
        next[idx + 2].endMs - next[idx + 2].startMs,
      ).value,
    };
  }
  return { ok: true, value: next, error: null };
}

export function moveCompBoundary(
  segments: readonly AdrCompSegment[],
  boundaryIndex: number, // index of the right segment (1..segments.length-1)
  nextMs: number,
): AdrValidationResult<AdrCompSegment[]> {
  if (!Number.isInteger(boundaryIndex) || boundaryIndex <= 0 || boundaryIndex >= segments.length) {
    return { ok: false, error: "移動可能な区間境界を指定してください。" };
  }
  if (!Number.isFinite(nextMs)) {
    return { ok: false, error: "境界位置は有限の数値で指定してください。" };
  }
  const left = segments[boundaryIndex - 1];
  const right = segments[boundaryIndex];
  const rounded = Math.round(nextMs);
  if (rounded < left.startMs + MIN_ADR_SEGMENT_MS || rounded > right.endMs - MIN_ADR_SEGMENT_MS) {
    return {
      ok: false,
      error: `境界は隣接区間の内側（${left.startMs + MIN_ADR_SEGMENT_MS}ms〜${right.endMs - MIN_ADR_SEGMENT_MS}ms）で指定してください。`,
    };
  }
  const next = [...segments];
  next[boundaryIndex - 1] = { ...left, endMs: rounded };
  next[boundaryIndex] = { ...right, startMs: rounded };

  // Re-clamp affected seams
  for (
    let i = Math.max(1, boundaryIndex - 1);
    i <= Math.min(next.length - 1, boundaryIndex + 1);
    i += 1
  ) {
    next[i] = {
      ...next[i],
      crossfadeMs: clampCrossfadeForBoundary(
        next[i].crossfadeMs,
        next[i - 1].endMs - next[i - 1].startMs,
        next[i].endMs - next[i].startMs,
      ).value,
    };
  }
  return { ok: true, value: next, error: null };
}

export function mergeCompSegmentWithNext(
  segments: readonly AdrCompSegment[],
  index: number,
): AdrValidationResult<AdrCompSegment[]> {
  if (segments.length <= 1) {
    return { ok: false, error: "区間が 1 つ以下のため統合できません。" };
  }
  if (!Number.isInteger(index) || index < 0 || index >= segments.length - 1) {
    return { ok: false, error: "統合対象の区間インデックスが範囲外です。" };
  }
  const a = segments[index];
  const b = segments[index + 1];
  const merged: AdrCompSegment = {
    ...a,
    endMs: b.endMs,
  };
  const next = [...segments];
  next.splice(index, 2, merged);
  if (index > 0) {
    next[index] = {
      ...next[index],
      crossfadeMs: clampCrossfadeForBoundary(
        next[index].crossfadeMs,
        next[index - 1].endMs - next[index - 1].startMs,
        next[index].endMs - next[index].startMs,
      ).value,
    };
  }
  if (index + 1 < next.length) {
    next[index + 1] = {
      ...next[index + 1],
      crossfadeMs: clampCrossfadeForBoundary(
        next[index + 1].crossfadeMs,
        next[index].endMs - next[index].startMs,
        next[index + 1].endMs - next[index + 1].startMs,
      ).value,
    };
  }
  return { ok: true, value: next, error: null };
}

export function buildCompingPlan(cue: AdrCue): AdrCompingPlan {
  const durationMs = cueDurationMs(cue);
  const takeMap = new Map(cue.takes.map((t) => [t.id, t]));
  const planSegments: AdrCompPlanSegment[] = [];
  let hasGapOrOverlap = false;
  let totalCrossfadeMs = 0;

  if (cue.segments.length === 0) {
    hasGapOrOverlap = true;
  } else {
    if (
      cue.segments[0].startMs !== 0 ||
      cue.segments[cue.segments.length - 1].endMs !== durationMs
    ) {
      hasGapOrOverlap = true;
    }
    for (let i = 0; i < cue.segments.length; i += 1) {
      const seg = cue.segments[i];
      if (seg.startMs >= seg.endMs) hasGapOrOverlap = true;
      if (i > 0 && cue.segments[i - 1].endMs !== seg.startMs) hasGapOrOverlap = true;

      const prevLen = i > 0 ? cue.segments[i - 1].endMs - cue.segments[i - 1].startMs : 0;
      const segLen = Math.max(0, seg.endMs - seg.startMs);
      const cf =
        i === 0
          ? { value: 0, clamped: seg.crossfadeMs !== 0 }
          : clampCrossfadeForBoundary(seg.crossfadeMs, prevLen, segLen);
      totalCrossfadeMs += cf.value;

      const take = seg.takeId ? (takeMap.get(seg.takeId) ?? null) : null;
      const takeDurationMs = take ? Math.max(0, take.durationMs) : 0;
      const paddedSilenceMs = Math.min(
        segLen,
        Math.max(0, seg.endMs - Math.max(seg.startMs, takeDurationMs)),
      );

      planSegments.push({
        segmentId: seg.id,
        startMs: seg.startMs,
        endMs: seg.endMs,
        durationMs: segLen,
        takeId: take ? take.id : null,
        takeLabel: take ? take.label : "未割当",
        crossfadeMs: cf.value,
        clampedCrossfade: cf.clamped,
        takeDurationMs,
        paddedSilenceMs,
      });
    }
  }

  return {
    cueId: cue.id,
    durationMs,
    hasGapOrOverlap,
    totalCrossfadeMs,
    segments: planSegments,
  };
}

/** Deterministic PRNG for waveform previews and synthetic preview PCM. */
function nextRand(state: { s: number }): number {
  state.s = (Math.imul(state.s, 1664525) + 1013904223) >>> 0;
  return state.s / 0xffffffff;
}

export function buildTakeWaveformPreview(
  take: Pick<AdrTake, "seed" | "energyDb" | "durationMs">,
  bins = 48,
): number[] {
  const count = Math.max(8, Math.min(256, Math.round(bins)));
  const rng = { s: take.seed >>> 0 || 1 };
  const gainScale = Math.max(
    0.15,
    Math.min(1.0, 10 ** ((Number.isFinite(take.energyDb) ? take.energyDb : -12) / 20)),
  );
  const out: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const t = i / Math.max(1, count - 1);
    // Speech-like syllable envelope
    const envelope =
      Math.sin(t * Math.PI) ** 0.5 *
      (0.45 + 0.55 * Math.abs(Math.sin(t * Math.PI * (3 + (take.seed % 4)) + take.seed * 0.13)));
    const jitter = 0.72 + 0.28 * nextRand(rng);
    const val = envelope * jitter * gainScale;
    out.push(Number.isFinite(val) ? Math.max(0.04, Math.min(1.0, val)) : 0.04);
  }
  return out;
}

export function synthesizeTakePcm(
  take: Pick<AdrTake, "seed" | "pitchHz" | "energyDb" | "durationMs">,
  sampleRateHz = ADR_DEFAULT_SAMPLE_RATE_HZ,
): Float32Array {
  const sr =
    Number.isFinite(sampleRateHz) && sampleRateHz > 0
      ? Math.round(sampleRateHz)
      : ADR_DEFAULT_SAMPLE_RATE_HZ;
  const maxSamples = sr * MAX_ADR_PREVIEW_PCM_SEC;
  const durSec = Math.max(
    0,
    Math.min(
      MAX_ADR_PREVIEW_PCM_SEC,
      (Number.isFinite(take.durationMs) ? take.durationMs : 0) / 1000,
    ),
  );
  const len = Math.max(1, Math.min(maxSamples, Math.round(durSec * sr)));
  const out = new Float32Array(len);
  const f0 = Number.isFinite(take.pitchHz) ? Math.max(80, Math.min(880, take.pitchHz)) : 220;
  const amp = Number.isFinite(take.energyDb)
    ? Math.max(0.05, Math.min(0.85, 10 ** (take.energyDb / 20)))
    : 0.35;
  const phaseOffset = ((take.seed >>> 0) % 628) / 100;

  for (let i = 0; i < len; i += 1) {
    const t = i / sr;
    const norm = i / Math.max(1, len - 1);
    const fadeEdge = Math.min(
      1,
      i / Math.max(1, sr * 0.01),
      (len - 1 - i) / Math.max(1, sr * 0.015),
    );
    const syllable =
      0.4 + 0.6 * Math.abs(Math.sin(Math.PI * (3 + (take.seed % 3)) * norm + phaseOffset));
    const vibrato = 1 + 0.012 * Math.sin(2 * Math.PI * 5.2 * t);
    const w = 2 * Math.PI * f0 * vibrato * t + phaseOffset;
    // Formant-like harmonic mix
    const sample =
      amp *
      syllable *
      fadeEdge *
      (0.55 * Math.sin(w) +
        0.28 * Math.sin(2 * w) +
        0.12 * Math.sin(3 * w) +
        0.05 * Math.sin(4 * w));
    out[i] = Number.isFinite(sample) ? Math.max(-1, Math.min(1, sample)) : 0;
  }
  return out;
}

/**
 * Renders the comped cue audio with equal-power crossfades across segment seams.
 * Guaranteed: |sample| <= 1.0, zero NaN/Infinity, short takes zero-padded, max 10s preview.
 */
export function renderCompPcm(
  cue: AdrCue,
  sampleRateHz = ADR_DEFAULT_SAMPLE_RATE_HZ,
): Float32Array {
  const sr =
    Number.isFinite(sampleRateHz) && sampleRateHz > 0
      ? Math.round(sampleRateHz)
      : ADR_DEFAULT_SAMPLE_RATE_HZ;
  const cueDurMs = Math.min(MAX_ADR_PREVIEW_PCM_SEC * 1000, cueDurationMs(cue));
  const totalSamples = Math.max(1, Math.round((cueDurMs / 1000) * sr));
  const out = new Float32Array(totalSamples);
  const plan = buildCompingPlan(cue);
  const takeMap = new Map(cue.takes.map((t) => [t.id, t]));
  const takePcmCache = new Map<string, Float32Array>();

  const getPcm = (takeId: string | null): Float32Array | null => {
    if (!takeId) return null;
    const cached = takePcmCache.get(takeId);
    if (cached) return cached;
    const take = takeMap.get(takeId);
    if (!take) return null;
    const buf = synthesizeTakePcm(take, sr);
    takePcmCache.set(takeId, buf);
    return buf;
  };

  for (let i = 0; i < plan.segments.length; i += 1) {
    const seg = plan.segments[i];
    const startIdx = Math.max(0, Math.min(totalSamples, Math.round((seg.startMs / 1000) * sr)));
    const endIdx = Math.max(startIdx, Math.min(totalSamples, Math.round((seg.endMs / 1000) * sr)));
    const pcm = getPcm(seg.takeId);
    const fadeInSamples =
      i === 0 ? 0 : Math.min(Math.round((seg.crossfadeMs / 1000) * sr), endIdx - startIdx);
    const nextSeg = plan.segments[i + 1];
    const fadeOutSamples = nextSeg
      ? Math.min(Math.round((nextSeg.crossfadeMs / 1000) * sr), endIdx - startIdx)
      : 0;

    // Crossfade centered at the seam boundary: extend read half-fade before/after when possible
    const prevPcm = i > 0 ? getPcm(plan.segments[i - 1].takeId) : null;

    for (let s = startIdx; s < endIdx; s += 1) {
      const localOffset = s - startIdx;
      const takeSample = pcm && s < pcm.length ? pcm[s] : 0;

      if (i > 0 && fadeInSamples > 0 && localOffset < fadeInSamples) {
        // Equal-power crossfade over [startIdx, startIdx + fadeInSamples)
        const progress = localOffset / Math.max(1, fadeInSamples - 1);
        const gainIn = Math.sin(progress * Math.PI * 0.5);
        const gainOut = Math.cos(progress * Math.PI * 0.5);
        const prevSample = prevPcm && s < prevPcm.length ? prevPcm[s] : 0;
        const mixed = prevSample * gainOut + takeSample * gainIn;
        out[s] = Number.isFinite(mixed) ? Math.max(-1, Math.min(1, mixed)) : 0;
      } else if (fadeOutSamples > 0 && endIdx - s <= fadeOutSamples) {
        // Keep base value; next segment's seam fade-in handles equal-power blend seamlessly
        out[s] = Number.isFinite(takeSample) ? Math.max(-1, Math.min(1, takeSample)) : 0;
      } else {
        out[s] = Number.isFinite(takeSample) ? Math.max(-1, Math.min(1, takeSample)) : 0;
      }
    }
  }

  // Final hard safety sanitize (zero NaN/Inf, |s| <= 1)
  for (let i = 0; i < out.length; i += 1) {
    const v = out[i];
    out[i] = Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0;
  }
  return out;
}

/**
 * Deterministic preroll countdown & horizontal streamer guide state machine.
 * Handles monotonic clock clamping on timestamp reversal and safe completion on large jumps.
 */
export function evaluatePrerollGuideState(
  rawElapsedMs: number,
  cueDurationValueMs: number,
  lastElapsedMs = 0,
): AdrPrerollGuideState {
  const safeLast = Number.isFinite(lastElapsedMs) ? Math.max(0, lastElapsedMs) : 0;
  const safeRaw = Number.isFinite(rawElapsedMs) ? rawElapsedMs : safeLast;
  const guideDurationMs = Math.max(
    500,
    Math.min(
      MAX_ADR_GUIDE_REC_MS,
      Math.round(Number.isFinite(cueDurationValueMs) ? cueDurationValueMs : 1000),
    ),
  );
  const totalDurationMs = ADR_PREROLL_MS + guideDurationMs;

  // Monotonic non-decreasing clamp against timestamp regression
  const monotonic = Math.max(safeLast, safeRaw);
  const clampedElapsedMs = Math.min(totalDurationMs, monotonic);

  if (clampedElapsedMs >= totalDurationMs) {
    return {
      phase: "complete",
      clampedElapsedMs: totalDurationMs,
      countdownNumber: null,
      streamerProgress: 1,
      recProgress: 1,
      guideDurationMs,
      totalDurationMs,
      finished: true,
    };
  }

  if (clampedElapsedMs < ADR_PREROLL_MS) {
    const remaining = ADR_PREROLL_MS - clampedElapsedMs;
    const countdownNumber: 3 | 2 | 1 = remaining > 2_000 ? 3 : remaining > 1_000 ? 2 : 1;
    return {
      phase: "preroll",
      clampedElapsedMs,
      countdownNumber,
      streamerProgress: Math.max(0, Math.min(1, clampedElapsedMs / ADR_PREROLL_MS)),
      recProgress: 0,
      guideDurationMs,
      totalDurationMs,
      finished: false,
    };
  }

  const recElapsed = clampedElapsedMs - ADR_PREROLL_MS;
  return {
    phase: "rec",
    clampedElapsedMs,
    countdownNumber: null,
    streamerProgress: 1,
    recProgress: Math.max(0, Math.min(1, recElapsed / guideDurationMs)),
    guideDurationMs,
    totalDurationMs,
    finished: false,
  };
}

/**
 * Strips local filesystem absolute paths (file://, Unix, Windows, UNC) from exported text.
 */
export function stripLocalAbsolutePaths(input: string): string {
  if (typeof input !== "string" || input.length === 0) return "";
  let out = input;
  // file:// URLs
  out = out.replace(/file:\/\/[^\s"'<>|]+/gi, "[path]");
  // UNC paths \\server\share\...
  out = out.replace(/\\\\[A-Za-z0-9._-]+\\[^\s"'<>|]+/g, "[path]");
  // Windows drive paths C:\... or C:/...
  out = out.replace(/\b[A-Za-z]:[\\/][^\s"'<>|]+/g, "[path]");
  // Common Unix absolute paths
  out = out.replace(
    /(?:^|[\s"'([])(\/(?:Users|home|var|tmp|private|etc|opt|mnt|media|root|Volumes|srv|usr)\/[^\s"')\]<>|]+)/g,
    (match, p1: string) => match.replace(p1, "[path]"),
  );
  return out;
}

function stripLeadingBomAndControlChars(input: string, allowNewline = false): string {
  const s = input.replace(/\uFEFF/g, "");
  let out = "";
  for (let i = 0; i < s.length; i += 1) {
    const code = s.charCodeAt(i);
    if (allowNewline && (code === 0x0a || code === 0x0d)) {
      out += s[i];
      continue;
    }
    if (code < 0x20 || code === 0x7f) {
      out += " ";
      continue;
    }
    out += s[i];
  }
  return out;
}

const STRICT_NEGATIVE_NUMBER_RE = /^-\d+(\.\d+)?$/;

/**
 * RFC 4180 CSV cell escaping with formula-injection neutralization.
 * Allows strictly numeric negative values matching `/^-\d+(\.\d+)?$/`.
 */
export function sanitizeCsvCell(rawValue: string | number): string {
  const base =
    typeof rawValue === "number"
      ? Number.isFinite(rawValue)
        ? String(rawValue)
        : "0"
      : stripLocalAbsolutePaths(stripLeadingBomAndControlChars(rawValue, false));

  let safe = base;
  if (safe.length > 0 && !STRICT_NEGATIVE_NUMBER_RE.test(safe)) {
    const trimmedLeading = safe.replace(/^[ \t]+/, "");
    const first = trimmedLeading[0];
    if (
      first === "=" ||
      first === "+" ||
      first === "-" ||
      first === "@" ||
      first === "|" ||
      safe[0] === "\t" ||
      safe[0] === "\r" ||
      safe[0] === "=" ||
      safe[0] === "+" ||
      safe[0] === "-" ||
      safe[0] === "@" ||
      safe[0] === "|"
    ) {
      safe = `'${safe}`;
    }
  }

  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

/**
 * Sanitizes text for Markdown table cells: strips local paths, escapes pipes/brackets/HTML,
 * and neutralizes javascript:/data:/vbscript: schemes (case-insensitive & control-char resistant).
 */
export function sanitizeMarkdownCell(rawValue: string): string {
  let s = stripLocalAbsolutePaths(stripLeadingBomAndControlChars(rawValue, false));
  // Neutralize dangerous URL schemes even if mixed case or separated by whitespace
  s = s.replace(
    /\b(j\s*a\s*v\s*a\s*s\s*c\s*r\s*i\s*p\s*t|d\s*a\s*t\s*a|v\s*b\s*s\s*c\s*r\s*i\s*p\s*t)\s*:/gi,
    "$1\\:",
  );
  s = s
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]")
    .replace(/\r?\n/g, " ");
  // Re-normalize neutralized scheme double-backslash edge cleanly
  s = s.replace(/\\\\:/g, "\\:");
  return s;
}

function summarizeCompForSheet(cue: AdrCue): string {
  if (cue.takes.length === 0) return "未収録／未割当";
  const plan = buildCompingPlan(cue);
  return plan.segments
    .map(
      (s) =>
        `${s.takeLabel}(${s.startMs}-${s.endMs}ms${s.crossfadeMs > 0 ? `/xf${s.crossfadeMs}` : ""})`,
    )
    .join(" + ");
}

export function exportAdrCueSheetCsv(
  projectName: string,
  cues: readonly AdrCue[],
  timebase: AdrTimebaseConfig,
): string {
  const header = [
    "作品名",
    "キューID",
    "キャラクター",
    "開始TC",
    "終了TC",
    "尺ms",
    "優先度",
    "状態",
    "セリフ",
    "演技メモ",
    "テイク数",
    "コンピング構成",
  ]
    .map(sanitizeCsvCell)
    .join(",");

  const rows = cues.map((cue) =>
    [
      projectName,
      cue.id,
      cue.character,
      formatAdrTimecode(cue.startMs, timebase),
      formatAdrTimecode(cue.endMs, timebase),
      cueDurationMs(cue),
      ADR_CUE_PRIORITY_LABELS[cue.priority],
      ADR_CUE_STATUS_LABELS[cue.status],
      cue.dialogue,
      cue.directionNote,
      cue.takes.length,
      summarizeCompForSheet(cue),
    ]
      .map(sanitizeCsvCell)
      .join(","),
  );

  // Strictly one leading UTF-8 BOM
  return `\uFEFF${[header, ...rows].join("\r\n")}`;
}

export function exportAdrCueSheetMarkdown(
  projectName: string,
  cues: readonly AdrCue[],
  timebase: AdrTimebaseConfig,
): string {
  const preset = getTimebasePreset(timebase.presetId) ?? ADR_TIMEBASE_PRESETS[0];
  const progress = computeAdrProgress(cues);
  const lines: string[] = [
    `# ADR 収録台本・キューシート: ${sanitizeMarkdownCell(projectName || "無題作品")}`,
    "",
    `- タイムベース: ${preset.label}${timebase.dropFrame && preset.supportsDropFrame ? " (Drop Frame)" : ""}`,
    `- 収録進捗: ${progress.approvedCount} / ${progress.totalCount} 件採用 (${progress.approvalPercent}%) / 必須残: ${progress.requiredRemainingCount} 件`,
    "",
    "| キューID | キャラ | 開始TC | 終了TC | 尺(ms) | 優先度 | 状態 | セリフ | 演技メモ | コンピング構成 |",
    "| :--- | :--- | :--- | :--- | ---: | :--- | :--- | :--- | :--- | :--- |",
  ];

  for (const cue of cues) {
    lines.push(
      `| ${sanitizeMarkdownCell(cue.id)} | ${sanitizeMarkdownCell(cue.character)} | ${formatAdrTimecode(cue.startMs, timebase)} | ${formatAdrTimecode(cue.endMs, timebase)} | ${cueDurationMs(cue)} | ${ADR_CUE_PRIORITY_LABELS[cue.priority]} | ${ADR_CUE_STATUS_LABELS[cue.status]} | ${sanitizeMarkdownCell(cue.dialogue)} | ${sanitizeMarkdownCell(cue.directionNote)} | ${sanitizeMarkdownCell(summarizeCompForSheet(cue))} |`,
    );
  }

  return lines.join("\n");
}

export function createDemoAdrCues(): AdrCue[] {
  const c1Takes: AdrTake[] = [
    {
      id: "adr-demo-1-t1",
      takeNumber: 1,
      label: "Take 1",
      starRating: 3,
      memo: "抑えめ・やや早口",
      durationMs: 2400,
      pitchHz: 260,
      energyDb: -12,
      seed: 101,
    },
    {
      id: "adr-demo-1-t2",
      takeNumber: 2,
      label: "Take 2",
      starRating: 5,
      memo: "前半の間の取り方が最良",
      durationMs: 2400,
      pitchHz: 248,
      energyDb: -10,
      seed: 202,
    },
    {
      id: "adr-demo-1-t3",
      takeNumber: 3,
      label: "Take 3",
      starRating: 4,
      memo: "語尾の感情がはっきり",
      durationMs: 2400,
      pitchHz: 272,
      energyDb: -9,
      seed: 303,
    },
  ];
  const c2Takes: AdrTake[] = [
    {
      id: "adr-demo-2-t1",
      takeNumber: 1,
      label: "Take 1",
      starRating: 4,
      memo: "落ち着いたトーン",
      durationMs: 3000,
      pitchHz: 170,
      energyDb: -11,
      seed: 404,
    },
  ];
  return [
    {
      id: "ADR-001",
      character: "ミナ",
      startMs: 12_000,
      endMs: 14_400,
      dialogue: "待って、その扉は開けないで！",
      directionNote: "息をのむ感じから強めに立ち上げ",
      priority: "required",
      status: "recorded",
      takes: c1Takes,
      segments: [
        { id: "seg-d1-a", startMs: 0, endMs: 1100, takeId: "adr-demo-1-t2", crossfadeMs: 0 },
        { id: "seg-d1-b", startMs: 1100, endMs: 2400, takeId: "adr-demo-1-t3", crossfadeMs: 40 },
      ],
    },
    {
      id: "ADR-002",
      character: "ケンジ",
      startMs: 18_500,
      endMs: 21_500,
      dialogue: "もう時間がない。ここで行くしかない。",
      directionNote: "低く決意を込めて",
      priority: "required",
      status: "approved",
      takes: c2Takes,
      segments: [
        { id: "seg-d2-a", startMs: 0, endMs: 3000, takeId: "adr-demo-2-t1", crossfadeMs: 0 },
      ],
    },
    {
      id: "ADR-003",
      character: "ナレーション",
      startMs: 28_000,
      endMs: 31_200,
      dialogue: "静寂を切り裂く、最後の合図が響いた。",
      directionNote: "少し余韻を残す",
      priority: "optional",
      status: "pending",
      takes: [],
      segments: [{ id: "seg-d3-a", startMs: 0, endMs: 3200, takeId: null, crossfadeMs: 0 }],
    },
  ];
}
