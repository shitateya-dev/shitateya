/**
 * Pure TypeScript Rotoscope Garbage Matte & Holdout Mask Engine (Issue #1289).
 *
 * Implements:
 * - Multi-layer matte stack (max 12 layers: garbage / holdout)
 * - Strict polygon validation (3..16 vertices, normalized [0,1]^2, non-self-intersecting,
 *   including collinear overlap / T-junction touching, non-degenerate area >= 1e-4,
 *   non-duplicate vertices >= 1e-4 Euclidean distance, finite bounds)
 * - Multi-keyframe interpolation (1..32 per layer, linear / ease_in / ease_out / ease_in_out / hold)
 *   with right-continuous duplicate-timestamp resolution and CCW perimeter-uniform resampling
 *   for mismatched vertex counts
 * - Signed-distance matte evaluation with expansionPx (-32..32) and featherPx (0..64) normalized by 320,
 *   opacityNorm = opacity / 100, inversion, priority composition (garbage subtract -> holdout add),
 *   and exact coverage metrics (finalOpaqueRatio, excludedRatio, protectedRatio, meanAlpha)
 * - 6 distinct studio presets
 * - Strict JSON parser/serializer (single-pack 1 MiB / 10k nodes / depth 16, storage 4 MiB / 100k nodes / depth 16,
 *   rejects unclosed/trailing comma, extra root tokens, forbidden keys, duplicate decoded keys,
 *   control chars / 0x7F, raw & \uXXXX lone surrogates, non-finite numbers, __quarantined in single pack)
 * - Hardened CSV (single BOM, leading WS/NBSP/ZW/fullwidth/control/BOM formula neutralization,
 *   local-path stripping preserving v1.0 / 1/2), Markdown (strip-then-single-escape, BOM-scheme block,
 *   newline neutralization, non-finite "—"), and SVG (HEX-resolved colors, XML-escaped, finite coords,
 *   valid empty SVG for 0 layers) exporters.
 */

export type RotoMatteLayerKind = "garbage" | "holdout";
export type RotoMatteEasing = "linear" | "ease_in" | "ease_out" | "ease_in_out" | "hold";
export type RotoMatteViewMode = "overlay" | "alpha" | "composite";
export type RotoMattePresetId =
  | "greenscreen_corners"
  | "boom_mic_cut"
  | "bust_up_holdout"
  | "product_tabletop"
  | "portrait_9x16"
  | "green_logo_holdout";

export interface RotoPoint {
  readonly x: number;
  readonly y: number;
}

export interface RotoMatteKeyframe {
  readonly id: string;
  readonly timeMs: number;
  readonly easing: RotoMatteEasing;
  readonly points: readonly RotoPoint[];
}

export interface RotoMatteLayer {
  readonly id: string;
  readonly name: string;
  readonly kind: RotoMatteLayerKind;
  readonly enabled: boolean;
  readonly locked: boolean;
  readonly inverted: boolean;
  readonly featherPx: number;
  readonly expansionPx: number;
  readonly opacity: number; // 0..100 (%)
  readonly keyframes: readonly RotoMatteKeyframe[];
}

export interface RotoMatteState {
  readonly viewMode: RotoMatteViewMode;
  readonly playheadMs: number;
  readonly selectedLayerId: string | null;
  readonly activePresetId: RotoMattePresetId | null;
  readonly layers: readonly RotoMatteLayer[];
}

export interface RotoMatteLimits {
  readonly maxUtf8Bytes: number;
  readonly maxDepth: number;
  readonly maxNodes: number;
}

export const ROTO_MATTE_LIMITS = {
  maxLayers: 12,
  maxKeyframesPerLayer: 32,
  minKeyframesPerLayer: 1,
  minVertices: 3,
  maxVertices: 16,
  maxNameLength: 80,
  maxTimeMs: 86_400_000,
  minFeatherPx: 0,
  maxFeatherPx: 64,
  minExpansionPx: -32,
  maxExpansionPx: 32,
  minOpacity: 0,
  maxOpacity: 100,
  minVertexDistance: 1e-4,
  minAreaAbs: 1e-4,
  distanceNormBase: 320,
  ratioEps: 1e-4,
  maxEvalPixels: 262_144,
  maxHistorySteps: 50,
} as const;

export const ROTO_SINGLE_PACK_JSON_LIMITS: RotoMatteLimits = {
  maxUtf8Bytes: 1_048_576,
  maxDepth: 16,
  maxNodes: 10_000,
};

export const ROTO_STORAGE_JSON_LIMITS: RotoMatteLimits = {
  maxUtf8Bytes: 4 * 1_048_576,
  maxDepth: 16,
  maxNodes: 100_000,
};

export const ROTO_MATTE_PACK_SCHEMA = "shitateya.roto-matte-pack";
export const ROTO_MATTE_PACK_VERSION = 1;

const FORBIDDEN_JSON_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const VALID_KINDS = new Set<RotoMatteLayerKind>(["garbage", "holdout"]);
const VALID_EASINGS = new Set<RotoMatteEasing>([
  "linear",
  "ease_in",
  "ease_out",
  "ease_in_out",
  "hold",
]);
const VALID_VIEW_MODES = new Set<RotoMatteViewMode>(["overlay", "alpha", "composite"]);

const utf8Encoder = new TextEncoder();

export const ROTO_EXPORT_COLORS = {
  canvasBg: "#141518",
  checkerA: "#1c1e22",
  checkerB: "#24272d",
  garbageStroke: "#e05a5a",
  garbageFill: "#e05a5a",
  holdoutStroke: "#3fb97a",
  holdoutFill: "#3fb97a",
  textPrimary: "#e6e8ec",
  textMuted: "#939aa9",
} as const;

export function getUtf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).byteLength;
}

export function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

export function round4(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 10_000) / 10_000;
}

export function sanitizeIdentifierToken(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  let cleaned = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) continue;
    cleaned += raw[i];
  }
  const trimmed = cleaned.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 128) : fallback;
}

export function sanitizeLayerName(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  let cleaned = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) continue;
    cleaned += raw[i];
  }
  const trimmed = cleaned.trim();
  if (trimmed.length === 0) return fallback;
  return Array.from(trimmed).slice(0, ROTO_MATTE_LIMITS.maxNameLength).join("");
}

export function signedPolygonArea(points: readonly RotoPoint[]): number {
  let sum = 0;
  const n = points.length;
  for (let i = 0; i < n; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % n];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum * 0.5;
}

function orient2d(a: RotoPoint, b: RotoPoint, c: RotoPoint): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function pointOnSegment(p: RotoPoint, a: RotoPoint, b: RotoPoint, eps = 1e-9): boolean {
  if (Math.abs(orient2d(a, b, p)) > eps) return false;
  return (
    p.x >= Math.min(a.x, b.x) - eps &&
    p.x <= Math.max(a.x, b.x) + eps &&
    p.y >= Math.min(a.y, b.y) - eps &&
    p.y <= Math.max(a.y, b.y) + eps
  );
}

function segmentsIntersectOrTouch(a: RotoPoint, b: RotoPoint, c: RotoPoint, d: RotoPoint): boolean {
  const eps = 1e-9;
  const o1 = orient2d(a, b, c);
  const o2 = orient2d(a, b, d);
  const o3 = orient2d(c, d, a);
  const o4 = orient2d(c, d, b);

  const opp1 = (o1 > eps && o2 < -eps) || (o1 < -eps && o2 > eps);
  const opp2 = (o3 > eps && o4 < -eps) || (o3 < -eps && o4 > eps);
  if (opp1 && opp2) return true;

  if (Math.abs(o1) <= eps && pointOnSegment(c, a, b, eps)) return true;
  if (Math.abs(o2) <= eps && pointOnSegment(d, a, b, eps)) return true;
  if (Math.abs(o3) <= eps && pointOnSegment(a, c, d, eps)) return true;
  if (Math.abs(o4) <= eps && pointOnSegment(b, c, d, eps)) return true;
  return false;
}

