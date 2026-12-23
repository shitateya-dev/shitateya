export const ANIMATIC_CAMERA_ZOOM_MIN = 0.25;
export const ANIMATIC_CAMERA_ZOOM_MAX = 6.0;
export const ANIMATIC_CAMERA_CENTER_MIN = -0.5;
export const ANIMATIC_CAMERA_CENTER_MAX = 1.5;
export const ANIMATIC_CAMERA_ROTATION_MIN = -180;
export const ANIMATIC_CAMERA_ROTATION_MAX = 180;
export const ANIMATIC_CAMERA_BEZIER_Y_MIN = -2;
export const ANIMATIC_CAMERA_BEZIER_Y_MAX = 3;
export const MAX_CAMERA_HOLD_SUM_EXCLUSIVE = 1.0;

export const ANIMATIC_CAMERA_EASING_OPTIONS = [
  { value: "linear", label: "等速（Linear）" },
  { value: "easeIn", label: "加速（Ease In）" },
  { value: "easeOut", label: "減速（Ease Out）" },
  { value: "easeInOut", label: "緩急（Ease In-Out）" },
  { value: "cubicBezier", label: "カスタム3次ベジェ" },
] as const;

export type AnimaticCameraEasingKind = (typeof ANIMATIC_CAMERA_EASING_OPTIONS)[number]["value"];

