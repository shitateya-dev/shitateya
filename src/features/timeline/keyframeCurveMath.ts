import { useSyncExternalStore } from "react";
import { KEYFRAME_PROPERTIES, type KeyframePropertyMeta } from "../../app/studioTypes";
import type {
  EasingKindDto,
  KeyframePropertyDto,
  KeyframeSpecDto,
  TimelineClipDto_Serialize,
} from "../../generated/bindings";

export type KeyframeBezierHandles = readonly [number, number, number, number];

export type SplinePresetId =
  "linear" | "ease_in" | "ease_out" | "smooth_s" | "snap_pop" | "overshoot" | "hold";

export interface SplinePresetOption {
  id: SplinePresetId;
  label: string;
  jpLabel: string;
  description: string;
  easing: EasingKindDto;
  handles: KeyframeBezierHandles;
}

export type KeyframeGraphChannelId =
  "zoom" | "pan_x" | "pan_y" | "rotation" | "opacity" | "crop" | "blur_radius";

export interface KeyframeGraphChannelMeta {
  id: KeyframeGraphChannelId;
  label: string;
  jpLabel: string;
  color: string;
  properties: readonly KeyframePropertyDto[];
  defaultProperty: KeyframePropertyDto;
}

export interface KeyframeCurveNode {
  id: string;
  property: KeyframePropertyDto;
  timeMs: number;
  value: number;
  easing: EasingKindDto;
  handles?: KeyframeBezierHandles | null;
}

export interface KeyframeEvaluationResult {
  value: number;
  segmentIndex: number;
  segmentProgress: number;
  easedProgress: number;
  velocityPerSec: number;
}

export interface KeyframeGraphViewport {
  width: number;
  height: number;
  padLeft: number;
  padRight: number;
  padTop: number;
  padBottom: number;
  durationMs: number;
  minValue: number;
  maxValue: number;
}

export interface SegmentHandleSvgGeometry {
  p0: { svgX: number; svgY: number };
  cp1: { svgX: number; svgY: number };
  cp2: { svgX: number; svgY: number };
  p3: { svgX: number; svgY: number };
}

export interface KeyframeCurveSvgGeometry {
  activePath: string;
  areaPath: string;
  leadInPath: string;
  leadOutPath: string;
  samples: Array<{ timeMs: number; value: number; svgX: number; svgY: number }>;
}

export interface KeyframeGraphTicks {
  timeTicks: Array<{ timeMs: number; svgX: number; label: string }>;
  valueTicks: Array<{ value: number; svgY: number; label: string }>;
}

export const MIN_HANDLE_X = 0.0;
export const MAX_HANDLE_X = 1.0;
export const MIN_HANDLE_Y = -2.5;
export const MAX_HANDLE_Y = 3.5;

const NEWTON_ITERATIONS = 8;
const BISECTION_ITERATIONS = 48;
const SOLVE_EPSILON = 1e-10;
const DERIVATIVE_EPSILON = 1e-9;

export const SPLINE_CURVE_PRESETS: readonly SplinePresetOption[] = [
  {
    id: "linear",
    label: "等速",
    jpLabel: "等速",
    description: "一定速度で補間する標準リニアカーブ",
    easing: "linear",
    handles: [0.0, 0.0, 1.0, 1.0],
  },
  {
    id: "ease_in",
    label: "ゆっくり開始",
    jpLabel: "ゆっくり開始",
    description: "ゆっくり動き始めて終盤へ加速",
    easing: "ease_in",
    handles: [0.42, 0.0, 1.0, 1.0],
  },
  {
    id: "ease_out",
    label: "ゆっくり終了",
    jpLabel: "ゆっくり終了",
    description: "勢いよく入り滑らかに減速停止",
    easing: "ease_out",
    handles: [0.0, 0.0, 0.58, 1.0],
  },
  {
    id: "smooth_s",
    label: "滑らかS字",
    jpLabel: "滑らかS字",
    description: "両端を滑らかに繋ぐ標準 S 字カーブ",
    easing: "ease_in_out",
    handles: [0.42, 0.0, 0.58, 1.0],
  },
  {
    id: "snap_pop",
    label: "キレのある跳ね",
    jpLabel: "キレのある跳ね",
    description: "素早く寄ってゆっくり止まるキレのある減速",
    easing: "ease_out",
    handles: [0.16, 1.0, 0.3, 1.0],
  },
  {
    id: "overshoot",
    label: "行き過ぎて戻る",
    jpLabel: "行き過ぎて戻る",
    description: "目標値を一度超えて弾み戻る演出カーブ",
    easing: "ease_out",
    handles: [0.34, 1.56, 0.64, 1.0],
  },
  {
    id: "hold",
    label: "停止（ホールド）",
    jpLabel: "停止（ホールド）",
    description: "次の変化点まで値を完全に固定し、到達した瞬間に切り替える段階補間",
    easing: "hold",
    handles: [0.0, 0.0, 1.0, 1.0],
  },
] as const;

export const KEYFRAME_GRAPH_CHANNELS: readonly KeyframeGraphChannelMeta[] = [
  {
    id: "zoom",
    label: "拡大率",
    jpLabel: "拡大率",
    color: "#5eb3f6",
    properties: ["zoom"],
    defaultProperty: "zoom",
  },
  {
    id: "pan_x",
    label: "横位置",
    jpLabel: "横位置",
    color: "#f08c5a",
    properties: ["pan_x"],
    defaultProperty: "pan_x",
  },
  {
    id: "pan_y",
    label: "縦位置",
    jpLabel: "縦位置",
    color: "#52c98e",
    properties: ["pan_y"],
    defaultProperty: "pan_y",
  },
  {
    id: "rotation",
    label: "回転",
    jpLabel: "回転",
    color: "#d68cff",
    properties: ["rotation"],
    defaultProperty: "rotation",
  },
  {
    id: "opacity",
    label: "不透明度",
    jpLabel: "不透明度",
    color: "#f0c05a",
    properties: ["opacity"],
    defaultProperty: "opacity",
  },
  {
    id: "crop",
    label: "切り抜き",
    jpLabel: "切り抜き",
    color: "#ef6c8e",
    properties: ["crop_x", "crop_y", "crop_width", "crop_height"],
    defaultProperty: "crop_x",
  },
  {
    id: "blur_radius",
    label: "ぼかし強度",
    jpLabel: "ぼかし強度",
    color: "#38bdf8",
    properties: ["blur_radius"],
    defaultProperty: "blur_radius",
  },
] as const;

export const CROP_SUB_PROPERTIES: readonly { id: KeyframePropertyDto; shortLabel: string }[] = [
  { id: "crop_x", shortLabel: "X" },
  { id: "crop_y", shortLabel: "Y" },
  { id: "crop_width", shortLabel: "幅" },
  { id: "crop_height", shortLabel: "高" },
] as const;

export function getKeyframePropertyMeta(property: KeyframePropertyDto): KeyframePropertyMeta {
  return KEYFRAME_PROPERTIES.find((item) => item.id === property) ?? KEYFRAME_PROPERTIES[0];
}

export function resolveGraphChannelForProperty(
  property: KeyframePropertyDto,
): KeyframeGraphChannelMeta {
  return (
    KEYFRAME_GRAPH_CHANNELS.find((channel) => channel.properties.includes(property)) ??
    KEYFRAME_GRAPH_CHANNELS[0]
  );
}