function adjacentEdgesFoldBack(prev: RotoPoint, shared: RotoPoint, next: RotoPoint): boolean {
  const v1x = prev.x - shared.x;
  const v1y = prev.y - shared.y;
  const v2x = next.x - shared.x;
  const v2y = next.y - shared.y;
  const l1 = Math.hypot(v1x, v1y);
  const l2 = Math.hypot(v2x, v2y);
  if (l1 <= 1e-12 || l2 <= 1e-12) return true;
  const cross = v1x * v2y - v1y * v2x;
  const dot = v1x * v2x + v1y * v2y;
  // Exact 180-degree backtrack means adjacent edges overlap collinearly
  return Math.abs(cross) <= 1e-9 * l1 * l2 && dot > 0;
}

export interface PolygonValidationResult {
  readonly ok: boolean;
  readonly error: string | null;
  readonly areaAbs: number;
}

export function validateRotoPolygon(points: readonly RotoPoint[]): PolygonValidationResult {
  if (!Array.isArray(points)) {
    return { ok: false, error: "頂点配列が不正です。", areaAbs: 0 };
  }
  const n = points.length;
  if (n < ROTO_MATTE_LIMITS.minVertices || n > ROTO_MATTE_LIMITS.maxVertices) {
    return {
      ok: false,
      error: `頂点数は ${ROTO_MATTE_LIMITS.minVertices}〜${ROTO_MATTE_LIMITS.maxVertices} 点の範囲で指定してください。`,
      areaAbs: 0,
    };
  }
  for (let i = 0; i < n; i += 1) {
    const p = points[i];
    if (!p || typeof p !== "object" || !Number.isFinite(p.x) || !Number.isFinite(p.y)) {
      return { ok: false, error: `頂点 ${i + 1} の座標が有効な数値ではありません。`, areaAbs: 0 };
    }
    if (p.x < 0 || p.x > 1 || p.y < 0 || p.y > 1) {
      return {
        ok: false,
        error: `頂点 ${i + 1} の座標は 0.000〜1.000 の範囲内で指定してください。`,
        areaAbs: 0,
      };
    }
  }
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      const dist = Math.hypot(points[i].x - points[j].x, points[i].y - points[j].y);
      if (dist < ROTO_MATTE_LIMITS.minVertexDistance) {
        return {
          ok: false,
          error: `頂点 ${i + 1} と頂点 ${j + 1} が近すぎます（重複頂点は使用できません）。`,
          areaAbs: 0,
        };
      }
    }
  }
  const areaAbs = Math.abs(signedPolygonArea(points));
  if (areaAbs < ROTO_MATTE_LIMITS.minAreaAbs) {
    return {
      ok: false,
      error: "多角形の面積が小さすぎるか一直線に潰れています。",
      areaAbs,
    };
  }
  for (let i = 0; i < n; i += 1) {
    const prev = points[(i - 1 + n) % n];
    const shared = points[i];
    const next = points[(i + 1) % n];
    if (adjacentEdgesFoldBack(prev, shared, next)) {
      return {
        ok: false,
        error: `頂点 ${i + 1} 付近で辺が折り返し重複しています。`,
        areaAbs,
      };
    }
  }
  for (let i = 0; i < n; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % n];
    for (let j = i + 1; j < n; j += 1) {
      // Skip adjacent edges (including wrap-around edge n-1 <-> 0)
      if (j === i + 1 || (i === 0 && j === n - 1)) continue;
      const c = points[j];
      const d = points[(j + 1) % n];
      if (segmentsIntersectOrTouch(a, b, c, d)) {
        return {
          ok: false,
          error: "多角形の辺が自己交差または接触しています。",
          areaAbs,
        };
      }
    }
  }
  return { ok: true, error: null, areaAbs };
}

export function clonePoints(points: readonly RotoPoint[]): RotoPoint[] {
  return points.map((p) => ({ x: p.x, y: p.y }));
}

export function cloneLayer(layer: RotoMatteLayer): RotoMatteLayer {
  return {
    id: layer.id,
    name: layer.name,
    kind: layer.kind,
    enabled: layer.enabled,
    locked: layer.locked,
    inverted: layer.inverted,
    featherPx: layer.featherPx,
    expansionPx: layer.expansionPx,
    opacity: layer.opacity,
    keyframes: layer.keyframes.map((kf) => ({
      id: kf.id,
      timeMs: kf.timeMs,
      easing: kf.easing,
      points: clonePoints(kf.points),
    })),
  };
}

export function cloneRotoState(state: RotoMatteState): RotoMatteState {
  return {
    viewMode: state.viewMode,
    playheadMs: state.playheadMs,
    selectedLayerId: state.selectedLayerId,
    activePresetId: state.activePresetId,
    layers: state.layers.map(cloneLayer),
  };
}

export function areRotoStatesEqual(a: RotoMatteState, b: RotoMatteState): boolean {
  if (
    a.viewMode !== b.viewMode ||
    a.playheadMs !== b.playheadMs ||
    a.selectedLayerId !== b.selectedLayerId ||
    a.activePresetId !== b.activePresetId ||
    a.layers.length !== b.layers.length
  ) {
    return false;
  }
  for (let i = 0; i < a.layers.length; i += 1) {
    const la = a.layers[i];
    const lb = b.layers[i];
    if (
      la.id !== lb.id ||
      la.name !== lb.name ||
      la.kind !== lb.kind ||
      la.enabled !== lb.enabled ||
      la.locked !== lb.locked ||
      la.inverted !== lb.inverted ||
      la.featherPx !== lb.featherPx ||
      la.expansionPx !== lb.expansionPx ||
      la.opacity !== lb.opacity ||
      la.keyframes.length !== lb.keyframes.length
    ) {
      return false;
    }
    for (let k = 0; k < la.keyframes.length; k += 1) {
      const ka = la.keyframes[k];
      const kb = lb.keyframes[k];
      if (
        ka.id !== kb.id ||
        ka.timeMs !== kb.timeMs ||
        ka.easing !== kb.easing ||
        ka.points.length !== kb.points.length
      ) {
        return false;
      }
      for (let p = 0; p < ka.points.length; p += 1) {
        if (ka.points[p].x !== kb.points[p].x || ka.points[p].y !== kb.points[p].y) {
          return false;
        }
      }
    }
  }
  return true;
}

export function sortKeyframesStable(keyframes: readonly RotoMatteKeyframe[]): RotoMatteKeyframe[] {
  return keyframes
    .map((kf, index) => ({ kf, index }))
    .sort((a, b) => (a.kf.timeMs !== b.kf.timeMs ? a.kf.timeMs - b.kf.timeMs : a.index - b.index))
    .map((entry) => entry.kf);
}

export function upsertKeyframeAtTime(
  keyframes: readonly RotoMatteKeyframe[],
  nextKf: RotoMatteKeyframe,
): { ok: true; keyframes: RotoMatteKeyframe[] } | { ok: false; error: string } {
  if (
    !Number.isInteger(nextKf.timeMs) ||
    nextKf.timeMs < 0 ||
    nextKf.timeMs > ROTO_MATTE_LIMITS.maxTimeMs
  ) {
    return {
      ok: false,
      error: `時刻は 0〜${ROTO_MATTE_LIMITS.maxTimeMs} ms の整数で指定してください。`,
    };
  }
  const polyCheck = validateRotoPolygon(nextKf.points);
  if (!polyCheck.ok) {
    return { ok: false, error: polyCheck.error ?? "多角形が不正です。" };
  }
  // Find LAST matching timestamp entry (right-continuous group(T) semantics)
  let existingIndex = -1;
  for (let i = keyframes.length - 1; i >= 0; i -= 1) {
    if (keyframes[i].timeMs === nextKf.timeMs) {
      existingIndex = i;
      break;
    }
  }
  if (existingIndex >= 0) {
    const tailId = keyframes[existingIndex].id;
    // Consolidate any duplicate same-timestamp entries into the updated tail keyframe
    const filtered = keyframes.filter((kf) => kf.timeMs !== nextKf.timeMs);
    filtered.push({
      ...nextKf,
      id: tailId,
      points: clonePoints(nextKf.points),
    });
    return { ok: true, keyframes: sortKeyframesStable(filtered) };
  }
  if (keyframes.length >= ROTO_MATTE_LIMITS.maxKeyframesPerLayer) {
    return {
      ok: false,
      error: `キーフレームは 1 層あたり最大 ${ROTO_MATTE_LIMITS.maxKeyframesPerLayer} 点までです。`,
    };
  }
  return {
    ok: true,
    keyframes: sortKeyframesStable([
      ...keyframes,
      { ...nextKf, points: clonePoints(nextKf.points) },
    ]),
  };
}

