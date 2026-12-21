import type {
  TimelineClipDto_Serialize,
  TimelineTrackDto_Serialize,
} from "../../generated/bindings";

// ---------------------------------------------------------------------------
// DaVinci Resolve Pro Trim Edit Modes Engine (Issue #249)
// Pure deterministic planners for Roll / Slip / Slide / Ripple Trim edits.
// Every emitted plan orders clip patches in collision-safe sequence so
// sequential trimTimelineClip dispatches never introduce transient overlaps.
// ---------------------------------------------------------------------------

export type TrimEditMode = "select" | "roll" | "slip" | "slide" | "ripple";

export type ActiveProTrimMode = Exclude<TrimEditMode, "select">;

export interface TrimEditModeMeta {
  readonly id: TrimEditMode;
  readonly shortLabel: string;
  readonly fullLabel: string;
  readonly shortcut: string;
  readonly descriptionJa: string;
}

export const TRIM_EDIT_MODE_OPTIONS: readonly TrimEditModeMeta[] = [
  {
    id: "select",
    shortLabel: "選択",
    fullLabel: "選択トリム",
    shortcut: "V",
    descriptionJa: "クリップの選択・移動・通常の端トリムを行います",
  },
  {
    id: "roll",
    shortLabel: "ロール",
    fullLabel: "ロール編集",
    shortcut: "R",
    descriptionJa: "隣り合う2つのクリップの切れ目だけを左右へ動かします（総尺維持）",
  },
  {
    id: "slip",
    shortLabel: "スリップ",
    fullLabel: "スリップ編集",
    shortcut: "Y",
    descriptionJa: "タイムライン上の位置と尺を保ったまま、素材内の使用区間だけをずらします",
  },
  {
    id: "slide",
    shortLabel: "スライド",
    fullLabel: "スライド編集",
    shortcut: "U",
    descriptionJa: "前後クリップの尺を自動調整しながら、真ん中のクリップを左右へ滑らせます",
  },
  {
    id: "ripple",
    shortLabel: "リップルトリム",
    fullLabel: "リップルトリム",
    shortcut: "T",
    descriptionJa: "クリップの尺変更に合わせて後続の全クリップを自動で詰める・押し出します",
  },
] as const;

export const DEFAULT_MIN_CLIP_DURATION_MS = 200;
export const DEFAULT_TIMELINE_FPS = 30;
export const DEFAULT_ADJACENT_TOLERANCE_MS = 20;

export interface ProTrimClipPatch {
  readonly clipId: string;
  readonly trackId: string;
  readonly origStartMs: number;
  readonly origDurationMs: number;
  readonly origSourceInMs: number;
  readonly startMs: number;
  readonly durationMs: number;
  readonly sourceInMs: number;
}

export interface ProTrimPlan {
  readonly mode: TrimEditMode;
  readonly trackId: string;
  readonly requestedDeltaMs: number;
  readonly appliedDeltaMs: number;
  readonly deltaFrames: number;
  readonly fps: number;
  readonly clamped: boolean;
  readonly steps: readonly ProTrimClipPatch[];
  readonly summaryJa: string;
  readonly hudLabel: string;
}

export interface RollEditOptions {
  readonly fps?: number;
  readonly leftSourceDurationMs?: number;
  readonly rightSourceDurationMs?: number;
}

export interface SlipEditOptions {
  readonly trackId?: string;
  readonly fps?: number;
}

export interface SlideEditOptions {
  readonly fps?: number;
  readonly prevSourceDurationMs?: number;
  readonly nextSourceDurationMs?: number;
}

export interface RippleTrimOptions {
  readonly fps?: number;
  readonly sourceDurationMs?: number;
}

export interface AdjacentRollPair {
  readonly leftClipId: string;
  readonly rightClipId: string;
  readonly cutPointMs: number;
}

function sanitizeFps(fps: number | undefined): number {
  if (fps === undefined || !Number.isFinite(fps) || fps <= 0) {
    return DEFAULT_TIMELINE_FPS;
  }
  return fps;
}