export function getKeyframePropertyColor(property: KeyframePropertyDto): string {
  return resolveGraphChannelForProperty(property).color;
}

export function clampBezierHandles(
  handles: KeyframeBezierHandles,
  precision = 3,
): KeyframeBezierHandles {
  const round = (v: number) => Number(v.toFixed(precision));
  const sanitizeX = (v: number, fallback: number) =>
    round(Math.max(MIN_HANDLE_X, Math.min(MAX_HANDLE_X, Number.isFinite(v) ? v : fallback)));
  const sanitizeY = (v: number, fallback: number) =>
    round(Math.max(MIN_HANDLE_Y, Math.min(MAX_HANDLE_Y, Number.isFinite(v) ? v : fallback)));
  return [
    sanitizeX(handles[0], 0),
    sanitizeY(handles[1], 0),
    sanitizeX(handles[2], 1),
    sanitizeY(handles[3], 1),
  ];
}

export function isCubicBezierEasing(easing: EasingKindDto): easing is {
  cubic_bezier: {
    x1: number | null;
    y1: number | null;
    x2: number | null;
    y2: number | null;
  };
} {
  return typeof easing === "object" && easing !== null && "cubic_bezier" in easing;
}

export function isHoldEasing(easing: EasingKindDto): boolean {
  return easing === "hold";
}

export function isSegmentHold(k0: KeyframeCurveNode, _k1: KeyframeCurveNode): boolean {
  return isHoldEasing(k0.easing);
}

export function easingKindToBezierHandles(easing: EasingKindDto): KeyframeBezierHandles {
  if (isCubicBezierEasing(easing)) {
    const cb = easing.cubic_bezier;
    return clampBezierHandles([cb.x1 ?? 0, cb.y1 ?? 0, cb.x2 ?? 1, cb.y2 ?? 1]);
  }
  switch (easing) {
    case "linear":
    case "hold":
      return [0.0, 0.0, 1.0, 1.0];
    case "ease_in":
      return [0.42, 0.0, 1.0, 1.0];
    case "ease_out":
      return [0.0, 0.0, 0.58, 1.0];
    case "ease_in_out":
      return [0.42, 0.0, 0.58, 1.0];
  }
}

export function bezierHandlesToEasingKind(handles: KeyframeBezierHandles): EasingKindDto {
  const clamped = clampBezierHandles(handles, 3);
  const matched = detectSplinePresetId(clamped);
  if (
    matched === "linear" ||
    matched === "ease_in" ||
    matched === "ease_out" ||
    matched === "smooth_s"
  ) {
    return getSplinePresetById(matched).easing;
  }
  return {
    cubic_bezier: {
      x1: clamped[0],
      y1: clamped[1],
      x2: clamped[2],
      y2: clamped[3],
    },
  };
}

export function areEasingKindsEqual(a: EasingKindDto, b: EasingKindDto): boolean {
  if (a === b) return true;
  if (isCubicBezierEasing(a) && isCubicBezierEasing(b)) {
    const ha = easingKindToBezierHandles(a);
    const hb = easingKindToBezierHandles(b);
    return (
      Math.abs(ha[0] - hb[0]) < 1e-4 &&
      Math.abs(ha[1] - hb[1]) < 1e-4 &&
      Math.abs(ha[2] - hb[2]) < 1e-4 &&
      Math.abs(ha[3] - hb[3]) < 1e-4
    );
  }
  return false;
}

export function getSplinePresetById(id: SplinePresetId): SplinePresetOption {
  return SPLINE_CURVE_PRESETS.find((preset) => preset.id === id) ?? SPLINE_CURVE_PRESETS[3];
}

export function detectSplinePresetId(
  handles: KeyframeBezierHandles,
  epsilon = 0.015,
): SplinePresetId | "custom" {
  for (const preset of SPLINE_CURVE_PRESETS) {
    if (isHoldEasing(preset.easing)) {
      continue;
    }
    if (
      Math.abs(preset.handles[0] - handles[0]) <= epsilon &&
      Math.abs(preset.handles[1] - handles[1]) <= epsilon &&
      Math.abs(preset.handles[2] - handles[2]) <= epsilon &&
      Math.abs(preset.handles[3] - handles[3]) <= epsilon
    ) {
      return preset.id;
    }
  }
  return "custom";
}

export function detectSegmentPresetId(
  k0: KeyframeCurveNode,
  k1: KeyframeCurveNode,
): SplinePresetId | "custom" {
  if (isSegmentHold(k0, k1)) {
    return "hold";
  }
  return detectSplinePresetId(resolveSegmentHandles(k0, k1));
}

export function detectKeyframePresetId(
  kf: KeyframeSpecDto,
  customHandles?: KeyframeBezierHandles | null,
): SplinePresetId | "custom" {
  if (isHoldEasing(kf.easing)) {
    return "hold";
  }
  return detectSplinePresetId(customHandles ?? easingKindToBezierHandles(kf.easing));
}

export function inferClosestEasingKind(handles: KeyframeBezierHandles): EasingKindDto {
  const matched = detectSplinePresetId(handles);
  if (matched !== "custom") {
    return getSplinePresetById(matched).easing;
  }
  const [x1, y1, x2, y2] = clampBezierHandles(handles);
  if (Math.abs(x1 - y1) < 0.05 && Math.abs(x2 - y2) < 0.05) {
    return "linear";
  }
  const early = evaluateCubicBezierHandles([x1, y1, x2, y2], 0.25);
  const late = evaluateCubicBezierHandles([x1, y1, x2, y2], 0.75);
  if (early < 0.2 && late < 0.72) {
    return "ease_in";
  }
  if (early > 0.3 && late > 0.8) {
    return "ease_out";
  }
  return "ease_in_out";
}

export function formatBezierHandlesCss(handles: KeyframeBezierHandles): string {
  const [x1, y1, x2, y2] = clampBezierHandles(handles, 2);
  return `cubic-bezier(${x1.toFixed(2)}, ${y1.toFixed(2)}, ${x2.toFixed(2)}, ${y2.toFixed(2)})`;
}

function sampleCubicX(x1: number, x2: number, u: number): number {
  const cx = 3.0 * x1;
  const bx = 3.0 * (x2 - x1) - cx;
  const ax = 1.0 - cx - bx;
  return ((ax * u + bx) * u + cx) * u;
}

function sampleCubicDx(x1: number, x2: number, u: number): number {
  const cx = 3.0 * x1;
  const bx = 3.0 * (x2 - x1) - cx;
  const ax = 1.0 - cx - bx;
  return (3.0 * ax * u + 2.0 * bx) * u + cx;
}

function sampleCubicY(y1: number, y2: number, u: number): number {
  const cy = 3.0 * y1;
  const by = 3.0 * (y2 - y1) - cy;
  const ay = 1.0 - cy - by;
  return ((ay * u + by) * u + cy) * u;
}

