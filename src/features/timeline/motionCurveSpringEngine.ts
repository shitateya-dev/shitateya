/**
 * Pure physics, Cubic Bézier, elastic bounce, and anime koma (1s/2s/3s/4s)
 * frame-bake calculation + strict JSON scanner + CSV/Markdown/SVG exporter
 * for Issue #1361 (Motion Curve & Spring Physics Studio).
 *
 * ZERO-RUST / ZERO-DOM / ZERO-STORAGE pure module.
 */

export const MOTION_MODES = [
  "cubic_bezier",
  "spring_physics",
  "elastic_bounce",
  "stepped_koma",
] as const;
export type MotionMode = (typeof MOTION_MODES)[number];

export const MOTION_FPS_OPTIONS = [24, 30, 60] as const;
export type MotionFps = (typeof MOTION_FPS_OPTIONS)[number];

export const MOTION_KOMA_STEPS = [1, 2, 3, 4] as const;
export type MotionKomaStep = (typeof MOTION_KOMA_STEPS)[number];

export const MOTION_PRESET_IDS = [
  "ae_easy_ease",
  "snappy_ui_spring",
  "bouncy_pop_overshoot",
  "heavy_cinema_decel",
  "anime_koma_2s_hold",
  "unstable_oscillation_warn",
] as const;
export type MotionPresetId = (typeof MOTION_PRESET_IDS)[number];

export type ConvergenceStatus = "ok" | "warn" | "fail";

export const MOTION_LIMITS = {
  durationSecMin: 0.1,
  durationSecMax: 5.0,
  xMin: 0,
  xMax: 1,
  yMin: -1.5,
  yMax: 2.5,
  stiffnessMin: 10,
  stiffnessMax: 2000,
  dampingMin: 1,
  dampingMax: 200,
  massMin: 0.1,
  massMax: 10,
  initialVelocityMin: -20,
  initialVelocityMax: 20,
  restitutionMin: 0.1,
  restitutionMax: 0.92,
  bounceCountMin: 1,
  bounceCountMax: 8,
  maxLabelCodePoints: 48,
  maxBezierSpeed: 1000,
  settlingBand: 0.005,
  bezierTolerance: 1e-7,
  criticalDampingEps: 1e-6,
  maxJsonBytes: 1_048_576, // 1 MiB UTF-8
  maxJsonNodes: 10_000,
  maxJsonDepth: 16,
  maxStorageBytes: 4_194_304, // 4 MiB UTF-8
  maxStorageNodes: 100_000,
  maxStorageDepth: 16,
} as const;

export const MOTION_SIMULATION_LABEL = "ローカル物理設計スタジオ（タイムライン速度カーブとは独立）";

export const POLLUTED_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "hasOwnProperty",
  "valueOf",
]);

export interface MotionCurveParams {
  readonly mode: MotionMode;
  readonly label: string;
  readonly durationSec: number;
  readonly fps: MotionFps;
  readonly komaStep: MotionKomaStep;
  // Cubic Bézier (also base curve for stepped_koma)
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  // Spring physics (m*x'' + c*x' + k*(x - 1) = 0)
  readonly stiffness: number;
  readonly damping: number;
  readonly mass: number;
  readonly initialVelocity: number;
  // Elastic bounce
  readonly restitution: number;
  readonly bounceCount: number;
}

export interface MotionPresetDefinition {
  readonly id: MotionPresetId;
  readonly name: string;
  readonly description: string;
  readonly params: MotionCurveParams;
}

export interface MotionSamplePoint {
  readonly timeSec: number;
  readonly normalizedT: number;
  readonly value: number;
  readonly velocity: number;
}

export interface MotionBakedFrame {
  readonly frame: number;
  readonly heldFrame: number;
  readonly timeSec: number;
  readonly value: number;
  readonly rawValue: number;
  readonly velocity: number;
  readonly discreteVelocity: number;
  readonly isHeldDuplicate: boolean;
}

export interface MotionMetrics {
  readonly overshootPct: number;
  readonly settlingTimeSec: number | null;
  readonly peakSpeed: number;
  readonly maxValue: number;
  readonly minValue: number;
  readonly tailWindowMax: number;
  readonly zeta: number | null;
  readonly omegaN: number | null;
  readonly springRegime: "underdamped" | "critical" | "overdamped" | null;
  readonly convergenceStatus: ConvergenceStatus;
  readonly convergenceReason: string;
  readonly totalFrames: number;
  readonly uniqueStepCount: number;
  readonly changedFrameCount: number;
  readonly continuousSampleCount: number;
}

export interface MotionEvaluationResult {
  readonly params: MotionCurveParams;
  readonly presetId: MotionPresetId | null;
  readonly continuousSamples: readonly MotionSamplePoint[];
  readonly chartSamples: readonly MotionSamplePoint[];
  readonly bakedFrames: readonly MotionBakedFrame[];
  readonly metrics: MotionMetrics;
}

export interface MotionSvgPalette {
  readonly bg: string;
  readonly surface: string;
  readonly border: string;
  readonly grid: string;
  readonly textPrimary: string;
  readonly textSecondary: string;
  readonly valueLine: string;
  readonly steppedLine: string;
  readonly speedLine: string;
  readonly targetLine: string;
  readonly settleBand: string;
  readonly overshootLine: string;
  readonly handleP1: string;
  readonly handleP2: string;
  readonly peakMarker: string;
  readonly statusOk: string;
  readonly statusWarn: string;
  readonly statusFail: string;
}

export const MOTION_SVG_DARK_PALETTE: MotionSvgPalette = {
  bg: "#141518",
  surface: "#1e2024",
  border: "#343841",
  grid: "#2b2f37",
  textPrimary: "#e6e8ec",
  textSecondary: "#b0b6c2",
  valueLine: "#4b8df8",
  steppedLine: "#6ee7b7",
  speedLine: "#ebb65a",
  targetLine: "#3fb97a",
  settleBand: "#1f3b2e",
  overshootLine: "#e05a5a",
  handleP1: "#6ba5ff",
  handleP2: "#ebb65a",
  peakMarker: "#f07171",
  statusOk: "#3fb97a",
  statusWarn: "#d9a441",
  statusFail: "#e05a5a",
};

export const MOTION_SVG_LIGHT_PALETTE: MotionSvgPalette = {
  bg: "#eef1f6",
  surface: "#ffffff",
  border: "#cbd5e1",
  grid: "#e2e8f0",
  textPrimary: "#0f172a",
  textSecondary: "#334155",
  valueLine: "#1d4ed8",
  steppedLine: "#047857",
  speedLine: "#9a3412",
  targetLine: "#065f46",
  settleBand: "#d1fae5",
  overshootLine: "#b91c1c",
  handleP1: "#1d4ed8",
  handleP2: "#9a3412",
  peakMarker: "#b91c1c",
  statusOk: "#065f46",
  statusWarn: "#92400e",
  statusFail: "#991b1b",
};

export const MOTION_MODE_LABELS: Readonly<Record<MotionMode, string>> = {
  cubic_bezier: "Cubic Bézier",
  spring_physics: "物理バネ",
  elastic_bounce: "放物線バウンド",
  stepped_koma: "コマ打ちステップ",
};

export const MOTION_PRESETS: readonly MotionPresetDefinition[] = [
  {
    id: "ae_easy_ease",
    name: "標準イージーイーズ",
    description: "定番の滑らかな加速・減速（0.33, 0, 0.67, 1）",
    params: {
      mode: "cubic_bezier",
      label: "標準イージーイーズ",
      durationSec: 1.0,
      fps: 24,
      komaStep: 1,
      x1: 0.33,
      y1: 0,
      x2: 0.67,
      y2: 1,
      stiffness: 320,
      damping: 23.25,
      mass: 1.0,
      initialVelocity: 0,
      restitution: 0.6,
      bounceCount: 4,
    },
  },
  {
    id: "snappy_ui_spring",
    name: "俊敏スプリング",
    description: "キレ良く収束する減衰比 ζ ≈ 0.65 の UI バネ",
    params: {
      mode: "spring_physics",
      label: "俊敏スプリング",
      durationSec: 1.0,
      fps: 60,
      komaStep: 1,
      x1: 0.33,
      y1: 0,
      x2: 0.67,
      y2: 1,
      stiffness: 320,
      damping: 23.25,
      mass: 1.0,
      initialVelocity: 0,
      restitution: 0.6,
      bounceCount: 4,
    },
  },
  {
    id: "bouncy_pop_overshoot",
    name: "弾むオーバーシュート",
    description: "軽快に跳ね返る減衰比 ζ ≈ 0.35 のポップ演出",
    params: {
      mode: "spring_physics",
      label: "弾むオーバーシュート",
      durationSec: 1.5,
      fps: 60,
      komaStep: 1,
      x1: 0.33,
      y1: 0,
      x2: 0.67,
      y2: 1,
      stiffness: 280,
      damping: 11.7,
      mass: 1.0,
      initialVelocity: 0,
      restitution: 0.6,
      bounceCount: 4,
    },
  },
  {
    id: "heavy_cinema_decel",
    name: "シネマ重厚減速",
    description: "初速が鋭く余韻長く減速するタイトル演出",
    params: {
      mode: "cubic_bezier",
      label: "シネマ重厚減速",
      durationSec: 1.5,
      fps: 24,
      komaStep: 1,
      x1: 0.16,
      y1: 1,
      x2: 0.3,
      y2: 1,
      stiffness: 320,
      damping: 23.25,
      mass: 1.0,
      initialVelocity: 0,
      restitution: 0.6,
      bounceCount: 4,
    },
  },
  {
    id: "anime_koma_2s_hold",
    name: "24fps・2コマ打ち",
    description: "作画リズムの階段ホールド（24fps・2コマ打ち）",
    params: {
      mode: "stepped_koma",
      label: "24fps・2コマ打ち",
      durationSec: 1.0,
      fps: 24,
      komaStep: 2,
      x1: 0.33,
      y1: 0,
      x2: 0.67,
      y2: 1,
      stiffness: 320,
      damping: 23.25,
      mass: 1.0,
      initialVelocity: 0,
      restitution: 0.6,
      bounceCount: 4,
    },
  },
  {
    id: "unstable_oscillation_warn",
    name: "過振動・未収束テスト",
    description: "低減衰（ζ ≈ 0.041）による未収束エラー検出見本",
    params: {
      mode: "spring_physics",
      label: "過振動・未収束テスト",
      durationSec: 1.0,
      fps: 60,
      komaStep: 1,
      x1: 0.33,
      y1: 0,
      x2: 0.67,
      y2: 1,
      stiffness: 600,
      damping: 2.0,
      mass: 1.0,
      initialVelocity: 0,
      restitution: 0.6,
      bounceCount: 4,
    },
  },
];