export interface AnimaticCubicBezier {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

export interface AnimaticCameraKeyframe {
  /** Normalized horizontal center on stage (0.5 = center). */
  readonly cx: number;
  /** Normalized vertical center on stage (0.5 = center). */
  readonly cy: number;
  /** Zoom multiplier (1.0 = full frame, >1 = zoom in / T.U, <1 = pull out / T.B). */
  readonly zoom: number;
  /** Camera clockwise roll angle in degrees (+ tilts camera CW, image rotates CCW). */
  readonly rotationDeg: number;
}

export interface AnimaticCameraMotionSpec {
  readonly start: AnimaticCameraKeyframe;
  readonly end: AnimaticCameraKeyframe;
  readonly holdInRatio: number;
  readonly holdOutRatio: number;
  readonly easing: AnimaticCameraEasingKind;
  readonly cubicBezier: AnimaticCubicBezier;
}

export interface AnimaticCameraMotion extends AnimaticCameraMotionSpec {
  readonly locked: boolean;
  readonly presetId: string | null;
}

export interface AnimaticCameraPreset {
  readonly id: string;
  readonly name: string;
  readonly memo: string;
  readonly favorite: boolean;
  readonly builtin: boolean;
  readonly motion: AnimaticCameraMotionSpec;
  readonly updatedAt: string;
}

export type AnimaticCameraPhase = "holdIn" | "move" | "holdOut";

export interface AnimaticCameraFrameBoxNorm {
  readonly cx: number;
  readonly cy: number;
  readonly width: number;
  readonly height: number;
  readonly rotationDeg: number;
}

export interface AnimaticCameraEvaluation {
  readonly rawProgress: number;
  readonly localProgress: number;
  readonly easedProgress: number;
  readonly phase: AnimaticCameraPhase;
  readonly keyframe: AnimaticCameraKeyframe;
  readonly viewportTransformCss: string;
  readonly frameBoxNorm: AnimaticCameraFrameBoxNorm;
}

export interface AnimaticCameraTimeEvaluation extends AnimaticCameraEvaluation {
  readonly timeMs: number;
  readonly durationMs: number;
  readonly frameIndex: number;
  readonly totalFrames: number;
}

export type TimelineCameraChannel = "scale" | "positionX" | "positionY" | "rotation";

export interface TimelineCameraKeyframeEntry {
  readonly channel: TimelineCameraChannel;
  readonly frame: number;
  readonly timeMs: number;
  readonly value: number;
  readonly interpolation: "hold" | "linear" | "ease";
}

export interface TimelineCameraKeyframeSpec {
  readonly cutCode: string;
  readonly durationMs: number;
  readonly fps: number;
  readonly totalFrames: number;
  readonly holdInRatio: number;
  readonly holdOutRatio: number;
  readonly easing: AnimaticCameraEasingKind;
  readonly keyframes: readonly TimelineCameraKeyframeEntry[];
}

export const DEFAULT_CUBIC_BEZIER: AnimaticCubicBezier = {
  x1: 0.42,
  y1: 0,
  x2: 0.58,
  y2: 1,
};

export const DEFAULT_ANIMATIC_CAMERA_KEYFRAME: AnimaticCameraKeyframe = {
  cx: 0.5,
  cy: 0.5,
  zoom: 1,
  rotationDeg: 0,
};

export const DEFAULT_ANIMATIC_CAMERA_MOTION_SPEC: AnimaticCameraMotionSpec = {
  start: { ...DEFAULT_ANIMATIC_CAMERA_KEYFRAME },
  end: { ...DEFAULT_ANIMATIC_CAMERA_KEYFRAME },
  holdInRatio: 0,
  holdOutRatio: 0,
  easing: "easeInOut",
  cubicBezier: { ...DEFAULT_CUBIC_BEZIER },
};

export function createDefaultAnimaticCameraMotion(): AnimaticCameraMotion {
  return cloneAnimaticCameraMotion({
    ...DEFAULT_ANIMATIC_CAMERA_MOTION_SPEC,
    locked: false,
    presetId: "cam-builtin-fix",
  });
}

export const BUILTIN_ANIMATIC_CAMERA_PRESETS: readonly AnimaticCameraPreset[] = [
  {
    id: "cam-builtin-fix",
    name: "FIX（固定）",
    memo: "開始・終了が同一画角の静止カット",
    favorite: false,
    builtin: true,
    motion: {
      start: { cx: 0.5, cy: 0.5, zoom: 1, rotationDeg: 0 },
      end: { cx: 0.5, cy: 0.5, zoom: 1, rotationDeg: 0 },
      holdInRatio: 0,
      holdOutRatio: 0,
      easing: "linear",
      cubicBezier: { ...DEFAULT_CUBIC_BEZIER },
    },
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "cam-builtin-pan-lr",
    name: "PAN 左→右",
    memo: "水平に左から右へ送る定番パン（前後タメ 10%）",
    favorite: false,
    builtin: true,
    motion: {
      start: { cx: 0.32, cy: 0.5, zoom: 1.25, rotationDeg: 0 },
      end: { cx: 0.68, cy: 0.5, zoom: 1.25, rotationDeg: 0 },
      holdInRatio: 0.1,
      holdOutRatio: 0.1,
      easing: "easeInOut",
      cubicBezier: { ...DEFAULT_CUBIC_BEZIER },
    },
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "cam-builtin-tilt-bu",
    name: "TILT 下→上",
    memo: "下から上へ煽り上げる定番チルトアップ",
    favorite: false,
    builtin: true,
    motion: {
      start: { cx: 0.5, cy: 0.68, zoom: 1.25, rotationDeg: 0 },
      end: { cx: 0.5, cy: 0.32, zoom: 1.25, rotationDeg: 0 },
      holdInRatio: 0.1,
      holdOutRatio: 0.1,
      easing: "easeInOut",
      cubicBezier: { ...DEFAULT_CUBIC_BEZIER },
    },
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "cam-builtin-tu",
    name: "T.U（トラックアップ / 寄り）",
    memo: "被写体へ滑らかに寄る強調ワーク",
    favorite: false,
    builtin: true,
    motion: {
      start: { cx: 0.5, cy: 0.5, zoom: 1.0, rotationDeg: 0 },
      end: { cx: 0.5, cy: 0.44, zoom: 1.65, rotationDeg: 0 },
      holdInRatio: 0.12,
      holdOutRatio: 0.12,
      easing: "easeOut",
      cubicBezier: { x1: 0, y1: 0, x2: 0.58, y2: 1 },
    },
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "cam-builtin-tb",
    name: "T.B（トラックバック / 引き）",
    memo: "寄りから全体像を見せる引きのワーク",
    favorite: false,
    builtin: true,
    motion: {
      start: { cx: 0.5, cy: 0.46, zoom: 1.65, rotationDeg: 0 },
      end: { cx: 0.5, cy: 0.5, zoom: 1.0, rotationDeg: 0 },
      holdInRatio: 0.1,
      holdOutRatio: 0.15,
      easing: "easeInOut",
      cubicBezier: { ...DEFAULT_CUBIC_BEZIER },
    },
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "cam-builtin-dutch",
    name: "斜め寄り＋ダッチチルト",
    memo: "緊張感・動感を出す斜め移動＋傾き",
    favorite: false,
    builtin: true,
    motion: {
      start: { cx: 0.42, cy: 0.54, zoom: 1.05, rotationDeg: -2 },
      end: { cx: 0.56, cy: 0.44, zoom: 1.5, rotationDeg: 7 },
      holdInRatio: 0.1,
      holdOutRatio: 0.1,
      easing: "easeInOut",
      cubicBezier: { ...DEFAULT_CUBIC_BEZIER },
    },
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
];

export const BUILTIN_CAMERA_PRESET_IDS: ReadonlySet<string> = new Set(
  BUILTIN_ANIMATIC_CAMERA_PRESETS.map((p) => p.id),
);

export function normalizeZero(value: number): number {
  return Object.is(value, -0) || value === 0 ? 0 : value;
}

export function normalizeFiniteNumber(value: number, fallback = 0): number {
  if (!Number.isFinite(value)) return normalizeZero(fallback);
  return normalizeZero(value);
}

export function roundDeterministic(value: number, digits = 4): number {
  const safe = normalizeFiniteNumber(value, 0);
  const factor = 10 ** digits;
  const rounded = Math.round(safe * factor) / factor;
  return normalizeZero(rounded);
}

export function clampCameraNumber(
  value: number,
  min: number,
  max: number,
  fallback: number,
): number {
  if (!Number.isFinite(value)) return normalizeZero(fallback);
  return normalizeZero(Math.max(min, Math.min(max, value)));
}

export function cloneAnimaticCameraMotionSpec(
  spec: AnimaticCameraMotionSpec,
): AnimaticCameraMotionSpec {
  return {
    start: {
      cx: normalizeFiniteNumber(spec.start.cx, 0.5),
      cy: normalizeFiniteNumber(spec.start.cy, 0.5),
      zoom: normalizeFiniteNumber(spec.start.zoom, 1),
      rotationDeg: normalizeFiniteNumber(spec.start.rotationDeg, 0),
    },
    end: {
      cx: normalizeFiniteNumber(spec.end.cx, 0.5),
      cy: normalizeFiniteNumber(spec.end.cy, 0.5),
      zoom: normalizeFiniteNumber(spec.end.zoom, 1),
      rotationDeg: normalizeFiniteNumber(spec.end.rotationDeg, 0),
    },
    holdInRatio: normalizeFiniteNumber(spec.holdInRatio, 0),
    holdOutRatio: normalizeFiniteNumber(spec.holdOutRatio, 0),
    easing: spec.easing,
    cubicBezier: {
      x1: normalizeFiniteNumber(spec.cubicBezier.x1, DEFAULT_CUBIC_BEZIER.x1),
      y1: normalizeFiniteNumber(spec.cubicBezier.y1, DEFAULT_CUBIC_BEZIER.y1),
      x2: normalizeFiniteNumber(spec.cubicBezier.x2, DEFAULT_CUBIC_BEZIER.x2),
      y2: normalizeFiniteNumber(spec.cubicBezier.y2, DEFAULT_CUBIC_BEZIER.y2),
    },
  };
}

export function cloneAnimaticCameraMotion(motion: AnimaticCameraMotion): AnimaticCameraMotion {
  return {
    ...cloneAnimaticCameraMotionSpec(motion),
    locked: Boolean(motion.locked),
    presetId: motion.presetId ?? null,
  };
}

export function isAnimaticCameraEasingKind(raw: unknown): raw is AnimaticCameraEasingKind {
  return (
    raw === "linear" ||
    raw === "easeIn" ||
    raw === "easeOut" ||
    raw === "easeInOut" ||
    raw === "cubicBezier"
  );
}

export function validateAnimaticCameraKeyframe(
  raw: unknown,
  label: string,
):
  | { readonly ok: true; readonly keyframe: AnimaticCameraKeyframe }
  | { readonly ok: false; readonly error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: `${label}キーフレームの形式が不正です。` };
  }
  const obj = raw as Record<string, unknown>;
  const { cx, cy, zoom, rotationDeg } = obj;
  if (
    typeof cx !== "number" ||
    !Number.isFinite(cx) ||
    typeof cy !== "number" ||
    !Number.isFinite(cy) ||
    typeof zoom !== "number" ||
    !Number.isFinite(zoom) ||
    typeof rotationDeg !== "number" ||
    !Number.isFinite(rotationDeg)
  ) {
    return { ok: false, error: `${label}キーフレームに非有限または数値以外の値が含まれています。` };
  }
  if (cx < ANIMATIC_CAMERA_CENTER_MIN || cx > ANIMATIC_CAMERA_CENTER_MAX) {
    return {
      ok: false,
      error: `${label}中心 X は ${ANIMATIC_CAMERA_CENTER_MIN}〜${ANIMATIC_CAMERA_CENTER_MAX} の範囲で指定してください。`,
    };
  }
  if (cy < ANIMATIC_CAMERA_CENTER_MIN || cy > ANIMATIC_CAMERA_CENTER_MAX) {
    return {
      ok: false,
      error: `${label}中心 Y は ${ANIMATIC_CAMERA_CENTER_MIN}〜${ANIMATIC_CAMERA_CENTER_MAX} の範囲で指定してください。`,
    };
  }
  if (zoom <= 0 || zoom < ANIMATIC_CAMERA_ZOOM_MIN || zoom > ANIMATIC_CAMERA_ZOOM_MAX) {
    return {
      ok: false,
      error: `${label}ズームは ${ANIMATIC_CAMERA_ZOOM_MIN}〜${ANIMATIC_CAMERA_ZOOM_MAX} の正の値で指定してください。`,
    };
  }
  if (rotationDeg < ANIMATIC_CAMERA_ROTATION_MIN || rotationDeg > ANIMATIC_CAMERA_ROTATION_MAX) {
    return {
      ok: false,
      error: `${label}回転角は ${ANIMATIC_CAMERA_ROTATION_MIN}〜${ANIMATIC_CAMERA_ROTATION_MAX}° の範囲で指定してください。`,
    };
  }
  return {
    ok: true,
    keyframe: {
      cx: roundDeterministic(cx, 4),
      cy: roundDeterministic(cy, 4),
      zoom: roundDeterministic(zoom, 4),
      rotationDeg: roundDeterministic(rotationDeg, 3),
    },
  };
}