function solveCubicParameter(x1: number, x2: number, targetX: number): number {
  let lo = 0.0;
  let hi = 1.0;
  let u = targetX;

  for (let i = 0; i < NEWTON_ITERATIONS; i += 1) {
    const err = sampleCubicX(x1, x2, u) - targetX;
    if (Math.abs(err) < SOLVE_EPSILON) {
      return u;
    }
    if (err < 0.0) {
      lo = u;
    } else {
      hi = u;
    }
    const dx = sampleCubicDx(x1, x2, u);
    if (Math.abs(dx) > DERIVATIVE_EPSILON) {
      const candidate = u - err / dx;
      if (candidate > lo && candidate < hi) {
        u = candidate;
        continue;
      }
    }
    u = 0.5 * (lo + hi);
  }

  for (let i = 0; i < BISECTION_ITERATIONS; i += 1) {
    const err = sampleCubicX(x1, x2, u) - targetX;
    if (Math.abs(err) < SOLVE_EPSILON || hi - lo < 1e-12) {
      break;
    }
    if (err < 0.0) {
      lo = u;
    } else {
      hi = u;
    }
    u = 0.5 * (lo + hi);
  }

  return u;
}

/**
 * Evaluates normalized cubic-bezier progress y(t) for handles [x1, y1, x2, y2] at t in [0, 1].
 */
export function evaluateCubicBezierHandles(handles: KeyframeBezierHandles, t: number): number {
  if (!Number.isFinite(t) || t <= 0.0) {
    return 0.0;
  }
  if (t >= 1.0) {
    return 1.0;
  }
  const [x1, y1, x2, y2] = clampBezierHandles(handles, 4);
  if (Math.abs(x1 - y1) < 1e-12 && Math.abs(x2 - y2) < 1e-12) {
    return t;
  }
  const u = solveCubicParameter(x1, x2, t);
  return sampleCubicY(y1, y2, u);
}

export function evaluateEasing(
  easing: EasingKindDto,
  t: number,
  customHandles?: KeyframeBezierHandles | null,
): number {
  if (isHoldEasing(easing)) {
    return Number.isFinite(t) && t >= 1.0 ? 1.0 : 0.0;
  }
  const handles = customHandles ?? easingKindToBezierHandles(easing);
  return evaluateCubicBezierHandles(handles, t);
}

export function clampKeyframeTimeMs(timeMs: number, durationMs: number): number {
  const safeDuration = Math.max(0, Math.round(Number.isFinite(durationMs) ? durationMs : 0));
  if (!Number.isFinite(timeMs)) return 0;
  return Math.max(0, Math.min(safeDuration, Math.round(timeMs)));
}

export function clampKeyframePropertyValue(property: KeyframePropertyDto, value: number): number {
  const meta = getKeyframePropertyMeta(property);
  if (!Number.isFinite(value)) return meta.defaultValue;
  const clamped = Math.max(meta.min, Math.min(meta.max, value));
  const precision = meta.step >= 1 ? 0 : 2;
  return Number(clamped.toFixed(precision));
}

export function normalizeKeyframesForProperty(
  keyframes: readonly KeyframeSpecDto[],
  property: KeyframePropertyDto,
  customHandlesById?: Readonly<Record<string, KeyframeBezierHandles>>,
): KeyframeCurveNode[] {
  const meta = getKeyframePropertyMeta(property);
  return keyframes
    .filter((kf) => kf.property === property)
    .map((kf) => ({
      id: kf.id,
      property: kf.property,
      timeMs: Math.max(0, Math.round(kf.timeMs)),
      value: kf.value ?? meta.defaultValue,
      easing: kf.easing,
      handles: isHoldEasing(kf.easing)
        ? null
        : (customHandlesById?.[kf.id] ??
          (isCubicBezierEasing(kf.easing) ? easingKindToBezierHandles(kf.easing) : null)),
    }))
    .sort((a, b) => a.timeMs - b.timeMs || a.id.localeCompare(b.id));
}

export function resolveSegmentHandles(
  k0: KeyframeCurveNode,
  k1: KeyframeCurveNode,
): KeyframeBezierHandles {
  if (isHoldEasing(k0.easing)) {
    return [0.0, 0.0, 1.0, 1.0];
  }
  if (k0.handles) {
    return clampBezierHandles(k0.handles);
  }
  if (k0.easing !== "linear") {
    return easingKindToBezierHandles(k0.easing);
  }
  if (isHoldEasing(k1.easing)) {
    return [0.0, 0.0, 1.0, 1.0];
  }
  if (k1.handles) {
    return clampBezierHandles(k1.handles);
  }
  return easingKindToBezierHandles(k1.easing);
}

export function evaluateKeyframeSeries(
  nodes: readonly KeyframeCurveNode[],
  timeMs: number,
  fallbackValue: number,
): KeyframeEvaluationResult {
  if (nodes.length === 0) {
    return {
      value: fallbackValue,
      segmentIndex: -1,
      segmentProgress: 0,
      easedProgress: 0,
      velocityPerSec: 0,
    };
  }
  const sorted = nodes.slice().sort((a, b) => a.timeMs - b.timeMs || a.id.localeCompare(b.id));
  const safeTime = Number.isFinite(timeMs) ? timeMs : 0;

  if (sorted.length === 1 || safeTime <= sorted[0].timeMs) {
    return {
      value: sorted[0].value,
      segmentIndex: -1,
      segmentProgress: 0,
      easedProgress: 0,
      velocityPerSec: 0,
    };
  }

  const lastIdx = sorted.length - 1;
  if (safeTime >= sorted[lastIdx].timeMs) {
    return {
      value: sorted[lastIdx].value,
      segmentIndex: lastIdx,
      segmentProgress: 1,
      easedProgress: 1,
      velocityPerSec: 0,
    };
  }

  for (let i = 0; i < lastIdx; i += 1) {
    const k0 = sorted[i];
    const k1 = sorted[i + 1];
    if (safeTime >= k0.timeMs && safeTime <= k1.timeMs) {
      const dtMs = k1.timeMs - k0.timeMs;
      if (dtMs <= 0) {
        return {
          value: k1.value,
          segmentIndex: i,
          segmentProgress: 1,
          easedProgress: 1,
          velocityPerSec: 0,
        };
      }
      if (isSegmentHold(k0, k1)) {
        if (safeTime < k1.timeMs) {
          return {
            value: k0.value,
            segmentIndex: i,
            segmentProgress: (safeTime - k0.timeMs) / dtMs,
            easedProgress: 0,
            velocityPerSec: 0,
          };
        }
        if (i === lastIdx - 1) {
          return {
            value: k1.value,
            segmentIndex: i,
            segmentProgress: 1,
            easedProgress: 1,
            velocityPerSec: 0,
          };
        }
        continue;
      }
      const handles = resolveSegmentHandles(k0, k1);
      const t = (safeTime - k0.timeMs) / dtMs;
      const eased = evaluateCubicBezierHandles(handles, t);
      const dv = k1.value - k0.value;
      const value = k0.value + dv * eased;

      const eps = 1e-3;
      const tBefore = Math.max(0, t - eps);
      const tAfter = Math.min(1, t + eps);
      const dy =
        evaluateCubicBezierHandles(handles, tAfter) - evaluateCubicBezierHandles(handles, tBefore);
      const dtSec = ((tAfter - tBefore) * dtMs) / 1000;
      const velocityPerSec = dtSec > 1e-9 ? (dv * dy) / dtSec : 0;

      return {
        value,
        segmentIndex: i,
        segmentProgress: t,
        easedProgress: eased,
        velocityPerSec,
      };
    }
  }

  return {
    value: sorted[lastIdx].value,
    segmentIndex: lastIdx,
    segmentProgress: 1,
    easedProgress: 1,
    velocityPerSec: 0,
  };
}

