export const MIN_SPEED_MULTIPLIER = 0.05;
export const MAX_SPEED_MULTIPLIER = 16.0;
export const DEFAULT_SPEED_MULTIPLIER = 1.0;

export const MIN_FREEZE_HOLD_MS = 50;
export const MAX_FREEZE_HOLD_MS = 30_000;
export const DEFAULT_FREEZE_HOLD_MS = 1000;

export type SpeedEaseMode = "linear" | "smooth" | "step";

export interface SpeedPoint {
  readonly id: string;
  readonly sourceTimeMs: number;
  readonly speed: number;
  readonly ease: SpeedEaseMode;
}

export interface FreezeSegment {
  readonly id: string;
  readonly sourceTimeMs: number;
  readonly holdDurationMs: number;
}

export type FrameInterpolationMode = "nearest" | "frame_blend" | "optical_flow";

export type SpeedRampPresetId =
  "hero-slow-drop" | "montage-jump-in" | "whip-accelerate" | "beat-freeze-hit" | "reverse-rewind";

export interface SpeedRampConfig {
  readonly points: readonly SpeedPoint[];
  readonly freezes: readonly FreezeSegment[];
  readonly reverse: boolean;
  readonly preservePitch: boolean;
  readonly interpolation: FrameInterpolationMode;
}

export interface RetimedTimeSample {
  readonly outputTimeMs: number;
  readonly sourceTimeMs: number;
  readonly effectiveSpeed: number;
  readonly isFrozen: boolean;
  readonly isReversed: boolean;
  readonly activeFreezeId: string | null;
}

export interface FrameInterpolationOption {
  readonly id: FrameInterpolationMode;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
}

export const FRAME_INTERPOLATION_OPTIONS: readonly FrameInterpolationOption[] = [
  {
    id: "nearest",
    label: "標準",
    shortLabel: "標準",
    description: "最近傍フレーム参照（軽量・シャープ）",
  },
  {
    id: "frame_blend",
    label: "フレームブレンド",
    shortLabel: "ブレンド",
    description: "前後フレームを滑らかに重ね合わせ",
  },
  {
    id: "optical_flow",
    label: "オプティカルフロー",
    shortLabel: "オプティカル",
    description: "動きベクトル推定による高品質スロー補間",
  },
] as const;

export interface SpeedEaseOption {
  readonly id: SpeedEaseMode;
  readonly label: string;
}

export const SPEED_EASE_OPTIONS: readonly SpeedEaseOption[] = [
  { id: "smooth", label: "スムーズ" },
  { id: "linear", label: "リニア" },
  { id: "step", label: "ステップ" },
] as const;

export interface SpeedRampPresetMeta {
  readonly id: SpeedRampPresetId;
  readonly label: string;
  readonly description: string;
}

export const SPEED_RAMP_PRESETS: readonly SpeedRampPresetMeta[] = [
  {
    id: "hero-slow-drop",
    label: "ヒーロー減速",
    description: "2.0x 導入から決めカットを 0.25x スローへ滑らかに落とし等速へ復帰",
  },
  {
    id: "montage-jump-in",
    label: "早送り→等速",
    description: "4.0x の高速導入からスムーズに 1.0x 等速へ着地",
  },
  {
    id: "whip-accelerate",
    label: "加速ウィップ",
    description: "終盤へ向かって 6.0x まで急加速するトランジション向けランプ",
  },
  {
    id: "beat-freeze-hit",
    label: "ビート静止ヒット",
    description: "加速から減速し決め位置で一瞬フリーズ静止して再開",
  },
  {
    id: "reverse-rewind",
    label: "逆再生巻き戻し",
    description: "逆再生＋中盤 2.5x の巻き戻し加速カーブ",
  },
] as const;

// 4-point Gauss-Legendre quadrature nodes and weights on [-1, 1]
const GAUSS_LEGENDRE_4_NODES = [
  -0.8611363115940526, -0.3399810435848563, 0.3399810435848563, 0.8611363115940526,
] as const;

const GAUSS_LEGENDRE_4_WEIGHTS = [
  0.3478548451374538, 0.6521451548625461, 0.6521451548625461, 0.3478548451374538,
] as const;

const MAX_SUBSTEP_SRC_MS = 20;
const MIN_SUBSTEPS_PER_KNOT_SPAN = 8;

export function clampSpeed(speed: number): number {
  if (!Number.isFinite(speed)) return DEFAULT_SPEED_MULTIPLIER;
  return Math.max(MIN_SPEED_MULTIPLIER, Math.min(MAX_SPEED_MULTIPLIER, speed));
}

export function clampSourceTimeMs(timeMs: number, sourceDurationMs: number): number {
  const safeDuration = Math.max(0, Number.isFinite(sourceDurationMs) ? sourceDurationMs : 0);
  if (!Number.isFinite(timeMs)) return 0;
  return Math.max(0, Math.min(safeDuration, timeMs));
}