export function applyEasing(t: number, easing: RotoMatteEasing): number {
  const u = clampNumber(t, 0, 1);
  switch (easing) {
    case "hold":
      return 0;
    case "ease_in":
      return u * u;
    case "ease_out":
      return 1 - (1 - u) * (1 - u);
    case "ease_in_out":
      return u < 0.5 ? 2 * u * u : 1 - (-2 * u + 2) ** 2 / 2;
    default:
      return u;
  }
}

function normalizeToCcw(points: readonly RotoPoint[]): RotoPoint[] {
  const copied = clonePoints(points);
  // In screen space (y down), positive shoelace area is CW visually; normalize to consistent sign (>0)
  return signedPolygonArea(copied) >= 0 ? copied : copied.reverse();
}

function rotateToMinYx(points: readonly RotoPoint[]): RotoPoint[] {
  let bestIdx = 0;
  for (let i = 1; i < points.length; i += 1) {
    const p = points[i];
    const b = points[bestIdx];
    if (p.y < b.y - 1e-9 || (Math.abs(p.y - b.y) <= 1e-9 && p.x < b.x)) {
      bestIdx = i;
    }
  }
  return [...points.slice(bestIdx), ...points.slice(0, bestIdx)];
}

export function resamplePolygonPerimeterUniform(
  points: readonly RotoPoint[],
  targetCount: number,
): RotoPoint[] {
  const ccw = rotateToMinYx(normalizeToCcw(points));
  const n = ccw.length;
  const count = Math.max(
    ROTO_MATTE_LIMITS.minVertices,
    Math.min(ROTO_MATTE_LIMITS.maxVertices, targetCount),
  );
  if (n === count) return ccw;

  const segLengths: number[] = [];
  let total = 0;
  for (let i = 0; i < n; i += 1) {
    const a = ccw[i];
    const b = ccw[(i + 1) % n];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    segLengths.push(len);
    total += len;
  }
  if (total <= 1e-9) return ccw;

  const out: RotoPoint[] = [];
  let segIdx = 0;
  let accum = 0;
  for (let k = 0; k < count; k += 1) {
    const targetDist = (k / count) * total;
    while (segIdx < n - 1 && accum + segLengths[segIdx] < targetDist - 1e-12) {
      accum += segLengths[segIdx];
      segIdx += 1;
    }
    const len = segLengths[segIdx];
    const a = ccw[segIdx];
    const b = ccw[(segIdx + 1) % n];
    const localT = len > 1e-12 ? clampNumber((targetDist - accum) / len, 0, 1) : 0;
    out.push({
      x: clampNumber(a.x + (b.x - a.x) * localT, 0, 1),
      y: clampNumber(a.y + (b.y - a.y) * localT, 0, 1),
    });
  }
  return out;
}

interface TimestampGroup {
  readonly timeMs: number;
  readonly first: RotoMatteKeyframe;
  readonly last: RotoMatteKeyframe;
}

function groupKeyframesByTime(keyframes: readonly RotoMatteKeyframe[]): TimestampGroup[] {
  const sorted = sortKeyframesStable(keyframes);
  const groups: TimestampGroup[] = [];
  for (const kf of sorted) {
    const prev = groups[groups.length - 1];
    if (prev && prev.timeMs === kf.timeMs) {
      groups[groups.length - 1] = { timeMs: prev.timeMs, first: prev.first, last: kf };
    } else {
      groups.push({ timeMs: kf.timeMs, first: kf, last: kf });
    }
  }
  return groups;
}

export function evaluateLayerPointsAtTime(layer: RotoMatteLayer, timeMs: number): RotoPoint[] {
  const groups = groupKeyframesByTime(layer.keyframes);
  if (groups.length === 0) return [];
  const t = Number.isFinite(timeMs) ? timeMs : 0;
  if (t <= groups[0].timeMs) {
    return clonePoints(groups[0].last.points);
  }
  const lastGroup = groups[groups.length - 1];
  if (t >= lastGroup.timeMs) {
    return clonePoints(lastGroup.last.points);
  }

  for (let i = 0; i < groups.length - 1; i += 1) {
    const gA = groups[i];
    const gB = groups[i + 1];
    if (t === gA.timeMs) {
      return clonePoints(gA.last.points);
    }
    if (t > gA.timeMs && t < gB.timeMs) {
      const startKf = gA.last;
      const endKf = gB.first;
      if (startKf.easing === "hold") {
        return clonePoints(startKf.points);
      }
      const span = gB.timeMs - gA.timeMs;
      const rawT = span > 0 ? clampNumber((t - gA.timeMs) / span, 0, 1) : 0;
      if (rawT === 0) return clonePoints(startKf.points);
      if (rawT === 1) return clonePoints(endKf.points);
      const eased = applyEasing(rawT, startKf.easing);
      if (eased === 0) return clonePoints(startKf.points);
      if (eased === 1) return clonePoints(endKf.points);

      let ptsA: RotoPoint[];
      let ptsB: RotoPoint[];
      if (startKf.points.length === endKf.points.length) {
        const areaA = signedPolygonArea(startKf.points);
        const areaB = signedPolygonArea(endKf.points);
        if (areaA * areaB >= 0) {
          ptsA = clonePoints(startKf.points);
          ptsB = clonePoints(endKf.points);
        } else {
          ptsA = rotateToMinYx(normalizeToCcw(startKf.points));
          ptsB = rotateToMinYx(normalizeToCcw(endKf.points));
        }
      } else {
        const count = Math.min(
          ROTO_MATTE_LIMITS.maxVertices,
          Math.max(startKf.points.length, endKf.points.length),
        );
        ptsA = resamplePolygonPerimeterUniform(startKf.points, count);
        ptsB = resamplePolygonPerimeterUniform(endKf.points, count);
      }

      const blended: RotoPoint[] = ptsA.map((a, idx) => ({
        x: clampNumber(a.x + (ptsB[idx].x - a.x) * eased, 0, 1),
        y: clampNumber(a.y + (ptsB[idx].y - a.y) * eased, 0, 1),
      }));
      if (!validateRotoPolygon(blended).ok) {
        return clonePoints(startKf.points);
      }
      return blended;
    }
  }
  return clonePoints(lastGroup.last.points);
}

export function getMaxKeyframeTimeMs(layers: readonly RotoMatteLayer[]): number {
  let maxT = 0;
  for (const layer of layers) {
    for (const kf of layer.keyframes) {
      if (Number.isFinite(kf.timeMs) && kf.timeMs > maxT) maxT = kf.timeMs;
    }
  }
  return maxT;
}

export function advancePlaybackTimeMs(
  currentMs: number,
  rawDtMs: number,
  maxTimeMs: number,
): number {
  const safeMax = Number.isFinite(maxTimeMs) && maxTimeMs > 0 ? maxTimeMs : 0;
  if (safeMax <= 0) return 0;
  const clampedDt = Number.isFinite(rawDtMs) ? clampNumber(rawDtMs, 0, 100) : 0;
  const next = (Number.isFinite(currentMs) ? Math.max(0, currentMs) : 0) + clampedDt;
  if (next > safeMax) {
    return next % safeMax;
  }
  return next;
}

function pointToSegmentDistance(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-12) return Math.hypot(px - ax, py - ay);
  const t = clampNumber(((px - ax) * dx + (py - ay) * dy) / lenSq, 0, 1);
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

export function signedDistanceToPolygon(
  px: number,
  py: number,
  points: readonly RotoPoint[],
): number {
  const n = points.length;
  if (n < 3) return -1;
  let minDist = Number.POSITIVE_INFINITY;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i, i += 1) {
    const a = points[j];
    const b = points[i];
    const dist = pointToSegmentDistance(px, py, a.x, a.y, b.x, b.y);
    if (dist < minDist) minDist = dist;
    const intersects =
      a.y > py !== b.y > py && px < ((b.x - a.x) * (py - a.y)) / (b.y - a.y + 1e-18) + a.x;
    if (intersects) inside = !inside;
  }
  return inside ? minDist : -minDist;
}