/**
 * Evaluates a clip's effective Gaussian blur radius (0..=50 px) at timeline `playheadMs`,
 * matching Rust `evaluate_blur_radius_at_ms_with_fps`:
 * - Explicitly disabled `gaussian_blur` effect(s) suppress blur to 0.
 * - `blur_radius` keyframes take precedence over static `gaussian_blur` intensity.
 * - Clips without `blur_radius` keyframes preserve legacy constant `gaussian_blur` intensity.
 */
export function evaluateClipBlurRadiusAtPlayhead(
  clip: Pick<TimelineClipDto_Serialize, "startMs" | "durationMs" | "keyframes" | "effects">,
  playheadMs: number,
  customHandlesById?: Readonly<Record<string, KeyframeBezierHandles>>,
): number {
  const blurEffects = (clip.effects ?? []).filter((eff) => eff.kind === "gaussian_blur");
  const enabledBlurEffect = blurEffects.find((eff) => eff.enabled);
  if (blurEffects.length > 0 && !enabledBlurEffect) {
    return 0;
  }

  const blurNodes = normalizeKeyframesForProperty(
    clip.keyframes ?? [],
    "blur_radius",
    customHandlesById,
  );
  if (blurNodes.length > 0) {
    const localMs = Math.max(0, Math.min(clip.durationMs, playheadMs - clip.startMs));
    const evaluated = evaluateKeyframeSeries(blurNodes, localMs, 0).value;
    return Math.max(0, Math.min(50, Number.isFinite(evaluated) ? evaluated : 0));
  }

  const staticRadius = enabledBlurEffect?.intensity ?? 0;
  return Math.max(0, Math.min(50, Number.isFinite(staticRadius) ? staticRadius : 0));
}

export function computeGraphValueBounds(
  nodes: readonly KeyframeCurveNode[],
  property: KeyframePropertyDto,
  fallbackValue: number,
): { minValue: number; maxValue: number } {
  const meta = getKeyframePropertyMeta(property);
  let low = fallbackValue;
  let high = fallbackValue;

  for (const node of nodes) {
    low = Math.min(low, node.value);
    high = Math.max(high, node.value);
  }

  const sorted = nodes.slice().sort((a, b) => a.timeMs - b.timeMs || a.id.localeCompare(b.id));
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const k0 = sorted[i];
    const k1 = sorted[i + 1];
    if (isSegmentHold(k0, k1)) {
      continue;
    }
    const handles = resolveSegmentHandles(k0, k1);
    const dv = k1.value - k0.value;
    for (let s = 1; s < 16; s += 1) {
      const y = evaluateCubicBezierHandles(handles, s / 16);
      const sampled = k0.value + dv * y;
      low = Math.min(low, sampled);
      high = Math.max(high, sampled);
    }
    // Keep control handles inside visible canvas margins when they overshoot
    const cp1Val = k0.value + dv * handles[1];
    const cp2Val = k0.value + dv * handles[3];
    low = Math.min(low, cp1Val, cp2Val);
    high = Math.max(high, cp1Val, cp2Val);
  }

  const minSpan = Math.max(meta.step * 8, (meta.max - meta.min) * 0.12);
  let span = high - low;
  if (span < minSpan) {
    const center = (high + low) * 0.5;
    low = center - minSpan * 0.5;
    high = center + minSpan * 0.5;
    span = minSpan;
  }

  const pad = span * 0.18;
  const minBound = Math.min(meta.min, low - pad);
  const maxBound = Math.max(meta.max, high + pad);
  const paddedLow = Math.max(minBound, low - pad);
  const paddedHigh = Math.min(maxBound, high + pad);

  return {
    minValue: paddedLow,
    maxValue: Math.max(paddedLow + 0.01, paddedHigh),
  };
}

export function createKeyframeGraphViewport(
  nodes: readonly KeyframeCurveNode[],
  property: KeyframePropertyDto,
  durationMs: number,
  fallbackValue: number,
  width = 320,
  height = 176,
): KeyframeGraphViewport {
  const { minValue, maxValue } = computeGraphValueBounds(nodes, property, fallbackValue);
  return {
    width,
    height,
    padLeft: 38,
    padRight: 12,
    padTop: 14,
    padBottom: 22,
    durationMs: Math.max(100, Math.round(durationMs)),
    minValue,
    maxValue,
  };
}

export function graphPointToSvg(
  timeMs: number,
  value: number,
  viewport: KeyframeGraphViewport,
): { svgX: number; svgY: number } {
  const plotW = Math.max(1, viewport.width - viewport.padLeft - viewport.padRight);
  const plotH = Math.max(1, viewport.height - viewport.padTop - viewport.padBottom);
  const tRatio = Math.max(0, Math.min(1, timeMs / Math.max(1, viewport.durationMs)));
  const vSpan = Math.max(1e-6, viewport.maxValue - viewport.minValue);
  const vRatio = (value - viewport.minValue) / vSpan;
  return {
    svgX: viewport.padLeft + tRatio * plotW,
    svgY: viewport.padTop + (1 - vRatio) * plotH,
  };
}

export function svgPointToGraph(
  svgX: number,
  svgY: number,
  viewport: KeyframeGraphViewport,
  property: KeyframePropertyDto,
): { timeMs: number; value: number } {
  const plotW = Math.max(1, viewport.width - viewport.padLeft - viewport.padRight);
  const plotH = Math.max(1, viewport.height - viewport.padTop - viewport.padBottom);
  const tRatio = Math.max(0, Math.min(1, (svgX - viewport.padLeft) / plotW));
  const vRatio = 1 - (svgY - viewport.padTop) / plotH;
  const rawTime = tRatio * viewport.durationMs;
  const rawVal = viewport.minValue + vRatio * (viewport.maxValue - viewport.minValue);
  return {
    timeMs: clampKeyframeTimeMs(rawTime, viewport.durationMs),
    value: clampKeyframePropertyValue(property, rawVal),
  };
}

export function segmentControlHandlesToSvg(
  k0: KeyframeCurveNode,
  k1: KeyframeCurveNode,
  handles: KeyframeBezierHandles,
  viewport: KeyframeGraphViewport,
): SegmentHandleSvgGeometry {
  const [x1, y1, x2, y2] = clampBezierHandles(handles);
  const dt = k1.timeMs - k0.timeMs;
  const dv = k1.value - k0.value;
  return {
    p0: graphPointToSvg(k0.timeMs, k0.value, viewport),
    cp1: graphPointToSvg(k0.timeMs + x1 * dt, k0.value + y1 * dv, viewport),
    cp2: graphPointToSvg(k0.timeMs + x2 * dt, k0.value + y2 * dv, viewport),
    p3: graphPointToSvg(k1.timeMs, k1.value, viewport),
  };
}

export function svgPointToSegmentHandle(
  svgX: number,
  svgY: number,
  k0: KeyframeCurveNode,
  k1: KeyframeCurveNode,
  handleKind: "out" | "in",
  currentHandles: KeyframeBezierHandles,
  viewport: KeyframeGraphViewport,
): KeyframeBezierHandles {
  const plotW = Math.max(1, viewport.width - viewport.padLeft - viewport.padRight);
  const plotH = Math.max(1, viewport.height - viewport.padTop - viewport.padBottom);
  const dt = k1.timeMs - k0.timeMs;
  const dv = k1.value - k0.value;

  const rawTime = ((svgX - viewport.padLeft) / plotW) * viewport.durationMs;
  const rawValue =
    viewport.minValue +
    (1 - (svgY - viewport.padTop) / plotH) * (viewport.maxValue - viewport.minValue);

  const nextX = dt > 1e-6 ? (rawTime - k0.timeMs) / dt : handleKind === "out" ? 0.33 : 0.67;
  const fallbackY = handleKind === "out" ? currentHandles[1] : currentHandles[3];
  const nextY = Math.abs(dv) > 1e-6 ? (rawValue - k0.value) / dv : fallbackY;

  if (handleKind === "out") {
    return clampBezierHandles([nextX, nextY, currentHandles[2], currentHandles[3]], 2);
  }
  return clampBezierHandles([currentHandles[0], currentHandles[1], nextX, nextY], 2);
}