export function validateAnimaticCubicBezier(
  raw: unknown,
):
  | { readonly ok: true; readonly cubicBezier: AnimaticCubicBezier }
  | { readonly ok: false; readonly error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "カスタム3次ベジェ制御点の形式が不正です。" };
  }
  const obj = raw as Record<string, unknown>;
  const { x1, y1, x2, y2 } = obj;
  if (
    typeof x1 !== "number" ||
    !Number.isFinite(x1) ||
    typeof y1 !== "number" ||
    !Number.isFinite(y1) ||
    typeof x2 !== "number" ||
    !Number.isFinite(x2) ||
    typeof y2 !== "number" ||
    !Number.isFinite(y2)
  ) {
    return { ok: false, error: "3次ベジェ制御点は有限の数値で指定してください。" };
  }
  if (x1 < 0 || x1 > 1 || x2 < 0 || x2 > 1) {
    return {
      ok: false,
      error: "3次ベジェ制御点の X 座標（x1 / x2）は 0〜1 の範囲で指定してください。",
    };
  }
  if (
    y1 < ANIMATIC_CAMERA_BEZIER_Y_MIN ||
    y1 > ANIMATIC_CAMERA_BEZIER_Y_MAX ||
    y2 < ANIMATIC_CAMERA_BEZIER_Y_MIN ||
    y2 > ANIMATIC_CAMERA_BEZIER_Y_MAX
  ) {
    return {
      ok: false,
      error: `3次ベジェ制御点の Y 座標（y1 / y2）は ${ANIMATIC_CAMERA_BEZIER_Y_MIN}〜${ANIMATIC_CAMERA_BEZIER_Y_MAX} の範囲で指定してください。`,
    };
  }
  return {
    ok: true,
    cubicBezier: {
      x1: roundDeterministic(x1, 4),
      y1: roundDeterministic(y1, 4),
      x2: roundDeterministic(x2, 4),
      y2: roundDeterministic(y2, 4),
    },
  };
}