// ---------------------------------------------------------------------------
// Numeric & string primitives
// ---------------------------------------------------------------------------

export function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

export function clampFinite(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return normalizeZero(fallback);
  if (value < min) return normalizeZero(min);
  if (value > max) return normalizeZero(max);
  return normalizeZero(value);
}

export function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text).byteLength;
  }
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next < 0xdc00 || next > 0xdfff) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

export function hasForbiddenControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      code <= 0x1f ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0xfeff ||
      code === 0x2028 ||
      code === 0x2029
    ) {
      return true;
    }
  }
  return false;
}

export function validateMotionLabel(
  raw: unknown,
): { readonly ok: true; readonly value: string } | { readonly ok: false; readonly error: string } {
  if (typeof raw !== "string") {
    return { ok: false, error: "ラベルは文字列で指定してください。" };
  }
  if (hasForbiddenControlChar(raw)) {
    return { ok: false, error: "ラベルに制御文字・BOM・行区切り文字は使用できません。" };
  }
  if (hasLoneSurrogate(raw)) {
    return { ok: false, error: "ラベルに不正な文字（孤立サロゲート）は使用できません。" };
  }
  const trimmed = raw.trim();
  if (Array.from(trimmed).length > MOTION_LIMITS.maxLabelCodePoints) {
    return {
      ok: false,
      error: `ラベルは ${MOTION_LIMITS.maxLabelCodePoints} 文字以内で入力してください。`,
    };
  }
  return { ok: true, value: trimmed };
}

export function createDefaultMotionParams(): MotionCurveParams {
  return { ...MOTION_PRESETS[0].params };
}

export function cloneMotionParams(params: MotionCurveParams): MotionCurveParams {
  return {
    mode: params.mode,
    label: params.label,
    durationSec: normalizeZero(params.durationSec),
    fps: params.fps,
    komaStep: params.komaStep,
    x1: normalizeZero(params.x1),
    y1: normalizeZero(params.y1),
    x2: normalizeZero(params.x2),
    y2: normalizeZero(params.y2),
    stiffness: normalizeZero(params.stiffness),
    damping: normalizeZero(params.damping),
    mass: normalizeZero(params.mass),
    initialVelocity: normalizeZero(params.initialVelocity),
    restitution: normalizeZero(params.restitution),
    bounceCount: params.bounceCount,
  };
}

export function motionParamsEqual(a: MotionCurveParams, b: MotionCurveParams): boolean {
  return (
    a.mode === b.mode &&
    a.label === b.label &&
    Object.is(normalizeZero(a.durationSec), normalizeZero(b.durationSec)) &&
    a.fps === b.fps &&
    a.komaStep === b.komaStep &&
    Object.is(normalizeZero(a.x1), normalizeZero(b.x1)) &&
    Object.is(normalizeZero(a.y1), normalizeZero(b.y1)) &&
    Object.is(normalizeZero(a.x2), normalizeZero(b.x2)) &&
    Object.is(normalizeZero(a.y2), normalizeZero(b.y2)) &&
    Object.is(normalizeZero(a.stiffness), normalizeZero(b.stiffness)) &&
    Object.is(normalizeZero(a.damping), normalizeZero(b.damping)) &&
    Object.is(normalizeZero(a.mass), normalizeZero(b.mass)) &&
    Object.is(normalizeZero(a.initialVelocity), normalizeZero(b.initialVelocity)) &&
    Object.is(normalizeZero(a.restitution), normalizeZero(b.restitution)) &&
    a.bounceCount === b.bounceCount
  );
}

export function getMotionPreset(id: MotionPresetId): MotionPresetDefinition {
  return MOTION_PRESETS.find((p) => p.id === id) ?? MOTION_PRESETS[0];
}

export function detectMatchingPresetId(params: MotionCurveParams): MotionPresetId | null {
  const eps = 1e-6;
  for (const preset of MOTION_PRESETS) {
    const p = preset.params;
    if (p.mode !== params.mode) continue;
    if (p.fps !== params.fps || p.komaStep !== params.komaStep) continue;
    if (Math.abs(p.durationSec - params.durationSec) > eps) continue;
    if (p.mode === "cubic_bezier" || p.mode === "stepped_koma") {
      if (
        Math.abs(p.x1 - params.x1) <= eps &&
        Math.abs(p.y1 - params.y1) <= eps &&
        Math.abs(p.x2 - params.x2) <= eps &&
        Math.abs(p.y2 - params.y2) <= eps
      ) {
        return preset.id;
      }
    } else if (p.mode === "spring_physics") {
      if (
        Math.abs(p.stiffness - params.stiffness) <= eps &&
        Math.abs(p.damping - params.damping) <= eps &&
        Math.abs(p.mass - params.mass) <= eps &&
        Math.abs(p.initialVelocity - params.initialVelocity) <= eps
      ) {
        return preset.id;
      }
    } else if (p.mode === "elastic_bounce") {
      if (
        Math.abs(p.restitution - params.restitution) <= eps &&
        p.bounceCount === params.bounceCount
      ) {
        return preset.id;
      }
    }
  }
  return null;
}

const ALLOWED_PARAMS_KEYS: ReadonlySet<string> = new Set([
  "mode",
  "label",
  "durationSec",
  "fps",
  "komaStep",
  "x1",
  "y1",
  "x2",
  "y2",
  "stiffness",
  "damping",
  "mass",
  "initialVelocity",
  "restitution",
  "bounceCount",
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function checkFiniteRange(
  value: unknown,
  min: number,
  max: number,
  label: string,
  integerOnly = false,
): { readonly ok: true; readonly value: number } | { readonly ok: false; readonly error: string } {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return { ok: false, error: `${label}は有限な数値で指定してください。` };
  }
  if (integerOnly && !Number.isInteger(value)) {
    return { ok: false, error: `${label}は整数で指定してください。` };
  }
  if (value < min || value > max) {
    return { ok: false, error: `${label}は ${min}〜${max} の範囲で指定してください。` };
  }
  return { ok: true, value: normalizeZero(value) };
}

export function validateMotionParams(
  raw: unknown,
):
  | { readonly ok: true; readonly value: MotionCurveParams }
  | { readonly ok: false; readonly error: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, error: "モーション設定はオブジェクト形式である必要があります。" };
  }
  const ownKeys = Object.keys(raw);
  for (const key of ownKeys) {
    if (POLLUTED_KEYS.has(key) || key === "__quarantined" || !ALLOWED_PARAMS_KEYS.has(key)) {
      return { ok: false, error: `モーション設定に未知または不正な項目「${key}」が含まれます。` };
    }
  }
  for (const req of ALLOWED_PARAMS_KEYS) {
    if (!Object.hasOwn(raw, req)) {
      return { ok: false, error: `モーション設定の必須項目「${req}」が不足しています。` };
    }
  }

  const mode = raw.mode;
  if (typeof mode !== "string" || !(MOTION_MODES as readonly string[]).includes(mode)) {
    return { ok: false, error: "モーション方式が不正です。" };
  }

  const labelRes = validateMotionLabel(raw.label);
  if (!labelRes.ok) return labelRes;

  const durationRes = checkFiniteRange(
    raw.durationSec,
    MOTION_LIMITS.durationSecMin,
    MOTION_LIMITS.durationSecMax,
    "持続時間",
  );
  if (!durationRes.ok) return durationRes;

  if (typeof raw.fps !== "number" || !(MOTION_FPS_OPTIONS as readonly number[]).includes(raw.fps)) {
    return { ok: false, error: "フレームレートは 24 / 30 / 60 fps のいずれかを指定してください。" };
  }
  if (
    typeof raw.komaStep !== "number" ||
    !(MOTION_KOMA_STEPS as readonly number[]).includes(raw.komaStep)
  ) {
    return { ok: false, error: "コマ打ち間隔は 1 / 2 / 3 / 4 のいずれかを指定してください。" };
  }

  const x1Res = checkFiniteRange(raw.x1, MOTION_LIMITS.xMin, MOTION_LIMITS.xMax, "ベジェ P1.x");
  if (!x1Res.ok) return x1Res;
  const y1Res = checkFiniteRange(raw.y1, MOTION_LIMITS.yMin, MOTION_LIMITS.yMax, "ベジェ P1.y");
  if (!y1Res.ok) return y1Res;
  const x2Res = checkFiniteRange(raw.x2, MOTION_LIMITS.xMin, MOTION_LIMITS.xMax, "ベジェ P2.x");
  if (!x2Res.ok) return x2Res;
  const y2Res = checkFiniteRange(raw.y2, MOTION_LIMITS.yMin, MOTION_LIMITS.yMax, "ベジェ P2.y");
  if (!y2Res.ok) return y2Res;

  const stiffRes = checkFiniteRange(
    raw.stiffness,
    MOTION_LIMITS.stiffnessMin,
    MOTION_LIMITS.stiffnessMax,
    "剛性",
  );
  if (!stiffRes.ok) return stiffRes;
  const dampRes = checkFiniteRange(
    raw.damping,
    MOTION_LIMITS.dampingMin,
    MOTION_LIMITS.dampingMax,
    "減衰",
  );
  if (!dampRes.ok) return dampRes;
  const massRes = checkFiniteRange(raw.mass, MOTION_LIMITS.massMin, MOTION_LIMITS.massMax, "質量");
  if (!massRes.ok) return massRes;
  const velRes = checkFiniteRange(
    raw.initialVelocity,
    MOTION_LIMITS.initialVelocityMin,
    MOTION_LIMITS.initialVelocityMax,
    "初速度",
  );
  if (!velRes.ok) return velRes;

  const restRes = checkFiniteRange(
    raw.restitution,
    MOTION_LIMITS.restitutionMin,
    MOTION_LIMITS.restitutionMax,
    "反発係数",
  );
  if (!restRes.ok) return restRes;
  const bounceRes = checkFiniteRange(
    raw.bounceCount,
    MOTION_LIMITS.bounceCountMin,
    MOTION_LIMITS.bounceCountMax,
    "バウンド回数",
    true,
  );
  if (!bounceRes.ok) return bounceRes;

  return {
    ok: true,
    value: {
      mode: mode as MotionMode,
      label: labelRes.value,
      durationSec: durationRes.value,
      fps: raw.fps as MotionFps,
      komaStep: raw.komaStep as MotionKomaStep,
      x1: x1Res.value,
      y1: y1Res.value,
      x2: x2Res.value,
      y2: y2Res.value,
      stiffness: stiffRes.value,
      damping: dampRes.value,
      mass: massRes.value,
      initialVelocity: velRes.value,
      restitution: restRes.value,
      bounceCount: bounceRes.value,
    },
  };
}