function sanitizeMinDuration(minDurationMs: number | undefined): number {
  if (minDurationMs === undefined || !Number.isFinite(minDurationMs)) {
    return DEFAULT_MIN_CLIP_DURATION_MS;
  }
  return Math.max(1, Math.round(minDurationMs));
}

function sanitizeDeltaMs(deltaMs: number): number {
  if (!Number.isFinite(deltaMs)) return 0;
  const rounded = Math.round(deltaMs);
  return rounded === 0 ? 0 : rounded;
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  const clamped = Math.max(min, Math.min(max, value));
  return clamped === 0 ? 0 : clamped;
}

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function sortClipsChronologically(
  clips: readonly TimelineClipDto_Serialize[],
): TimelineClipDto_Serialize[] {
  return clips
    .slice()
    .sort((a, b) => (a.startMs !== b.startMs ? a.startMs - b.startMs : a.id.localeCompare(b.id)));
}

export function getTrimEditModeMeta(mode: TrimEditMode): TrimEditModeMeta {
  return TRIM_EDIT_MODE_OPTIONS.find((item) => item.id === mode) ?? TRIM_EDIT_MODE_OPTIONS[0];
}

export function msToFrames(ms: number, fps = DEFAULT_TIMELINE_FPS): number {
  if (!Number.isFinite(ms)) return 0;
  const safeFps = sanitizeFps(fps);
  return normalizeZero(Math.round((ms * safeFps) / 1000));
}

export function framesToMs(frames: number, fps = DEFAULT_TIMELINE_FPS): number {
  if (!Number.isFinite(frames)) return 0;
  const safeFps = sanitizeFps(fps);
  return normalizeZero(Math.round((frames * 1000) / safeFps));
}

/**
 * Formats a crisp Japanese delta readout for the live Trim Delta HUD.
 * Example: `ロール編集: +15f (+0.50秒)`
 */
export function formatTrimDeltaHud(
  mode: TrimEditMode,
  appliedDeltaMs: number,
  fps = DEFAULT_TIMELINE_FPS,
): string {
  const meta = getTrimEditModeMeta(mode);
  const roundedMs = sanitizeDeltaMs(appliedDeltaMs);
  const safeFps = sanitizeFps(fps);
  const deltaFrames = msToFrames(roundedMs, safeFps);
  const absSec = (Math.abs(roundedMs) / 1000).toFixed(2);

  if (roundedMs === 0) {
    return `${meta.fullLabel}: 0f (0.00秒)`;
  }

  const sign = roundedMs > 0 ? "+" : "-";
  const absFrames = Math.abs(deltaFrames);
  const frameSign = deltaFrames === 0 ? sign : deltaFrames > 0 ? "+" : "-";
  return `${meta.fullLabel}: ${frameSign}${absFrames}f (${sign}${absSec}秒)`;
}

function buildNoOpPlan(
  mode: TrimEditMode,
  trackId: string,
  requestedDeltaMs: number,
  fps: number,
  summaryJa: string,
): ProTrimPlan {
  const safeFps = sanitizeFps(fps);
  const safeRequested = sanitizeDeltaMs(requestedDeltaMs);
  return {
    mode,
    trackId,
    requestedDeltaMs: safeRequested,
    appliedDeltaMs: 0,
    deltaFrames: 0,
    fps: safeFps,
    clamped: safeRequested !== 0,
    steps: [],
    summaryJa,
    hudLabel: formatTrimDeltaHud(mode, 0, safeFps),
  };
}

/**
 * Finds the adjacent cut pair for a Roll Edit when dragging a clip's start or end edge.
 */