export function evaluateMaskCoverageAlpha(
  sd: number,
  expansionPx: number,
  featherPx: number,
  inverted: boolean,
): number {
  const exp = clampNumber(
    expansionPx,
    ROTO_MATTE_LIMITS.minExpansionPx,
    ROTO_MATTE_LIMITS.maxExpansionPx,
  );
  const feather = clampNumber(
    featherPx,
    ROTO_MATTE_LIMITS.minFeatherPx,
    ROTO_MATTE_LIMITS.maxFeatherPx,
  );
  const shiftedSd = sd + exp / ROTO_MATTE_LIMITS.distanceNormBase;
  let raw: number;
  if (feather <= 0) {
    raw = shiftedSd >= 0 ? 1 : 0;
  } else {
    const featherWidth = feather / ROTO_MATTE_LIMITS.distanceNormBase;
    raw = clampNumber(0.5 + shiftedSd / featherWidth, 0, 1);
  }
  return inverted ? 1 - raw : raw;
}

export interface RotoMatteEvaluationStats {
  readonly width: number;
  readonly height: number;
  readonly totalPixels: number;
  readonly finalOpaqueRatio: number;
  readonly excludedRatio: number;
  readonly protectedRatio: number;
  readonly meanAlpha: number;
}

export interface RotoMatteEvaluationResult {
  readonly finalAlpha: Float32Array;
  readonly alphaAfterGarbage: Float32Array;
  readonly stats: RotoMatteEvaluationStats;
}

export function evaluateRotoMatteGrid(
  width: number,
  height: number,
  baseAlpha: ArrayLike<number> | null | undefined,
  layers: readonly RotoMatteLayer[],
  timeMs: number,
): RotoMatteEvaluationResult {
  const safeW = Number.isInteger(width) && width > 0 ? width : 0;
  const safeH = Number.isInteger(height) && height > 0 ? height : 0;
  const total = safeW * safeH;
  if (
    total <= 0 ||
    total > ROTO_MATTE_LIMITS.maxEvalPixels ||
    !baseAlpha ||
    baseAlpha.length < total
  ) {
    return {
      finalAlpha: new Float32Array(0),
      alphaAfterGarbage: new Float32Array(0),
      stats: {
        width: 0,
        height: 0,
        totalPixels: 0,
        finalOpaqueRatio: 0,
        excludedRatio: 0,
        protectedRatio: 0,
        meanAlpha: 0,
      },
    };
  }

  const activeGarbage: Array<{ layer: RotoMatteLayer; points: RotoPoint[] }> = [];
  const activeHoldout: Array<{ layer: RotoMatteLayer; points: RotoPoint[] }> = [];
  for (const layer of layers) {
    if (!layer.enabled) continue;
    const points = evaluateLayerPointsAtTime(layer, timeMs);
    if (points.length < 3 || !validateRotoPolygon(points).ok) continue;
    if (layer.kind === "garbage") activeGarbage.push({ layer, points });
    else activeHoldout.push({ layer, points });
  }

  const alphaAfterGarbage = new Float32Array(total);
  const finalAlpha = new Float32Array(total);

  let opaqueCount = 0;
  let excludedCount = 0;
  let protectedCount = 0;
  let sumAlpha = 0;
  const eps = ROTO_MATTE_LIMITS.ratioEps;

  for (let y = 0; y < safeH; y += 1) {
    const v = (y + 0.5) / safeH;
    for (let x = 0; x < safeW; x += 1) {
      const u = (x + 0.5) / safeW;
      const idx = y * safeW + x;
      const rawBase = Number(baseAlpha[idx]);
      const base = Number.isFinite(rawBase) ? clampNumber(rawBase, 0, 1) : 0;

      let afterG = base;
      for (let g = 0; g < activeGarbage.length; g += 1) {
        const { layer, points } = activeGarbage[g];
        const op = clampNumber(layer.opacity, 0, 100) / 100;
        if (op <= 0) continue;
        const sd = signedDistanceToPolygon(u, v, points);
        const maskAlpha = evaluateMaskCoverageAlpha(
          sd,
          layer.expansionPx,
          layer.featherPx,
          layer.inverted,
        );
        afterG *= 1 - maskAlpha * op;
      }
      afterG = clampNumber(afterG, 0, 1);

      let out = afterG;
      for (let h = 0; h < activeHoldout.length; h += 1) {
        const { layer, points } = activeHoldout[h];
        const op = clampNumber(layer.opacity, 0, 100) / 100;
        if (op <= 0) continue;
        const sd = signedDistanceToPolygon(u, v, points);
        const maskAlpha = evaluateMaskCoverageAlpha(
          sd,
          layer.expansionPx,
          layer.featherPx,
          layer.inverted,
        );
        out += (1 - out) * maskAlpha * op;
      }
      out = clampNumber(out, 0, 1);

      alphaAfterGarbage[idx] = afterG;
      finalAlpha[idx] = out;

      sumAlpha += out;
      if (out >= 0.99) opaqueCount += 1;
      if (base - afterG > eps && base - out > eps) excludedCount += 1;
      if (out - afterG > eps) protectedCount += 1;
    }
  }

  return {
    finalAlpha,
    alphaAfterGarbage,
    stats: {
      width: safeW,
      height: safeH,
      totalPixels: total,
      finalOpaqueRatio: opaqueCount / total,
      excludedRatio: excludedCount / total,
      protectedRatio: protectedCount / total,
      meanAlpha: sumAlpha / total,
    },
  };
}

export interface RotoMattePresetDefinition {
  readonly id: RotoMattePresetId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly layers: readonly RotoMatteLayer[];
}