export function clampFreezeHoldMs(holdDurationMs: number): number {
  if (!Number.isFinite(holdDurationMs)) return DEFAULT_FREEZE_HOLD_MS;
  return Math.max(MIN_FREEZE_HOLD_MS, Math.min(MAX_FREEZE_HOLD_MS, Math.round(holdDurationMs)));
}

export function createDefaultSpeedRampConfig(): SpeedRampConfig {
  return {
    points: [],
    freezes: [],
    reverse: false,
    preservePitch: true,
    interpolation: "nearest",
  };
}

export function normalizeSpeedRampConfig(
  config: SpeedRampConfig,
  sourceDurationMs?: number,
): SpeedRampConfig {
  const hasDuration =
    typeof sourceDurationMs === "number" &&
    Number.isFinite(sourceDurationMs) &&
    sourceDurationMs >= 0;

  const points: SpeedPoint[] = config.points
    .map((point) => ({
      id: point.id,
      sourceTimeMs: hasDuration
        ? clampSourceTimeMs(point.sourceTimeMs, sourceDurationMs)
        : Math.max(0, Number.isFinite(point.sourceTimeMs) ? point.sourceTimeMs : 0),
      speed: clampSpeed(point.speed),
      ease: point.ease,
    }))
    .sort((a, b) => a.sourceTimeMs - b.sourceTimeMs || a.id.localeCompare(b.id));

  const freezes: FreezeSegment[] = config.freezes
    .filter((freeze) => Number.isFinite(freeze.holdDurationMs) && freeze.holdDurationMs > 0)
    .map((freeze) => ({
      id: freeze.id,
      sourceTimeMs: hasDuration
        ? clampSourceTimeMs(freeze.sourceTimeMs, sourceDurationMs)
        : Math.max(0, Number.isFinite(freeze.sourceTimeMs) ? freeze.sourceTimeMs : 0),
      holdDurationMs: Math.max(0, Math.min(MAX_FREEZE_HOLD_MS, freeze.holdDurationMs)),
    }))
    .sort((a, b) => a.sourceTimeMs - b.sourceTimeMs || a.id.localeCompare(b.id));

  return {
    points,
    freezes,
    reverse: Boolean(config.reverse),
    preservePitch: Boolean(config.preservePitch),
    interpolation: config.interpolation,
  };
}

export function applySpeedRampPreset(
  presetId: SpeedRampPresetId,
  sourceDurationMs: number,
): SpeedRampConfig {
  const dur = Math.max(
    100,
    Math.round(Number.isFinite(sourceDurationMs) ? sourceDurationMs : 5000),
  );
  const at = (ratio: number) => Math.round(dur * ratio);

  switch (presetId) {
    case "hero-slow-drop":
      return normalizeSpeedRampConfig(
        {
          points: [
            { id: "sp_hero_0", sourceTimeMs: 0, speed: 2.0, ease: "smooth" },
            { id: "sp_hero_1", sourceTimeMs: at(0.32), speed: 0.25, ease: "smooth" },
            { id: "sp_hero_2", sourceTimeMs: at(0.68), speed: 0.25, ease: "smooth" },
            { id: "sp_hero_3", sourceTimeMs: dur, speed: 1.0, ease: "smooth" },
          ],
          freezes: [],
          reverse: false,
          preservePitch: true,
          interpolation: "optical_flow",
        },
        dur,
      );

    case "montage-jump-in":
      return normalizeSpeedRampConfig(
        {
          points: [
            { id: "sp_montage_0", sourceTimeMs: 0, speed: 4.0, ease: "smooth" },
            { id: "sp_montage_1", sourceTimeMs: at(0.3), speed: 1.0, ease: "linear" },
            { id: "sp_montage_2", sourceTimeMs: dur, speed: 1.0, ease: "linear" },
          ],
          freezes: [],
          reverse: false,
          preservePitch: true,
          interpolation: "frame_blend",
        },
        dur,
      );

    case "whip-accelerate":
      return normalizeSpeedRampConfig(
        {
          points: [
            { id: "sp_whip_0", sourceTimeMs: 0, speed: 1.0, ease: "linear" },
            { id: "sp_whip_1", sourceTimeMs: at(0.62), speed: 1.0, ease: "smooth" },
            { id: "sp_whip_2", sourceTimeMs: dur, speed: 6.0, ease: "smooth" },
          ],
          freezes: [],
          reverse: false,
          preservePitch: true,
          interpolation: "frame_blend",
        },
        dur,
      );

    case "beat-freeze-hit":
      return normalizeSpeedRampConfig(
        {
          points: [
            { id: "sp_beat_0", sourceTimeMs: 0, speed: 1.75, ease: "smooth" },
            { id: "sp_beat_1", sourceTimeMs: at(0.45), speed: 0.5, ease: "smooth" },
            { id: "sp_beat_2", sourceTimeMs: at(0.75), speed: 1.25, ease: "linear" },
            { id: "sp_beat_3", sourceTimeMs: dur, speed: 1.0, ease: "linear" },
          ],
          freezes: [
            {
              id: "fz_beat_0",
              sourceTimeMs: at(0.45),
              holdDurationMs: 750,
            },
          ],
          reverse: false,
          preservePitch: true,
          interpolation: "optical_flow",
        },
        dur,
      );

    case "reverse-rewind":
      return normalizeSpeedRampConfig(
        {
          points: [
            { id: "sp_rev_0", sourceTimeMs: 0, speed: 1.0, ease: "smooth" },
            { id: "sp_rev_1", sourceTimeMs: at(0.5), speed: 2.5, ease: "smooth" },
            { id: "sp_rev_2", sourceTimeMs: dur, speed: 1.0, ease: "smooth" },
          ],
          freezes: [],
          reverse: true,
          preservePitch: false,
          interpolation: "frame_blend",
        },
        dur,
      );
  }
}