export function validateHoldRatios(
  holdInRatio: unknown,
  holdOutRatio: unknown,
):
  | { readonly ok: true; readonly holdInRatio: number; readonly holdOutRatio: number }
  | { readonly ok: false; readonly error: string } {
  if (
    typeof holdInRatio !== "number" ||
    !Number.isFinite(holdInRatio) ||
    typeof holdOutRatio !== "number" ||
    !Number.isFinite(holdOutRatio)
  ) {
    return { ok: false, error: "前後タメ（ホールド）は有限の数値で指定してください。" };
  }
  if (holdInRatio < 0 || holdOutRatio < 0) {
    return { ok: false, error: "前後タメ（ホールド）は 0 以上で指定してください。" };
  }
  if (holdInRatio + holdOutRatio >= MAX_CAMERA_HOLD_SUM_EXCLUSIVE) {
    return {
      ok: false,
      error: "前タメと後タメの合計は 100%（1.0）未満にしてください。",
    };
  }
  const rIn = roundDeterministic(holdInRatio, 4);
  const rOut = roundDeterministic(holdOutRatio, 4);
  if (rIn + rOut >= MAX_CAMERA_HOLD_SUM_EXCLUSIVE) {
    return {
      ok: false,
      error: "前タメと後タメの合計は 100%（1.0）未満にしてください。",
    };
  }
  return { ok: true, holdInRatio: rIn, holdOutRatio: rOut };
}

