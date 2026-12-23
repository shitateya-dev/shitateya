export interface CubicBezierCurve {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export type NamedBezierCurveId =
  "linear" | "ease_in" | "ease_out" | "ease_in_out" | "overshoot_pop" | "whip_snap";

export interface NamedBezierCurveOption {
  id: NamedBezierCurveId;
  label: string;
  shortLabel: string;
  description: string;
  curve: CubicBezierCurve;
}

export interface BezierSvgLayout {
  width: number;
  height: number;
  padLeft: number;
  padRight: number;
  padTop: number;
  padBottom: number;
  yMin: number;
  yMax: number;
}

export const MIN_BEZIER_X = 0.0;
export const MAX_BEZIER_X = 1.0;
export const MIN_BEZIER_Y = -4.0;
export const MAX_BEZIER_Y = 4.0;

const NEWTON_ITERATIONS = 8;
const BISECTION_ITERATIONS = 48;
const SOLVE_EPSILON = 1e-10;
const DERIVATIVE_EPSILON = 1e-9;

export const BEZIER_LINEAR: CubicBezierCurve = Object.freeze({
  x1: 0.0,
  y1: 0.0,
  x2: 1.0,
  y2: 1.0,
});

export const BEZIER_EASE_IN: CubicBezierCurve = Object.freeze({
  x1: 0.42,
  y1: 0.0,
  x2: 1.0,
  y2: 1.0,
});

export const BEZIER_EASE_OUT: CubicBezierCurve = Object.freeze({
  x1: 0.0,
  y1: 0.0,
  x2: 0.58,
  y2: 1.0,
});

export const BEZIER_EASE_IN_OUT: CubicBezierCurve = Object.freeze({
  x1: 0.42,
  y1: 0.0,
  x2: 0.58,
  y2: 1.0,
});

export const BEZIER_OVERSHOOT_POP: CubicBezierCurve = Object.freeze({
  x1: 0.34,
  y1: 1.56,
  x2: 0.64,
  y2: 1.0,
});

export const BEZIER_WHIP_SNAP: CubicBezierCurve = Object.freeze({
  x1: 0.85,
  y1: 0.0,
  x2: 0.15,
  y2: 1.0,
});

export const NAMED_BEZIER_CURVES: readonly NamedBezierCurveOption[] = [
  {
    id: "linear",
    label: "リニア",
    shortLabel: "等速",
    description: "一定速度で補間する基本カーブ",
    curve: BEZIER_LINEAR,
  },
  {
    id: "ease_in",
    label: "イーズイン",
    shortLabel: "加速",
    description: "ゆっくり始まり終盤へ向かって加速",
    curve: BEZIER_EASE_IN,
  },
  {
    id: "ease_out",
    label: "イーズアウト",
    shortLabel: "減速",
    description: "素早く入って滑らかに減速停止",
    curve: BEZIER_EASE_OUT,
  },
  {
    id: "ease_in_out",
    label: "イーズインアウト",
    shortLabel: "加減速",
    description: "両端が滑らかな標準 S 字補間",
    curve: BEZIER_EASE_IN_OUT,
  },
  {
    id: "overshoot_pop",
    label: "オーバーシュート",
    shortLabel: "弾み",
    description: "1.0 を一度超えて戻るポップ演出",
    curve: BEZIER_OVERSHOOT_POP,
  },
  {
    id: "whip_snap",
    label: "ホイップスナップ",
    shortLabel: "急加速",
    description: "中央で急激に加速するホイップ演出",
    curve: BEZIER_WHIP_SNAP,
  },
] as const;

export function cloneCubicBezier(curve: CubicBezierCurve): CubicBezierCurve {
  return {
    x1: curve.x1,
    y1: curve.y1,
    x2: curve.x2,
    y2: curve.y2,
  };
}

export function areCubicBezierCurvesEqual(
  a: CubicBezierCurve,
  b: CubicBezierCurve,
  epsilon = 1e-6,
): boolean {
  return (
    Math.abs(a.x1 - b.x1) <= epsilon &&
    Math.abs(a.y1 - b.y1) <= epsilon &&
    Math.abs(a.x2 - b.x2) <= epsilon &&
    Math.abs(a.y2 - b.y2) <= epsilon
  );
}

export function validateCubicBezier(curve: CubicBezierCurve): string | null {
  const entries: readonly [string, number][] = [
    ["x1", curve.x1],
    ["y1", curve.y1],
    ["x2", curve.x2],
    ["y2", curve.y2],
  ];
  for (const [label, value] of entries) {
    if (!Number.isFinite(value)) {
      return `ベジェ制御点 ${label} は有限の数値である必要があります`;
    }
  }
  if (
    curve.x1 < MIN_BEZIER_X ||
    curve.x1 > MAX_BEZIER_X ||
    curve.x2 < MIN_BEZIER_X ||
    curve.x2 > MAX_BEZIER_X
  ) {
    return `ベジェ制御点 x1 (${curve.x1})・x2 (${curve.x2}) は [0.0, 1.0] の範囲内である必要があります`;
  }
  if (
    curve.y1 < MIN_BEZIER_Y ||
    curve.y1 > MAX_BEZIER_Y ||
    curve.y2 < MIN_BEZIER_Y ||
    curve.y2 > MAX_BEZIER_Y
  ) {
    return `ベジェ制御点 y1 (${curve.y1})・y2 (${curve.y2}) は [${MIN_BEZIER_Y}, ${MAX_BEZIER_Y}] の範囲内である必要があります`;
  }
  return null;
}

export function clampCubicBezier(curve: CubicBezierCurve, precision = 3): CubicBezierCurve {
  const round = (v: number) => Number(v.toFixed(precision));
  return {
    x1: round(
      Math.max(MIN_BEZIER_X, Math.min(MAX_BEZIER_X, Number.isFinite(curve.x1) ? curve.x1 : 0)),
    ),
    y1: round(
      Math.max(MIN_BEZIER_Y, Math.min(MAX_BEZIER_Y, Number.isFinite(curve.y1) ? curve.y1 : 0)),
    ),
    x2: round(
      Math.max(MIN_BEZIER_X, Math.min(MAX_BEZIER_X, Number.isFinite(curve.x2) ? curve.x2 : 1)),
    ),
    y2: round(
      Math.max(MIN_BEZIER_Y, Math.min(MAX_BEZIER_Y, Number.isFinite(curve.y2) ? curve.y2 : 1)),
    ),
  };
}

function sampleBezierX(curve: CubicBezierCurve, u: number): number {
  const cx = 3.0 * curve.x1;
  const bx = 3.0 * (curve.x2 - curve.x1) - cx;
  const ax = 1.0 - cx - bx;
  return ((ax * u + bx) * u + cx) * u;
}

function sampleBezierDx(curve: CubicBezierCurve, u: number): number {
  const cx = 3.0 * curve.x1;
  const bx = 3.0 * (curve.x2 - curve.x1) - cx;
  const ax = 1.0 - cx - bx;
  return (3.0 * ax * u + 2.0 * bx) * u + cx;
}

function sampleBezierY(curve: CubicBezierCurve, u: number): number {
  const cy = 3.0 * curve.y1;
  const by = 3.0 * (curve.y2 - curve.y1) - cy;
  const ay = 1.0 - cy - by;
  return ((ay * u + by) * u + cy) * u;
}

function solveCurveParameter(curve: CubicBezierCurve, targetX: number): number {
  let lo = 0.0;
  let hi = 1.0;
  let u = targetX;

  for (let i = 0; i < NEWTON_ITERATIONS; i += 1) {
    const err = sampleBezierX(curve, u) - targetX;
    if (Math.abs(err) < SOLVE_EPSILON) {
      return u;
    }
    if (err < 0.0) {
      lo = u;
    } else {
      hi = u;
    }

    const dx = sampleBezierDx(curve, u);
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
    const err = sampleBezierX(curve, u) - targetX;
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
 * Evaluates vertical progress `y(t)` for normalized time `t` in `[0, 1]`.
 * Matches Rust `CubicBezierCurve::evaluate` using bracketed Newton-Raphson + bisection fallback.
 */
export function evaluateCubicBezier(curve: CubicBezierCurve, t: number): number {
  if (!Number.isFinite(t) || t <= 0.0) {
    return 0.0;
  }
  if (t >= 1.0) {
    return 1.0;
  }
  if (Math.abs(curve.x1 - curve.y1) < 1e-12 && Math.abs(curve.x2 - curve.y2) < 1e-12) {
    return t;
  }
  const u = solveCurveParameter(curve, t);
  return sampleBezierY(curve, u);
}

export function sampleCubicBezierPoints(
  curve: CubicBezierCurve,
  steps = 64,
): Array<{ t: number; y: number }> {
  const count = Math.max(1, Math.floor(steps));
  const points: Array<{ t: number; y: number }> = [];
  for (let i = 0; i <= count; i += 1) {
    const t = i / count;
    points.push({ t, y: evaluateCubicBezier(curve, t) });
  }
  return points;
}

export function getNamedBezierCurve(id: NamedBezierCurveId): CubicBezierCurve {
  const found = NAMED_BEZIER_CURVES.find((item) => item.id === id);
  return cloneCubicBezier(found ? found.curve : BEZIER_EASE_IN_OUT);
}

export function detectNamedBezierId(
  curve: CubicBezierCurve,
  epsilon = 1e-3,
): NamedBezierCurveId | "custom" {
  for (const option of NAMED_BEZIER_CURVES) {
    if (
      Math.abs(option.curve.x1 - curve.x1) <= epsilon &&
      Math.abs(option.curve.y1 - curve.y1) <= epsilon &&
      Math.abs(option.curve.x2 - curve.x2) <= epsilon &&
      Math.abs(option.curve.y2 - curve.y2) <= epsilon
    ) {
      return option.id;
    }
  }
  return "custom";
}

export function formatCssCubicBezier(curve: CubicBezierCurve): string {
  return `cubic-bezier(${curve.x1.toFixed(2)}, ${curve.y1.toFixed(2)}, ${curve.x2.toFixed(2)}, ${curve.y2.toFixed(2)})`;
}

const HUMAN_BEZIER_DESCRIPTIONS: Record<NamedBezierCurveId, string> = {
  linear: "一定速度（リニア）",
  ease_in: "ゆっくり加速（イーズイン）",
  ease_out: "なめらか減速（イーズアウト）",
  ease_in_out: "なめらか加速・減速",
  overshoot_pop: "弾み付き（オーバーシュート）",
  whip_snap: "中央で急加速（ホイップ）",
};

export function formatHumanReadableBezierSummary(curve: CubicBezierCurve): string {
  const matchedId = detectNamedBezierId(curve);
  const hasOvershoot = curve.y1 > 1 || curve.y2 > 1 || curve.y1 < 0 || curve.y2 < 0;
  const label =
    matchedId === "custom"
      ? hasOvershoot
        ? "カスタム弾み補間"
        : "なめらか加速・減速"
      : HUMAN_BEZIER_DESCRIPTIONS[matchedId];
  return `${label} (P1: ${curve.x1.toFixed(2)}, ${curve.y1.toFixed(2)} / P2: ${curve.x2.toFixed(2)}, ${curve.y2.toFixed(2)})`;
}

export function createBezierSvgLayout(
  curve: CubicBezierCurve,
  width = 240,
  height = 176,
): BezierSvgLayout {
  const yMin = Math.max(
    MIN_BEZIER_Y,
    Math.min(-0.35, Math.floor((Math.min(0, curve.y1, curve.y2) - 0.15) * 4) / 4),
  );
  const yMax = Math.min(
    MAX_BEZIER_Y,
    Math.max(1.6, Math.ceil((Math.max(1, curve.y1, curve.y2) + 0.15) * 4) / 4),
  );
  return {
    width,
    height,
    padLeft: 18,
    padRight: 18,
    padTop: 14,
    padBottom: 16,
    yMin,
    yMax,
  };
}

export function curvePointToSvg(
  x: number,
  y: number,
  layout: BezierSvgLayout,
): { svgX: number; svgY: number } {
  const plotW = Math.max(1, layout.width - layout.padLeft - layout.padRight);
  const plotH = Math.max(1, layout.height - layout.padTop - layout.padBottom);
  const ySpan = Math.max(0.1, layout.yMax - layout.yMin);
  return {
    svgX: layout.padLeft + x * plotW,
    svgY: layout.padTop + ((layout.yMax - y) / ySpan) * plotH,
  };
}

export function svgPointToCurve(
  svgX: number,
  svgY: number,
  layout: BezierSvgLayout,
): { x: number; y: number } {
  const plotW = Math.max(1, layout.width - layout.padLeft - layout.padRight);
  const plotH = Math.max(1, layout.height - layout.padTop - layout.padBottom);
  const ySpan = Math.max(0.1, layout.yMax - layout.yMin);
  const rawX = (svgX - layout.padLeft) / plotW;
  const rawY = layout.yMax - ((svgY - layout.padTop) / plotH) * ySpan;
  return {
    x: Number(Math.max(MIN_BEZIER_X, Math.min(MAX_BEZIER_X, rawX)).toFixed(2)),
    y: Number(Math.max(MIN_BEZIER_Y, Math.min(MAX_BEZIER_Y, rawY)).toFixed(2)),
  };
}

export function buildBezierCurveSvgPath(
  curve: CubicBezierCurve,
  layout: BezierSvgLayout,
  steps = 64,
): string {
  const samples = sampleCubicBezierPoints(curve, steps);
  const parts: string[] = [];
  for (let i = 0; i < samples.length; i += 1) {
    const { svgX, svgY } = curvePointToSvg(samples[i].t, samples[i].y, layout);
    parts.push(`${i === 0 ? "M" : "L"} ${svgX.toFixed(1)} ${svgY.toFixed(1)}`);
  }
  return parts.join(" ");
}