function nextUniqueId(prefix: string, existingIds: ReadonlySet<string>): string {
  let counter = existingIds.size + 1;
  while (existingIds.has(`${prefix}_${counter}`)) {
    counter += 1;
  }
  return `${prefix}_${counter}`;
}

export function addSpeedPointAtTime(
  config: SpeedRampConfig,
  sourceTimeMs: number,
  sourceDurationMs: number,
  speed?: number,
  ease: SpeedEaseMode = "smooth",
): { config: SpeedRampConfig; addedPoint: SpeedPoint } {
  const clampedTime = Math.round(clampSourceTimeMs(sourceTimeMs, sourceDurationMs));
  const resolvedSpeed =
    speed !== undefined ? clampSpeed(speed) : evaluateSpeedAtSourceTime(config, clampedTime);
  const existingIds = new Set(config.points.map((p) => p.id));
  const addedPoint: SpeedPoint = {
    id: nextUniqueId("sp", existingIds),
    sourceTimeMs: clampedTime,
    speed: Number(resolvedSpeed.toFixed(3)),
    ease,
  };
  const next = normalizeSpeedRampConfig(
    {
      ...config,
      points: [...config.points, addedPoint],
    },
    sourceDurationMs,
  );
  return { config: next, addedPoint };
}

export function updateSpeedPoint(
  config: SpeedRampConfig,
  pointId: string,
  patch: Partial<Pick<SpeedPoint, "sourceTimeMs" | "speed" | "ease">>,
  sourceDurationMs: number,
): SpeedRampConfig {
  return normalizeSpeedRampConfig(
    {
      ...config,
      points: config.points.map((point) =>
        point.id === pointId
          ? {
              ...point,
              sourceTimeMs:
                patch.sourceTimeMs !== undefined
                  ? Math.round(clampSourceTimeMs(patch.sourceTimeMs, sourceDurationMs))
                  : point.sourceTimeMs,
              speed: patch.speed !== undefined ? clampSpeed(patch.speed) : point.speed,
              ease: patch.ease ?? point.ease,
            }
          : point,
      ),
    },
    sourceDurationMs,
  );
}

export function removeSpeedPoint(config: SpeedRampConfig, pointId: string): SpeedRampConfig {
  return {
    ...config,
    points: config.points.filter((point) => point.id !== pointId),
  };
}

export function insertFreezeFrame(
  config: SpeedRampConfig,
  sourceTimeMs: number,
  holdDurationMs: number,
  sourceDurationMs: number,
): { config: SpeedRampConfig; addedFreeze: FreezeSegment } {
  const clampedTime = Math.round(clampSourceTimeMs(sourceTimeMs, sourceDurationMs));
  const clampedHold = clampFreezeHoldMs(holdDurationMs);
  const existingIds = new Set(config.freezes.map((f) => f.id));
  const addedFreeze: FreezeSegment = {
    id: nextUniqueId("fz", existingIds),
    sourceTimeMs: clampedTime,
    holdDurationMs: clampedHold,
  };
  const next = normalizeSpeedRampConfig(
    {
      ...config,
      freezes: [...config.freezes, addedFreeze],
    },
    sourceDurationMs,
  );
  return { config: next, addedFreeze };
}

export function updateFreezeSegment(
  config: SpeedRampConfig,
  freezeId: string,
  patch: Partial<Pick<FreezeSegment, "sourceTimeMs" | "holdDurationMs">>,
  sourceDurationMs: number,
): SpeedRampConfig {
  return normalizeSpeedRampConfig(
    {
      ...config,
      freezes: config.freezes.map((freeze) =>
        freeze.id === freezeId
          ? {
              ...freeze,
              sourceTimeMs:
                patch.sourceTimeMs !== undefined
                  ? Math.round(clampSourceTimeMs(patch.sourceTimeMs, sourceDurationMs))
                  : freeze.sourceTimeMs,
              holdDurationMs:
                patch.holdDurationMs !== undefined
                  ? clampFreezeHoldMs(patch.holdDurationMs)
                  : freeze.holdDurationMs,
            }
          : freeze,
      ),
    },
    sourceDurationMs,
  );
}