export function validateAnimaticCameraMotionSpec(
  raw: unknown,
):
  | { readonly ok: true; readonly spec: AnimaticCameraMotionSpec }
  | { readonly ok: false; readonly error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "カメラワーク設定の形式が不正です。" };
  }
  const obj = raw as Record<string, unknown>;
  const startRes = validateAnimaticCameraKeyframe(obj.start, "開始");
  if (!startRes.ok) return startRes;
  const endRes = validateAnimaticCameraKeyframe(obj.end, "終了");
  if (!endRes.ok) return endRes;
  const holdRes = validateHoldRatios(obj.holdInRatio, obj.holdOutRatio);
  if (!holdRes.ok) return holdRes;
  if (!isAnimaticCameraEasingKind(obj.easing)) {
    return { ok: false, error: "対応していないイージング種別です。" };
  }
  const bezierRes =
    obj.cubicBezier === undefined
      ? ({ ok: true, cubicBezier: { ...DEFAULT_CUBIC_BEZIER } } as const)
      : validateAnimaticCubicBezier(obj.cubicBezier);
  if (!bezierRes.ok) return bezierRes;
  return {
    ok: true,
    spec: {
      start: startRes.keyframe,
      end: endRes.keyframe,
      holdInRatio: holdRes.holdInRatio,
      holdOutRatio: holdRes.holdOutRatio,
      easing: obj.easing,
      cubicBezier: bezierRes.cubicBezier,
    },
  };
}

export function validateAnimaticCameraMotion(
  raw: unknown,
):
  | { readonly ok: true; readonly motion: AnimaticCameraMotion }
  | { readonly ok: false; readonly error: string } {
  const specRes = validateAnimaticCameraMotionSpec(raw);
  if (!specRes.ok) return specRes;
  const obj = raw as Record<string, unknown>;
  const locked = obj.locked === undefined ? false : obj.locked;
  if (typeof locked !== "boolean") {
    return { ok: false, error: "ロックフラグの形式が不正です。" };
  }
  const presetId =
    obj.presetId === undefined || obj.presetId === null
      ? null
      : typeof obj.presetId === "string"
        ? obj.presetId.slice(0, 64)
        : null;
  return {
    ok: true,
    motion: {
      ...specRes.spec,
      locked,
      presetId,
    },
  };
}

function sampleCubicBezierAxis(p1: number, p2: number, u: number): number {
  const inv = 1 - u;
  return 3 * inv * inv * u * p1 + 3 * inv * u * u * p2 + u * u * u;
}

function sampleCubicBezierDerivative(p1: number, p2: number, u: number): number {
  const inv = 1 - u;
  return 3 * inv * inv * p1 + 6 * inv * u * (p2 - p1) + 3 * u * u * (1 - p2);
}