export const ROTO_MATTE_PRESETS: readonly RotoMattePresetDefinition[] = [
  {
    id: "greenscreen_corners",
    label: "グリーンバック四隅トリム",
    shortLabel: "四隅トリム",
    description: "左右端の照明スタンドやシート外の暗部をガベージマットで除外",
    layers: [
      {
        id: "preset_gc_left",
        name: "左端照明スタンド除外",
        kind: "garbage",
        enabled: true,
        locked: false,
        inverted: false,
        featherPx: 8,
        expansionPx: 0,
        opacity: 100,
        keyframes: [
          {
            id: "kf_gc_l_0",
            timeMs: 0,
            easing: "linear",
            points: [
              { x: 0.0, y: 0.0 },
              { x: 0.16, y: 0.0 },
              { x: 0.14, y: 1.0 },
              { x: 0.0, y: 1.0 },
            ],
          },
        ],
      },
      {
        id: "preset_gc_right",
        name: "右端シート外除外",
        kind: "garbage",
        enabled: true,
        locked: false,
        inverted: false,
        featherPx: 8,
        expansionPx: 0,
        opacity: 100,
        keyframes: [
          {
            id: "kf_gc_r_0",
            timeMs: 0,
            easing: "linear",
            points: [
              { x: 0.85, y: 0.0 },
              { x: 1.0, y: 0.0 },
              { x: 1.0, y: 1.0 },
              { x: 0.86, y: 1.0 },
            ],
          },
        ],
      },
    ],
  },
  {
    id: "boom_mic_cut",
    label: "ブームマイク除外",
    shortLabel: "マイク除外",
    description: "画面上部から斜めに入るブームマイクを動き付きで除外",
    layers: [
      {
        id: "preset_bm_mic",
        name: "上部ブームマイク",
        kind: "garbage",
        enabled: true,
        locked: false,
        inverted: false,
        featherPx: 6,
        expansionPx: 2,
        opacity: 100,
        keyframes: [
          {
            id: "kf_bm_0",
            timeMs: 0,
            easing: "ease_in_out",
            points: [
              { x: 0.05, y: 0.0 },
              { x: 0.24, y: 0.0 },
              { x: 0.43, y: 0.22 },
              { x: 0.38, y: 0.29 },
              { x: 0.12, y: 0.12 },
            ],
          },
          {
            id: "kf_bm_1",
            timeMs: 2000,
            easing: "linear",
            points: [
              { x: 0.08, y: 0.0 },
              { x: 0.28, y: 0.0 },
              { x: 0.46, y: 0.24 },
              { x: 0.41, y: 0.31 },
              { x: 0.15, y: 0.13 },
            ],
          },
        ],
      },
    ],
  },
  {
    id: "bust_up_holdout",
    label: "バストアップ人物保護",
    shortLabel: "人物保護",
    description: "被写体の頭部〜胸部をホールドアウトマスクで安定保護",
    layers: [
      {
        id: "preset_bu_person",
        name: "人物コア保護",
        kind: "holdout",
        enabled: true,
        locked: false,
        inverted: false,
        featherPx: 10,
        expansionPx: 0,
        opacity: 100,
        keyframes: [
          {
            id: "kf_bu_0",
            timeMs: 0,
            easing: "linear",
            points: [
              { x: 0.42, y: 0.18 },
              { x: 0.58, y: 0.18 },
              { x: 0.65, y: 0.46 },
              { x: 0.68, y: 0.96 },
              { x: 0.32, y: 0.96 },
              { x: 0.35, y: 0.46 },
            ],
          },
        ],
      },
    ],
  },
  {
    id: "product_tabletop",
    label: "商品卓上抜き",
    shortLabel: "卓上抜き",
    description: "商品台の外周を除外しつつ中央商品エリアの抜き残りを調整",
    layers: [
      {
        id: "preset_pt_top",
        name: "上部照明バー除外",
        kind: "garbage",
        enabled: true,
        locked: false,
        inverted: false,
        featherPx: 12,
        expansionPx: 0,
        opacity: 100,
        keyframes: [
          {
            id: "kf_pt_0",
            timeMs: 0,
            easing: "linear",
            points: [
              { x: 0.0, y: 0.0 },
              { x: 1.0, y: 0.0 },
              { x: 1.0, y: 0.18 },
              { x: 0.0, y: 0.18 },
            ],
          },
        ],
      },
      {
        id: "preset_pt_core",
        name: "中央商品保護",
        kind: "holdout",
        enabled: true,
        locked: false,
        inverted: false,
        featherPx: 6,
        expansionPx: 0,
        opacity: 100,
        keyframes: [
          {
            id: "kf_pt_c_0",
            timeMs: 0,
            easing: "linear",
            points: [
              { x: 0.36, y: 0.34 },
              { x: 0.64, y: 0.34 },
              { x: 0.68, y: 0.78 },
              { x: 0.32, y: 0.78 },
            ],
          },
        ],
      },
    ],
  },
  {
    id: "portrait_9x16",
    label: "縦型 9:16 ポートレート",
    shortLabel: "縦型9:16",
    description: "16:9 撮影素材の左右余白をガベージマットで大きくトリミング",
    layers: [
      {
        id: "preset_p916_l",
        name: "左側レターボックス除外",
        kind: "garbage",
        enabled: true,
        locked: false,
        inverted: false,
        featherPx: 4,
        expansionPx: 0,
        opacity: 100,
        keyframes: [
          {
            id: "kf_p916_l_0",
            timeMs: 0,
            easing: "linear",
            points: [
              { x: 0.0, y: 0.0 },
              { x: 0.31, y: 0.0 },
              { x: 0.31, y: 1.0 },
              { x: 0.0, y: 1.0 },
            ],
          },
        ],
      },
      {
        id: "preset_p916_r",
        name: "右側レターボックス除外",
        kind: "garbage",
        enabled: true,
        locked: false,
        inverted: false,
        featherPx: 4,
        expansionPx: 0,
        opacity: 100,
        keyframes: [
          {
            id: "kf_p916_r_0",
            timeMs: 0,
            easing: "linear",
            points: [
              { x: 0.69, y: 0.0 },
              { x: 1.0, y: 0.0 },
              { x: 1.0, y: 1.0 },
              { x: 0.69, y: 1.0 },
            ],
          },
        ],
      },
    ],
  },
  {
    id: "green_logo_holdout",
    label: "緑ロゴ保護ホールドアウト",
    shortLabel: "緑ロゴ保護",
    description: "衣装胸元の緑ロゴ・ワッペンをクロマキー穴開きから保護",
    layers: [
      {
        id: "preset_gl_logo",
        name: "胸部緑ロゴ保護",
        kind: "holdout",
        enabled: true,
        locked: false,
        inverted: false,
        featherPx: 3,
        expansionPx: 2,
        opacity: 100,
        keyframes: [
          {
            id: "kf_gl_0",
            timeMs: 0,
            easing: "linear",
            points: [
              { x: 0.43, y: 0.64 },
              { x: 0.57, y: 0.64 },
              { x: 0.57, y: 0.84 },
              { x: 0.43, y: 0.84 },
            ],
          },
        ],
      },
    ],
  },
];

export function getRotoMattePreset(presetId: RotoMattePresetId): RotoMattePresetDefinition {
  const found = ROTO_MATTE_PRESETS.find((p) => p.id === presetId);
  return found ?? ROTO_MATTE_PRESETS[0];
}

export function createDefaultRotoMatteState(): RotoMatteState {
  return {
    viewMode: "overlay",
    playheadMs: 0,
    selectedLayerId: null,
    activePresetId: null,
    layers: [],
  };
}

export function createDefaultPolygonForKind(kind: RotoMatteLayerKind, offsetIdx = 0): RotoPoint[] {
  const shift = ((offsetIdx % 4) - 1.5) * 0.04;
  if (kind === "garbage") {
    const x0 = clampNumber(0.06 + shift, 0.01, 0.72);
    const x1 = clampNumber(x0 + 0.22, 0.15, 0.96);
    return [
      { x: round4(x0), y: 0.06 },
      { x: round4(x1), y: 0.06 },
      { x: round4(x1), y: 0.34 },
      { x: round4(x0), y: 0.34 },
    ];
  }
  const cx = clampNumber(0.5 + shift * 0.5, 0.25, 0.75);
  return [
    { x: round4(cx - 0.1), y: 0.58 },
    { x: round4(cx + 0.1), y: 0.58 },
    { x: round4(cx + 0.1), y: 0.84 },
    { x: round4(cx - 0.1), y: 0.84 },
  ];
}

// ---------------------------------------------------------------------------
// Strict RFC 8259 JSON Scanner & Parser (defense-in-depth)
// ---------------------------------------------------------------------------

export interface StrictJsonParseResult {
  readonly ok: boolean;
  readonly value?: unknown;
  readonly error?: string;
}

function isJsonWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r";
}

function isHexDigit(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x46) ||
    (code >= 0x61 && code <= 0x66)
  );
}