export function findAdjacentRollPair(
  track: TimelineTrackDto_Serialize,
  clipId: string,
  edge: "start" | "end",
  toleranceMs = DEFAULT_ADJACENT_TOLERANCE_MS,
): AdjacentRollPair | null {
  const sorted = sortClipsChronologically(track.clips);
  const idx = sorted.findIndex((clip) => clip.id === clipId);
  if (idx < 0) return null;

  const target = sorted[idx];
  const safeTol = Math.max(0, Math.round(toleranceMs));

  if (edge === "end") {
    const right = sorted[idx + 1];
    if (!right) return null;
    const leftEnd = target.startMs + target.durationMs;
    if (Math.abs(right.startMs - leftEnd) > safeTol) return null;
    return {
      leftClipId: target.id,
      rightClipId: right.id,
      cutPointMs: right.startMs,
    };
  }

  const left = sorted[idx - 1];
  if (!left) return null;
  const leftEnd = left.startMs + left.durationMs;
  if (Math.abs(target.startMs - leftEnd) > safeTol) return null;
  return {
    leftClipId: left.id,
    rightClipId: target.id,
    cutPointMs: target.startMs,
  };
}

/**
 * Resolves the default Roll cut pair for a selected clip (preferring the outgoing cut,
 * then falling back to the incoming cut).
 */
export function resolveDefaultRollPairForClip(
  track: TimelineTrackDto_Serialize,
  clipId: string,
  toleranceMs = DEFAULT_ADJACENT_TOLERANCE_MS,
): AdjacentRollPair | null {
  return (
    findAdjacentRollPair(track, clipId, "end", toleranceMs) ??
    findAdjacentRollPair(track, clipId, "start", toleranceMs)
  );
}

/**
 * Roll Edit (ロール編集):
 * Moves the shared cut boundary between adjacent Clip A (left) and Clip B (right) by `deltaMs`.
 * Clamps safely so neither clip drops below `minDurationMs`, Clip B's `sourceInMs` never goes `< 0`,
 * and combined duration (A + B) remains 100% invariant.
 */
export function computeRollEditPlan(
  track: TimelineTrackDto_Serialize,
  leftClipId: string,
  rightClipId: string,
  deltaMs: number,
  minDurationMs = DEFAULT_MIN_CLIP_DURATION_MS,
  options: RollEditOptions = {},
): ProTrimPlan {
  const fps = sanitizeFps(options.fps);
  const requestedDeltaMs = sanitizeDeltaMs(deltaMs);
  const minDur = sanitizeMinDuration(minDurationMs);

  const leftClip = track.clips.find((clip) => clip.id === leftClipId);
  const rightClip = track.clips.find((clip) => clip.id === rightClipId);
  if (!leftClip || !rightClip || leftClip.id === rightClip.id) {
    return buildNoOpPlan(
      "roll",
      track.id,
      requestedDeltaMs,
      fps,
      "ロール編集の対象となる隣接クリップが見つかりません",
    );
  }

  const maxShrinkLeft = Math.max(0, leftClip.durationMs - minDur);
  const maxShrinkRight = Math.max(0, rightClip.durationMs - minDur);
  const minByLeftDuration = -maxShrinkLeft;
  const minByRightSourceIn = -Math.max(0, rightClip.sourceInMs);
  const minByRightStart = -Math.max(0, rightClip.startMs);
  const minDelta = Math.max(minByLeftDuration, minByRightSourceIn, minByRightStart);

  let maxDelta = maxShrinkRight;
  if (
    options.leftSourceDurationMs !== undefined &&
    Number.isFinite(options.leftSourceDurationMs) &&
    options.leftSourceDurationMs > 0
  ) {
    const leftAvailableTail = Math.max(
      0,
      Math.round(options.leftSourceDurationMs) - (leftClip.sourceInMs + leftClip.durationMs),
    );
    maxDelta = Math.min(maxDelta, leftAvailableTail);
  }

  const appliedDeltaMs = clamp(requestedDeltaMs, minDelta, maxDelta);
  const clamped = appliedDeltaMs !== requestedDeltaMs;
  const deltaFrames = msToFrames(appliedDeltaMs, fps);
  const hudLabel = formatTrimDeltaHud("roll", appliedDeltaMs, fps);

  if (appliedDeltaMs === 0) {
    return {
      mode: "roll",
      trackId: track.id,
      requestedDeltaMs,
      appliedDeltaMs: 0,
      deltaFrames: 0,
      fps,
      clamped,
      steps: [],
      summaryJa: `${hudLabel}（変更なし）`,
      hudLabel,
    };
  }

  const leftPatch: ProTrimClipPatch = {
    clipId: leftClip.id,
    trackId: track.id,
    origStartMs: leftClip.startMs,
    origDurationMs: leftClip.durationMs,
    origSourceInMs: leftClip.sourceInMs,
    startMs: leftClip.startMs,
    durationMs: leftClip.durationMs + appliedDeltaMs,
    sourceInMs: leftClip.sourceInMs,
  };

  const rightPatch: ProTrimClipPatch = {
    clipId: rightClip.id,
    trackId: track.id,
    origStartMs: rightClip.startMs,
    origDurationMs: rightClip.durationMs,
    origSourceInMs: rightClip.sourceInMs,
    startMs: rightClip.startMs + appliedDeltaMs,
    durationMs: rightClip.durationMs - appliedDeltaMs,
    sourceInMs: rightClip.sourceInMs + appliedDeltaMs,
  };

  // Collision-safe execution order: shrink/move away before extending into vacated range.
  const steps: ProTrimClipPatch[] =
    appliedDeltaMs > 0 ? [rightPatch, leftPatch] : [leftPatch, rightPatch];

  return {
    mode: "roll",
    trackId: track.id,
    requestedDeltaMs,
    appliedDeltaMs,
    deltaFrames,
    fps,
    clamped,
    steps,
    summaryJa: `${hudLabel}（${leftClip.name} / ${rightClip.name} のカット点を移動）`,
    hudLabel,
  };
}