export function removeFreezeSegment(config: SpeedRampConfig, freezeId: string): SpeedRampConfig {
  return {
    ...config,
    freezes: config.freezes.filter((freeze) => freeze.id !== freezeId),
  };
}

function sortSpeedPoints(points: readonly SpeedPoint[]): SpeedPoint[] {
  return points
    .map((p) => ({
      id: p.id,
      sourceTimeMs: Math.max(0, Number.isFinite(p.sourceTimeMs) ? p.sourceTimeMs : 0),
      speed: clampSpeed(p.speed),
      ease: p.ease,
    }))
    .sort((a, b) => a.sourceTimeMs - b.sourceTimeMs || a.id.localeCompare(b.id));
}

function evaluateSortedPointsSpeed(
  sortedPoints: readonly SpeedPoint[],
  sourceTimeMs: number,
): number {
  if (sortedPoints.length === 0) {
    return DEFAULT_SPEED_MULTIPLIER;
  }
  const t = Number.isFinite(sourceTimeMs) ? sourceTimeMs : 0;
  if (t <= sortedPoints[0].sourceTimeMs) {
    return sortedPoints[0].speed;
  }
  const last = sortedPoints[sortedPoints.length - 1];
  if (t >= last.sourceTimeMs) {
    return last.speed;
  }

  // Binary search for segment [p0, p1] such that p0.sourceTimeMs <= t <= p1.sourceTimeMs
  let lo = 0;
  let hi = sortedPoints.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (sortedPoints[mid].sourceTimeMs <= t) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const p0 = sortedPoints[lo];
  const p1 = sortedPoints[hi];
  const span = p1.sourceTimeMs - p0.sourceTimeMs;
  if (span <= 0) {
    return p1.speed;
  }

  const u = Math.max(0, Math.min(1, (t - p0.sourceTimeMs) / span));

  if (p0.ease === "step") {
    return u < 1 ? p0.speed : p1.speed;
  }

  if (p0.ease === "linear") {
    return clampSpeed(p0.speed + (p1.speed - p0.speed) * u);
  }

  // Smooth cubic Hermite (C1-continuous with zero tangent at endpoints, zero overshoot)
  const h = u * u * (3 - 2 * u);
  return clampSpeed(p0.speed + (p1.speed - p0.speed) * h);
}

/**
 * Evaluates the instantaneous playback speed multiplier at `sourceTimeMs`
 * using smooth cubic Hermite, linear, or step interpolation between speed points.
 */
export function evaluateSpeedAtSourceTime(config: SpeedRampConfig, sourceTimeMs: number): number {
  const sorted = sortSpeedPoints(config.points);
  return evaluateSortedPointsSpeed(sorted, sourceTimeMs);
}

function integrateInverseSpeed(
  sortedPoints: readonly SpeedPoint[],
  srcStart: number,
  srcEnd: number,
): number {
  const span = srcEnd - srcStart;
  if (span <= 0) return 0;
  const mid = 0.5 * (srcStart + srcEnd);
  const half = 0.5 * span;
  let sum = 0;
  for (let i = 0; i < 4; i += 1) {
    const sampleT = mid + half * GAUSS_LEGENDRE_4_NODES[i];
    const speed = evaluateSortedPointsSpeed(sortedPoints, sampleT);
    sum += GAUSS_LEGENDRE_4_WEIGHTS[i] / speed;
  }
  return half * sum;
}

type RetimeSegment =
  | {
      readonly kind: "play";
      readonly srcStart: number;
      readonly srcEnd: number;
      readonly outStart: number;
      readonly outEnd: number;
    }
  | {
      readonly kind: "freeze";
      readonly freezeId: string;
      readonly srcTime: number;
      readonly outStart: number;
      readonly outEnd: number;
      readonly holdDurationMs: number;
    };

interface RetimeTimelineTable {
  readonly normalized: SpeedRampConfig;
  readonly sourceDurationMs: number;
  readonly totalOutputDurationMs: number;
  readonly segments: readonly RetimeSegment[];
}