export function parseStrictRotoJson(raw: string, limits: RotoMatteLimits): StrictJsonParseResult {
  if (typeof raw !== "string") {
    return { ok: false, error: "JSON 文字列が不正です。" };
  }
  const byteLen = getUtf8ByteLength(raw);
  if (byteLen > limits.maxUtf8Bytes) {
    return {
      ok: false,
      error: `JSON サイズが上限（${limits.maxUtf8Bytes.toLocaleString("en-US")} B）を超えています。`,
    };
  }
  const trimmedLen = raw.trim().length;
  if (trimmedLen === 0) {
    return { ok: false, error: "JSON データが空です。" };
  }

  let i = 0;
  let nodes = 0;
  const n = raw.length;

  const fail = (msg: string): StrictJsonParseResult => ({ ok: false, error: msg });

  const skipWs = () => {
    while (i < n && isJsonWhitespace(raw[i])) i += 1;
  };

  const bumpNode = (): string | null => {
    nodes += 1;
    if (nodes > limits.maxNodes) {
      return `JSON ノード数が上限（${limits.maxNodes.toLocaleString("en-US")}）を超えています。`;
    }
    return null;
  };

  const parseString = (): { ok: true; value: string } | { ok: false; error: string } => {
    if (raw[i] !== '"') return { ok: false, error: "文字列の開始引用符がありません。" };
    i += 1;
    let out = "";
    while (i < n) {
      const code = raw.charCodeAt(i);
      if (code === 0x22) {
        i += 1;
        return { ok: true, value: out };
      }
      if (code <= 0x1f || code === 0x7f) {
        return { ok: false, error: "JSON 文字列に許可されない制御文字が含まれています。" };
      }
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = i + 1 < n ? raw.charCodeAt(i + 1) : 0;
        if (next < 0xdc00 || next > 0xdfff) {
          return { ok: false, error: "JSON 文字列に孤立サロゲートが含まれています。" };
        }
        out += raw[i] + raw[i + 1];
        i += 2;
        continue;
      }
      if (code >= 0xdc00 && code <= 0xdfff) {
        return { ok: false, error: "JSON 文字列に孤立サロゲートが含まれています。" };
      }
      if (code === 0x5c) {
        i += 1;
        if (i >= n) return { ok: false, error: "JSON エスケープが途中で終了しています。" };
        const esc = raw[i];
        i += 1;
        if (esc === '"') out += '"';
        else if (esc === "\\") out += "\\";
        else if (esc === "/") out += "/";
        else if (esc === "b") out += "\b";
        else if (esc === "f") out += "\f";
        else if (esc === "n") out += "\n";
        else if (esc === "r") out += "\r";
        else if (esc === "t") out += "\t";
        else if (esc === "u") {
          if (i + 4 > n) return { ok: false, error: "Unicode エスケープが途中で終了しています。" };
          for (let h = 0; h < 4; h += 1) {
            if (!isHexDigit(raw.charCodeAt(i + h))) {
              return { ok: false, error: "不正な Unicode エスケープが含まれています。" };
            }
          }
          const codeUnit = Number.parseInt(raw.slice(i, i + 4), 16);
          i += 4;
          if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
            if (
              i + 6 <= n &&
              raw[i] === "\\" &&
              raw[i + 1] === "u" &&
              isHexDigit(raw.charCodeAt(i + 2)) &&
              isHexDigit(raw.charCodeAt(i + 3)) &&
              isHexDigit(raw.charCodeAt(i + 4)) &&
              isHexDigit(raw.charCodeAt(i + 5))
            ) {
              const lowUnit = Number.parseInt(raw.slice(i + 2, i + 6), 16);
              if (lowUnit >= 0xdc00 && lowUnit <= 0xdfff) {
                i += 6;
                out += String.fromCharCode(codeUnit, lowUnit);
                continue;
              }
            }
            return { ok: false, error: "JSON に孤立した上位サロゲートが含まれています。" };
          }
          if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
            return { ok: false, error: "JSON に孤立した下位サロゲートが含まれています。" };
          }
          if (codeUnit <= 0x1f || codeUnit === 0x7f) {
            return { ok: false, error: "JSON に許可されない制御文字エスケープが含まれています。" };
          }
          out += String.fromCharCode(codeUnit);
        } else {
          return { ok: false, error: "不正なエスケープシーケンスが含まれています。" };
        }
      } else {
        out += raw[i];
        i += 1;
      }
    }
    return { ok: false, error: "JSON 文字列が閉じられていません。" };
  };

  const parseNumber = (): { ok: true; value: number } | { ok: false; error: string } => {
    const start = i;
    if (raw[i] === "-") i += 1;
    if (i >= n) return { ok: false, error: "数値が途中で終了しています。" };
    if (raw[i] === "0") {
      i += 1;
      if (i < n && raw.charCodeAt(i) >= 0x30 && raw.charCodeAt(i) <= 0x39) {
        return { ok: false, error: "先頭ゼロの数値は許可されません。" };
      }
    } else if (raw.charCodeAt(i) >= 0x31 && raw.charCodeAt(i) <= 0x39) {
      while (i < n && raw.charCodeAt(i) >= 0x30 && raw.charCodeAt(i) <= 0x39) i += 1;
    } else {
      return { ok: false, error: "不正な数値形式です。" };
    }
    if (i < n && raw[i] === ".") {
      i += 1;
      if (i >= n || raw.charCodeAt(i) < 0x30 || raw.charCodeAt(i) > 0x39) {
        return { ok: false, error: "小数部の数値が不正です。" };
      }
      while (i < n && raw.charCodeAt(i) >= 0x30 && raw.charCodeAt(i) <= 0x39) i += 1;
    }
    if (i < n && (raw[i] === "e" || raw[i] === "E")) {
      i += 1;
      if (i < n && (raw[i] === "+" || raw[i] === "-")) i += 1;
      if (i >= n || raw.charCodeAt(i) < 0x30 || raw.charCodeAt(i) > 0x39) {
        return { ok: false, error: "指数部の数値が不正です。" };
      }
      while (i < n && raw.charCodeAt(i) >= 0x30 && raw.charCodeAt(i) <= 0x39) i += 1;
    }
    const token = raw.slice(start, i);
    const num = Number(token);
    if (!Number.isFinite(num)) {
      return { ok: false, error: "非有限数（Infinity / NaN / オーバーフロー）は許可されません。" };
    }
    return { ok: true, value: num };
  };

  const parseValue = (depth: number): StrictJsonParseResult => {
    skipWs();
    if (i >= n) return fail("JSON が途中で終了しています。");
    const nodeErr = bumpNode();
    if (nodeErr) return fail(nodeErr);

    const ch = raw[i];
    if (ch === "{") {
      if (depth + 1 > limits.maxDepth) {
        return fail(`JSON ネスト深さが上限（${limits.maxDepth}）を超えています。`);
      }
      i += 1;
      skipWs();
      const obj = Object.create(null) as Record<string, unknown>;
      const seenKeys = new Set<string>();
      if (i < n && raw[i] === "}") {
        i += 1;
        return { ok: true, value: obj };
      }
      while (true) {
        skipWs();
        if (i >= n) return fail("オブジェクトが閉じられていません。");
        if (raw[i] !== '"') return fail("オブジェクトのキーは文字列で指定してください。");
        const keyRes = parseString();
        if (!keyRes.ok) return keyRes;
        const key = keyRes.value;
        if (FORBIDDEN_JSON_KEYS.has(key)) {
          return fail("危険なプロパティキーが含まれています。");
        }
        if (seenKeys.has(key)) {
          return fail(`同一オブジェクト内に重複キー「${key}」があります。`);
        }
        seenKeys.add(key);
        skipWs();
        if (i >= n || raw[i] !== ":") return fail("オブジェクトの区切り ':' がありません。");
        i += 1;
        const valRes = parseValue(depth + 1);
        if (!valRes.ok) return valRes;
        obj[key] = valRes.value;
        skipWs();
        if (i >= n) return fail("オブジェクトが閉じられていません。");
        if (raw[i] === "}") {
          i += 1;
          return { ok: true, value: obj };
        }
        if (raw[i] !== ",") return fail("オブジェクトの区切り ',' または '}' が必要です。");
        i += 1;
        skipWs();
        if (i >= n || raw[i] === "}") return fail("末尾カンマまたは未閉鎖のオブジェクトです。");
      }
    }
    if (ch === "[") {
      if (depth + 1 > limits.maxDepth) {
        return fail(`JSON ネスト深さが上限（${limits.maxDepth}）を超えています。`);
      }
      i += 1;
      skipWs();
      const arr: unknown[] = [];
      if (i < n && raw[i] === "]") {
        i += 1;
        return { ok: true, value: arr };
      }
      while (true) {
        const valRes = parseValue(depth + 1);
        if (!valRes.ok) return valRes;
        arr.push(valRes.value);
        skipWs();
        if (i >= n) return fail("配列が閉じられていません。");
        if (raw[i] === "]") {
          i += 1;
          return { ok: true, value: arr };
        }
        if (raw[i] !== ",") return fail("配列の区切り ',' または ']' が必要です。");
        i += 1;
        skipWs();
        if (i >= n || raw[i] === "]") return fail("末尾カンマまたは未閉鎖の配列です。");
      }
    }
    if (ch === '"') return parseString();
    if (ch === "t") {
      if (raw.slice(i, i + 4) === "true") {
        i += 4;
        return { ok: true, value: true };
      }
      return fail("不正なリテラルが含まれています。");
    }
    if (ch === "f") {
      if (raw.slice(i, i + 5) === "false") {
        i += 5;
        return { ok: true, value: false };
      }
      return fail("不正なリテラルが含まれています。");
    }
    if (ch === "n") {
      if (raw.slice(i, i + 4) === "null") {
        i += 4;
        return { ok: true, value: null };
      }
      return fail("不正なリテラルが含まれています。");
    }
    if (ch === "-" || (raw.charCodeAt(i) >= 0x30 && raw.charCodeAt(i) <= 0x39)) {
      return parseNumber();
    }
    return fail("不正な JSON 構文が含まれています。");
  };

  const rootRes = parseValue(0);
  if (!rootRes.ok) return rootRes;
  skipWs();
  if (i < n) return fail("JSON の末尾に余剰な文字が含まれています。");
  return rootRes;
}