/** Deterministic cubic-bezier(x1, y1, x2, y2) solver using Newton-Raphson + bisection bracket. */
export function evaluateCubicBezier(x: number, bezier: AnimaticCubicBezier): number {
  const clampedX = clampCameraNumber(x, 0, 1, 0);
  if (clampedX === 0) return 0;
  if (clampedX === 1) return 1;

  const x1 = clampCameraNumber(bezier.x1, 0, 1, DEFAULT_CUBIC_BEZIER.x1);
  const y1 = clampCameraNumber(
    bezier.y1,
    ANIMATIC_CAMERA_BEZIER_Y_MIN,
    ANIMATIC_CAMERA_BEZIER_Y_MAX,
    DEFAULT_CUBIC_BEZIER.y1,
  );
  const x2 = clampCameraNumber(bezier.x2, 0, 1, DEFAULT_CUBIC_BEZIER.x2);
  const y2 = clampCameraNumber(
    bezier.y2,
    ANIMATIC_CAMERA_BEZIER_Y_MIN,
    ANIMATIC_CAMERA_BEZIER_Y_MAX,
    DEFAULT_CUBIC_BEZIER.y2,
  );

  let lo = 0;
  let hi = 1;
  let u = clampedX;
  for (let i = 0; i < 8; i += 1) {
    const cx = sampleCubicBezierAxis(x1, x2, u) - clampedX;
    if (Math.abs(cx) < 1e-7) {
      return normalizeFiniteNumber(sampleCubicBezierAxis(y1, y2, u), clampedX);
    }
    if (cx < 0) lo = u;
    else hi = u;
    const dx = sampleCubicBezierDerivative(x1, x2, u);
    if (Math.abs(dx) < 1e-7) break;
    const next = u - cx / dx;
    if (next <= lo || next >= hi || !Number.isFinite(next)) break;
    u = next;
  }

  // Guaranteed deterministic bisection fallback
  for (let i = 0; i < 24; i += 1) {
    u = (lo + hi) * 0.5;
    const cx = sampleCubicBezierAxis(x1, x2, u);
    if (Math.abs(cx - clampedX) < 1e-7) break;
    if (cx < clampedX) lo = u;
    else hi = u;
  }
  return normalizeFiniteNumber(sampleCubicBezierAxis(y1, y2, u), clampedX);
}