// ---------------------------------------------------------------------------
// Physics & Curve Solvers
// ---------------------------------------------------------------------------

function cubicCoord(u: number, p1: number, p2: number): number {
  const inv = 1 - u;
  return 3 * inv * inv * u * p1 + 3 * inv * u * u * p2 + u * u * u;
}

function cubicDeriv(u: number, p1: number, p2: number): number {
  const inv = 1 - u;
  return 3 * inv * inv * p1 + 6 * inv * u * (p2 - p1) + 3 * u * u * (1 - p2);
}

/**
 * Solve x(u) = targetX for u ∈ [0, 1] using Newton-Raphson with bracketed
 * bisection fallback (max 64 iterations, tolerance < 1e-7).
 */
export function solveCubicBezierU(targetX: number, x1: number, x2: number): number {
  if (!Number.isFinite(targetX) || targetX <= 0) return 0;
  if (targetX >= 1) return 1;

  const cx1 = clampFinite(x1, 0, 1, 0.33);
  const cx2 = clampFinite(x2, 0, 1, 0.67);
  const tol = MOTION_LIMITS.bezierTolerance;

  let lo = 0;
  let hi = 1;
  let u = targetX;

  for (let i = 0; i < 12; i++) {
    const x = cubicCoord(u, cx1, cx2);
    const err = x - targetX;
    if (Math.abs(err) < tol) return clampFinite(u, 0, 1, targetX);
    if (err < 0) lo = u;
    else hi = u;

    const dx = cubicDeriv(u, cx1, cx2);
    if (Math.abs(dx) < 1e-7) break;
    const next = u - err / dx;
    if (next <= lo || next >= hi || !Number.isFinite(next)) break;
    u = next;
  }

  // Bracketed bisection fallback (guaranteed convergence, max 64 iterations)
  for (let i = 0; i < 64; i++) {
    u = 0.5 * (lo + hi);
    const x = cubicCoord(u, cx1, cx2);
    const err = x - targetX;
    if (Math.abs(err) < tol) break;
    if (err < 0) lo = u;
    else hi = u;
  }
  return clampFinite(u, 0, 1, targetX);
}

export function evaluateCubicBezier(
  tSec: number,
  durationSec: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): { readonly value: number; readonly velocity: number } {
  const T = clampFinite(
    durationSec,
    MOTION_LIMITS.durationSecMin,
    MOTION_LIMITS.durationSecMax,
    1.0,
  );
  const normT = clampFinite(tSec / T, 0, 1, 0);
  const cx1 = clampFinite(x1, 0, 1, 0.33);
  const cy1 = clampFinite(y1, MOTION_LIMITS.yMin, MOTION_LIMITS.yMax, 0);
  const cx2 = clampFinite(x2, 0, 1, 0.67);
  const cy2 = clampFinite(y2, MOTION_LIMITS.yMin, MOTION_LIMITS.yMax, 1);

  const u = solveCubicBezierU(normT, cx1, cx2);
  const value = cubicCoord(u, cy1, cy2);
  const dx = cubicDeriv(u, cx1, cx2);
  const dy = cubicDeriv(u, cy1, cy2);

  let slope: number;
  if (Math.abs(dx) < 1e-7) {
    if (Math.abs(dy) < 1e-7) {
      slope = 0;
    } else {
      slope = Math.sign(dy) * MOTION_LIMITS.maxBezierSpeed * T;
    }
  } else {
    slope = dy / dx;
  }
  const rawVel = slope / T;
  const velocity = clampFinite(
    rawVel,
    -MOTION_LIMITS.maxBezierSpeed,
    MOTION_LIMITS.maxBezierSpeed,
    0,
  );

  return {
    value: normalizeZero(Number.isFinite(value) ? value : normT),
    velocity: normalizeZero(velocity),
  };
}

export interface SpringCharacteristics {
  readonly omegaN: number;
  readonly zeta: number;
  readonly regime: "underdamped" | "critical" | "overdamped";
}

export function getSpringCharacteristics(
  stiffness: number,
  damping: number,
  mass: number,
): SpringCharacteristics {
  const k = clampFinite(stiffness, MOTION_LIMITS.stiffnessMin, MOTION_LIMITS.stiffnessMax, 320);
  const c = clampFinite(damping, MOTION_LIMITS.dampingMin, MOTION_LIMITS.dampingMax, 23.25);
  const m = clampFinite(mass, MOTION_LIMITS.massMin, MOTION_LIMITS.massMax, 1.0);
  const omegaN = Math.sqrt(k / m);
  const zeta = c / (2 * Math.sqrt(k * m));
  const eps = MOTION_LIMITS.criticalDampingEps;
  const regime =
    Math.abs(zeta - 1) <= eps ? "critical" : zeta < 1 - eps ? "underdamped" : "overdamped";
  return {
    omegaN: normalizeZero(omegaN),
    zeta: normalizeZero(zeta),
    regime,
  };
}

/**
 * Closed-form solution for m*x'' + c*x' + k*(x - 1) = 0, x(0)=0, x'(0)=v0.
 * Continuous across underdamped / critical / overdamped boundaries.
 */
export function evaluateSpringPhysics(
  tSec: number,
  stiffness: number,
  damping: number,
  mass: number,
  initialVelocity: number,
): { readonly value: number; readonly velocity: number } {
  const t = Math.max(0, Number.isFinite(tSec) ? tSec : 0);
  const { omegaN, zeta, regime } = getSpringCharacteristics(stiffness, damping, mass);
  const v0 = clampFinite(
    initialVelocity,
    MOTION_LIMITS.initialVelocityMin,
    MOTION_LIMITS.initialVelocityMax,
    0,
  );
  const x0 = -1;

  if (t === 0) {
    return { value: 0, velocity: normalizeZero(v0) };
  }

  let value: number;
  let velocity: number;

  if (regime === "underdamped") {
    const omegaD = omegaN * Math.sqrt(1 - zeta * zeta);
    const decay = Math.exp(-zeta * omegaN * t);
    const B = (v0 + zeta * omegaN * x0) / omegaD;
    const cosT = Math.cos(omegaD * t);
    const sinT = Math.sin(omegaD * t);
    value = 1 + decay * (x0 * cosT + B * sinT);
    velocity =
      decay * ((B * omegaD - zeta * omegaN * x0) * cosT - (x0 * omegaD + zeta * omegaN * B) * sinT);
  } else if (regime === "critical") {
    const decay = Math.exp(-omegaN * t);
    const B = v0 + omegaN * x0;
    value = 1 + decay * (x0 + B * t);
    velocity = decay * (B - omegaN * (x0 + B * t));
  } else {
    const s = Math.sqrt(zeta * zeta - 1);
    const r1 = -omegaN * (zeta - s);
    const r2 = -omegaN * (zeta + s);
    const denom = r1 - r2;
    const c1 = (v0 - r2 * x0) / denom;
    const c2 = x0 - c1;
    const e1 = Math.exp(r1 * t);
    const e2 = Math.exp(r2 * t);
    value = 1 + c1 * e1 + c2 * e2;
    velocity = c1 * r1 * e1 + c2 * r2 * e2;
  }

  return {
    value: normalizeZero(Number.isFinite(value) ? value : 1),
    velocity: normalizeZero(Number.isFinite(velocity) ? velocity : 0),
  };
}

export interface ElasticBounceLayout {
  readonly totalWeight: number;
  readonly knots: readonly number[]; // normalized t ∈ [0, 1] for impact and peak points
  readonly segmentStarts: readonly number[]; // tau start for rebound j=1..N
}

export function getElasticBounceLayout(
  restitution: number,
  bounceCount: number,
): ElasticBounceLayout {
  const e = clampFinite(
    restitution,
    MOTION_LIMITS.restitutionMin,
    MOTION_LIMITS.restitutionMax,
    0.6,
  );
  const N = Math.round(
    clampFinite(bounceCount, MOTION_LIMITS.bounceCountMin, MOTION_LIMITS.bounceCountMax, 4),
  );
  const segmentStarts: number[] = [];
  let cursor = 1;
  for (let j = 1; j <= N; j++) {
    segmentStarts.push(cursor);
    cursor += 2 * e ** j;
  }
  const totalWeight = cursor;
  const knots: number[] = [0, 1 / totalWeight];
  for (let j = 1; j <= N; j++) {
    const s = segmentStarts[j - 1];
    const ej = e ** j;
    knots.push((s + ej) / totalWeight); // peak
    knots.push(Math.min(1, (s + 2 * ej) / totalWeight)); // impact
  }
  return { totalWeight, knots, segmentStarts };
}

/**
 * Closed-form parabolic gravity bounce curve.
 * Position x(t) is continuous on [0, T] with x(0)=0, x(T)=1, x(t)∈[0,1].
 * At impact knots velocity reverses sign and scales by e (right-hand derivative used).
 */