/**
 * Slip Edit (スリップ編集):
 * Shifts the clip's source window (`sourceInMs`) by `deltaMs` (clamped to `[0, maxIn]`)
 * while keeping `startMs` AND `durationMs` on the timeline 100% unchanged.
 */
export function computeSlipEditPlan(
  clip: TimelineClipDto_Serialize,
  deltaMs: number,
  sourceDurationMs?: number,
  options: SlipEditOptions = {},
): ProTrimPlan {
  const fps = sanitizeFps(options.fps);
  const trackId = options.trackId ?? "";
  const requestedDeltaMs = sanitizeDeltaMs(deltaMs);

  const origSourceIn = Math.max(0, Math.round(clip.sourceInMs));
  const minDelta = -origSourceIn;
  let maxDelta = Number.POSITIVE_INFINITY;

  if (sourceDurationMs !== undefined && Number.isFinite(sourceDurationMs) && sourceDurationMs > 0) {
    const maxIn = Math.max(
      origSourceIn,
      Math.max(0, Math.round(sourceDurationMs) - clip.durationMs),
    );
    maxDelta = Math.max(0, maxIn - origSourceIn);
  }

  const appliedDeltaMs = clamp(requestedDeltaMs, minDelta, maxDelta);
  const clamped = appliedDeltaMs !== requestedDeltaMs;
  const deltaFrames = msToFrames(appliedDeltaMs, fps);
  const hudLabel = formatTrimDeltaHud("slip", appliedDeltaMs, fps);

  if (appliedDeltaMs === 0) {
    return {
      mode: "slip",
      trackId,
      requestedDeltaMs,
      appliedDeltaMs: 0,
      deltaFrames: 0,
      fps,
      clamped,
      steps: [],
      summaryJa: `${hudLabel}（変更なし）`,
      hudLabel,
    };
  }

  const nextSourceInMs = origSourceIn + appliedDeltaMs;
  const patch: ProTrimClipPatch = {
    clipId: clip.id,
    trackId,
    origStartMs: clip.startMs,
    origDurationMs: clip.durationMs,
    origSourceInMs: origSourceIn,
    startMs: clip.startMs,
    durationMs: clip.durationMs,
    sourceInMs: nextSourceInMs,
  };

  return {
    mode: "slip",
    trackId,
    requestedDeltaMs,
    appliedDeltaMs,
    deltaFrames,
    fps,
    clamped,
    steps: [patch],
    summaryJa: `${hudLabel}（${clip.name} の素材開始位置を ${nextSourceInMs}ms へ更新）`,
    hudLabel,
  };
}