export function applyAnimaticCameraEasing(
  localProgress: number,
  easing: AnimaticCameraEasingKind,
  cubicBezier: AnimaticCubicBezier = DEFAULT_CUBIC_BEZIER,
): number {
  const t = clampCameraNumber(localProgress, 0, 1, 0);
  if (t === 0) return 0;
  if (t === 1) return 1;
  switch (easing) {
    case "linear":
      return normalizeZero(t);
    case "easeIn":
      return normalizeZero(t * t * t);
    case "easeOut": {
      const inv = 1 - t;
      return normalizeZero(1 - inv * inv * inv);
    }
    case "easeInOut":
      return normalizeZero(t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
    case "cubicBezier":
      return evaluateCubicBezier(t, cubicBezier);
  }
}

export function computeViewportTransformCss(kf: AnimaticCameraKeyframe): string {
  const cx = normalizeFiniteNumber(kf.cx, 0.5);
  const cy = normalizeFiniteNumber(kf.cy, 0.5);
  const zoom = clampCameraNumber(kf.zoom, ANIMATIC_CAMERA_ZOOM_MIN, ANIMATIC_CAMERA_ZOOM_MAX, 1);
  const rot = normalizeFiniteNumber(kf.rotationDeg, 0);
  const tx = roundDeterministic((0.5 - cx) * 100, 4);
  const ty = roundDeterministic((0.5 - cy) * 100, 4);
  const s = roundDeterministic(zoom, 4);
  const r = roundDeterministic(-rot, 3);
  return `scale(${s}) rotate(${r}deg) translate(${tx}%, ${ty}%)`;
}

export function computeFrameBoxNorm(kf: AnimaticCameraKeyframe): AnimaticCameraFrameBoxNorm {
  const zoom = clampCameraNumber(kf.zoom, ANIMATIC_CAMERA_ZOOM_MIN, ANIMATIC_CAMERA_ZOOM_MAX, 1);
  return {
    cx: normalizeFiniteNumber(kf.cx, 0.5),
    cy: normalizeFiniteNumber(kf.cy, 0.5),
    width: roundDeterministic(1 / zoom, 4),
    height: roundDeterministic(1 / zoom, 4),
    rotationDeg: normalizeFiniteNumber(kf.rotationDeg, 0),
  };
}

export function evaluateAnimaticCameraAtProgress(
  motion: AnimaticCameraMotionSpec,
  rawProgressT: number,
): AnimaticCameraEvaluation {
  const t = clampCameraNumber(rawProgressT, 0, 1, 0);
  const holdIn = clampCameraNumber(motion.holdInRatio, 0, 0.9999, 0);
  const holdOut = clampCameraNumber(motion.holdOutRatio, 0, 0.9999 - holdIn, 0);
  const moveEnd = 1 - holdOut;

  let phase: AnimaticCameraPhase;
  let localProgress: number;
  let easedProgress: number;
  let keyframe: AnimaticCameraKeyframe;

  if (t <= holdIn) {
    phase = "holdIn";
    localProgress = 0;
    easedProgress = 0;
    keyframe = {
      cx: normalizeFiniteNumber(motion.start.cx, 0.5),
      cy: normalizeFiniteNumber(motion.start.cy, 0.5),
      zoom: clampCameraNumber(
        motion.start.zoom,
        ANIMATIC_CAMERA_ZOOM_MIN,
        ANIMATIC_CAMERA_ZOOM_MAX,
        1,
      ),
      rotationDeg: normalizeFiniteNumber(motion.start.rotationDeg, 0),
    };
  } else if (t >= moveEnd) {
    phase = "holdOut";
    localProgress = 1;
    easedProgress = 1;
    keyframe = {
      cx: normalizeFiniteNumber(motion.end.cx, 0.5),
      cy: normalizeFiniteNumber(motion.end.cy, 0.5),
      zoom: clampCameraNumber(
        motion.end.zoom,
        ANIMATIC_CAMERA_ZOOM_MIN,
        ANIMATIC_CAMERA_ZOOM_MAX,
        1,
      ),
      rotationDeg: normalizeFiniteNumber(motion.end.rotationDeg, 0),
    };
  } else {
    phase = "move";
    const span = Math.max(1e-6, moveEnd - holdIn);
    localProgress = clampCameraNumber((t - holdIn) / span, 0, 1, 0);
    easedProgress = applyAnimaticCameraEasing(localProgress, motion.easing, motion.cubicBezier);
    const lerp = (a: number, b: number) => normalizeZero(a + (b - a) * easedProgress);
    keyframe = {
      cx: roundDeterministic(lerp(motion.start.cx, motion.end.cx), 4),
      cy: roundDeterministic(lerp(motion.start.cy, motion.end.cy), 4),
      zoom: roundDeterministic(
        clampCameraNumber(
          lerp(motion.start.zoom, motion.end.zoom),
          ANIMATIC_CAMERA_ZOOM_MIN,
          ANIMATIC_CAMERA_ZOOM_MAX,
          1,
        ),
        4,
      ),
      rotationDeg: roundDeterministic(lerp(motion.start.rotationDeg, motion.end.rotationDeg), 3),
    };
  }

  return {
    rawProgress: roundDeterministic(t, 6),
    localProgress: roundDeterministic(localProgress, 6),
    easedProgress: roundDeterministic(easedProgress, 6),
    phase,
    keyframe,
    viewportTransformCss: computeViewportTransformCss(keyframe),
    frameBoxNorm: computeFrameBoxNorm(keyframe),
  };
}

export function evaluateAnimaticCameraAtTime(
  motion: AnimaticCameraMotionSpec,
  localTimeMs: number,
  durationMs: number,
  fps = 30,
): AnimaticCameraTimeEvaluation {
  const safeDuration = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 1000;
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  const safeTime = clampCameraNumber(localTimeMs, 0, safeDuration, 0);
  const progress = clampCameraNumber(safeTime / safeDuration, 0, 1, 0);
  const totalFrames = Math.max(1, Math.round((safeDuration / 1000) * safeFps));
  const frameIndex = Math.min(totalFrames, Math.max(0, Math.round((safeTime / 1000) * safeFps)));
  const evalRes = evaluateAnimaticCameraAtProgress(motion, progress);
  return {
    ...evalRes,
    timeMs: roundDeterministic(safeTime, 1),
    durationMs: roundDeterministic(safeDuration, 1),
    frameIndex,
    totalFrames,
  };
}

/**
 * Generates deterministic timeline clip keyframes (scale / positionX / positionY / rotation)
 * that match the animatic camera preview across hold-in, easing movement, and hold-out.
 */
export function buildTimelineCameraKeyframes(
  cutCode: string,
  durationMs: number,
  fps: number,
  motion: AnimaticCameraMotionSpec,
): TimelineCameraKeyframeSpec {
  const safeDuration = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 1000;
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  const totalFrames = Math.max(1, Math.round((safeDuration / 1000) * safeFps));
  const holdIn = clampCameraNumber(motion.holdInRatio, 0, 0.9999, 0);
  const holdOut = clampCameraNumber(motion.holdOutRatio, 0, 0.9999 - holdIn, 0);

  const progressStops = new Set<number>([0, holdIn, 1 - holdOut, 1]);
  if (motion.easing !== "linear") {
    for (const frac of [0.25, 0.5, 0.75]) {
      progressStops.add(roundDeterministic(holdIn + (1 - holdIn - holdOut) * frac, 6));
    }
  }
  const sortedStops = Array.from(progressStops).sort((a, b) => a - b);

  const keyframes: TimelineCameraKeyframeEntry[] = [];
  for (const stop of sortedStops) {
    const timeMs = roundDeterministic(stop * safeDuration, 1);
    const frame = Math.min(totalFrames, Math.max(0, Math.round((timeMs / 1000) * safeFps)));
    const evaluated = evaluateAnimaticCameraAtProgress(motion, stop);
    const kf = evaluated.keyframe;
    const interpolation: "hold" | "linear" | "ease" =
      evaluated.phase === "holdIn" || evaluated.phase === "holdOut"
        ? "hold"
        : motion.easing === "linear"
          ? "linear"
          : "ease";

    const posX = roundDeterministic((0.5 - kf.cx) * 100, 3);
    const posY = roundDeterministic((0.5 - kf.cy) * 100, 3);
    const scale = roundDeterministic(kf.zoom * 100, 2);
    const rotation = roundDeterministic(-kf.rotationDeg, 3);

    keyframes.push(
      { channel: "scale", frame, timeMs, value: scale, interpolation },
      { channel: "positionX", frame, timeMs, value: posX, interpolation },
      { channel: "positionY", frame, timeMs, value: posY, interpolation },
      { channel: "rotation", frame, timeMs, value: rotation, interpolation },
    );
  }

  return {
    cutCode,
    durationMs: roundDeterministic(safeDuration, 1),
    fps: roundDeterministic(safeFps, 2),
    totalFrames,
    holdInRatio: holdIn,
    holdOutRatio: holdOut,
    easing: motion.easing,
    keyframes,
  };
}

export function formatTimelineCameraKeyframesText(spec: TimelineCameraKeyframeSpec): string {
  return JSON.stringify(spec, null, 2);
}

export function summarizeCameraMotion(motion: AnimaticCameraMotionSpec): string {
  const s = motion.start;
  const e = motion.end;
  const dx = e.cx - s.cx;
  const dy = e.cy - s.cy;
  const dz = e.zoom - s.zoom;
  const dr = e.rotationDeg - s.rotationDeg;
  const parts: string[] = [];
  if (Math.abs(dx) > 0.005) parts.push(dx > 0 ? "PAN 右" : "PAN 左");
  if (Math.abs(dy) > 0.005) parts.push(dy > 0 ? "TILT 下" : "TILT 上");
  if (Math.abs(dz) > 0.01) parts.push(dz > 0 ? "T.U 寄り" : "T.B 引き");
  if (Math.abs(dr) > 0.1) parts.push(`ROLL ${dr > 0 ? "+" : ""}${roundDeterministic(dr, 1)}°`);
  return parts.length > 0 ? parts.join(" + ") : "FIX（固定）";
}