export function validateRotoLayerObject(raw: unknown): RotoMatteLayer | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  if ("__quarantined" in rec) return null;
  if (typeof rec.id !== "string" || rec.id.trim().length === 0) return null;
  if (typeof rec.name !== "string") return null;
  if (typeof rec.kind !== "string" || !VALID_KINDS.has(rec.kind as RotoMatteLayerKind)) return null;
  if (
    typeof rec.enabled !== "boolean" ||
    typeof rec.locked !== "boolean" ||
    typeof rec.inverted !== "boolean"
  ) {
    return null;
  }
  if (
    typeof rec.featherPx !== "number" ||
    !Number.isFinite(rec.featherPx) ||
    rec.featherPx < ROTO_MATTE_LIMITS.minFeatherPx ||
    rec.featherPx > ROTO_MATTE_LIMITS.maxFeatherPx
  ) {
    return null;
  }
  if (
    typeof rec.expansionPx !== "number" ||
    !Number.isFinite(rec.expansionPx) ||
    rec.expansionPx < ROTO_MATTE_LIMITS.minExpansionPx ||
    rec.expansionPx > ROTO_MATTE_LIMITS.maxExpansionPx
  ) {
    return null;
  }
  if (
    typeof rec.opacity !== "number" ||
    !Number.isFinite(rec.opacity) ||
    rec.opacity < ROTO_MATTE_LIMITS.minOpacity ||
    rec.opacity > ROTO_MATTE_LIMITS.maxOpacity
  ) {
    return null;
  }
  if (!Array.isArray(rec.keyframes)) return null;
  if (
    rec.keyframes.length < ROTO_MATTE_LIMITS.minKeyframesPerLayer ||
    rec.keyframes.length > ROTO_MATTE_LIMITS.maxKeyframesPerLayer
  ) {
    return null;
  }

  const keyframes: RotoMatteKeyframe[] = [];
  const seenKeyframeIds = new Set<string>();
  for (const rawKf of rec.keyframes) {
    if (!rawKf || typeof rawKf !== "object" || Array.isArray(rawKf)) return null;
    const kf = rawKf as Record<string, unknown>;
    if ("__quarantined" in kf) return null;
    if (typeof kf.id !== "string" || kf.id.trim().length === 0) return null;
    const safeKfId = sanitizeIdentifierToken(kf.id, `kf_${keyframes.length}`);
    if (seenKeyframeIds.has(safeKfId)) return null;
    seenKeyframeIds.add(safeKfId);
    if (
      typeof kf.timeMs !== "number" ||
      !Number.isInteger(kf.timeMs) ||
      kf.timeMs < 0 ||
      kf.timeMs > ROTO_MATTE_LIMITS.maxTimeMs
    ) {
      return null;
    }
    if (typeof kf.easing !== "string" || !VALID_EASINGS.has(kf.easing as RotoMatteEasing)) {
      return null;
    }
    if (!Array.isArray(kf.points)) return null;
    const pts: RotoPoint[] = [];
    for (const rawPt of kf.points) {
      if (!rawPt || typeof rawPt !== "object" || Array.isArray(rawPt)) return null;
      const p = rawPt as Record<string, unknown>;
      if ("__quarantined" in p) return null;
      if (
        typeof p.x !== "number" ||
        typeof p.y !== "number" ||
        !Number.isFinite(p.x) ||
        !Number.isFinite(p.y)
      ) {
        return null;
      }
      pts.push({ x: p.x, y: p.y });
    }
    if (!validateRotoPolygon(pts).ok) return null;
    keyframes.push({
      id: safeKfId,
      timeMs: kf.timeMs,
      easing: kf.easing as RotoMatteEasing,
      points: pts,
    });
  }

  return {
    id: sanitizeIdentifierToken(rec.id, "layer"),
    name: sanitizeLayerName(rec.name, "マスク層"),
    kind: rec.kind as RotoMatteLayerKind,
    enabled: rec.enabled,
    locked: rec.locked,
    inverted: rec.inverted,
    featherPx: rec.featherPx,
    expansionPx: rec.expansionPx,
    opacity: rec.opacity,
    keyframes: sortKeyframesStable(keyframes),
  };
}

export function validateRotoMatteStateObject(raw: unknown): RotoMatteState | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  if ("__quarantined" in rec) return null;
  if (
    typeof rec.viewMode !== "string" ||
    !VALID_VIEW_MODES.has(rec.viewMode as RotoMatteViewMode)
  ) {
    return null;
  }
  if (
    typeof rec.playheadMs !== "number" ||
    !Number.isFinite(rec.playheadMs) ||
    rec.playheadMs < 0 ||
    rec.playheadMs > ROTO_MATTE_LIMITS.maxTimeMs
  ) {
    return null;
  }
  if (
    rec.selectedLayerId !== null &&
    (typeof rec.selectedLayerId !== "string" || rec.selectedLayerId.trim().length === 0)
  ) {
    return null;
  }
  const presetIds = new Set<string>(ROTO_MATTE_PRESETS.map((p) => p.id));
  if (
    rec.activePresetId !== null &&
    (typeof rec.activePresetId !== "string" || !presetIds.has(rec.activePresetId))
  ) {
    return null;
  }
  if (!Array.isArray(rec.layers) || rec.layers.length > ROTO_MATTE_LIMITS.maxLayers) {
    return null;
  }
  const layers: RotoMatteLayer[] = [];
  const layerIds = new Set<string>();
  for (const rawLayer of rec.layers) {
    const validated = validateRotoLayerObject(rawLayer);
    if (!validated) return null;
    if (layerIds.has(validated.id)) return null;
    layerIds.add(validated.id);
    layers.push(validated);
  }
  const selectedLayerId =
    rec.selectedLayerId && layerIds.has(rec.selectedLayerId)
      ? rec.selectedLayerId
      : (layers[0]?.id ?? null);

  return {
    viewMode: rec.viewMode as RotoMatteViewMode,
    playheadMs: Math.round(rec.playheadMs),
    selectedLayerId,
    activePresetId: rec.activePresetId as RotoMattePresetId | null,
    layers,
  };
}

export function serializeRotoMattePackJson(state: RotoMatteState): string {
  return JSON.stringify(
    {
      schema: ROTO_MATTE_PACK_SCHEMA,
      version: ROTO_MATTE_PACK_VERSION,
      state: cloneRotoState(state),
    },
    null,
    2,
  );
}

export function parseRotoMattePackJson(
  raw: string,
): { ok: true; state: RotoMatteState } | { ok: false; error: string } {
  const parsed = parseStrictRotoJson(raw, ROTO_SINGLE_PACK_JSON_LIMITS);
  if (!parsed.ok) return { ok: false, error: parsed.error ?? "JSON の解析に失敗しました。" };
  if (!parsed.value || typeof parsed.value !== "object" || Array.isArray(parsed.value)) {
    return { ok: false, error: "パック形式が不正です（オブジェクトが必要です）。" };
  }
  const root = parsed.value as Record<string, unknown>;
  if ("__quarantined" in root) {
    return { ok: false, error: "隔離マーカーを含むパックは取り込めません。" };
  }
  if (root.schema !== ROTO_MATTE_PACK_SCHEMA || root.version !== ROTO_MATTE_PACK_VERSION) {
    return { ok: false, error: "ロトマット設定パックの形式またはバージョンが一致しません。" };
  }
  const validated = validateRotoMatteStateObject(root.state);
  if (!validated) {
    return { ok: false, error: "パック内のマスク層または頂点データが不正です。" };
  }
  return { ok: true, state: validated };
}

// ---------------------------------------------------------------------------
// Hardened Exporters (CSV / Markdown / SVG)
// ---------------------------------------------------------------------------