export function evaluateElasticBounce(
  tSec: number,
  durationSec: number,
  restitution: number,
  bounceCount: number,
): { readonly value: number; readonly velocity: number } {
  const T = clampFinite(
    durationSec,
    MOTION_LIMITS.durationSecMin,
    MOTION_LIMITS.durationSecMax,
    1.0,
  );
  if (!Number.isFinite(tSec) || tSec <= 0) return { value: 0, velocity: 0 };
  if (tSec >= T) return { value: 1, velocity: 0 };

  const e = clampFinite(
    restitution,
    MOTION_LIMITS.restitutionMin,
    MOTION_LIMITS.restitutionMax,
    0.6,
  );
  const N = Math.round(
    clampFinite(bounceCount, MOTION_LIMITS.bounceCountMin, MOTION_LIMITS.bounceCountMax, 4),
  );
  const { totalWeight, segmentStarts } = getElasticBounceLayout(e, N);
  const tau = (tSec / T) * totalWeight;

  if (tau < 1) {
    const value = tau * tau;
    const velocity = (2 * tau * totalWeight) / T;
    return { value: normalizeZero(value), velocity: normalizeZero(velocity) };
  }

  for (let j = 1; j <= N; j++) {
    const s = segmentStarts[j - 1];
    const ej = e ** j;
    const width = 2 * ej;
    const end = s + width;
    if (tau < end || j === N) {
      const p = clampFinite((tau - s) / ej, 0, 2, 0);
      const height = ej * ej;
      const value = 1 - height * p * (2 - p);
      // Right-hand derivative within segment j: d/dt [1 - e^(2j)*p*(2-p)] = -2*e^j*(1-p)*W/T
      const velocity = (-2 * ej * (1 - p) * totalWeight) / T;
      return {
        value: normalizeZero(clampFinite(value, 0, 1, 1)),
        velocity: normalizeZero(Number.isFinite(velocity) ? velocity : 0),
      };
    }
  }

  return { value: 1, velocity: 0 };
}

export function evaluateContinuousAt(
  params: MotionCurveParams,
  tSec: number,
): { readonly value: number; readonly velocity: number } {
  const T = params.durationSec;
  if (params.mode === "spring_physics") {
    return evaluateSpringPhysics(
      tSec,
      params.stiffness,
      params.damping,
      params.mass,
      params.initialVelocity,
    );
  }
  if (params.mode === "elastic_bounce") {
    return evaluateElasticBounce(tSec, T, params.restitution, params.bounceCount);
  }
  // Both cubic_bezier and stepped_koma share the cubic Bézier base curve
  return evaluateCubicBezier(tSec, T, params.x1, params.y1, params.x2, params.y2);
}

export function evaluateMotionCurve(rawParams: MotionCurveParams): MotionEvaluationResult {
  const params = cloneMotionParams(rawParams);
  const T = params.durationSec;
  const spring =
    params.mode === "spring_physics"
      ? getSpringCharacteristics(params.stiffness, params.damping, params.mass)
      : null;

  // Adaptive dense sampling (prevents aliasing on high-stiffness, light-mass, long-duration springs)
  const naturalCycles = spring ? (T * spring.omegaN) / (2 * Math.PI) : 0;
  const baseSampleCount = Math.min(
    8192,
    Math.max(512, Math.ceil(Math.max(T * 240, naturalCycles * 64))),
  );

  const times: number[] = [];
  for (let i = 0; i <= baseSampleCount; i++) {
    times.push((i / baseSampleCount) * T);
  }
  if (params.mode === "elastic_bounce") {
    const layout = getElasticBounceLayout(params.restitution, params.bounceCount);
    for (const knotNorm of layout.knots) {
      times.push(knotNorm * T);
    }
    times.sort((a, b) => a - b);
  }

  // Deduplicate nearly identical times (keep exact knot right-hand eval)
  const uniqueTimes: number[] = [];
  for (let i = 0; i < times.length; i++) {
    const t = times[i];
    if (uniqueTimes.length === 0 || t - uniqueTimes[uniqueTimes.length - 1] > 1e-11) {
      uniqueTimes.push(t);
    }
  }

  const continuousSamples: MotionSamplePoint[] = [];
  let maxValue = -Infinity;
  let minValue = Infinity;
  let peakSpeed = 0;
  const tailStart = 0.9 * T;
  let tailWindowMax = 0;

  for (let i = 0; i < uniqueTimes.length; i++) {
    const t = uniqueTimes[i];
    const evalPt = evaluateContinuousAt(params, t);
    const sample: MotionSamplePoint = {
      timeSec: normalizeZero(t),
      normalizedT: normalizeZero(T > 0 ? t / T : 0),
      value: evalPt.value,
      velocity: evalPt.velocity,
    };
    continuousSamples.push(sample);
    if (sample.value > maxValue) maxValue = sample.value;
    if (sample.value < minValue) minValue = sample.value;
    const absVel = Math.abs(sample.velocity);
    if (absVel > peakSpeed) peakSpeed = absVel;
    if (t >= tailStart - 1e-12) {
      const dev = Math.abs(sample.value - 1);
      if (dev > tailWindowMax) tailWindowMax = dev;
    }
  }

  // Settling time: earliest time after which ALL continuous samples stay within ±0.5% of 1.0
  let settlingTimeSec: number | null = null;
  const lastSample = continuousSamples[continuousSamples.length - 1];
  if (lastSample && Math.abs(lastSample.value - 1) <= MOTION_LIMITS.settlingBand) {
    let idx = continuousSamples.length - 1;
    while (
      idx > 0 &&
      Math.abs(continuousSamples[idx - 1].value - 1) <= MOTION_LIMITS.settlingBand
    ) {
      idx -= 1;
    }
    settlingTimeSec = normalizeZero(continuousSamples[idx].timeSec);
  }

  // Overshoot % (continuous base curve)
  const overshootPct = normalizeZero(Math.max(0, (maxValue - 1) * 100));

  // Unambiguous convergence status
  let convergenceStatus: ConvergenceStatus;
  let convergenceReason: string;
  if (
    settlingTimeSec === null &&
    (tailWindowMax > 0.05 || (spring !== null && spring.zeta < 0.15))
  ) {
    convergenceStatus = "fail";
    convergenceReason =
      spring !== null && spring.zeta < 0.15
        ? `低減衰（ζ=${spring.zeta.toFixed(3)} < 0.15）により持続時間内に未収束です。`
        : `末尾 10% 区間の偏差 ${tailWindowMax.toFixed(3)} が 0.05 を超え未収束です。`;
  } else if (settlingTimeSec === null || overshootPct > 35) {
    convergenceStatus = "warn";
    convergenceReason =
      settlingTimeSec === null
        ? "持続時間内に整定帯（±0.5%）へ収束しきっていません。"
        : `オーバーシュート率 ${overshootPct.toFixed(1)}% が 35% を超えています。`;
  } else {
    convergenceStatus = "ok";
    convergenceReason = `整定時間 ${settlingTimeSec.toFixed(3)}s で目標 1.0（±0.5%）へ収束しています。`;
  }

  // Downsampled chart samples for SVG rendering (always <= 256 points)
  const chartTarget = Math.min(continuousSamples.length, 240);
  const chartSamples: MotionSamplePoint[] = [];
  if (continuousSamples.length <= chartTarget) {
    chartSamples.push(...continuousSamples);
  } else {
    for (let i = 0; i < chartTarget; i++) {
      const idx = Math.round((i / (chartTarget - 1)) * (continuousSamples.length - 1));
      chartSamples.push(continuousSamples[idx]);
    }
  }

  // Frame bake with anime koma quantization (1s / 2s / 3s / 4s)
  const maxFrameIndex = Math.max(1, Math.round(T * params.fps));
  const bakedFrames: MotionBakedFrame[] = [];
  let uniqueStepCount = 0;
  let changedFrameCount = 0;
  let prevVal: number | null = null;

  for (let f = 0; f <= maxFrameIndex; f++) {
    const tSec = Math.min(T, f / params.fps);
    const heldFrame = Math.floor(f / params.komaStep) * params.komaStep;
    const heldTSec = Math.min(T, heldFrame / params.fps);
    const rawEval = evaluateContinuousAt(params, tSec);
    const heldEval = heldFrame === f ? rawEval : evaluateContinuousAt(params, heldTSec);
    const isDuplicate = prevVal !== null && Math.abs(heldEval.value - prevVal) <= 1e-9;
    const discreteVelocity =
      prevVal === null ? 0 : normalizeZero((heldEval.value - prevVal) * params.fps);

    if (prevVal === null) {
      uniqueStepCount = 1;
    } else if (!isDuplicate) {
      uniqueStepCount += 1;
      changedFrameCount += 1;
    }

    bakedFrames.push({
      frame: f,
      heldFrame,
      timeSec: normalizeZero(tSec),
      value: heldEval.value,
      rawValue: rawEval.value,
      velocity: heldEval.velocity,
      discreteVelocity,
      isHeldDuplicate: isDuplicate,
    });
    prevVal = heldEval.value;
  }

  const metrics: MotionMetrics = {
    overshootPct,
    settlingTimeSec,
    peakSpeed: normalizeZero(peakSpeed),
    maxValue: normalizeZero(Number.isFinite(maxValue) ? maxValue : 1),
    minValue: normalizeZero(Number.isFinite(minValue) ? minValue : 0),
    tailWindowMax: normalizeZero(tailWindowMax),
    zeta: spring ? spring.zeta : null,
    omegaN: spring ? spring.omegaN : null,
    springRegime: spring ? spring.regime : null,
    convergenceStatus,
    convergenceReason,
    totalFrames: bakedFrames.length,
    uniqueStepCount,
    changedFrameCount,
    continuousSampleCount: continuousSamples.length,
  };

  return {
    params,
    presetId: detectMatchingPresetId(params),
    continuousSamples,
    chartSamples,
    bakedFrames,
    metrics,
  };
}

// ---------------------------------------------------------------------------
// Strict O(N) iterative JSON scanner (no stack overflow, pre-JSON.parse guard)
// ---------------------------------------------------------------------------

export interface StrictJsonScanLimits {
  readonly maxBytes: number;
  readonly maxNodes: number;
  readonly maxDepth: number;
}

export type StrictJsonScanResult =
  | {
      readonly ok: true;
      readonly text: string;
      readonly nodeCount: number;
      readonly maxDepth: number;
    }
  | { readonly ok: false; readonly error: string };

const DEFAULT_PACK_SCAN_LIMITS: StrictJsonScanLimits = {
  maxBytes: MOTION_LIMITS.maxJsonBytes,
  maxNodes: MOTION_LIMITS.maxJsonNodes,
  maxDepth: MOTION_LIMITS.maxJsonDepth,
};

const STORAGE_SCAN_LIMITS: StrictJsonScanLimits = {
  maxBytes: MOTION_LIMITS.maxStorageBytes,
  maxNodes: MOTION_LIMITS.maxStorageNodes,
  maxDepth: MOTION_LIMITS.maxStorageDepth,
};

export function getPackJsonScanLimits(): StrictJsonScanLimits {
  return DEFAULT_PACK_SCAN_LIMITS;
}

export function getStorageJsonScanLimits(): StrictJsonScanLimits {
  return STORAGE_SCAN_LIMITS;
}

function isHexDigit(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x46) ||
    (code >= 0x61 && code <= 0x66)
  );
}