export function buildKeyframeCurveGeometry(
  nodes: readonly KeyframeCurveNode[],
  viewport: KeyframeGraphViewport,
  samplesPerSegment = 32,
): KeyframeCurveSvgGeometry {
  const sorted = nodes.slice().sort((a, b) => a.timeMs - b.timeMs || a.id.localeCompare(b.id));

  if (sorted.length === 0) {
    return { activePath: "", areaPath: "", leadInPath: "", leadOutPath: "", samples: [] };
  }

  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  const startPt = graphPointToSvg(0, first.value, viewport);
  const firstPt = graphPointToSvg(first.timeMs, first.value, viewport);
  const lastPt = graphPointToSvg(last.timeMs, last.value, viewport);
  const endPt = graphPointToSvg(viewport.durationMs, last.value, viewport);

  const leadInPath =
    first.timeMs > 0
      ? `M ${startPt.svgX.toFixed(1)} ${startPt.svgY.toFixed(1)} L ${firstPt.svgX.toFixed(1)} ${firstPt.svgY.toFixed(1)}`
      : "";
  const leadOutPath =
    last.timeMs < viewport.durationMs
      ? `M ${lastPt.svgX.toFixed(1)} ${lastPt.svgY.toFixed(1)} L ${endPt.svgX.toFixed(1)} ${endPt.svgY.toFixed(1)}`
      : "";

  const samples: Array<{ timeMs: number; value: number; svgX: number; svgY: number }> = [];
  if (sorted.length === 1) {
    samples.push({
      timeMs: first.timeMs,
      value: first.value,
      svgX: firstPt.svgX,
      svgY: firstPt.svgY,
    });
    return { activePath: "", areaPath: "", leadInPath, leadOutPath, samples };
  }

  const steps = Math.max(4, Math.floor(samplesPerSegment));
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const k0 = sorted[i];
    const k1 = sorted[i + 1];
    if (isSegmentHold(k0, k1)) {
      if (i === 0) {
        const pStart = graphPointToSvg(k0.timeMs, k0.value, viewport);
        samples.push({ timeMs: k0.timeMs, value: k0.value, svgX: pStart.svgX, svgY: pStart.svgY });
      }
      const pCorner = graphPointToSvg(k1.timeMs, k0.value, viewport);
      samples.push({ timeMs: k1.timeMs, value: k0.value, svgX: pCorner.svgX, svgY: pCorner.svgY });
      const pEnd = graphPointToSvg(k1.timeMs, k1.value, viewport);
      samples.push({ timeMs: k1.timeMs, value: k1.value, svgX: pEnd.svgX, svgY: pEnd.svgY });
      continue;
    }
    const handles = resolveSegmentHandles(k0, k1);
    const dt = k1.timeMs - k0.timeMs;
    const dv = k1.value - k0.value;

    const startStep = i === 0 ? 0 : 1;
    for (let s = startStep; s <= steps; s += 1) {
      const t = s / steps;
      const timeMs = k0.timeMs + t * dt;
      const value = k0.value + dv * evaluateCubicBezierHandles(handles, t);
      const { svgX, svgY } = graphPointToSvg(timeMs, value, viewport);
      samples.push({ timeMs, value, svgX, svgY });
    }
  }

  const activeParts = samples.map(
    (pt, idx) => `${idx === 0 ? "M" : "L"} ${pt.svgX.toFixed(1)} ${pt.svgY.toFixed(1)}`,
  );
  const activePath = activeParts.join(" ");
  const baselineY = viewport.height - viewport.padBottom;
  const areaPath =
    samples.length >= 2
      ? `${activePath} L ${samples[samples.length - 1].svgX.toFixed(1)} ${baselineY.toFixed(1)} L ${samples[0].svgX.toFixed(1)} ${baselineY.toFixed(1)} Z`
      : "";

  return { activePath, areaPath, leadInPath, leadOutPath, samples };
}

export function buildMiniPresetCurvePath(
  handles: KeyframeBezierHandles,
  size = 24,
  isHold = false,
): string {
  const pad = 3;
  const span = size - pad * 2;
  if (isHold) {
    const yLow = pad + (1 - 0.25 / 1.6) * span;
    const yHigh = pad + (1 - 1.25 / 1.6) * span;
    const xStart = pad;
    const xStep = pad + span * 0.65;
    const xEnd = pad + span;
    return `M ${xStart.toFixed(1)} ${yLow.toFixed(1)} L ${xStep.toFixed(1)} ${yLow.toFixed(1)} L ${xStep.toFixed(1)} ${yHigh.toFixed(1)} L ${xEnd.toFixed(1)} ${yHigh.toFixed(1)}`;
  }
  const parts: string[] = [];
  const steps = 16;
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const y = evaluateCubicBezierHandles(handles, t);
    // Remap y from [-0.25, 1.35] so overshoot stays inside mini icon cleanly
    const clampedY = Math.max(-0.25, Math.min(1.35, y));
    const normY = (clampedY + 0.25) / 1.6;
    const xPx = pad + t * span;
    const yPx = pad + (1 - normY) * span;
    parts.push(`${i === 0 ? "M" : "L"} ${xPx.toFixed(1)} ${yPx.toFixed(1)}`);
  }
  return parts.join(" ");
}

export function computeGraphTicks(
  viewport: KeyframeGraphViewport,
  property: KeyframePropertyDto,
  timeTickCount = 4,
  valueTickCount = 4,
): KeyframeGraphTicks {
  const meta = getKeyframePropertyMeta(property);
  const precision = meta.step >= 1 ? 0 : 2;
  const timeTicks: Array<{ timeMs: number; svgX: number; label: string }> = [];
  const valueTicks: Array<{ value: number; svgY: number; label: string }> = [];

  for (let i = 0; i <= timeTickCount; i += 1) {
    const ratio = i / timeTickCount;
    const timeMs = Math.round(viewport.durationMs * ratio);
    const { svgX } = graphPointToSvg(timeMs, viewport.minValue, viewport);
    timeTicks.push({
      timeMs,
      svgX,
      label: `${(timeMs / 1000).toFixed(timeMs % 1000 === 0 ? 0 : 1)}s`,
    });
  }

  for (let i = 0; i <= valueTickCount; i += 1) {
    const ratio = i / valueTickCount;
    const value = viewport.minValue + (viewport.maxValue - viewport.minValue) * ratio;
    const { svgY } = graphPointToSvg(0, value, viewport);
    valueTicks.push({
      value,
      svgY,
      label: `${value.toFixed(precision)}${meta.unit}`,
    });
  }

  return { timeTicks, valueTicks };
}

// ---------------------------------------------------------------------------
// Lightweight reactive store for per-clip custom cubic-bezier spline handles
// ---------------------------------------------------------------------------