/**
 * Slide Edit (スライド編集):
 * Slides middle Clip B left/right by `deltaMs` while automatically extending/shortening
 * previous Clip A's duration and next Clip C's start/duration/sourceInMs so NO gaps or
 * overlaps are introduced and total timeline duration stays 100% invariant.
 */
export function computeSlideEditPlan(
  track: TimelineTrackDto_Serialize,
  middleClipId: string,
  deltaMs: number,
  minDurationMs = DEFAULT_MIN_CLIP_DURATION_MS,
  options: SlideEditOptions = {},
): ProTrimPlan {
  const fps = sanitizeFps(options.fps);
  const requestedDeltaMs = sanitizeDeltaMs(deltaMs);
  const minDur = sanitizeMinDuration(minDurationMs);

  const sorted = sortClipsChronologically(track.clips);
  const idx = sorted.findIndex((clip) => clip.id === middleClipId);
  if (idx < 0) {
    return buildNoOpPlan(
      "slide",
      track.id,
      requestedDeltaMs,
      fps,
      "スライド編集の対象クリップが見つかりません",
    );
  }

  const prevClip = idx > 0 ? sorted[idx - 1] : null;
  const middleClip = sorted[idx];
  const nextClip = idx + 1 < sorted.length ? sorted[idx + 1] : null;

  if (!prevClip && !nextClip) {
    return buildNoOpPlan(
      "slide",
      track.id,
      requestedDeltaMs,
      fps,
      "スライド編集には前後の隣接クリップが必要です",
    );
  }

  let minDelta = -Math.max(0, middleClip.startMs);
  let maxDelta = Number.POSITIVE_INFINITY;

  if (prevClip) {
    const maxShrinkPrev = Math.max(0, prevClip.durationMs - minDur);
    minDelta = Math.max(minDelta, -maxShrinkPrev);
    if (
      options.prevSourceDurationMs !== undefined &&
      Number.isFinite(options.prevSourceDurationMs) &&
      options.prevSourceDurationMs > 0
    ) {
      const prevAvailableTail = Math.max(
        0,
        Math.round(options.prevSourceDurationMs) - (prevClip.sourceInMs + prevClip.durationMs),
      );
      maxDelta = Math.min(maxDelta, prevAvailableTail);
    }
  }

  if (nextClip) {
    const maxShrinkNext = Math.max(0, nextClip.durationMs - minDur);
    maxDelta = Math.min(maxDelta, maxShrinkNext);
    minDelta = Math.max(minDelta, -Math.max(0, nextClip.sourceInMs));
  }

  const appliedDeltaMs = clamp(requestedDeltaMs, minDelta, maxDelta);
  const clamped = appliedDeltaMs !== requestedDeltaMs;
  const deltaFrames = msToFrames(appliedDeltaMs, fps);
  const hudLabel = formatTrimDeltaHud("slide", appliedDeltaMs, fps);

  if (appliedDeltaMs === 0) {
    return {
      mode: "slide",
      trackId: track.id,
      requestedDeltaMs,
      appliedDeltaMs: 0,
      deltaFrames: 0,
      fps,
      clamped,
      steps: [],
      summaryJa: `${hudLabel}（変更なし）`,
      hudLabel,
    };
  }

  const prevPatch: ProTrimClipPatch | null = prevClip
    ? {
        clipId: prevClip.id,
        trackId: track.id,
        origStartMs: prevClip.startMs,
        origDurationMs: prevClip.durationMs,
        origSourceInMs: prevClip.sourceInMs,
        startMs: prevClip.startMs,
        durationMs: prevClip.durationMs + appliedDeltaMs,
        sourceInMs: prevClip.sourceInMs,
      }
    : null;

  const middlePatch: ProTrimClipPatch = {
    clipId: middleClip.id,
    trackId: track.id,
    origStartMs: middleClip.startMs,
    origDurationMs: middleClip.durationMs,
    origSourceInMs: middleClip.sourceInMs,
    startMs: middleClip.startMs + appliedDeltaMs,
    durationMs: middleClip.durationMs,
    sourceInMs: middleClip.sourceInMs,
  };

  const nextPatch: ProTrimClipPatch | null = nextClip
    ? {
        clipId: nextClip.id,
        trackId: track.id,
        origStartMs: nextClip.startMs,
        origDurationMs: nextClip.durationMs,
        origSourceInMs: nextClip.sourceInMs,
        startMs: nextClip.startMs + appliedDeltaMs,
        durationMs: nextClip.durationMs - appliedDeltaMs,
        sourceInMs: nextClip.sourceInMs + appliedDeltaMs,
      }
    : null;

  // Collision-safe execution order:
  // Sliding right (+): shrink nextClip first, move middleClip, then extend prevClip.
  // Sliding left (-): shrink prevClip first, move middleClip, then extend nextClip.
  const ordered: ProTrimClipPatch[] = [];
  if (appliedDeltaMs > 0) {
    if (nextPatch) ordered.push(nextPatch);
    ordered.push(middlePatch);
    if (prevPatch) ordered.push(prevPatch);
  } else {
    if (prevPatch) ordered.push(prevPatch);
    ordered.push(middlePatch);
    if (nextPatch) ordered.push(nextPatch);
  }

  return {
    mode: "slide",
    trackId: track.id,
    requestedDeltaMs,
    appliedDeltaMs,
    deltaFrames,
    fps,
    clamped,
    steps: ordered,
    summaryJa: `${hudLabel}（${middleClip.name} をスライドし前後クリップを自動調整）`,
    hudLabel,
  };
}