function isJsonWs(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
}

function parseHex4(src: string, start: number): number | null {
  if (start + 4 > src.length) return null;
  let val = 0;
  for (let i = 0; i < 4; i++) {
    const c = src.charCodeAt(start + i);
    if (!isHexDigit(c)) return null;
    val = (val << 4) | (c <= 0x39 ? c - 0x30 : (c | 0x20) - 0x57);
  }
  return val;
}

/**
 * Iterative strict JSON scanner enforcing:
 * - UTF-8 byte cap BEFORE single leading BOM strip
 * - Rejects BOM-only, double BOM, and internal BOM
 * - Rejects depth > maxDepth immediately on push (including unclosed "[".repeat(17))
 * - Rejects nodes > maxNodes
 * - Rejects short escapes in object keys (\b, \f, \n, \r, \t) and \b / \f in string values
 * - Rejects control chars (0x00..0x1F, 0x7F..0x9F, 0xFEFF, U+2028, U+2029) & lone surrogates
 * - Rejects duplicate decoded keys, 6 polluted keys, and __quarantined (even \uXXXX escaped)
 * - Rejects numeric overflow (1e309 / -1e309), non-zero underflow to 0 (1e-309), leading zeros, trailing commas, trailing garbage
 */
export function scanStrictJson(
  rawInput: unknown,
  limits: StrictJsonScanLimits = DEFAULT_PACK_SCAN_LIMITS,
): StrictJsonScanResult {
  if (typeof rawInput !== "string") {
    return { ok: false, error: "JSON 入力は文字列である必要があります。" };
  }
  // Check UTF-8 byte length BEFORE BOM stripping
  const byteLen = utf8ByteLength(rawInput);
  if (byteLen === 0) {
    return { ok: false, error: "JSON 入力が空です。" };
  }
  if (byteLen > limits.maxBytes) {
    return {
      ok: false,
      error: `JSON サイズ（${byteLen} B）が上限（${limits.maxBytes} B）を超えています。`,
    };
  }

  let src = rawInput;
  if (src.charCodeAt(0) === 0xfeff) {
    if (src.length === 1) {
      return { ok: false, error: "BOM のみの JSON 入力は受理できません。" };
    }
    if (src.charCodeAt(1) === 0xfeff) {
      return { ok: false, error: "二重 BOM を含む JSON 入力は受理できません。" };
    }
    src = src.slice(1);
  }

  const len = src.length;
  let pos = 0;
  let nodeCount = 0;
  let maxDepthSeen = 0;

  interface Frame {
    kind: "obj" | "arr";
    expect: "keyOrEnd" | "colon" | "value" | "commaOrEnd" | "valOrEnd";
    keys: Set<string> | null;
  }
  const stack: Frame[] = [];

  const skipWs = (): void => {
    while (pos < len && isJsonWs(src.charCodeAt(pos))) pos += 1;
  };

  const countNode = (): string | null => {
    nodeCount += 1;
    if (nodeCount > limits.maxNodes) {
      return `JSON ノード数が上限（${limits.maxNodes}）を超えています。`;
    }
    return null;
  };

  const readString = (
    isKey: boolean,
  ): { ok: true; value: string } | { ok: false; error: string } => {
    if (src.charCodeAt(pos) !== 0x22) {
      return { ok: false, error: "文字列の開始引用符が不正です。" };
    }
    pos += 1;
    let out = "";
    let chunkStart = pos;
    while (pos < len) {
      const code = src.charCodeAt(pos);
      if (code === 0x22) {
        if (pos > chunkStart) out += src.slice(chunkStart, pos);
        pos += 1;
        return { ok: true, value: out };
      }
      if (code === 0x5c) {
        if (pos > chunkStart) out += src.slice(chunkStart, pos);
        pos += 1;
        if (pos >= len) return { ok: false, error: "文字列末尾のエスケープが未完結です。" };
        const esc = src.charCodeAt(pos);
        if (esc === 0x22) {
          out += '"';
          pos += 1;
        } else if (esc === 0x5c) {
          out += "\\";
          pos += 1;
        } else if (esc === 0x2f) {
          out += "/";
          pos += 1;
        } else if (esc === 0x62) {
          // \b forbidden in both keys and values
          return { ok: false, error: "JSON 内の \\b エスケープは禁止されています。" };
        } else if (esc === 0x66) {
          // \f forbidden in both keys and values
          return { ok: false, error: "JSON 内の \\f エスケープは禁止されています。" };
        } else if (esc === 0x6e || esc === 0x72 || esc === 0x74) {
          if (isKey) {
            return {
              ok: false,
              error: "オブジェクトキー内の短縮制御エスケープは禁止されています。",
            };
          }
          out += esc === 0x6e ? "\n" : esc === 0x72 ? "\r" : "\t";
          pos += 1;
        } else if (esc === 0x75) {
          const cp = parseHex4(src, pos + 1);
          if (cp === null) {
            return { ok: false, error: "不正な \\uXXXX エスケープが含まれています。" };
          }
          pos += 5;
          if (
            cp <= 0x1f ||
            (cp >= 0x7f && cp <= 0x9f) ||
            cp === 0xfeff ||
            cp === 0x2028 ||
            cp === 0x2029
          ) {
            return {
              ok: false,
              error: "JSON 内に禁止された制御文字または BOM エスケープが含まれています。",
            };
          }
          if (cp >= 0xd800 && cp <= 0xdbff) {
            if (pos + 6 > len || src.charCodeAt(pos) !== 0x5c || src.charCodeAt(pos + 1) !== 0x75) {
              return { ok: false, error: "孤立上位サロゲートが含まれています。" };
            }
            const low = parseHex4(src, pos + 2);
            if (low === null || low < 0xdc00 || low > 0xdfff) {
              return { ok: false, error: "不正なサロゲートペアが含まれています。" };
            }
            pos += 6;
            out += String.fromCharCode(cp, low);
          } else if (cp >= 0xdc00 && cp <= 0xdfff) {
            return { ok: false, error: "孤立下位サロゲートが含まれています。" };
          } else {
            out += String.fromCharCode(cp);
          }
        } else {
          return { ok: false, error: "不正な JSON エスケープ文字が含まれています。" };
        }
        chunkStart = pos;
        continue;
      }
      // Raw character checks
      if (
        code <= 0x1f ||
        (code >= 0x7f && code <= 0x9f) ||
        code === 0xfeff ||
        code === 0x2028 ||
        code === 0x2029
      ) {
        return {
          ok: false,
          error: "JSON 文字列内に禁止された制御文字または BOM が含まれています。",
        };
      }
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = pos + 1 < len ? src.charCodeAt(pos + 1) : 0;
        if (next < 0xdc00 || next > 0xdfff) {
          return { ok: false, error: "JSON 文字列内に孤立サロゲートが含まれています。" };
        }
        pos += 2;
        continue;
      }
      if (code >= 0xdc00 && code <= 0xdfff) {
        return { ok: false, error: "JSON 文字列内に孤立サロゲートが含まれています。" };
      }
      pos += 1;
    }
    return { ok: false, error: "JSON 文字列が閉じられていません。" };
  };

  const readNumber = (): string | null => {
    const start = pos;
    if (src.charCodeAt(pos) === 0x2d) pos += 1;
    if (pos >= len) return "数値が途中で終了しています。";
    const first = src.charCodeAt(pos);
    if (first === 0x30) {
      pos += 1;
      if (pos < len) {
        const next = src.charCodeAt(pos);
        if (next >= 0x30 && next <= 0x39) {
          return "先頭ゼロを持つ数値は許可されていません。";
        }
      }
    } else if (first >= 0x31 && first <= 0x39) {
      while (pos < len) {
        const c = src.charCodeAt(pos);
        if (c >= 0x30 && c <= 0x39) pos += 1;
        else break;
      }
    } else {
      return "不正な数値形式です。";
    }
    if (pos < len && src.charCodeAt(pos) === 0x2e) {
      pos += 1;
      if (pos >= len || src.charCodeAt(pos) < 0x30 || src.charCodeAt(pos) > 0x39) {
        return "小数点以降に数字がありません。";
      }
      while (pos < len && src.charCodeAt(pos) >= 0x30 && src.charCodeAt(pos) <= 0x39) pos += 1;
    }
    if (pos < len && (src.charCodeAt(pos) === 0x65 || src.charCodeAt(pos) === 0x45)) {
      pos += 1;
      if (pos < len && (src.charCodeAt(pos) === 0x2b || src.charCodeAt(pos) === 0x2d)) pos += 1;
      if (pos >= len || src.charCodeAt(pos) < 0x30 || src.charCodeAt(pos) > 0x39) {
        return "指数部に数字がありません。";
      }
      while (pos < len && src.charCodeAt(pos) >= 0x30 && src.charCodeAt(pos) <= 0x39) pos += 1;
    }
    const token = src.slice(start, pos);
    const num = Number(token);
    if (!Number.isFinite(num)) {
      return `数値「${token}」が表現可能範囲を超えています（オーバーフロー）。`;
    }
    // Reject non-zero mantissa underflowing to 0 (e.g. 1e-309 / 1e-400)
    if (num === 0 && !/^-?0(?:\.0+)?(?:[eE][+-]?\d+)?$/.test(token)) {
      return `数値「${token}」がアンダーフローしています。`;
    }
    return null;
  };

  let state: "expectValue" | "afterValue" = "expectValue";

  while (true) {
    skipWs();
    if (state === "expectValue") {
      if (pos >= len) return { ok: false, error: "JSON 値が予期せず終了しました。" };
      const ch = src.charCodeAt(pos);
      if (ch === 0x7b) {
        const nodeErr = countNode();
        if (nodeErr) return { ok: false, error: nodeErr };
        if (stack.length + 1 > limits.maxDepth) {
          return {
            ok: false,
            error: `JSON のネスト深さが上限（${limits.maxDepth}）を超えています。`,
          };
        }
        pos += 1;
        stack.push({ kind: "obj", expect: "keyOrEnd", keys: new Set<string>() });
        if (stack.length > maxDepthSeen) maxDepthSeen = stack.length;
        skipWs();
        if (pos < len && src.charCodeAt(pos) === 0x7d) {
          pos += 1;
          stack.pop();
          state = "afterValue";
        } else {
          // Read first key
          const keyRes = readString(true);
          if (!keyRes.ok) return keyRes;
          if (POLLUTED_KEYS.has(keyRes.value) || keyRes.value === "__quarantined") {
            return {
              ok: false,
              error: `禁止されたオブジェクトキー「${keyRes.value}」が含まれています。`,
            };
          }
          const top = stack[stack.length - 1];
          top.keys?.add(keyRes.value);
          skipWs();
          if (pos >= len || src.charCodeAt(pos) !== 0x3a) {
            return { ok: false, error: "オブジェクトキーの後に ':' がありません。" };
          }
          pos += 1;
          top.expect = "commaOrEnd";
          state = "expectValue";
        }
      } else if (ch === 0x5b) {
        const nodeErr = countNode();
        if (nodeErr) return { ok: false, error: nodeErr };
        if (stack.length + 1 > limits.maxDepth) {
          return {
            ok: false,
            error: `JSON のネスト深さが上限（${limits.maxDepth}）を超えています。`,
          };
        }
        pos += 1;
        stack.push({ kind: "arr", expect: "valOrEnd", keys: null });
        if (stack.length > maxDepthSeen) maxDepthSeen = stack.length;
        skipWs();
        if (pos < len && src.charCodeAt(pos) === 0x5d) {
          pos += 1;
          stack.pop();
          state = "afterValue";
        } else {
          stack[stack.length - 1].expect = "commaOrEnd";
          state = "expectValue";
        }
      } else if (ch === 0x22) {
        const nodeErr = countNode();
        if (nodeErr) return { ok: false, error: nodeErr };
        const strRes = readString(false);
        if (!strRes.ok) return strRes;
        state = "afterValue";
      } else if (ch === 0x2d || (ch >= 0x30 && ch <= 0x39)) {
        const nodeErr = countNode();
        if (nodeErr) return { ok: false, error: nodeErr };
        const numErr = readNumber();
        if (numErr) return { ok: false, error: numErr };
        state = "afterValue";
      } else if (ch === 0x74 && src.startsWith("true", pos)) {
        const nodeErr = countNode();
        if (nodeErr) return { ok: false, error: nodeErr };
        pos += 4;
        state = "afterValue";
      } else if (ch === 0x66 && src.startsWith("false", pos)) {
        const nodeErr = countNode();
        if (nodeErr) return { ok: false, error: nodeErr };
        pos += 5;
        state = "afterValue";
      } else if (ch === 0x6e && src.startsWith("null", pos)) {
        const nodeErr = countNode();
        if (nodeErr) return { ok: false, error: nodeErr };
        pos += 4;
        state = "afterValue";
      } else {
        return { ok: false, error: "不正な JSON トークンが含まれています。" };
      }
    } else {
      // afterValue
      if (stack.length === 0) {
        skipWs();
        if (pos !== len) {
          return { ok: false, error: "JSON 末尾に不要なゴミデータが存在します。" };
        }
        return { ok: true, text: src, nodeCount, maxDepth: maxDepthSeen };
      }
      const top = stack[stack.length - 1];
      if (pos >= len) {
        return { ok: false, error: "JSON の括弧が閉じられていません。" };
      }
      const ch = src.charCodeAt(pos);
      if (top.kind === "arr") {
        if (ch === 0x5d) {
          pos += 1;
          stack.pop();
          state = "afterValue";
        } else if (ch === 0x2c) {
          pos += 1;
          skipWs();
          if (pos >= len || src.charCodeAt(pos) === 0x5d) {
            return { ok: false, error: "配列末尾のカンマは許可されていません。" };
          }
          state = "expectValue";
        } else {
          return { ok: false, error: "配列要素間に ',' または ']' がありません。" };
        }
      } else {
        if (ch === 0x7d) {
          pos += 1;
          stack.pop();
          state = "afterValue";
        } else if (ch === 0x2c) {
          pos += 1;
          skipWs();
          if (pos >= len || src.charCodeAt(pos) === 0x7d) {
            return { ok: false, error: "オブジェクト末尾のカンマは許可されていません。" };
          }
          const keyRes = readString(true);
          if (!keyRes.ok) return keyRes;
          if (POLLUTED_KEYS.has(keyRes.value) || keyRes.value === "__quarantined") {
            return {
              ok: false,
              error: `禁止されたオブジェクトキー「${keyRes.value}」が含まれています。`,
            };
          }
          if (top.keys?.has(keyRes.value)) {
            return {
              ok: false,
              error: `重複したオブジェクトキー「${keyRes.value}」が含まれています。`,
            };
          }
          top.keys?.add(keyRes.value);
          skipWs();
          if (pos >= len || src.charCodeAt(pos) !== 0x3a) {
            return { ok: false, error: "オブジェクトキーの後に ':' がありません。" };
          }
          pos += 1;
          state = "expectValue";
        } else {
          return { ok: false, error: "オブジェクト要素間に ',' または '}' がありません。" };
        }
      }
    }
  }
}