function buildRetimeTimelineTable(
  config: SpeedRampConfig,
  sourceDurationMs: number,
): RetimeTimelineTable {
  const safeDuration = Math.max(0, Number.isFinite(sourceDurationMs) ? sourceDurationMs : 0);
  const normalized = normalizeSpeedRampConfig(config, safeDuration);

  if (safeDuration <= 0) {
    return {
      normalized,
      sourceDurationMs: 0,
      totalOutputDurationMs: 0,
      segments: [],
    };
  }

  // Gather all critical knot timestamps inside [0, safeDuration]
  const knotSet = new Set<number>([0, safeDuration]);
  for (const pt of normalized.points) {
    if (pt.sourceTimeMs > 0 && pt.sourceTimeMs < safeDuration) {
      knotSet.add(pt.sourceTimeMs);
    }
  }
  for (const fz of normalized.freezes) {
    if (fz.sourceTimeMs > 0 && fz.sourceTimeMs < safeDuration) {
      knotSet.add(fz.sourceTimeMs);
    }
  }
  const knots = Array.from(knotSet).sort((a, b) => a - b);

  // Index freezes by sourceTimeMs
  const freezesByKnot = new Map<number, FreezeSegment[]>();
  for (const fz of normalized.freezes) {
    const list = freezesByKnot.get(fz.sourceTimeMs);
    if (list) {
      list.push(fz);
    } else {
      freezesByKnot.set(fz.sourceTimeMs, [fz]);
    }
  }

  const segments: RetimeSegment[] = [];
  let cursorOut = 0;

  const appendFreezesAt = (srcTime: number) => {
    const list = freezesByKnot.get(srcTime);
    if (!list) return;
    for (const fz of list) {
      if (fz.holdDurationMs <= 0) continue;
      const outStart = cursorOut;
      const outEnd = cursorOut + fz.holdDurationMs;
      segments.push({
        kind: "freeze",
        freezeId: fz.id,
        srcTime,
        outStart,
        outEnd,
        holdDurationMs: fz.holdDurationMs,
      });
      cursorOut = outEnd;
    }
  };

  // Freezes anchored at sourceTimeMs = 0 execute before playback starts
  appendFreezesAt(0);

  for (let k = 0; k < knots.length - 1; k += 1) {
    const kStart = knots[k];
    const kEnd = knots[k + 1];
    const span = kEnd - kStart;
    if (span > 0) {
      const subSteps = Math.max(MIN_SUBSTEPS_PER_KNOT_SPAN, Math.ceil(span / MAX_SUBSTEP_SRC_MS));
      const stepSrc = span / subSteps;
      for (let step = 0; step < subSteps; step += 1) {
        const s0 = kStart + step * stepSrc;
        const s1 = step === subSteps - 1 ? kEnd : kStart + (step + 1) * stepSrc;
        const dtOut = integrateInverseSpeed(normalized.points, s0, s1);
        const outStart = cursorOut;
        const outEnd = cursorOut + dtOut;
        segments.push({
          kind: "play",
          srcStart: s0,
          srcEnd: s1,
          outStart,
          outEnd,
        });
        cursorOut = outEnd;
      }
    }
    appendFreezesAt(kEnd);
  }

  return {
    normalized,
    sourceDurationMs: safeDuration,
    totalOutputDurationMs: cursorOut,
    segments,
  };
}

/**
 * Computes the exact retimed output duration (ms) by numerically integrating
 * `dt_out = dt_src / speed(t)` across all speed-curve segments plus all freeze hold durations.
 */
export function computeRetimedDurationMs(
  config: SpeedRampConfig,
  sourceDurationMs: number,
): number {
  const table = buildRetimeTimelineTable(config, sourceDurationMs);
  return table.totalOutputDurationMs;
}

function solveSourceTimeInPlaySegment(
  sortedPoints: readonly SpeedPoint[],
  seg: Extract<RetimeSegment, { kind: "play" }>,
  targetOutMs: number,
): number {
  const outSpan = seg.outEnd - seg.outStart;
  if (outSpan <= 0) return seg.srcStart;
  const relTarget = Math.max(0, Math.min(outSpan, targetOutMs - seg.outStart));
  if (relTarget <= 0) return seg.srcStart;
  if (relTarget >= outSpan) return seg.srcEnd;

  // Initial linear estimate + 3 damped Newton-Raphson iterations using d(out)/d(src) = 1 / speed(src)
  let s = seg.srcStart + (seg.srcEnd - seg.srcStart) * (relTarget / outSpan);
  for (let iter = 0; iter < 3; iter += 1) {
    const f = integrateInverseSpeed(sortedPoints, seg.srcStart, s) - relTarget;
    if (Math.abs(f) < 1e-7) break;
    const speed = evaluateSortedPointsSpeed(sortedPoints, s);
    // df/ds = 1 / speed  =>  ds = -f * speed
    s = Math.max(seg.srcStart, Math.min(seg.srcEnd, s - f * speed));
  }
  return s;
}