/**
 * Ripple Trim (リップルトリム):
 * Trims the clip's `start` or `end` edge by `deltaMs` and shifts ALL downstream clips
 * on the track to preserve relative spacing with zero unintended gaps or overlaps.
 *
 * - `edge === "end"`: `deltaMs > 0` extends duration and pushes downstream clips right;
 *   `deltaMs < 0` shortens duration and pulls downstream clips left.
 * - `edge === "start"`: `deltaMs > 0` trims head (increases `sourceInMs`, shortens duration)
 *   keeping `startMs` flush with upstream and pulling downstream clips left by `-deltaMs`;
 *   `deltaMs < 0` extends head earlier (decreases `sourceInMs`, increases duration)
 *   and pushes downstream clips right by `|deltaMs|`.
 */
export function computeRippleTrimPlan(
  track: TimelineTrackDto_Serialize,
  clipId: string,
  edge: "start" | "end",
  deltaMs: number,
  minDurationMs = DEFAULT_MIN_CLIP_DURATION_MS,
  options: RippleTrimOptions = {},
): ProTrimPlan {
  const fps = sanitizeFps(options.fps);
  const requestedDeltaMs = sanitizeDeltaMs(deltaMs);
  const minDur = sanitizeMinDuration(minDurationMs);

  const sorted = sortClipsChronologically(track.clips);
  const idx = sorted.findIndex((clip) => clip.id === clipId);
  if (idx < 0) {
    return buildNoOpPlan(
      "ripple",
      track.id,
      requestedDeltaMs,
      fps,
      "リップルトリムの対象クリップが見つかりません",
    );
  }

  const target = sorted[idx];
  const downstream = sorted.slice(idx + 1);

  let appliedDeltaMs = 0;
  let durationDeltaMs = 0;
  let nextDurationMs = target.durationMs;
  let nextSourceInMs = target.sourceInMs;

  if (edge === "end") {
    const minDelta = -Math.max(0, target.durationMs - minDur);
    let maxDelta = Number.POSITIVE_INFINITY;
    if (
      options.sourceDurationMs !== undefined &&
      Number.isFinite(options.sourceDurationMs) &&
      options.sourceDurationMs > 0
    ) {
      maxDelta = Math.max(
        0,
        Math.round(options.sourceDurationMs) - (target.sourceInMs + target.durationMs),
      );
    }
    appliedDeltaMs = clamp(requestedDeltaMs, minDelta, maxDelta);
    durationDeltaMs = appliedDeltaMs;
    nextDurationMs = target.durationMs + appliedDeltaMs;
    nextSourceInMs = target.sourceInMs;
  } else {
    const minDelta = -Math.max(0, target.sourceInMs);
    const maxDelta = Math.max(0, target.durationMs - minDur);
    appliedDeltaMs = clamp(requestedDeltaMs, minDelta, maxDelta);
    durationDeltaMs = -appliedDeltaMs;
    nextDurationMs = target.durationMs - appliedDeltaMs;
    nextSourceInMs = target.sourceInMs + appliedDeltaMs;
  }

  const clamped = appliedDeltaMs !== requestedDeltaMs;
  const deltaFrames = msToFrames(appliedDeltaMs, fps);
  const hudLabel = formatTrimDeltaHud("ripple", appliedDeltaMs, fps);

  if (appliedDeltaMs === 0) {
    return {
      mode: "ripple",
      trackId: track.id,
      requestedDeltaMs,
      appliedDeltaMs: 0,
      deltaFrames: 0,
      fps,
      clamped,
      steps: [],
      summaryJa: `${hudLabel}（変更なし）`,
      hudLabel,
    };
  }

  const targetPatch: ProTrimClipPatch = {
    clipId: target.id,
    trackId: track.id,
    origStartMs: target.startMs,
    origDurationMs: target.durationMs,
    origSourceInMs: target.sourceInMs,
    startMs: target.startMs,
    durationMs: nextDurationMs,
    sourceInMs: nextSourceInMs,
  };

  const downstreamPatches: ProTrimClipPatch[] = downstream.map((clip) => ({
    clipId: clip.id,
    trackId: track.id,
    origStartMs: clip.startMs,
    origDurationMs: clip.durationMs,
    origSourceInMs: clip.sourceInMs,
    startMs: Math.max(0, clip.startMs + durationDeltaMs),
    durationMs: clip.durationMs,
    sourceInMs: clip.sourceInMs,
  }));

  // Collision-safe execution order:
  // Growing (+): push downstream rightmost-first, then extend targetClip.
  // Shrinking (-): shrink targetClip first, then pull downstream leftmost-first.
  const steps: ProTrimClipPatch[] =
    durationDeltaMs > 0
      ? [...downstreamPatches.slice().reverse(), targetPatch]
      : [targetPatch, ...downstreamPatches];

  return {
    mode: "ripple",
    trackId: track.id,
    requestedDeltaMs,
    appliedDeltaMs,
    deltaFrames,
    fps,
    clamped,
    steps,
    summaryJa: `${hudLabel}（${target.name} と後続 ${downstream.length} 件を更新）`,
    hudLabel,
  };
}

/**
 * Pure helper to project a `ProTrimPlan` onto a track snapshot for live preview or verification.
 */
export function applyProTrimPlanToTrack(
  track: TimelineTrackDto_Serialize,
  plan: ProTrimPlan,
): TimelineTrackDto_Serialize {
  if (plan.steps.length === 0) return track;
  const patchById = new Map<string, ProTrimClipPatch>();
  for (const step of plan.steps) {
    if (!step.trackId || step.trackId === track.id) {
      patchById.set(step.clipId, step);
    }
  }
  if (patchById.size === 0) return track;

  return {
    ...track,
    clips: sortClipsChronologically(
      track.clips.map((clip) => {
        const patch = patchById.get(clip.id);
        if (!patch) return clip;
        return {
          ...clip,
          startMs: patch.startMs,
          durationMs: patch.durationMs,
          sourceInMs: patch.sourceInMs,
        };
      }),
    ),
  };
}