interface KeyframeCurveStoreSnapshot {
  byClip: Readonly<Record<string, Readonly<Record<string, KeyframeBezierHandles>>>>;
}

const EMPTY_HANDLE_MAP: Readonly<Record<string, KeyframeBezierHandles>> = Object.freeze({});

let storeSnapshot: KeyframeCurveStoreSnapshot = { byClip: {} };
const storeListeners = new Set<() => void>();

function emitCurveStoreChange(): void {
  for (const listener of storeListeners) {
    listener();
  }
}

export const keyframeCurveStoreActions = {
  setKeyframeHandles(
    clipId: string,
    keyframeId: string,
    handles: KeyframeBezierHandles,
  ): KeyframeBezierHandles {
    const clamped = clampBezierHandles(handles, 2);
    const prevClipMap = storeSnapshot.byClip[clipId] ?? {};
    storeSnapshot = {
      byClip: {
        ...storeSnapshot.byClip,
        [clipId]: {
          ...prevClipMap,
          [keyframeId]: clamped,
        },
      },
    };
    emitCurveStoreChange();
    return clamped;
  },

  clearKeyframeHandles(clipId: string, keyframeId: string): void {
    const prevClipMap = storeSnapshot.byClip[clipId];
    if (!prevClipMap || !(keyframeId in prevClipMap)) return;
    const nextClipMap = { ...prevClipMap };
    delete nextClipMap[keyframeId];
    storeSnapshot = {
      byClip: {
        ...storeSnapshot.byClip,
        [clipId]: nextClipMap,
      },
    };
    emitCurveStoreChange();
  },

  batchUpdateKeyframeHandles(
    clipId: string,
    updates: Readonly<Record<string, KeyframeBezierHandles | null>>,
  ): void {
    const prevClipMap = storeSnapshot.byClip[clipId] ?? {};
    const nextClipMap: Record<string, KeyframeBezierHandles> = { ...prevClipMap };
    let changed = false;
    for (const [keyframeId, handles] of Object.entries(updates)) {
      if (handles === null) {
        if (keyframeId in nextClipMap) {
          delete nextClipMap[keyframeId];
          changed = true;
        }
      } else {
        const clamped = clampBezierHandles(handles, 3);
        nextClipMap[keyframeId] = clamped;
        changed = true;
      }
    }
    if (!changed) return;
    storeSnapshot = {
      byClip: {
        ...storeSnapshot.byClip,
        [clipId]: nextClipMap,
      },
    };
    emitCurveStoreChange();
  },

  getClipKeyframeHandles(clipId: string): Readonly<Record<string, KeyframeBezierHandles>> {
    return storeSnapshot.byClip[clipId] ?? EMPTY_HANDLE_MAP;
  },

  reset(): void {
    storeSnapshot = { byClip: {} };
    emitCurveStoreChange();
  },
};

function subscribeCurveStore(listener: () => void): () => void {
  storeListeners.add(listener);
  return () => {
    storeListeners.delete(listener);
  };
}

export function useClipKeyframeHandles(
  clipId: string | null,
): Readonly<Record<string, KeyframeBezierHandles>> {
  const snapshot = useSyncExternalStore(
    subscribeCurveStore,
    () => storeSnapshot,
    () => storeSnapshot,
  );
  if (!clipId) return EMPTY_HANDLE_MAP;
  return snapshot.byClip[clipId] ?? EMPTY_HANDLE_MAP;
}

// ---------------------------------------------------------------------------
// Keyframe series operations: Copy/Paste, Reverse, Time-Scale, Batch Shift
// ---------------------------------------------------------------------------

export const KEYFRAME_TIME_SCALE_PRESETS = [0.5, 0.75, 1.5, 2.0] as const;

export interface CopiedKeyframeItem {
  readonly timeMs: number;
  readonly value: number;
  readonly easing: EasingKindDto;
  readonly handles: KeyframeBezierHandles | null;
}

export interface KeyframeSeriesClipboard {
  readonly sourceClipId: string;
  readonly sourceProperty: KeyframePropertyDto;
  readonly items: readonly CopiedKeyframeItem[];
}

export type KeyframeSeriesTransformResult =
  | {
      readonly ok: true;
      readonly keyframes: KeyframeSpecDto[];
      readonly handlesById: Record<string, KeyframeBezierHandles | null>;
      readonly removedIds: string[];
      readonly message: string;
    }
  | {
      readonly ok: false;
      readonly reason:
        | "empty"
        | "empty_clipboard"
        | "insufficient_points"
        | "invalid_scale"
        | "invalid_shift";
      readonly message: string;
    };

function cloneHandles(handles: KeyframeBezierHandles | null): KeyframeBezierHandles | null {
  if (!handles) return null;
  return [handles[0], handles[1], handles[2], handles[3]];
}

function cloneEasing(easing: EasingKindDto): EasingKindDto {
  if (isCubicBezierEasing(easing)) {
    return {
      cubic_bezier: {
        x1: easing.cubic_bezier.x1,
        y1: easing.cubic_bezier.y1,
        x2: easing.cubic_bezier.x2,
        y2: easing.cubic_bezier.y2,
      },
    };
  }
  return easing;
}

/**
 * Reverses a cubic-bezier segment's control handles symmetrically across time:
 * [x1, y1, x2, y2] -> [1 - x2, 1 - y2, 1 - x1, 1 - y1].
 * Applying twice restores the original control points identically.
 */
export function reverseBezierHandles(handles: KeyframeBezierHandles): KeyframeBezierHandles {
  const [x1, y1, x2, y2] = clampBezierHandles(handles, 3);
  return clampBezierHandles([1 - x2, 1 - y2, 1 - x1, 1 - y1], 3);
}

/**
 * Creates a deep-copied clipboard snapshot of a property's keyframe series.
 * Returns null if the selected property has no keyframes.
 */
export function copyKeyframeSeries(
  keyframes: readonly KeyframeSpecDto[],
  property: KeyframePropertyDto,
  sourceClipId: string,
  customHandlesById?: Readonly<Record<string, KeyframeBezierHandles>>,
): KeyframeSeriesClipboard | null {
  const nodes = normalizeKeyframesForProperty(keyframes, property, customHandlesById);
  if (nodes.length === 0) return null;
  return {
    sourceClipId,
    sourceProperty: property,
    items: nodes.map((node) => ({
      timeMs: node.timeMs,
      value: node.value,
      easing: cloneEasing(node.easing),
      handles: isHoldEasing(node.easing)
        ? null
        : cloneHandles(
            node.handles ??
              (isCubicBezierEasing(node.easing) ? easingKindToBezierHandles(node.easing) : null),
          ),
    })),
  };
}

let pastedKeyframeSeq = 0;

/**
 * Pastes a deep-copied keyframe series onto `targetProperty` of `targetClipDurationMs`,
 * issuing brand-new IDs and safely clamping timestamps and values to target bounds.
 */