function normalizeMinusZeroDeep(value: unknown): unknown {
  if (typeof value === "number") return normalizeZero(value);
  if (Array.isArray(value)) return value.map(normalizeMinusZeroDeep);
  if (typeof value === "object" && value !== null) {
    const out = Object.create(null) as Record<string, unknown>;
    for (const k of Object.keys(value)) {
      if (POLLUTED_KEYS.has(k) || k === "__quarantined") continue;
      out[k] = normalizeMinusZeroDeep((value as Record<string, unknown>)[k]);
    }
    return out;
  }
  return value;
}

export function parseStrictJsonObject(
  rawInput: unknown,
  limits: StrictJsonScanLimits = DEFAULT_PACK_SCAN_LIMITS,
): { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly error: string } {
  const scan = scanStrictJson(rawInput, limits);
  if (!scan.ok) return scan;
  try {
    const parsed = JSON.parse(scan.text) as unknown;
    return { ok: true, value: normalizeMinusZeroDeep(parsed) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "JSON 解析に失敗しました。" };
  }
}

// ---------------------------------------------------------------------------
// Export Sanitizers (JSON / CSV / Markdown / SVG)
// ---------------------------------------------------------------------------

export const MOTION_PACK_FORMAT = "shitateya-motion-curve-spring-pack" as const;
export const MOTION_PACK_VERSION = 1 as const;

const ALLOWED_PACK_KEYS: ReadonlySet<string> = new Set([
  "format",
  "version",
  "notice",
  "scopeKey",
  "exportedAt",
  "params",
]);

/**
 * Single-pass path scrubber:
 * - Preserves leading http:// or https:// URLs intact
 * - Strips file://... (including hostnames), /Users/..., /home/..., and [A-Za-z]:\... or [A-Za-z]:/...
 * - Preserves versions and ratios like v1.0 and 1/2
 */
const SINGLE_PASS_PATH_SCRUB_RE =
  /(https?:\/\/[^\s"'<>|]+)|(?:file:\/\/[^\s"'<>|]*|(?:^|(?<=[\s"'<>|,;:]))(?:\/(?:Users|home)\/[^\s"'<>|]+|[A-Za-z]:[\\/][^\s"'<>|]*))/gi;

export function scrubLocalPathsSinglePass(text: string): string {
  return text.replace(SINGLE_PASS_PATH_SCRUB_RE, (_match, httpUrl: string | undefined) => {
    if (httpUrl) return httpUrl;
    return "[path-redacted]";
  });
}

// Pure negative number check (rejects "-1+1", "-cmd", " -1")
const PURE_NEGATIVE_NUMBER_RE = /^-(?:\d+(?:\.\d+)?|\.\d+)$/;

// Invisible/space prefix chars skipped for CSV formula detection — deliberately EXCLUDES \t, \r, \n!
function isCsvInvisibleSkipChar(c: number): boolean {
  return (
    c === 0x0020 ||
    c === 0x00a0 ||
    c === 0x00ad ||
    c === 0x034f ||
    c === 0x1680 ||
    c === 0x180e ||
    (c >= 0x2000 && c <= 0x200f) ||
    (c >= 0x2028 && c <= 0x202f) ||
    (c >= 0x205f && c <= 0x206f) ||
    c === 0x3000 ||
    c === 0xfeff
  );
}

function isCsvFormulaTrigger(char: string): boolean {
  return (
    char === "=" ||
    char === "+" ||
    char === "-" ||
    char === "@" ||
    char === "\t" ||
    char === "\r" ||
    char === "\n"
  );
}

export function sanitizeCsvCell(raw: unknown): string {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? String(normalizeZero(raw)) : "—";
  }
  const str = typeof raw === "string" ? raw : String(raw ?? "");
  // Remove embedded BOMs and scrub local paths in single pass
  const cleaned = scrubLocalPathsSinglePass(str.replace(/\ufeff/g, ""));

  // Check formula injection skipping invisible chars (NEVER skipping \t, \r, \n)
  let firstMeaningfulIdx = 0;
  while (
    firstMeaningfulIdx < cleaned.length &&
    isCsvInvisibleSkipChar(cleaned.charCodeAt(firstMeaningfulIdx))
  ) {
    firstMeaningfulIdx += 1;
  }
  let safe = cleaned;
  if (firstMeaningfulIdx < cleaned.length) {
    const ch = cleaned[firstMeaningfulIdx];
    const isPureNegative = firstMeaningfulIdx === 0 && PURE_NEGATIVE_NUMBER_RE.test(cleaned);
    if (isCsvFormulaTrigger(ch) && !isPureNegative) {
      safe = `'${cleaned}`;
    }
  }
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

const NAMED_HTML_ENTITIES: Readonly<Record<string, string>> = Object.freeze({
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  colon: ":",
  tab: "\t",
  newline: "\n",
  nbsp: "\u00a0",
  sol: "/",
  lpar: "(",
  rpar: ")",
});

const MD_DANGEROUS_SCHEME_RE = /(?:javascript|vbscript|data|file)\s*:/i;

function stripMdInvisibleChars(text: string): string {
  let out = "";
  let chunkStart = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    const invisible =
      c <= 0x1f ||
      (c >= 0x7f && c <= 0x9f) ||
      c === 0x00ad ||
      c === 0x034f ||
      c === 0x1680 ||
      c === 0x180e ||
      (c >= 0x200b && c <= 0x200f) ||
      (c >= 0x2028 && c <= 0x202f) ||
      c === 0x205f ||
      (c >= 0x2060 && c <= 0x2069) ||
      c === 0x3000 ||
      c === 0xfeff;
    if (invisible) {
      if (i > chunkStart) out += text.slice(chunkStart, i);
      chunkStart = i + 1;
    }
  }
  if (chunkStart === 0) return text;
  if (chunkStart < text.length) out += text.slice(chunkStart);
  return out;
}

function stripXmlUnsafeChars(text: string): string {
  let out = "";
  let chunkStart = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    const isCtrl =
      c <= 0x08 ||
      c === 0x0b ||
      c === 0x0c ||
      (c >= 0x0e && c <= 0x1f) ||
      (c >= 0x7f && c <= 0x9f) ||
      c === 0xfeff;
    let isLone = false;
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1;
        continue;
      }
      isLone = true;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      isLone = true;
    }
    if (isCtrl || isLone) {
      if (i > chunkStart) out += text.slice(chunkStart, i);
      chunkStart = i + 1;
    }
  }
  if (chunkStart === 0) return text;
  if (chunkStart < text.length) out += text.slice(chunkStart);
  return out;
}