function findSegmentIndexByForwardOut(
  segments: readonly RetimeSegment[],
  forwardOutMs: number,
  preferLaterBoundary: boolean,
): number {
  if (segments.length === 0) return -1;
  let lo = 0;
  let hi = segments.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const seg = segments[mid];
    if (preferLaterBoundary ? forwardOutMs >= seg.outEnd : forwardOutMs > seg.outEnd) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/**
 * Monotonically maps an output timeline offset `outputTimeMs` to its corresponding
 * source frame position `sourceTimeMs`, instantaneous speed, freeze state, and reverse state.
 */
export function mapOutputTimeToSourceTime(
  config: SpeedRampConfig,
  outputTimeMs: number,
  sourceDurationMs: number,
): RetimedTimeSample {
  const table = buildRetimeTimelineTable(config, sourceDurationMs);
  const { normalized, totalOutputDurationMs, segments } = table;

  if (segments.length === 0 || totalOutputDurationMs <= 0) {
    return {
      outputTimeMs: 0,
      sourceTimeMs: 0,
      effectiveSpeed: evaluateSortedPointsSpeed(normalized.points, 0),
      isFrozen: false,
      isReversed: normalized.reverse,
      activeFreezeId: null,
    };
  }

  const rawOut = Number.isFinite(outputTimeMs) ? outputTimeMs : 0;
  const clampedOut = Math.max(0, Math.min(totalOutputDurationMs, rawOut));

  if (!normalized.reverse) {
    const idx = findSegmentIndexByForwardOut(
      segments,
      clampedOut,
      clampedOut < totalOutputDurationMs,
    );
    const seg = segments[Math.max(0, Math.min(segments.length - 1, idx))];

    if (seg.kind === "freeze") {
      return {
        outputTimeMs: clampedOut,
        sourceTimeMs: seg.srcTime,
        effectiveSpeed: 0,
        isFrozen: true,
        isReversed: false,
        activeFreezeId: seg.freezeId,
      };
    }

    const srcTime = solveSourceTimeInPlaySegment(normalized.points, seg, clampedOut);
    return {
      outputTimeMs: clampedOut,
      sourceTimeMs: srcTime,
      effectiveSpeed: evaluateSortedPointsSpeed(normalized.points, srcTime),
      isFrozen: false,
      isReversed: false,
      activeFreezeId: null,
    };
  }

  // Reverse playback traverses the forward timeline in exact reverse order:
  // outputTimeMs = 0 maps to sourceDurationMs, outputTimeMs = totalOutputDurationMs maps to 0.
  const mirroredOut = totalOutputDurationMs - clampedOut;
  // In reversed playback, a freeze with forward span [outStart, outEnd] occupies
  // reversed span [total - outEnd, total - outStart), i.e. mirroredOut in (outStart, outEnd].
  const idx = findSegmentIndexByForwardOut(
    segments,
    mirroredOut,
    mirroredOut === 0 && segments[0].kind === "freeze",
  );
  const seg = segments[Math.max(0, Math.min(segments.length - 1, idx))];

  if (seg.kind === "freeze") {
    return {
      outputTimeMs: clampedOut,
      sourceTimeMs: seg.srcTime,
      effectiveSpeed: 0,
      isFrozen: true,
      isReversed: true,
      activeFreezeId: seg.freezeId,
    };
  }

  const srcTime = solveSourceTimeInPlaySegment(normalized.points, seg, mirroredOut);
  return {
    outputTimeMs: clampedOut,
    sourceTimeMs: srcTime,
    effectiveSpeed: evaluateSortedPointsSpeed(normalized.points, srcTime),
    isFrozen: false,
    isReversed: true,
    activeFreezeId: null,
  };
}

/**
 * Maps a source clip offset (ms) to the corresponding output timeline timestamp (ms).
 */
export function mapSourceTimeToOutputTime(
  config: SpeedRampConfig,
  sourceTimeMs: number,
  sourceDurationMs: number,
): number {
  const table = buildRetimeTimelineTable(config, sourceDurationMs);
  const { normalized, totalOutputDurationMs, segments } = table;
  if (segments.length === 0 || totalOutputDurationMs <= 0) return 0;

  const clampedSrc = clampSourceTimeMs(sourceTimeMs, table.sourceDurationMs);
  let forwardOut = 0;

  for (const seg of segments) {
    if (seg.kind === "freeze") {
      if (seg.srcTime < clampedSrc) {
        forwardOut = seg.outEnd;
      } else if (seg.srcTime === clampedSrc) {
        forwardOut = seg.outStart;
        break;
      }
      continue;
    }

    if (clampedSrc <= seg.srcStart) {
      forwardOut = seg.outStart;
      break;
    }
    if (clampedSrc >= seg.srcEnd) {
      forwardOut = seg.outEnd;
      continue;
    }
    forwardOut = seg.outStart + integrateInverseSpeed(normalized.points, seg.srcStart, clampedSrc);
    break;
  }

  return normalized.reverse ? totalOutputDurationMs - forwardOut : forwardOut;
}

// ============================================================================
// SVG Speed Ramp Curve Geometry & Coordinate Conversion
// ============================================================================

export interface SpeedRampSvgViewport {
  readonly width: number;
  readonly height: number;
  readonly padLeft: number;
  readonly padRight: number;
  readonly padTop: number;
  readonly padBottom: number;
  readonly minSpeed: number;
  readonly maxSpeed: number;
  readonly sourceDurationMs: number;
}

export interface SpeedRampSvgPoint {
  readonly id: string;
  readonly sourceTimeMs: number;
  readonly speed: number;
  readonly ease: SpeedEaseMode;
  readonly svgX: number;
  readonly svgY: number;
}

export interface SpeedRampSvgFreezeZone {
  readonly id: string;
  readonly sourceTimeMs: number;
  readonly holdDurationMs: number;
  readonly svgX: number;
  readonly widthPx: number;
  readonly label: string;
}

export interface SpeedRampSvgTick {
  readonly speed: number;
  readonly label: string;
  readonly svgY: number;
}

export interface SpeedRampTimeTick {
  readonly sourceTimeMs: number;
  readonly label: string;
  readonly svgX: number;
}

export interface SpeedRampCurveSvgGeometry {
  readonly viewport: SpeedRampSvgViewport;
  readonly linePath: string;
  readonly areaPath: string;
  readonly baselineY: number;
  readonly points: readonly SpeedRampSvgPoint[];
  readonly freezeZones: readonly SpeedRampSvgFreezeZone[];
  readonly speedTicks: readonly SpeedRampSvgTick[];
  readonly timeTicks: readonly SpeedRampTimeTick[];
}

export interface GenerateSpeedRampSvgOptions {
  readonly width?: number;
  readonly height?: number;
  readonly padLeft?: number;
  readonly padRight?: number;
  readonly padTop?: number;
  readonly padBottom?: number;
  readonly samples?: number;
}

const DEFAULT_DISPLAY_MIN_SPEED = 0.25;
const DEFAULT_DISPLAY_MAX_SPEED = 8.0;

export function createSpeedRampViewport(
  config: SpeedRampConfig,
  sourceDurationMs: number,
  options: GenerateSpeedRampSvgOptions = {},
): SpeedRampSvgViewport {
  const width = options.width ?? 320;
  const height = options.height ?? 168;
  const padLeft = options.padLeft ?? 36;
  const padRight = options.padRight ?? 12;
  const padTop = options.padTop ?? 12;
  const padBottom = options.padBottom ?? 22;
  const safeDuration = Math.max(100, Number.isFinite(sourceDurationMs) ? sourceDurationMs : 1000);

  let minSpeed = DEFAULT_DISPLAY_MIN_SPEED;
  let maxSpeed = DEFAULT_DISPLAY_MAX_SPEED;
  for (const pt of config.points) {
    const s = clampSpeed(pt.speed);
    if (s < minSpeed) minSpeed = Math.max(MIN_SPEED_MULTIPLIER, s);
    if (s > maxSpeed) maxSpeed = Math.min(MAX_SPEED_MULTIPLIER, s);
  }

  return {
    width,
    height,
    padLeft,
    padRight,
    padTop,
    padBottom,
    minSpeed,
    maxSpeed,
    sourceDurationMs: safeDuration,
  };
}

export function speedRampPointToSvg(
  sourceTimeMs: number,
  speed: number,
  viewport: SpeedRampSvgViewport,
): { svgX: number; svgY: number } {
  const plotWidth = Math.max(1, viewport.width - viewport.padLeft - viewport.padRight);
  const plotHeight = Math.max(1, viewport.height - viewport.padTop - viewport.padBottom);

  const tRatio = Math.max(0, Math.min(1, sourceTimeMs / Math.max(1, viewport.sourceDurationMs)));
  const svgX = viewport.padLeft + tRatio * plotWidth;

  const logMin = Math.log2(viewport.minSpeed);
  const logMax = Math.log2(viewport.maxSpeed);
  const clampedSpeed = Math.max(viewport.minSpeed, Math.min(viewport.maxSpeed, clampSpeed(speed)));
  const sRatio = logMax > logMin ? (Math.log2(clampedSpeed) - logMin) / (logMax - logMin) : 0.5;
  const svgY = viewport.padTop + (1 - Math.max(0, Math.min(1, sRatio))) * plotHeight;

  return { svgX, svgY };
}

export function svgPointToSpeedRamp(
  svgX: number,
  svgY: number,
  viewport: SpeedRampSvgViewport,
): { sourceTimeMs: number; speed: number } {
  const plotWidth = Math.max(1, viewport.width - viewport.padLeft - viewport.padRight);
  const plotHeight = Math.max(1, viewport.height - viewport.padTop - viewport.padBottom);

  const tRatio = Math.max(0, Math.min(1, (svgX - viewport.padLeft) / plotWidth));
  const sourceTimeMs = Math.round(tRatio * viewport.sourceDurationMs);

  const yRatio = Math.max(0, Math.min(1, 1 - (svgY - viewport.padTop) / plotHeight));
  const logMin = Math.log2(viewport.minSpeed);
  const logMax = Math.log2(viewport.maxSpeed);
  const rawSpeed = 2 ** (logMin + yRatio * (logMax - logMin));
  const roundedSpeed = Number(clampSpeed(rawSpeed).toFixed(2));

  return { sourceTimeMs, speed: roundedSpeed };
}

export function formatSpeedMultiplier(speed: number): string {
  const safe = Number.isFinite(speed) ? speed : 1;
  if (safe >= 10) return `${safe.toFixed(1)}x`;
  return `${safe.toFixed(2)}x`;
}

export function formatDurationSeconds(ms: number): string {
  const safe = Math.max(0, Number.isFinite(ms) ? ms : 0);
  return `${(safe / 1000).toFixed(2)}s`;
}

/**
 * Generates crisp SVG path strings, point coordinates, freeze zone bands,
 * and logarithmic speed / time axis ticks for visualizing a SpeedRampConfig.
 */
export function generateSpeedRampCurveSvgPath(
  config: SpeedRampConfig,
  sourceDurationMs: number,
  options: GenerateSpeedRampSvgOptions = {},
): SpeedRampCurveSvgGeometry {
  const viewport = createSpeedRampViewport(config, sourceDurationMs, options);
  const normalized = normalizeSpeedRampConfig(config, viewport.sourceDurationMs);
  const samples = Math.max(24, options.samples ?? 96);

  // Collect explicit sampling timestamps: uniform grid + exact knot positions (plus pre-step epsilon)
  const sampleTimes: number[] = [];
  for (let i = 0; i <= samples; i += 1) {
    sampleTimes.push((i / samples) * viewport.sourceDurationMs);
  }
  for (let i = 0; i < normalized.points.length; i += 1) {
    const pt = normalized.points[i];
    if (i > 0 && normalized.points[i - 1].ease === "step" && pt.sourceTimeMs > 0.5) {
      sampleTimes.push(Math.max(0, pt.sourceTimeMs - 0.01));
    }
    sampleTimes.push(pt.sourceTimeMs);
  }

  sampleTimes.sort((a, b) => a - b);
  const uniqueTimes: number[] = [];
  for (const t of sampleTimes) {
    if (uniqueTimes.length === 0 || Math.abs(t - uniqueTimes[uniqueTimes.length - 1]) > 1e-4) {
      uniqueTimes.push(t);
    }
  }

  const coords = uniqueTimes.map((t) => {
    const speed = evaluateSortedPointsSpeed(normalized.points, t);
    return speedRampPointToSvg(t, speed, viewport);
  });

  const lineCommands = coords.map(
    (pt, idx) => `${idx === 0 ? "M" : "L"}${pt.svgX.toFixed(2)},${pt.svgY.toFixed(2)}`,
  );
  const linePath = lineCommands.join(" ");

  const baselineY = speedRampPointToSvg(0, 1.0, viewport).svgY;
  const firstCoord = coords[0];
  const lastCoord = coords[coords.length - 1];
  const areaPath =
    firstCoord && lastCoord
      ? `${linePath} L${lastCoord.svgX.toFixed(2)},${baselineY.toFixed(2)} L${firstCoord.svgX.toFixed(2)},${baselineY.toFixed(2)} Z`
      : "";

  const points: SpeedRampSvgPoint[] = normalized.points.map((pt) => {
    const pos = speedRampPointToSvg(pt.sourceTimeMs, pt.speed, viewport);
    return {
      ...pt,
      svgX: pos.svgX,
      svgY: pos.svgY,
    };
  });

  const plotWidth = Math.max(1, viewport.width - viewport.padLeft - viewport.padRight);
  const freezeZones: SpeedRampSvgFreezeZone[] = normalized.freezes.map((fz) => {
    const pos = speedRampPointToSvg(fz.sourceTimeMs, 1.0, viewport);
    const proportionalWidth =
      (fz.holdDurationMs / Math.max(1, viewport.sourceDurationMs)) * plotWidth;
    const widthPx = Math.max(10, Math.min(plotWidth * 0.28, proportionalWidth));
    const label =
      fz.holdDurationMs >= 1000
        ? `${(fz.holdDurationMs / 1000).toFixed(1)}s`
        : `${Math.round(fz.holdDurationMs)}ms`;
    return {
      id: fz.id,
      sourceTimeMs: fz.sourceTimeMs,
      holdDurationMs: fz.holdDurationMs,
      svgX: pos.svgX,
      widthPx,
      label,
    };
  });

  const candidateSpeeds = [0.1, 0.25, 0.5, 1, 2, 4, 8, 16];
  const speedTicks: SpeedRampSvgTick[] = candidateSpeeds
    .filter((s) => s >= viewport.minSpeed - 1e-6 && s <= viewport.maxSpeed + 1e-6)
    .map((speed) => ({
      speed,
      label: speed < 1 ? `${speed}x` : `${speed}x`,
      svgY: speedRampPointToSvg(0, speed, viewport).svgY,
    }));

  const timeTickCount = 4;
  const timeTicks: SpeedRampTimeTick[] = Array.from({ length: timeTickCount + 1 }, (_, i) => {
    const t = Math.round((i / timeTickCount) * viewport.sourceDurationMs);
    return {
      sourceTimeMs: t,
      label: `${(t / 1000).toFixed(1)}s`,
      svgX: speedRampPointToSvg(t, 1.0, viewport).svgX,
    };
  });

  return {
    viewport,
    linePath,
    areaPath,
    baselineY,
    points,
    freezeZones,
    speedTicks,
    timeTicks,
  };
}