function stripLocalPaths(text: string): string {
  return (
    text
      // Strip file:// URI only up to whitespace or quote (never swallow trailing prose)
      .replace(/file:\/\/\/[^\s"'`<>|]+/gi, "[パス除外]")
      // Strip Windows absolute paths like C:\Users\name\file.ext
      .replace(/[A-Za-z]:\\(?:[^\s"'`<>|\\/:*?]+\\)*[^\s"'`<>|\\/:*?]*/g, "[パス除外]")
      // Strip Unix home/system absolute paths (/Users/..., /home/..., /tmp/..., /var/..., /private/...)
      // preserving normal prose tokens like v1.0 or 1/2
      .replace(
        /(?<![A-Za-z0-9_.])\/(?:Users|home|tmp|var|private|opt|etc|Volumes)\/[^\s"'`<>|]*/g,
        "[パス除外]",
      )
  );
}

function isDangerousLeadingCharForCsv(text: string): boolean {
  // Strip BOM, ASCII/Unicode whitespace (NBSP, fullwidth \u3000, etc.) and control chars
  // Note: \t and \r themselves are dangerous formula starters, so inspect BEFORE stripping them!
  let i = 0;
  while (i < text.length) {
    const code = text.charCodeAt(i);
    if (code === 0x09 || code === 0x0d) return true; // \t or \r
    if (code === 0xfeff) {
      i += 1;
      continue;
    }
    if (
      code === 0x20 ||
      code === 0x0a ||
      code === 0xa0 ||
      code === 0x3000 ||
      (code >= 0x200b && code <= 0x200d)
    ) {
      i += 1;
      continue;
    }
    if (code <= 0x1f || code === 0x7f) {
      i += 1;
      continue;
    }
    const ch = text[i];
    return ch === "=" || ch === "+" || ch === "-" || ch === "@";
  }
  return false;
}

export function sanitizeCsvCell(raw: unknown): string {
  const str =
    typeof raw === "number"
      ? Number.isFinite(raw)
        ? String(raw)
        : "—"
      : typeof raw === "string"
        ? raw
        : String(raw ?? "");
  const rawNoPaths = stripLocalPaths(str);
  const dangerous = isDangerousLeadingCharForCsv(rawNoPaths);
  const noPaths = rawNoPaths.replace(/\r\n|\r|\n/g, " ");
  const safe = dangerous || isDangerousLeadingCharForCsv(noPaths) ? `'${noPaths}` : noPaths;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function exportRotoMatteCsv(state: RotoMatteState, stats: RotoMatteEvaluationStats): string {
  const header = [
    "layer_id",
    "name",
    "kind",
    "enabled",
    "locked",
    "inverted",
    "feather_px",
    "expansion_px",
    "opacity_pct",
    "keyframe_count",
    "eval_vertices",
    "final_opaque_pct",
    "excluded_pct",
    "protected_pct",
  ].map(sanitizeCsvCell);

  const fmtPct = (v: number) => (Number.isFinite(v) ? (v * 100).toFixed(2) : "—");
  const rows: string[] = [header.join(",")];
  for (const layer of state.layers) {
    const pts = evaluateLayerPointsAtTime(layer, state.playheadMs);
    rows.push(
      [
        layer.id,
        layer.name,
        layer.kind,
        layer.enabled ? "true" : "false",
        layer.locked ? "true" : "false",
        layer.inverted ? "true" : "false",
        layer.featherPx,
        layer.expansionPx,
        layer.opacity,
        layer.keyframes.length,
        pts.length,
        fmtPct(stats.finalOpaqueRatio),
        fmtPct(stats.excludedRatio),
        fmtPct(stats.protectedRatio),
      ]
        .map(sanitizeCsvCell)
        .join(","),
    );
  }
  return `\uFEFF${rows.join("\n")}`;
}

function stripDangerousMarkdownSchemes(text: string): string {
  const blocked = ["javascript:", "data:", "vbscript:"];
  let out = "";
  let i = 0;
  while (i < text.length) {
    // Attempt matching a dangerous scheme starting at i while ignoring embedded BOM / ctrl / whitespace
    let matchedEnd = -1;
    for (const scheme of blocked) {
      let sIdx = 0;
      let j = i;
      while (j < text.length && sIdx < scheme.length) {
        const code = text.charCodeAt(j);
        if (code === 0xfeff || code <= 0x1f || code === 0x7f || text[j] === " ") {
          if (sIdx === 0) break;
          j += 1;
          continue;
        }
        if (text[j].toLowerCase() === scheme[sIdx]) {
          sIdx += 1;
          j += 1;
        } else {
          break;
        }
      }
      if (sIdx === scheme.length) {
        matchedEnd = j;
        break;
      }
    }
    if (matchedEnd > i) {
      out += "[危険スキーム除外]:";
      i = matchedEnd;
    } else {
      out += text[i];
      i += 1;
    }
  }
  return out;
}

function escapeMarkdownSinglePass(text: string): string {
  const stripped = stripDangerousMarkdownSchemes(stripLocalPaths(text)).replace(/[\r\n]+/g, " ");
  return stripped.replace(/[\\`*_{}[\]()#+\-.!|<>]/g, (ch) => `\\${ch}`);
}

export function exportRotoMatteMarkdown(
  state: RotoMatteState,
  stats: RotoMatteEvaluationStats,
): string {
  const fmtNum = (v: number, digits = 2, suffix = "") =>
    Number.isFinite(v) ? `${v.toFixed(digits)}${suffix}` : "—";
  const fmtPct = (v: number) => (Number.isFinite(v) ? `${(v * 100).toFixed(2)}%` : "—");

  const lines: string[] = [
    "# ロトマット・保護マスク設定レポート",
    "",
    `- 表示モード: ${escapeMarkdownSinglePass(state.viewMode)}`,
    `- 評価時刻: ${fmtNum(state.playheadMs, 0, " ms")}`,
    `- 最終不透明面積率: ${fmtPct(stats.finalOpaqueRatio)}`,
    `- 除外率（ガベージ）: ${fmtPct(stats.excludedRatio)}`,
    `- 保護率（ホールドアウト）: ${fmtPct(stats.protectedRatio)}`,
    `- 平均不透明度: ${fmtPct(stats.meanAlpha)}`,
    "",
    "| 層名 | 種別 | 有効 | 反転 | ぼかし | 収縮拡張 | 不透明度 | KF数 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  if (state.layers.length === 0) {
    lines.push("| （マスク層なし） | — | — | — | — | — | — | — |");
  } else {
    for (const layer of state.layers) {
      lines.push(
        `| ${escapeMarkdownSinglePass(layer.name)} | ${layer.kind === "garbage" ? "除外" : "保護"} | ${layer.enabled ? "ON" : "OFF"} | ${layer.inverted ? "ON" : "OFF"} | ${fmtNum(layer.featherPx, 0, "px")} | ${fmtNum(layer.expansionPx, 0, "px")} | ${fmtNum(layer.opacity, 0, "%")} | ${Number.isFinite(layer.keyframes.length) ? layer.keyframes.length : "—"} |`,
      );
    }
  }
  return lines.join("\n");
}

function escapeXml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function exportRotoMatteSvg(state: RotoMatteState, width = 640, height = 360): string {
  const safeW = Number.isFinite(width) && width > 0 ? Math.round(width) : 640;
  const safeH = Number.isFinite(height) && height > 0 ? Math.round(height) : 360;
  const parts: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${safeW} ${safeH}" width="${safeW}" height="${safeH}">`,
    `<rect x="0" y="0" width="${safeW}" height="${safeH}" fill="${ROTO_EXPORT_COLORS.canvasBg}" />`,
  ];

  const ordered = [
    ...state.layers.filter((l) => l.kind === "garbage"),
    ...state.layers.filter((l) => l.kind === "holdout"),
  ];
  for (const layer of ordered) {
    if (!layer.enabled) continue;
    const pts = evaluateLayerPointsAtTime(layer, state.playheadMs);
    if (pts.length < 3) continue;
    const coordList: string[] = [];
    let allFinite = true;
    for (const p of pts) {
      const px = p.x * safeW;
      const py = p.y * safeH;
      if (!Number.isFinite(px) || !Number.isFinite(py)) {
        allFinite = false;
        break;
      }
      coordList.push(`${px.toFixed(2)},${py.toFixed(2)}`);
    }
    if (!allFinite) continue;
    const op = clampNumber(layer.opacity, 0, 100) / 100;
    const stroke =
      layer.kind === "garbage"
        ? ROTO_EXPORT_COLORS.garbageStroke
        : ROTO_EXPORT_COLORS.holdoutStroke;
    const fill =
      layer.kind === "garbage" ? ROTO_EXPORT_COLORS.garbageFill : ROTO_EXPORT_COLORS.holdoutFill;
    parts.push(
      `<polygon data-layer-id="${escapeXml(layer.id)}" data-layer-name="${escapeXml(layer.name)}" data-kind="${escapeXml(layer.kind)}" points="${coordList.join(" ")}" fill="${fill}" fill-opacity="${(op * 0.35).toFixed(3)}" stroke="${stroke}" stroke-width="2" />`,
    );
  }
  parts.push("</svg>");
  return parts.join("\n");
}