export function pasteKeyframeSeriesToProperty(
  clipboard: KeyframeSeriesClipboard | null,
  targetKeyframes: readonly KeyframeSpecDto[],
  targetProperty: KeyframePropertyDto,
  targetClipDurationMs: number,
): KeyframeSeriesTransformResult {
  if (!clipboard || clipboard.items.length === 0) {
    return {
      ok: false,
      reason: "empty_clipboard",
      message: "先にキーフレームをコピーしてください。",
    };
  }
  const existingTargetIds = targetKeyframes
    .filter((kf) => kf.property === targetProperty)
    .map((kf) => kf.id);
  const handlesById: Record<string, KeyframeBezierHandles | null> = {};
  for (const oldId of existingTargetIds) {
    handlesById[oldId] = null;
  }

  let clampedValueCount = 0;
  const meta = getKeyframePropertyMeta(targetProperty);
  const pasted: KeyframeSpecDto[] = clipboard.items.map((item) => {
    pastedKeyframeSeq += 1;
    const clampedTime = clampKeyframeTimeMs(item.timeMs, targetClipDurationMs);
    const clampedValue = clampKeyframePropertyValue(targetProperty, item.value);
    if (Math.abs(clampedValue - item.value) > 1e-6) {
      clampedValueCount += 1;
    }
    const id = `kf_${targetProperty}_p_${clampedTime}_${pastedKeyframeSeq}`;
    handlesById[id] = isHoldEasing(item.easing) ? null : cloneHandles(item.handles);
    return {
      id,
      property: targetProperty,
      timeMs: clampedTime,
      value: clampedValue,
      easing: cloneEasing(item.easing),
    };
  });

  const clampNote = clampedValueCount > 0 ? `（${clampedValueCount}点を値域へ丸め調整）` : "";
  return {
    ok: true,
    keyframes: pasted,
    handlesById,
    removedIds: existingTargetIds,
    message: `${meta.label}へキーフレーム ${pasted.length} 点を貼り付けました${clampNote}。`,
  };
}

/**
 * Reverses a property's keyframe series symmetrically in time (values, uneven intervals,
 * and per-segment cubic-bezier handles). Applying twice restores the original series exactly.
 */
export function reverseKeyframeSeries(
  keyframes: readonly KeyframeSpecDto[],
  property: KeyframePropertyDto,
  durationMs: number,
  customHandlesById?: Readonly<Record<string, KeyframeBezierHandles>>,
): KeyframeSeriesTransformResult {
  const sorted = normalizeKeyframesForProperty(keyframes, property, customHandlesById);
  if (sorted.length < 2) {
    return {
      ok: false,
      reason: "insufficient_points",
      message: "時間反転には 2 点以上のキーフレームが必要です。",
    };
  }

  const n = sorted.length;
  const tStart = sorted[0].timeMs;
  const tEnd = sorted[n - 1].timeMs;
  const handlesById: Record<string, KeyframeBezierHandles | null> = {};
  const nextKeyframes: KeyframeSpecDto[] = [];

  for (let i = 0; i < n; i += 1) {
    const targetNode = sorted[i];
    const sourceNode = sorted[n - 1 - i];
    const mirroredTime = clampKeyframeTimeMs(tStart + (tEnd - sourceNode.timeMs), durationMs);

    let nextEasing: EasingKindDto;
    let nextHandles: KeyframeBezierHandles | null;

    if (i < n - 1) {
      const oldSegIdx = n - 2 - i;
      const oldSegStart = sorted[oldSegIdx];
      const oldSegEnd = sorted[oldSegIdx + 1];
      if (isHoldEasing(oldSegStart.easing)) {
        nextEasing = "hold";
        nextHandles = null;
      } else {
        const revHandles = reverseBezierHandles(resolveSegmentHandles(oldSegStart, oldSegEnd));
        nextHandles = revHandles;
        nextEasing = bezierHandlesToEasingKind(revHandles);
      }
    } else {
      nextEasing = cloneEasing(targetNode.easing);
      nextHandles = isHoldEasing(targetNode.easing)
        ? null
        : cloneHandles(targetNode.handles ?? null);
    }

    handlesById[targetNode.id] = nextHandles;
    nextKeyframes.push({
      id: targetNode.id,
      property,
      timeMs: mirroredTime,
      value: sourceNode.value,
      easing: nextEasing,
    });
  }

  const meta = getKeyframePropertyMeta(property);
  return {
    ok: true,
    keyframes: nextKeyframes,
    handlesById,
    removedIds: [],
    message: `${meta.label}のキーフレーム ${nextKeyframes.length} 点を時間反転しました。`,
  };
}

/**
 * Scales the time intervals of a property's keyframes relative to the first keyframe,
 * clamping all resulting timestamps inside `[0, durationMs]`.
 */
export function scaleKeyframeSeriesTime(
  keyframes: readonly KeyframeSpecDto[],
  property: KeyframePropertyDto,
  scaleFactor: number,
  durationMs: number,
  customHandlesById?: Readonly<Record<string, KeyframeBezierHandles>>,
): KeyframeSeriesTransformResult {
  const sorted = normalizeKeyframesForProperty(keyframes, property, customHandlesById);
  if (sorted.length < 2) {
    return {
      ok: false,
      reason: "insufficient_points",
      message: "時間伸縮には 2 点以上のキーフレームが必要です。",
    };
  }
  if (!Number.isFinite(scaleFactor) || scaleFactor <= 0) {
    return {
      ok: false,
      reason: "invalid_scale",
      message: "伸縮倍率は 0 より大きい数値で指定してください。",
    };
  }

  const anchorMs = sorted[0].timeMs;
  const handlesById: Record<string, KeyframeBezierHandles | null> = {};
  const nextKeyframes: KeyframeSpecDto[] = sorted.map((node) => {
    const scaled = anchorMs + (node.timeMs - anchorMs) * scaleFactor;
    const clampedTime = clampKeyframeTimeMs(scaled, durationMs);
    handlesById[node.id] = isHoldEasing(node.easing) ? null : cloneHandles(node.handles ?? null);
    return {
      id: node.id,
      property,
      timeMs: clampedTime,
      value: node.value,
      easing: cloneEasing(node.easing),
    };
  });

  const meta = getKeyframePropertyMeta(property);
  return {
    ok: true,
    keyframes: nextKeyframes,
    handlesById,
    removedIds: [],
    message: `${meta.label}のキーフレーム間隔を ${scaleFactor}x に伸縮しました。`,
  };
}

/**
 * Shifts all keyframes of a property by `deltaMs`, clamping timestamps inside `[0, durationMs]`.
 */
export function shiftKeyframeSeriesTime(
  keyframes: readonly KeyframeSpecDto[],
  property: KeyframePropertyDto,
  deltaMs: number,
  durationMs: number,
  customHandlesById?: Readonly<Record<string, KeyframeBezierHandles>>,
): KeyframeSeriesTransformResult {
  const sorted = normalizeKeyframesForProperty(keyframes, property, customHandlesById);
  if (sorted.length === 0) {
    return {
      ok: false,
      reason: "empty",
      message: "移動するキーフレームがありません。",
    };
  }
  if (!Number.isFinite(deltaMs)) {
    return {
      ok: false,
      reason: "invalid_shift",
      message: "シフト時間は有効なミリ秒数値で指定してください。",
    };
  }

  const roundedDelta = Math.round(deltaMs);
  const handlesById: Record<string, KeyframeBezierHandles | null> = {};
  const nextKeyframes: KeyframeSpecDto[] = sorted.map((node) => {
    const clampedTime = clampKeyframeTimeMs(node.timeMs + roundedDelta, durationMs);
    handlesById[node.id] = isHoldEasing(node.easing) ? null : cloneHandles(node.handles ?? null);
    return {
      id: node.id,
      property,
      timeMs: clampedTime,
      value: node.value,
      easing: cloneEasing(node.easing),
    };
  });

  const sign = roundedDelta >= 0 ? "+" : "";
  const meta = getKeyframePropertyMeta(property);
  return {
    ok: true,
    keyframes: nextKeyframes,
    handlesById,
    removedIds: [],
    message: `${meta.label}のキーフレームを ${sign}${roundedDelta}ms シフトしました。`,
  };
}