function decodeHtmlEntitiesOnce(input: string): {
  readonly text: string;
  readonly hadSurrogateOrControl: boolean;
} {
  let hadSurrogateOrControl = false;
  const text = input.replace(
    /&(?:#x([0-9a-fA-F]+)|#(\d+)|([a-zA-Z]+));?/g,
    (full, hexStr: string | undefined, decStr: string | undefined, name: string | undefined) => {
      if (hexStr !== undefined || decStr !== undefined) {
        const cp =
          hexStr !== undefined ? Number.parseInt(hexStr, 16) : Number.parseInt(decStr ?? "0", 10);
        if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff) {
          hadSurrogateOrControl = true;
          return "";
        }
        if (
          cp <= 0x1f ||
          (cp >= 0x7f && cp <= 0x9f) ||
          cp === 0xfeff ||
          (cp >= 0xd800 && cp <= 0xdfff)
        ) {
          hadSurrogateOrControl = true;
          return "";
        }
        return String.fromCodePoint(cp);
      }
      if (name !== undefined) {
        const key = name.toLowerCase();
        if (Object.hasOwn(NAMED_HTML_ENTITIES, key)) {
          const decoded = NAMED_HTML_ENTITIES[key];
          if (decoded === "\t" || decoded === "\n") {
            hadSurrogateOrControl = true;
          }
          return decoded;
        }
      }
      return full;
    },
  );
  return { text, hadSurrogateOrControl };
}

export function sanitizeMarkdownCell(
  raw: unknown,
): { readonly ok: true; readonly value: string } | { readonly ok: false; readonly error: string } {
  if (typeof raw === "number") {
    return { ok: true, value: Number.isFinite(raw) ? String(normalizeZero(raw)) : "—" };
  }
  const initial = typeof raw === "string" ? raw : String(raw ?? "");
  // Step 1: Scrub local paths first
  let cur = scrubLocalPathsSinglePass(initial);

  // Step 2: Iteratively decode HTML entities + strip invisible/control chars (max 8 iterations)
  let converged = false;
  for (let iter = 0; iter < 8; iter++) {
    const prev = cur;
    const decoded = decodeHtmlEntitiesOnce(cur);
    cur = stripMdInvisibleChars(decoded.text);
    if (MD_DANGEROUS_SCHEME_RE.test(cur)) {
      return { ok: false, error: "Markdown 出力に危険なスキームが含まれるため遮断しました。" };
    }
    if (cur === prev && !decoded.hadSurrogateOrControl) {
      converged = true;
      break;
    }
  }
  if (!converged) {
    return { ok: false, error: "Markdown 文字列の正規化が収束しないため遮断しました。" };
  }
  if (MD_DANGEROUS_SCHEME_RE.test(cur)) {
    return { ok: false, error: "Markdown 出力に危険なスキームが含まれるため遮断しました。" };
  }

  // Step 3: Single-pass escape for Markdown table/HTML safety
  const escaped = cur.replace(/[<>[\]()|\\`]/g, (ch) => {
    if (ch === "<") return "&lt;";
    if (ch === ">") return "&gt;";
    return `\\${ch}`;
  });
  return { ok: true, value: escaped };
}

function escapeXml(raw: string): string {
  const cleaned = stripXmlUnsafeChars(scrubLocalPathsSinglePass(raw));
  return cleaned
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function fmtNum(value: number | null, digits = 4): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return normalizeZero(value).toFixed(digits);
}

export function exportMotionJson(params: MotionCurveParams, scopeKey: string): string {
  const payload = {
    format: MOTION_PACK_FORMAT,
    version: MOTION_PACK_VERSION,
    notice: MOTION_SIMULATION_LABEL,
    scopeKey,
    exportedAt: new Date().toISOString(),
    params: cloneMotionParams(params),
  };
  return JSON.stringify(payload, null, 2);
}

export function parseMotionPackJson(
  rawText: unknown,
):
  | { readonly ok: true; readonly params: MotionCurveParams }
  | { readonly ok: false; readonly error: string } {
  const parsedRes = parseStrictJsonObject(rawText, DEFAULT_PACK_SCAN_LIMITS);
  if (!parsedRes.ok) return parsedRes;
  const obj = parsedRes.value;
  if (!isPlainObject(obj)) {
    return { ok: false, error: "パックデータは JSON オブジェクトである必要があります。" };
  }
  for (const key of Object.keys(obj)) {
    if (POLLUTED_KEYS.has(key) || key === "__quarantined" || !ALLOWED_PACK_KEYS.has(key)) {
      return { ok: false, error: `未知または禁止された項目「${key}」が含まれています。` };
    }
  }
  if (obj.format !== MOTION_PACK_FORMAT || obj.version !== MOTION_PACK_VERSION) {
    return { ok: false, error: "サポートされていないモーションパック形式またはバージョンです。" };
  }
  if (Object.hasOwn(obj, "notice") && typeof obj.notice !== "string") {
    return { ok: false, error: "パックの notice 項目が不正です。" };
  }
  if (Object.hasOwn(obj, "scopeKey") && typeof obj.scopeKey !== "string") {
    return { ok: false, error: "パックの scopeKey 項目が不正です。" };
  }
  if (Object.hasOwn(obj, "exportedAt") && typeof obj.exportedAt !== "string") {
    return { ok: false, error: "パックの exportedAt 項目が不正です。" };
  }
  if (!Object.hasOwn(obj, "params")) {
    return { ok: false, error: "パックの params 項目が不足しています。" };
  }
  const validated = validateMotionParams(obj.params);
  if (!validated.ok) return validated;
  return { ok: true, params: validated.value };
}

export function exportMotionCsv(result: MotionEvaluationResult): string {
  const { params, metrics, bakedFrames } = result;
  const headerMeta = [
    ["label", params.label],
    ["mode", params.mode],
    ["durationSec", params.durationSec],
    ["fps", params.fps],
    ["komaStep", params.komaStep],
    ["overshootPct", metrics.overshootPct.toFixed(4)],
    [
      "settlingTimeSec",
      metrics.settlingTimeSec === null ? "unsettled" : metrics.settlingTimeSec.toFixed(4),
    ],
    ["peakSpeed", metrics.peakSpeed.toFixed(4)],
    ["convergenceStatus", metrics.convergenceStatus],
  ];
  const lines: string[] = [];
  for (const row of headerMeta) {
    lines.push(row.map((c) => sanitizeCsvCell(c)).join(","));
  }
  lines.push("frame,heldFrame,timeSec,value,rawValue,velocity,discreteVelocity,isHeldDuplicate");
  for (const f of bakedFrames) {
    lines.push(
      [
        f.frame,
        f.heldFrame,
        Number.isFinite(f.timeSec) ? f.timeSec.toFixed(6) : "—",
        Number.isFinite(f.value) ? f.value.toFixed(6) : "—",
        Number.isFinite(f.rawValue) ? f.rawValue.toFixed(6) : "—",
        Number.isFinite(f.velocity) ? f.velocity.toFixed(6) : "—",
        Number.isFinite(f.discreteVelocity) ? f.discreteVelocity.toFixed(6) : "—",
        f.isHeldDuplicate ? "1" : "0",
      ]
        .map((c) => sanitizeCsvCell(c))
        .join(","),
    );
  }
  return `\ufeff${lines.join("\r\n")}\r\n`;
}

export function exportMotionMarkdown(
  result: MotionEvaluationResult,
):
  | { readonly ok: true; readonly markdown: string }
  | { readonly ok: false; readonly error: string } {
  const { params, metrics, bakedFrames } = result;
  const safeLabel = sanitizeMarkdownCell(params.label || "（無題）");
  if (!safeLabel.ok) return safeLabel;
  const safeReason = sanitizeMarkdownCell(metrics.convergenceReason);
  if (!safeReason.ok) return safeReason;
  const safeMode = sanitizeMarkdownCell(MOTION_MODE_LABELS[params.mode]);
  if (!safeMode.ok) return safeMode;

  const lines: string[] = [
    `# モーション仕様書: ${safeLabel.value}`,
    "",
    `- 方式: ${safeMode.value} (\`${params.mode}\`)`,
    `- 持続時間: ${fmtNum(params.durationSec, 3)} s`,
    `- フレームレート: ${params.fps} fps / コマ打ち: ${params.komaStep} コマ打ち (${params.komaStep}s)`,
    `- オーバーシュート率: ${fmtNum(metrics.overshootPct, 2)}%`,
    `- 整定時間 (±0.5%): ${metrics.settlingTimeSec === null ? "未収束" : `${fmtNum(metrics.settlingTimeSec, 3)} s`}`,
    `- 最大速度: ${fmtNum(metrics.peakSpeed, 3)} /s`,
    `- ユニーク段数 / 変化フレーム数: ${metrics.uniqueStepCount} / ${metrics.changedFrameCount} (全 ${metrics.totalFrames} フレーム)`,
    `- 収束判定: ${metrics.convergenceStatus.toUpperCase()} — ${safeReason.value}`,
    "",
    "## フレームベイク表",
    "",
    "| フレーム | 保持元 | 時刻 (s) | 値 x(t) | 連続速度 v(t) | コマ差分速度 |",
    "| ---: | ---: | ---: | ---: | ---: | ---: |",
  ];

  for (const f of bakedFrames) {
    const fCell = sanitizeMarkdownCell(f.frame);
    const hCell = sanitizeMarkdownCell(f.heldFrame);
    const tCell = sanitizeMarkdownCell(fmtNum(f.timeSec, 4));
    const vCell = sanitizeMarkdownCell(fmtNum(f.value, 4));
    const velCell = sanitizeMarkdownCell(fmtNum(f.velocity, 3));
    const dVelCell = sanitizeMarkdownCell(fmtNum(f.discreteVelocity, 3));
    if (!fCell.ok || !hCell.ok || !tCell.ok || !vCell.ok || !velCell.ok || !dVelCell.ok) {
      return { ok: false, error: "Markdown フレーム表セルの無害化に失敗しました。" };
    }
    lines.push(
      `| ${fCell.value} | ${hCell.value} | ${tCell.value} | ${vCell.value} | ${velCell.value} | ${dVelCell.value} |`,
    );
  }
  return { ok: true, markdown: `${lines.join("\n")}\n` };
}

function finiteCoord(n: number): string {
  return Number.isFinite(n) ? normalizeZero(n).toFixed(2) : "0.00";
}

export function exportMotionSvg(
  result: MotionEvaluationResult,
  palette: MotionSvgPalette = MOTION_SVG_DARK_PALETTE,
): string {
  const { params, metrics, chartSamples, bakedFrames } = result;
  const W = 720;
  const H = 440;
  const padL = 56;
  const padR = 24;
  const plotW = W - padL - padR;

  // Value Graph (top): y ∈ [minY, maxY]
  const valTop = 44;
  const valH = 156;
  const rawMinV = Math.min(0, metrics.minValue, params.y1, params.y2);
  const rawMaxV = Math.max(1.15, metrics.maxValue, params.y1, params.y2);
  const valSpan = Math.max(0.5, rawMaxV - rawMinV);
  const vMin = rawMinV - valSpan * 0.08;
  const vMax = rawMaxV + valSpan * 0.1;

  const mapVX = (t: number) =>
    padL + clampFinite(t / Math.max(0.001, params.durationSec), 0, 1, 0) * plotW;
  const mapVY = (v: number) => valTop + valH - ((v - vMin) / Math.max(1e-6, vMax - vMin)) * valH;

  // Speed Graph (bottom)
  const spdTop = 248;
  const spdH = 150;
  let sMin = 0;
  let sMax = 0;
  for (const s of chartSamples) {
    if (s.velocity < sMin) sMin = s.velocity;
    if (s.velocity > sMax) sMax = s.velocity;
  }
  const sAbs = Math.max(0.5, Math.abs(sMin), Math.abs(sMax));
  const spdLo = sMin < 0 ? -sAbs * 1.1 : -sAbs * 0.12;
  const spdHi = sAbs * 1.15;
  const mapSX = (t: number) =>
    padL + clampFinite(t / Math.max(0.001, params.durationSec), 0, 1, 0) * plotW;
  const mapSY = (vel: number) =>
    spdTop + spdH - ((vel - spdLo) / Math.max(1e-6, spdHi - spdLo)) * spdH;

  const valPath = chartSamples
    .map(
      (s, idx) =>
        `${idx === 0 ? "M" : "L"}${finiteCoord(mapVX(s.timeSec))},${finiteCoord(mapVY(s.value))}`,
    )
    .join(" ");

  const stepParts: string[] = [];
  for (let i = 0; i < bakedFrames.length; i++) {
    const f = bakedFrames[i];
    const x = finiteCoord(mapVX(f.timeSec));
    const y = finiteCoord(mapVY(f.value));
    if (i === 0) {
      stepParts.push(`M${x},${y}`);
    } else {
      const prevY = finiteCoord(mapVY(bakedFrames[i - 1].value));
      stepParts.push(`L${x},${prevY} L${x},${y}`);
    }
  }
  const stepPath = stepParts.join(" ");

  const spdPath = chartSamples
    .map(
      (s, idx) =>
        `${idx === 0 ? "M" : "L"}${finiteCoord(mapSX(s.timeSec))},${finiteCoord(mapSY(s.velocity))}`,
    )
    .join(" ");

  const bandTopY = mapVY(1 + MOTION_LIMITS.settlingBand);
  const bandBotY = mapVY(1 - MOTION_LIMITS.settlingBand);
  const bandH = Math.max(2, Math.abs(bandBotY - bandTopY));

  const targetY = mapVY(1);
  const zeroValY = mapVY(0);
  const zeroSpdY = mapSY(0);
  const overY = mapVY(metrics.maxValue);

  const statusColor =
    metrics.convergenceStatus === "ok"
      ? palette.statusOk
      : metrics.convergenceStatus === "warn"
        ? palette.statusWarn
        : palette.statusFail;

  // Find peak speed point
  let peakSample = chartSamples[0] ?? { timeSec: 0, velocity: 0, value: 0, normalizedT: 0 };
  for (const s of chartSamples) {
    if (Math.abs(s.velocity) > Math.abs(peakSample.velocity)) peakSample = s;
  }

  const bezierHandles =
    params.mode === "cubic_bezier" || params.mode === "stepped_koma"
      ? [
          `<line x1="${finiteCoord(mapVX(0))}" y1="${finiteCoord(mapVY(0))}" x2="${finiteCoord(mapVX(params.x1 * params.durationSec))}" y2="${finiteCoord(mapVY(params.y1))}" stroke="${palette.handleP1}" stroke-width="1.5" stroke-dasharray="4 3"/>`,
          `<circle cx="${finiteCoord(mapVX(params.x1 * params.durationSec))}" cy="${finiteCoord(mapVY(params.y1))}" r="4.5" fill="${palette.handleP1}"/>`,
          `<line x1="${finiteCoord(mapVX(params.durationSec))}" y1="${finiteCoord(mapVY(1))}" x2="${finiteCoord(mapVX(params.x2 * params.durationSec))}" y2="${finiteCoord(mapVY(params.y2))}" stroke="${palette.handleP2}" stroke-width="1.5" stroke-dasharray="4 3"/>`,
          `<circle cx="${finiteCoord(mapVX(params.x2 * params.durationSec))}" cy="${finiteCoord(mapVY(params.y2))}" r="4.5" fill="${palette.handleP2}"/>`,
        ].join("")
      : "";

  const frameDots = bakedFrames
    .map(
      (f) =>
        `<circle cx="${finiteCoord(mapVX(f.timeSec))}" cy="${finiteCoord(mapVY(f.value))}" r="2.2" fill="${params.komaStep > 1 || params.mode === "stepped_koma" ? palette.steppedLine : palette.valueLine}"/>`,
    )
    .join("");

  const title = escapeXml(
    `${params.label || MOTION_MODE_LABELS[params.mode]} (${params.fps}fps / ${params.komaStep}コマ打ち)`,
  );
  const metaLine = escapeXml(
    `overshoot ${fmtNum(metrics.overshootPct, 1)}% | settle ${metrics.settlingTimeSec === null ? "—" : `${fmtNum(metrics.settlingTimeSec, 3)}s`} | peak ${fmtNum(metrics.peakSpeed, 2)}/s | ${metrics.convergenceStatus.toUpperCase()}`,
  );

  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`,
    `<rect x="0" y="0" width="${W}" height="${H}" fill="${palette.bg}"/>`,
    `<text x="${padL}" y="24" fill="${palette.textPrimary}" font-family="sans-serif" font-size="14" font-weight="600">${title}</text>`,
    `<text x="${W - padR}" y="24" text-anchor="end" fill="${statusColor}" font-family="monospace" font-size="11">${metaLine}</text>`,
    // Value Graph box
    `<rect x="${padL}" y="${valTop}" width="${plotW}" height="${valH}" fill="${palette.surface}" stroke="${palette.border}" stroke-width="1"/>`,
    `<text x="${padL}" y="${valTop - 6}" fill="${palette.textSecondary}" font-family="sans-serif" font-size="11">Value Graph x(t)</text>`,
    `<rect x="${padL}" y="${finiteCoord(Math.min(bandTopY, bandBotY))}" width="${plotW}" height="${finiteCoord(bandH)}" fill="${palette.settleBand}"/>`,
    `<line x1="${padL}" y1="${finiteCoord(zeroValY)}" x2="${padL + plotW}" y2="${finiteCoord(zeroValY)}" stroke="${palette.grid}" stroke-width="1"/>`,
    `<line x1="${padL}" y1="${finiteCoord(targetY)}" x2="${padL + plotW}" y2="${finiteCoord(targetY)}" stroke="${palette.targetLine}" stroke-width="1" stroke-dasharray="5 3"/>`,
    metrics.overshootPct > 0.01
      ? `<line x1="${padL}" y1="${finiteCoord(overY)}" x2="${padL + plotW}" y2="${finiteCoord(overY)}" stroke="${palette.overshootLine}" stroke-width="1" stroke-dasharray="3 3"/>`
      : "",
    bezierHandles,
    `<path d="${valPath}" fill="none" stroke="${palette.valueLine}" stroke-width="2"/>`,
    params.komaStep > 1 || params.mode === "stepped_koma"
      ? `<path d="${stepPath}" fill="none" stroke="${palette.steppedLine}" stroke-width="1.6"/>`
      : "",
    frameDots,
    // Speed Graph box
    `<rect x="${padL}" y="${spdTop}" width="${plotW}" height="${spdH}" fill="${palette.surface}" stroke="${palette.border}" stroke-width="1"/>`,
    `<text x="${padL}" y="${spdTop - 6}" fill="${palette.textSecondary}" font-family="sans-serif" font-size="11">Speed Graph v(t)</text>`,
    `<line x1="${padL}" y1="${finiteCoord(zeroSpdY)}" x2="${padL + plotW}" y2="${finiteCoord(zeroSpdY)}" stroke="${palette.grid}" stroke-width="1"/>`,
    `<path d="${spdPath}" fill="none" stroke="${palette.speedLine}" stroke-width="2"/>`,
    `<circle cx="${finiteCoord(mapSX(peakSample.timeSec))}" cy="${finiteCoord(mapSY(peakSample.velocity))}" r="4.5" fill="${palette.peakMarker}"/>`,
    `<text x="${padL}" y="${H - 14}" fill="${palette.textSecondary}" font-family="monospace" font-size="10">0.00s</text>`,
    `<text x="${padL + plotW}" y="${H - 14}" text-anchor="end" fill="${palette.textSecondary}" font-family="monospace" font-size="10">${finiteCoord(params.durationSec)}s</text>`,
    `</svg>`,
  ]
    .filter((part) => part.length > 0)
    .join("\n");
}