// Reactive keyframe series clipboard store
let seriesClipboard: KeyframeSeriesClipboard | null = null;
const clipboardListeners = new Set<() => void>();

function emitClipboardChange(): void {
  for (const listener of clipboardListeners) {
    listener();
  }
}

export const keyframeSeriesClipboardActions = {
  copy(
    keyframes: readonly KeyframeSpecDto[],
    property: KeyframePropertyDto,
    sourceClipId: string,
    customHandlesById?: Readonly<Record<string, KeyframeBezierHandles>>,
  ): { ok: true; count: number; message: string } | { ok: false; message: string } {
    const copied = copyKeyframeSeries(keyframes, property, sourceClipId, customHandlesById);
    if (!copied) {
      return { ok: false, message: "コピーするキーフレームがありません。" };
    }
    seriesClipboard = copied;
    emitClipboardChange();
    const meta = getKeyframePropertyMeta(property);
    return {
      ok: true,
      count: copied.items.length,
      message: `${meta.label}のキーフレーム ${copied.items.length} 点をコピーしました。`,
    };
  },

  get(): KeyframeSeriesClipboard | null {
    return seriesClipboard;
  },

  clear(): void {
    seriesClipboard = null;
    emitClipboardChange();
  },

  reset(): void {
    seriesClipboard = null;
    emitClipboardChange();
  },
};

export function useKeyframeSeriesClipboard(): KeyframeSeriesClipboard | null {
  return useSyncExternalStore(
    (listener) => {
      clipboardListeners.add(listener);
      return () => {
        clipboardListeners.delete(listener);
      };
    },
    () => seriesClipboard,
    () => seriesClipboard,
  );
}

// ---------------------------------------------------------------------------
// Persisted custom cubic-bezier easing presets store
// ---------------------------------------------------------------------------

export const CUSTOM_EASING_PRESETS_STORAGE_KEY = "shitateya.custom-easing-presets.v1";

export interface CustomEasingPreset {
  readonly id: string;
  readonly name: string;
  readonly handles: KeyframeBezierHandles;
  readonly createdAt: number;
}

export type CustomEasingPresetMutationResult =
  | { readonly ok: true; readonly preset: CustomEasingPreset; readonly message: string }
  | {
      readonly ok: false;
      readonly reason: "empty_name" | "duplicate_name" | "builtin_protected" | "not_found";
      readonly message: string;
    };

function normalizePresetName(name: string): string {
  return name.trim().toLowerCase();
}

function isBuiltinPresetNameOrId(raw: string): boolean {
  const normalized = normalizePresetName(raw);
  return SPLINE_CURVE_PRESETS.some(
    (preset) =>
      normalizePresetName(preset.id) === normalized ||
      normalizePresetName(preset.label) === normalized ||
      normalizePresetName(preset.jpLabel) === normalized,
  );
}

function isValidStoredPreset(value: unknown): value is CustomEasingPreset {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.id !== "string" || candidate.id.trim().length === 0) return false;
  if (typeof candidate.name !== "string" || candidate.name.trim().length === 0) return false;
  if (!Array.isArray(candidate.handles) || candidate.handles.length !== 4) return false;
  if (!candidate.handles.every((n) => typeof n === "number" && Number.isFinite(n))) return false;
  if (typeof candidate.createdAt !== "number" || !Number.isFinite(candidate.createdAt))
    return false;
  return true;
}

function loadCustomEasingPresetsFromStorage(): CustomEasingPreset[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(CUSTOM_EASING_PRESETS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidStoredPreset).map((preset) => ({
      id: preset.id,
      name: preset.name.trim(),
      handles: clampBezierHandles(preset.handles, 3),
      createdAt: preset.createdAt,
    }));
  } catch {
    return [];
  }
}

function persistCustomEasingPresets(presets: readonly CustomEasingPreset[]): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(CUSTOM_EASING_PRESETS_STORAGE_KEY, JSON.stringify(presets));
  } catch {
    // Ignore storage quota/security errors in restricted environments
  }
}

let customEasingPresets: CustomEasingPreset[] = loadCustomEasingPresetsFromStorage();
let customPresetSeq = 0;
const customPresetListeners = new Set<() => void>();

function emitCustomPresetChange(): void {
  for (const listener of customPresetListeners) {
    listener();
  }
}

export const customEasingPresetActions = {
  getPresets(): readonly CustomEasingPreset[] {
    return customEasingPresets;
  },

  savePreset(name: string, handles: KeyframeBezierHandles): CustomEasingPresetMutationResult {
    const trimmed = name.trim();
    if (trimmed.length === 0) {
      return {
        ok: false,
        reason: "empty_name",
        message: "プリセット名を入力してください。",
      };
    }
    const normalized = normalizePresetName(trimmed);
    if (
      isBuiltinPresetNameOrId(trimmed) ||
      customEasingPresets.some((item) => normalizePresetName(item.name) === normalized)
    ) {
      return {
        ok: false,
        reason: "duplicate_name",
        message: `「${trimmed}」は既に登録されています。別の名前を指定してください。`,
      };
    }

    customPresetSeq += 1;
    const preset: CustomEasingPreset = {
      id: `custom_ease_${Date.now().toString(36)}_${customPresetSeq}`,
      name: trimmed,
      handles: clampBezierHandles(handles, 3),
      createdAt: Date.now(),
    };
    customEasingPresets = [...customEasingPresets, preset];
    persistCustomEasingPresets(customEasingPresets);
    emitCustomPresetChange();
    return {
      ok: true,
      preset,
      message: `緩急プリセット「${preset.name}」を保存しました。`,
    };
  },

  deletePreset(presetId: string): CustomEasingPresetMutationResult {
    if (SPLINE_CURVE_PRESETS.some((preset) => preset.id === presetId)) {
      return {
        ok: false,
        reason: "builtin_protected",
        message: "標準プリセットは削除できません。",
      };
    }
    const target = customEasingPresets.find((item) => item.id === presetId);
    if (!target) {
      return {
        ok: false,
        reason: "not_found",
        message: "指定されたプリセットが見つかりません。",
      };
    }
    customEasingPresets = customEasingPresets.filter((item) => item.id !== presetId);
    persistCustomEasingPresets(customEasingPresets);
    emitCustomPresetChange();
    return {
      ok: true,
      preset: target,
      message: `緩急プリセット「${target.name}」を削除しました。`,
    };
  },

  reloadFromStorageForTesting(): void {
    customEasingPresets = loadCustomEasingPresetsFromStorage();
    emitCustomPresetChange();
  },

  resetForTesting(): void {
    customEasingPresets = [];
    if (typeof localStorage !== "undefined") {
      try {
        localStorage.removeItem(CUSTOM_EASING_PRESETS_STORAGE_KEY);
      } catch {
        // Ignore storage errors
      }
    }
    emitCustomPresetChange();
  },
};

export function useCustomEasingPresets(): readonly CustomEasingPreset[] {
  return useSyncExternalStore(
    (listener) => {
      customPresetListeners.add(listener);
      return () => {
        customPresetListeners.delete(listener);
      };
    },
    () => customEasingPresets,
    () => customEasingPresets,
  );
}
