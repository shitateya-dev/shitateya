/**
 * Pure calculation engine for Custom Brush Dynamics, Pressure Curves, Taper,
 * Stabilizers (Weighted Average / Lazy String), Deterministic Scatter & Jitter,
 * Dual Brush Texture modulation, SVG previews, 4-format exports, and strict JSON scanning.
 * ZERO Rust / DOM / I/O dependencies.
 */

export const BRUSH_DYNAMICS_FORMAT = "shitateya-brush-dynamics-pack" as const;
export const BRUSH_DYNAMICS_VERSION = 1 as const;
export const MAX_BRUSH_STAMPS = 600;
export const MAX_BRUSH_HISTORY_STEPS = 50;

export const PACK_JSON_LIMITS = {
  maxBytes: 1_048_576,
  maxNodes: 10_000,
  maxDepth: 16,
} as const;

export const STORAGE_JSON_LIMITS = {
  maxBytes: 4_194_304,
  maxNodes: 100_000,
  maxDepth: 16,
} as const;

export type BrushPresetId =
  "g_pen" | "maru_pen" | "flat_oil" | "soft_airbrush" | "charcoal_dry" | "scatter_spatter";

export type PressureCurvePreset = "linear" | "soft" | "hard" | "s_curve";
export type StabilizerMode = "none" | "weighted_average" | "lazy_string";
export type DualBrushMode = "off" | "multiply" | "darken" | "height";

export interface BrushDynamicsSettings {
  sizePx: number;
  spacingPct: number;
  startTaperPct: number;
  endTaperPct: number;
  minDiameterPct: number;
  stabilizerMode: StabilizerMode;
  stabilizerStrengthPct: number;
  windowSize: number;
  lazyRadiusPx: number;
  lazyCatchUp: boolean;
  scatterPx: number;
  scatterBothAxes: boolean;
  sizeJitterPct: number;
  angleJitterDeg: number;
  opacityJitterPct: number;
  flowPct: number;
  roundnessPct: number;
  angleDeg: number;
  pressurePreset: PressureCurvePreset;
  pressureGamma: number;
  pressureControl: number;
  dualBrushMode: DualBrushMode;
  dualScalePct: number;
  dualDensityPct: number;
  seed: number;
}

export interface BrushPresetDefinition {
  readonly id: BrushPresetId;
  readonly label: string;
  readonly description: string;
  readonly settings: Readonly<BrushDynamicsSettings>;
}

export interface StrokePoint {
  x: number;
  y: number;
  pressure: number;
}

export interface BrushStamp {
  readonly index: number;
  readonly s: number;
  readonly x: number;
  readonly y: number;
  readonly radiusX: number;
  readonly radiusY: number;
  readonly angleDeg: number;
  readonly opacity: number;
  readonly dualFactor: number;
}

export interface StabilizerResult {
  readonly points: StrokePoint[];
  readonly jitterReductionPct: number;
  readonly smoothnessScore: number;
  readonly rawEnergy: number;
  readonly stabilizedEnergy: number;
}

export interface BrushStrokeSimulation {
  readonly rawPoints: StrokePoint[];
  readonly stabilizedPoints: StrokePoint[];
  readonly stamps: BrushStamp[];
  readonly totalArcLengthPx: number;
  readonly effectiveStampCount: number;
  readonly stampCapReached: boolean;
  readonly jitterReductionPct: number;
  readonly smoothnessScore: number;
  readonly minStampRadiusPx: number;
  readonly maxStampRadiusPx: number;
  readonly maxToMinWidthRatio: number | null;
  readonly maxToMinWidthRatioLabel: string;
}

export interface JsonScanLimits {
  readonly maxBytes: number;
  readonly maxNodes: number;
  readonly maxDepth: number;
}

export interface JsonScanOptions {
  readonly limits: JsonScanLimits;
  readonly allowQuarantinedKey?: boolean;
  readonly allowForbiddenKeysInMapKeys?: boolean;
}

export interface BrushPackData {
  readonly format: typeof BRUSH_DYNAMICS_FORMAT;
  readonly version: typeof BRUSH_DYNAMICS_VERSION;
  readonly presetName: string;
  readonly settings: BrushDynamicsSettings;
}

export type ValidationResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string };

const FORBIDDEN_PROTO_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "hasOwnProperty",
  "valueOf",
]);

const VALID_PRESSURE_PRESETS = new Set<PressureCurvePreset>(["linear", "soft", "hard", "s_curve"]);
const VALID_STABILIZER_MODES = new Set<StabilizerMode>(["none", "weighted_average", "lazy_string"]);
const VALID_DUAL_MODES = new Set<DualBrushMode>(["off", "multiply", "darken", "height"]);

export const PRESSURE_PRESET_LABELS: Readonly<Record<PressureCurvePreset, string>> = {
  linear: "標準",
  soft: "ソフト",
  hard: "ハード",
  s_curve: "S字",
};

export const STABILIZER_MODE_LABELS: Readonly<Record<StabilizerMode, string>> = {
  none: "オフ",
  weighted_average: "加重移動平均",
  lazy_string: "ひも引き",
};

export const DUAL_BRUSH_MODE_LABELS: Readonly<Record<DualBrushMode, string>> = {
  off: "オフ",
  multiply: "乗算",
  darken: "比較暗",
  height: "高さ",
};

export const DEFAULT_BRUSH_DYNAMICS_SETTINGS: Readonly<BrushDynamicsSettings> = {
  sizePx: 16,
  spacingPct: 12,
  startTaperPct: 20,
  endTaperPct: 24,
  minDiameterPct: 8,
  stabilizerMode: "weighted_average",
  stabilizerStrengthPct: 60,
  windowSize: 7,
  lazyRadiusPx: 14,
  lazyCatchUp: true,
  scatterPx: 0,
  scatterBothAxes: false,
  sizeJitterPct: 0,
  angleJitterDeg: 0,
  opacityJitterPct: 0,
  flowPct: 100,
  roundnessPct: 100,
  angleDeg: 0,
  pressurePreset: "hard",
  pressureGamma: 1.05,
  pressureControl: 0.55,
  dualBrushMode: "off",
  dualScalePct: 100,
  dualDensityPct: 65,
  seed: 1307,
};

export const BRUSH_PRESETS: readonly BrushPresetDefinition[] = [
  {
    id: "g_pen",
    label: "Gペン",
    description: "強弱の大きい漫画ペン入れ向け。鋭い入り抜きと安定した曲線。",
    settings: {
      ...DEFAULT_BRUSH_DYNAMICS_SETTINGS,
      sizePx: 16,
      spacingPct: 12,
      startTaperPct: 20,
      endTaperPct: 24,
      minDiameterPct: 8,
      stabilizerMode: "weighted_average",
      stabilizerStrengthPct: 60,
      windowSize: 7,
      pressurePreset: "hard",
      pressureGamma: 1.05,
      pressureControl: 0.55,
      flowPct: 100,
      roundnessPct: 100,
      dualBrushMode: "off",
      seed: 1307,
    },
  },
  {
    id: "maru_pen",
    label: "丸ペン",
    description: "繊細な細線と長い抜きを作る描画向け。",
    settings: {
      ...DEFAULT_BRUSH_DYNAMICS_SETTINGS,
      sizePx: 10,
      spacingPct: 10,
      startTaperPct: 28,
      endTaperPct: 32,
      minDiameterPct: 6,
      stabilizerMode: "lazy_string",
      stabilizerStrengthPct: 50,
      lazyRadiusPx: 12,
      lazyCatchUp: true,
      pressurePreset: "soft",
      pressureGamma: 0.9,
      pressureControl: 0.45,
      flowPct: 95,
      roundnessPct: 92,
      dualBrushMode: "off",
      seed: 2041,
    },
  },
  {
    id: "flat_oil",
    label: "平筆",
    description: "扁平な穂先と乗算の紙目質感を持つ厚塗り向け。",
    settings: {
      ...DEFAULT_BRUSH_DYNAMICS_SETTINGS,
      sizePx: 26,
      spacingPct: 16,
      startTaperPct: 8,
      endTaperPct: 12,
      minDiameterPct: 42,
      stabilizerMode: "weighted_average",
      stabilizerStrengthPct: 35,
      windowSize: 5,
      pressurePreset: "s_curve",
      pressureGamma: 1,
      pressureControl: 0.65,
      flowPct: 72,
      roundnessPct: 32,
      angleDeg: -28,
      angleJitterDeg: 10,
      dualBrushMode: "multiply",
      dualScalePct: 120,
      dualDensityPct: 70,
      seed: 3119,
    },
  },
  {
    id: "soft_airbrush",
    label: "エアブラシ",
    description: "低流量でなめらかに重ねるぼかし・陰影向け。",
    settings: {
      ...DEFAULT_BRUSH_DYNAMICS_SETTINGS,
      sizePx: 34,
      spacingPct: 15,
      startTaperPct: 0,
      endTaperPct: 0,
      minDiameterPct: 100,
      stabilizerMode: "weighted_average",
      stabilizerStrengthPct: 40,
      windowSize: 6,
      pressurePreset: "soft",
      pressureGamma: 0.85,
      flowPct: 22,
      roundnessPct: 100,
      dualBrushMode: "off",
      seed: 4211,
    },
  },
  {
    id: "charcoal_dry",
    label: "木炭",
    description: "高さ質感と細かな揺らぎを持つ乾いた描き味。",
    settings: {
      ...DEFAULT_BRUSH_DYNAMICS_SETTINGS,
      sizePx: 22,
      spacingPct: 26,
      startTaperPct: 10,
      endTaperPct: 16,
      minDiameterPct: 26,
      stabilizerMode: "weighted_average",
      stabilizerStrengthPct: 25,
      windowSize: 3,
      scatterPx: 8,
      scatterBothAxes: false,
      sizeJitterPct: 22,
      angleJitterDeg: 35,
      opacityJitterPct: 38,
      pressurePreset: "s_curve",
      pressureGamma: 1.1,
      pressureControl: 0.55,
      flowPct: 68,
      roundnessPct: 68,
      angleDeg: 18,
      dualBrushMode: "height",
      dualScalePct: 145,
      dualDensityPct: 58,
      seed: 5507,
    },
  },
  {
    id: "scatter_spatter",
    label: "散布スパッタ",
    description: "両軸散布と強ジッターによる飛沫・点描効果向け。",
    settings: {
      ...DEFAULT_BRUSH_DYNAMICS_SETTINGS,
      sizePx: 14,
      spacingPct: 115,
      startTaperPct: 0,
      endTaperPct: 0,
      minDiameterPct: 30,
      stabilizerMode: "none",
      stabilizerStrengthPct: 0,
      scatterPx: 42,
      scatterBothAxes: true,
      sizeJitterPct: 75,
      angleJitterDeg: 180,
      opacityJitterPct: 55,
      pressurePreset: "linear",
      pressureGamma: 1,
      flowPct: 82,
      roundnessPct: 76,
      dualBrushMode: "darken",
      dualScalePct: 85,
      dualDensityPct: 48,
      seed: 7817,
    },
  },
];

const EXPECTED_SETTINGS_KEYS = new Set(Object.keys(DEFAULT_BRUSH_DYNAMICS_SETTINGS));
const EXPECTED_PACK_KEYS = new Set(["format", "version", "presetName", "settings"]);

const NUMERIC_SPECS: Readonly<
  Record<
    | "sizePx"
    | "spacingPct"
    | "startTaperPct"
    | "endTaperPct"
    | "minDiameterPct"
    | "stabilizerStrengthPct"
    | "windowSize"
    | "lazyRadiusPx"
    | "scatterPx"
    | "sizeJitterPct"
    | "angleJitterDeg"
    | "opacityJitterPct"
    | "flowPct"
    | "roundnessPct"
    | "angleDeg"
    | "pressureGamma"
    | "pressureControl"
    | "dualScalePct"
    | "dualDensityPct"
    | "seed",
    { min: number; max: number; step: number; integer?: boolean; fallback: number }
  >
> = {
  sizePx: { min: 1, max: 200, step: 0.1, fallback: DEFAULT_BRUSH_DYNAMICS_SETTINGS.sizePx },
  spacingPct: {
    min: 5,
    max: 200,
    step: 1,
    integer: true,
    fallback: DEFAULT_BRUSH_DYNAMICS_SETTINGS.spacingPct,
  },
  startTaperPct: {
    min: 0,
    max: 50,
    step: 1,
    integer: true,
    fallback: DEFAULT_BRUSH_DYNAMICS_SETTINGS.startTaperPct,
  },
  endTaperPct: {
    min: 0,
    max: 50,
    step: 1,
    integer: true,
    fallback: DEFAULT_BRUSH_DYNAMICS_SETTINGS.endTaperPct,
  },
  minDiameterPct: {
    min: 0,
    max: 100,
    step: 1,
    integer: true,
    fallback: DEFAULT_BRUSH_DYNAMICS_SETTINGS.minDiameterPct,
  },
  stabilizerStrengthPct: {
    min: 0,
    max: 100,
    step: 1,
    integer: true,
    fallback: DEFAULT_BRUSH_DYNAMICS_SETTINGS.stabilizerStrengthPct,
  },
  windowSize: {
    min: 1,
    max: 20,
    step: 1,
    integer: true,
    fallback: DEFAULT_BRUSH_DYNAMICS_SETTINGS.windowSize,
  },
  lazyRadiusPx: {
    min: 0,
    max: 48,
    step: 0.1,
    fallback: DEFAULT_BRUSH_DYNAMICS_SETTINGS.lazyRadiusPx,
  },
  scatterPx: { min: 0, max: 80, step: 0.1, fallback: DEFAULT_BRUSH_DYNAMICS_SETTINGS.scatterPx },
  sizeJitterPct: {
    min: 0,
    max: 100,
    step: 1,
    integer: true,
    fallback: DEFAULT_BRUSH_DYNAMICS_SETTINGS.sizeJitterPct,
  },
  angleJitterDeg: {
    min: 0,
    max: 180,
    step: 1,
    integer: true,
    fallback: DEFAULT_BRUSH_DYNAMICS_SETTINGS.angleJitterDeg,
  },
  opacityJitterPct: {
    min: 0,
    max: 100,
    step: 1,
    integer: true,
    fallback: DEFAULT_BRUSH_DYNAMICS_SETTINGS.opacityJitterPct,
  },
  flowPct: {
    min: 1,
    max: 100,
    step: 1,
    integer: true,
    fallback: DEFAULT_BRUSH_DYNAMICS_SETTINGS.flowPct,
  },
  roundnessPct: {
    min: 10,
    max: 100,
    step: 1,
    integer: true,
    fallback: DEFAULT_BRUSH_DYNAMICS_SETTINGS.roundnessPct,
  },
  angleDeg: {
    min: -180,
    max: 180,
    step: 1,
    integer: true,
    fallback: DEFAULT_BRUSH_DYNAMICS_SETTINGS.angleDeg,
  },
  pressureGamma: {
    min: 0.25,
    max: 4,
    step: 0.01,
    fallback: DEFAULT_BRUSH_DYNAMICS_SETTINGS.pressureGamma,
  },
  pressureControl: {
    min: 0,
    max: 1,
    step: 0.01,
    fallback: DEFAULT_BRUSH_DYNAMICS_SETTINGS.pressureControl,
  },
  dualScalePct: {
    min: 25,
    max: 250,
    step: 1,
    integer: true,
    fallback: DEFAULT_BRUSH_DYNAMICS_SETTINGS.dualScalePct,
  },
  dualDensityPct: {
    min: 10,
    max: 100,
    step: 1,
    integer: true,
    fallback: DEFAULT_BRUSH_DYNAMICS_SETTINGS.dualDensityPct,
  },
  seed: {
    min: 0,
    max: 4_294_967_295,
    step: 1,
    integer: true,
    fallback: DEFAULT_BRUSH_DYNAMICS_SETTINGS.seed,
  },
};

export function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function roundToStep(value: number, step: number): number {
  if (step >= 1) return normalizeZero(Math.round(value));
  const inv = Math.round(1 / step);
  return normalizeZero(Math.round(value * inv) / inv);
}

function sanitizeNumber(
  raw: unknown,
  spec: { min: number; max: number; step: number; fallback: number },
): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return normalizeZero(spec.fallback);
  return roundToStep(clamp(raw, spec.min, spec.max), spec.step);
}

export function sanitizeBrushDynamicsSettings(
  input: Partial<BrushDynamicsSettings> | null | undefined,
): BrushDynamicsSettings {
  const src = input ?? {};
  const pressurePreset =
    typeof src.pressurePreset === "string" &&
    VALID_PRESSURE_PRESETS.has(src.pressurePreset as PressureCurvePreset)
      ? (src.pressurePreset as PressureCurvePreset)
      : DEFAULT_BRUSH_DYNAMICS_SETTINGS.pressurePreset;
  const stabilizerMode =
    typeof src.stabilizerMode === "string" &&
    VALID_STABILIZER_MODES.has(src.stabilizerMode as StabilizerMode)
      ? (src.stabilizerMode as StabilizerMode)
      : DEFAULT_BRUSH_DYNAMICS_SETTINGS.stabilizerMode;
  const dualBrushMode =
    typeof src.dualBrushMode === "string" &&
    VALID_DUAL_MODES.has(src.dualBrushMode as DualBrushMode)
      ? (src.dualBrushMode as DualBrushMode)
      : DEFAULT_BRUSH_DYNAMICS_SETTINGS.dualBrushMode;

  return {
    sizePx: sanitizeNumber(src.sizePx, NUMERIC_SPECS.sizePx),
    spacingPct: sanitizeNumber(src.spacingPct, NUMERIC_SPECS.spacingPct),
    startTaperPct: sanitizeNumber(src.startTaperPct, NUMERIC_SPECS.startTaperPct),
    endTaperPct: sanitizeNumber(src.endTaperPct, NUMERIC_SPECS.endTaperPct),
    minDiameterPct: sanitizeNumber(src.minDiameterPct, NUMERIC_SPECS.minDiameterPct),
    stabilizerMode,
    stabilizerStrengthPct: sanitizeNumber(
      src.stabilizerStrengthPct,
      NUMERIC_SPECS.stabilizerStrengthPct,
    ),
    windowSize: sanitizeNumber(src.windowSize, NUMERIC_SPECS.windowSize),
    lazyRadiusPx: sanitizeNumber(src.lazyRadiusPx, NUMERIC_SPECS.lazyRadiusPx),
    lazyCatchUp:
      typeof src.lazyCatchUp === "boolean"
        ? src.lazyCatchUp
        : DEFAULT_BRUSH_DYNAMICS_SETTINGS.lazyCatchUp,
    scatterPx: sanitizeNumber(src.scatterPx, NUMERIC_SPECS.scatterPx),
    scatterBothAxes:
      typeof src.scatterBothAxes === "boolean"
        ? src.scatterBothAxes
        : DEFAULT_BRUSH_DYNAMICS_SETTINGS.scatterBothAxes,
    sizeJitterPct: sanitizeNumber(src.sizeJitterPct, NUMERIC_SPECS.sizeJitterPct),
    angleJitterDeg: sanitizeNumber(src.angleJitterDeg, NUMERIC_SPECS.angleJitterDeg),
    opacityJitterPct: sanitizeNumber(src.opacityJitterPct, NUMERIC_SPECS.opacityJitterPct),
    flowPct: sanitizeNumber(src.flowPct, NUMERIC_SPECS.flowPct),
    roundnessPct: sanitizeNumber(src.roundnessPct, NUMERIC_SPECS.roundnessPct),
    angleDeg: sanitizeNumber(src.angleDeg, NUMERIC_SPECS.angleDeg),
    pressurePreset,
    pressureGamma: sanitizeNumber(src.pressureGamma, NUMERIC_SPECS.pressureGamma),
    pressureControl: sanitizeNumber(src.pressureControl, NUMERIC_SPECS.pressureControl),
    dualBrushMode,
    dualScalePct: sanitizeNumber(src.dualScalePct, NUMERIC_SPECS.dualScalePct),
    dualDensityPct: sanitizeNumber(src.dualDensityPct, NUMERIC_SPECS.dualDensityPct),
    seed: sanitizeNumber(src.seed, NUMERIC_SPECS.seed),
  };
}

export function cloneBrushSettings(settings: BrushDynamicsSettings): BrushDynamicsSettings {
  return { ...settings };
}

export function brushSettingsEqual(a: BrushDynamicsSettings, b: BrushDynamicsSettings): boolean {
  return (
    Object.is(a.sizePx, b.sizePx) &&
    Object.is(a.spacingPct, b.spacingPct) &&
    Object.is(a.startTaperPct, b.startTaperPct) &&
    Object.is(a.endTaperPct, b.endTaperPct) &&
    Object.is(a.minDiameterPct, b.minDiameterPct) &&
    a.stabilizerMode === b.stabilizerMode &&
    Object.is(a.stabilizerStrengthPct, b.stabilizerStrengthPct) &&
    Object.is(a.windowSize, b.windowSize) &&
    Object.is(a.lazyRadiusPx, b.lazyRadiusPx) &&
    a.lazyCatchUp === b.lazyCatchUp &&
    Object.is(a.scatterPx, b.scatterPx) &&
    a.scatterBothAxes === b.scatterBothAxes &&
    Object.is(a.sizeJitterPct, b.sizeJitterPct) &&
    Object.is(a.angleJitterDeg, b.angleJitterDeg) &&
    Object.is(a.opacityJitterPct, b.opacityJitterPct) &&
    Object.is(a.flowPct, b.flowPct) &&
    Object.is(a.roundnessPct, b.roundnessPct) &&
    Object.is(a.angleDeg, b.angleDeg) &&
    a.pressurePreset === b.pressurePreset &&
    Object.is(a.pressureGamma, b.pressureGamma) &&
    Object.is(a.pressureControl, b.pressureControl) &&
    a.dualBrushMode === b.dualBrushMode &&
    Object.is(a.dualScalePct, b.dualScalePct) &&
    Object.is(a.dualDensityPct, b.dualDensityPct) &&
    Object.is(a.seed, b.seed)
  );
}

export function getBrushPresetById(id: BrushPresetId): BrushPresetDefinition {
  return BRUSH_PRESETS.find((preset) => preset.id === id) ?? BRUSH_PRESETS[0];
}

export function detectMatchingPresetId(settings: BrushDynamicsSettings): BrushPresetId | null {
  for (const preset of BRUSH_PRESETS) {
    if (brushSettingsEqual(settings, preset.settings)) {
      return preset.id;
    }
  }
  return null;
}

/** Smoothstep [0, 1] -> [0, 1] */
function smoothstep01(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

/**
 * Evaluates monotonic pressure response curve over [0, 1].
 * Non-finite inputs: NaN -> 0, -Infinity -> 0, +Infinity -> 1.
 * Endpoints are strictly Object.is(f(0), 0) and Object.is(f(1), 1).
 */
export function evaluatePressureCurve(
  rawPressure: number,
  preset: PressureCurvePreset = "linear",
  rawGamma = 1,
  rawControl = 0.5,
): number {
  if (Number.isNaN(rawPressure)) return 0;
  if (rawPressure === Number.NEGATIVE_INFINITY) return 0;
  if (rawPressure === Number.POSITIVE_INFINITY) return 1;
  const p = clamp(rawPressure, 0, 1);
  if (p <= 0) return 0;
  if (p >= 1) return 1;

  const gamma = sanitizeNumber(rawGamma, NUMERIC_SPECS.pressureGamma);
  const control = sanitizeNumber(rawControl, NUMERIC_SPECS.pressureControl);
  const safePreset: PressureCurvePreset = VALID_PRESSURE_PRESETS.has(preset) ? preset : "linear";

  let base = p;
  if (safePreset === "soft") {
    base = p ** 0.62;
  } else if (safePreset === "hard") {
    base = p ** 1.65;
  } else if (safePreset === "s_curve") {
    // Convex combination of strictly monotonic functions guarantees monotonicity across [0, 1]
    const s1 = smoothstep01(p);
    if (control <= 0.5) {
      const w = 0.4 + 0.6 * (control * 2);
      base = (1 - w) * p + w * s1;
    } else {
      const s2 = smoothstep01(s1);
      const t = (control - 0.5) * 2;
      base = (1 - t) * s1 + t * s2;
    }
  }

  const out = clamp(base, 0, 1) ** gamma;
  if (!Number.isFinite(out)) return p;
  return normalizeZero(clamp(out, 0, 1));
}

/**
 * Evaluates smooth start/end taper multiplier over normalized arc length s in [0, 1].
 */
export function evaluateTaperMultiplier(
  rawS: number,
  rawStartTaperPct: number,
  rawEndTaperPct: number,
  rawMinDiameterPct: number,
): number {
  const s = Number.isFinite(rawS) ? clamp(rawS, 0, 1) : 0;
  const startLen = sanitizeNumber(rawStartTaperPct, NUMERIC_SPECS.startTaperPct) / 100;
  const endLen = sanitizeNumber(rawEndTaperPct, NUMERIC_SPECS.endTaperPct) / 100;
  const minMult = sanitizeNumber(rawMinDiameterPct, NUMERIC_SPECS.minDiameterPct) / 100;

  let startMult = 1;
  if (startLen > 0 && s < startLen) {
    startMult = minMult + (1 - minMult) * smoothstep01(s / startLen);
  }

  let endMult = 1;
  if (endLen > 0 && s > 1 - endLen) {
    endMult = minMult + (1 - minMult) * smoothstep01((1 - s) / endLen);
  }

  return normalizeZero(clamp(Math.min(startMult, endMult), minMult, 1));
}

function measureCurvatureEnergy(points: readonly StrokePoint[]): number {
  if (points.length < 3) return 0;
  let total = 0;
  for (let i = 1; i < points.length - 1; i += 1) {
    const dx = points[i + 1].x - 2 * points[i].x + points[i - 1].x;
    const dy = points[i + 1].y - 2 * points[i].y + points[i - 1].y;
    total += Math.hypot(dx, dy);
  }
  return total / (points.length - 2);
}

function computeSmoothnessScore(energy: number, points: readonly StrokePoint[]): number {
  if (points.length < 3 || !Number.isFinite(energy) || energy <= 1e-6) return 100;
  const score = 100 / (1 + energy * 0.42);
  return normalizeZero(Math.round(clamp(score, 0, 100)));
}

/**
 * Generates a deterministic noisy S-curve demo stroke suitable for visually comparing
 * raw vs stabilized trajectories.
 */
export function generateDemoStrokePoints(
  width = 240,
  height = 84,
  sampleCount = 88,
): StrokePoint[] {
  const safeW = Number.isFinite(width) && width > 20 ? width : 240;
  const safeH = Number.isFinite(height) && height > 20 ? height : 84;
  const n = Number.isFinite(sampleCount) ? Math.max(8, Math.min(200, Math.round(sampleCount))) : 88;
  const padX = 18;
  const usableW = safeW - padX * 2;
  const midY = safeH * 0.5;
  const ampY = safeH * 0.27;
  const pts: StrokePoint[] = [];

  for (let i = 0; i < n; i += 1) {
    const t = i / (n - 1);
    const baseX = padX + usableW * t;
    const baseY = midY - Math.sin(t * Math.PI * 2) * ampY;
    // Deterministic hand tremor (zero at endpoints so curves anchor cleanly)
    const env = Math.sin(t * Math.PI);
    const jitterX = (Math.sin(i * 1.9 + 0.3) * 1.6 + Math.cos(i * 3.7) * 0.9) * env;
    const jitterY = (Math.sin(i * 2.3 + 0.7) * 3.8 + Math.cos(i * 4.1) * 1.8) * env;
    const pressure = clamp(0.18 + 0.82 * Math.sin(t * Math.PI) ** 0.85, 0, 1);
    pts.push({
      x: normalizeZero(baseX + jitterX),
      y: normalizeZero(baseY + jitterY),
      pressure: normalizeZero(pressure),
    });
  }
  return pts;
}

/**
 * Stabilizes stroke points using Weighted Average (Gaussian/triangular kernel)
 * or Lazy String tether physics.
 */
export function stabilizeStrokePoints(
  rawPoints: readonly StrokePoint[],
  options: {
    mode: StabilizerMode;
    strengthPct: number;
    windowSize: number;
    lazyRadiusPx: number;
    lazyCatchUp: boolean;
  },
): StabilizerResult {
  const cleanPoints: StrokePoint[] = [];
  for (const pt of rawPoints) {
    if (pt && Number.isFinite(pt.x) && Number.isFinite(pt.y)) {
      const pressure = Number.isFinite(pt.pressure) ? clamp(pt.pressure, 0, 1) : 0.5;
      cleanPoints.push({
        x: normalizeZero(pt.x),
        y: normalizeZero(pt.y),
        pressure: normalizeZero(pressure),
      });
    }
  }

  if (cleanPoints.length === 0) {
    return {
      points: [],
      jitterReductionPct: 0,
      smoothnessScore: 100,
      rawEnergy: 0,
      stabilizedEnergy: 0,
    };
  }
  if (cleanPoints.length === 1) {
    return {
      points: [{ ...cleanPoints[0] }],
      jitterReductionPct: 0,
      smoothnessScore: 100,
      rawEnergy: 0,
      stabilizedEnergy: 0,
    };
  }

  const mode: StabilizerMode = VALID_STABILIZER_MODES.has(options.mode) ? options.mode : "none";
  const strength = sanitizeNumber(options.strengthPct, NUMERIC_SPECS.stabilizerStrengthPct) / 100;
  const windowSize = sanitizeNumber(options.windowSize, NUMERIC_SPECS.windowSize);
  const lazyRadiusPx = sanitizeNumber(options.lazyRadiusPx, NUMERIC_SPECS.lazyRadiusPx);
  const rawEnergy = measureCurvatureEnergy(cleanPoints);

  const isNoop =
    mode === "none" ||
    strength <= 0 ||
    (mode === "weighted_average" && windowSize <= 1) ||
    (mode === "lazy_string" && lazyRadiusPx <= 0);

  if (isNoop) {
    return {
      points: cleanPoints.map((pt) => ({ ...pt })),
      jitterReductionPct: 0,
      smoothnessScore: computeSmoothnessScore(rawEnergy, cleanPoints),
      rawEnergy: normalizeZero(rawEnergy),
      stabilizedEnergy: normalizeZero(rawEnergy),
    };
  }

  let output: StrokePoint[];
  if (mode === "weighted_average") {
    const half = Math.max(1, Math.floor(windowSize / 2));
    const sigma = Math.max(0.8, windowSize / 2.6);
    const weights: number[] = [];
    for (let d = -half; d <= half; d += 1) {
      weights.push(Math.exp(-0.5 * (d / sigma) ** 2));
    }
    output = cleanPoints.map((pt, i) => {
      if (i === 0 || i === cleanPoints.length - 1) return { ...pt };
      let sumX = 0;
      let sumY = 0;
      let sumP = 0;
      let sumW = 0;
      for (let d = -half; d <= half; d += 1) {
        const idx = clamp(i + d, 0, cleanPoints.length - 1);
        const w = weights[d + half];
        sumX += cleanPoints[idx].x * w;
        sumY += cleanPoints[idx].y * w;
        sumP += cleanPoints[idx].pressure * w;
        sumW += w;
      }
      const avgX = sumW > 0 ? sumX / sumW : pt.x;
      const avgY = sumW > 0 ? sumY / sumW : pt.y;
      const avgP = sumW > 0 ? sumP / sumW : pt.pressure;
      return {
        x: normalizeZero(pt.x + (avgX - pt.x) * strength),
        y: normalizeZero(pt.y + (avgY - pt.y) * strength),
        pressure: normalizeZero(clamp(pt.pressure + (avgP - pt.pressure) * strength, 0, 1)),
      };
    });
  } else {
    // Lazy string tether
    const effRadius = lazyRadiusPx * (0.25 + 0.75 * strength);
    let anchorX = cleanPoints[0].x;
    let anchorY = cleanPoints[0].y;
    output = [{ ...cleanPoints[0] }];
    for (let i = 1; i < cleanPoints.length; i += 1) {
      const target = cleanPoints[i];
      const dx = target.x - anchorX;
      const dy = target.y - anchorY;
      const dist = Math.hypot(dx, dy);
      if (dist > effRadius && dist > 1e-9) {
        const pull = (dist - effRadius) / dist;
        anchorX += dx * pull;
        anchorY += dy * pull;
      }
      output.push({
        x: normalizeZero(anchorX),
        y: normalizeZero(anchorY),
        pressure: normalizeZero(target.pressure),
      });
    }
    if (options.lazyCatchUp && output.length >= 2) {
      const last = cleanPoints[cleanPoints.length - 1];
      const prevAnchor = output[output.length - 1];
      const tailDx = last.x - prevAnchor.x;
      const tailDy = last.y - prevAnchor.y;
      const tailDist = Math.hypot(tailDx, tailDy);
      if (tailDist > 1e-4) {
        const steps = Math.min(6, Math.max(2, Math.ceil(tailDist / 4)));
        for (let k = 1; k <= steps; k += 1) {
          const t = k / steps;
          output.push({
            x: normalizeZero(prevAnchor.x + tailDx * t),
            y: normalizeZero(prevAnchor.y + tailDy * t),
            pressure: normalizeZero(last.pressure),
          });
        }
      } else {
        output[output.length - 1] = { ...last };
      }
    }
  }

  const stabilizedEnergy = measureCurvatureEnergy(output);
  const jitterReductionPct =
    rawEnergy <= 1e-6
      ? 0
      : normalizeZero(Math.round(clamp((1 - stabilizedEnergy / rawEnergy) * 100, 0, 100)));
  const smoothnessScore = computeSmoothnessScore(stabilizedEnergy, output);

  return {
    points: output,
    jitterReductionPct,
    smoothnessScore,
    rawEnergy: normalizeZero(rawEnergy),
    stabilizedEnergy: normalizeZero(stabilizedEnergy),
  };
}

/** Deterministic Mulberry32 PRNG */
export function createMulberry32(seed: number): () => number {
  let state = (Number.isFinite(seed) ? Math.floor(seed) : 1307) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function evaluateDualBrushFactor(
  mode: DualBrushMode,
  scalePct: number,
  densityPct: number,
  x: number,
  y: number,
  rngVal: number,
): number {
  if (mode === "off") return 1;
  const freq = 0.24 / Math.max(0.25, scalePct / 100);
  const wave = 0.5 + 0.5 * Math.sin(x * freq + Math.cos(y * freq * 1.37) * 1.9);
  const density = clamp(densityPct / 100, 0.1, 1);
  const grain = clamp(wave * 0.65 + rngVal * 0.35, 0, 1);
  if (mode === "multiply")
    return clamp(0.45 + 0.55 * grain * density + (1 - density) * 0.35, 0.15, 1);
  if (mode === "darken") return grain < 1 - density * 0.65 ? clamp(grain * 0.7, 0.1, 0.6) : 1;
  // height
  return clamp((grain - (1 - density) * 0.55) * 1.4, 0.08, 1);
}

/**
 * Runs the complete stroke simulation: stabilizer -> arc-length uniform resampling
 * -> pressure curve -> taper -> deterministic scatter/jitter -> dual brush modulation.
 */
export function simulateBrushStroke(
  rawSettings: Partial<BrushDynamicsSettings>,
  customRawPoints?: readonly StrokePoint[],
  canvasWidth = 240,
  canvasHeight = 84,
): BrushStrokeSimulation {
  const settings = sanitizeBrushDynamicsSettings(rawSettings);
  const rawPoints = customRawPoints
    ? customRawPoints.filter((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y))
    : generateDemoStrokePoints(canvasWidth, canvasHeight);

  const stabilized = stabilizeStrokePoints(rawPoints, {
    mode: settings.stabilizerMode,
    strengthPct: settings.stabilizerStrengthPct,
    windowSize: settings.windowSize,
    lazyRadiusPx: settings.lazyRadiusPx,
    lazyCatchUp: settings.lazyCatchUp,
  });

  const pts = stabilized.points;
  const cumLen: number[] = [0];
  let totalLen = 0;
  for (let i = 1; i < pts.length; i += 1) {
    const seg = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    totalLen += Number.isFinite(seg) ? seg : 0;
    cumLen.push(totalLen);
  }

  const spacingStep = Math.max(0.2, settings.sizePx * (settings.spacingPct / 100));
  const rng = createMulberry32(settings.seed);
  const stamps: BrushStamp[] = [];
  let stampCapReached = false;

  const sampleAtArcLen = (
    dist: number,
  ): { x: number; y: number; pressure: number; tx: number; ty: number } => {
    if (pts.length === 0) return { x: 0, y: 0, pressure: 0, tx: 1, ty: 0 };
    if (pts.length === 1 || totalLen <= 1e-6) {
      return { x: pts[0].x, y: pts[0].y, pressure: pts[0].pressure, tx: 1, ty: 0 };
    }
    const target = clamp(dist, 0, totalLen);
    let idx = 1;
    while (idx < cumLen.length - 1 && cumLen[idx] < target) idx += 1;
    const prevD = cumLen[idx - 1];
    const segD = Math.max(1e-6, cumLen[idx] - prevD);
    const t = clamp((target - prevD) / segD, 0, 1);
    const p0 = pts[idx - 1];
    const p1 = pts[idx];
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    const len = Math.max(1e-6, Math.hypot(dx, dy));
    return {
      x: p0.x + dx * t,
      y: p0.y + dy * t,
      pressure: p0.pressure + (p1.pressure - p0.pressure) * t,
      tx: dx / len,
      ty: dy / len,
    };
  };

  if (pts.length > 0) {
    const rawCount = totalLen <= 1e-6 ? 1 : Math.floor(totalLen / spacingStep) + 1;
    if (rawCount > MAX_BRUSH_STAMPS) {
      stampCapReached = true;
    }
    const count = Math.min(rawCount, MAX_BRUSH_STAMPS);
    for (let i = 0; i < count; i += 1) {
      const d = count <= 1 ? 0 : (totalLen * i) / (count - 1);
      const s = count <= 1 ? 0 : i / (count - 1);
      const sample = sampleAtArcLen(d);

      const pResp = evaluatePressureCurve(
        sample.pressure,
        settings.pressurePreset,
        settings.pressureGamma,
        settings.pressureControl,
      );
      const taper = evaluateTaperMultiplier(
        s,
        settings.startTaperPct,
        settings.endTaperPct,
        settings.minDiameterPct,
      );

      const rSizeJit = rng() * 2 - 1;
      const rAngleJit = rng() * 2 - 1;
      const rOpacityJit = rng();
      const rScatterPerp = rng() * 2 - 1;
      const rScatterTan = rng() * 2 - 1;
      const rDual = rng();

      const sizeJitterMult =
        1 -
        (settings.sizeJitterPct / 100) * Math.max(0, -rSizeJit * 0.85) +
        (settings.sizeJitterPct / 100) * Math.max(0, rSizeJit * 0.35);
      const effectiveDiameter = Math.max(
        0,
        settings.sizePx * pResp * taper * clamp(sizeJitterMult, 0.1, 1.4),
      );
      const radiusX = normalizeZero(effectiveDiameter * 0.5);
      const radiusY = normalizeZero(radiusX * (settings.roundnessPct / 100));

      const nx = -sample.ty;
      const ny = sample.tx;
      const perpOff = rScatterPerp * settings.scatterPx * 0.45;
      const tanOff = settings.scatterBothAxes ? rScatterTan * settings.scatterPx * 0.45 : 0;

      const angleDeg = normalizeZero(settings.angleDeg + rAngleJit * settings.angleJitterDeg);
      const dualFactor = evaluateDualBrushFactor(
        settings.dualBrushMode,
        settings.dualScalePct,
        settings.dualDensityPct,
        sample.x + nx * perpOff,
        sample.y + ny * perpOff,
        rDual,
      );
      const opacityBase = (settings.flowPct / 100) * (0.28 + 0.72 * pResp);
      const opacityJit = 1 - (settings.opacityJitterPct / 100) * rOpacityJit * 0.82;
      const opacity = normalizeZero(clamp(opacityBase * opacityJit * dualFactor, 0.04, 1));

      stamps.push({
        index: i,
        s: normalizeZero(s),
        x: normalizeZero(sample.x + nx * perpOff + sample.tx * tanOff),
        y: normalizeZero(sample.y + ny * perpOff + sample.ty * tanOff),
        radiusX,
        radiusY,
        angleDeg,
        opacity,
        dualFactor: normalizeZero(dualFactor),
      });
    }
  }

  let minRadius = Number.POSITIVE_INFINITY;
  let maxRadius = 0;
  for (const st of stamps) {
    if (st.radiusX < minRadius) minRadius = st.radiusX;
    if (st.radiusX > maxRadius) maxRadius = st.radiusX;
  }
  if (stamps.length === 0) {
    minRadius = 0;
    maxRadius = 0;
  }

  const maxToMinWidthRatio =
    stamps.length > 0 && minRadius > 1e-4 && Number.isFinite(maxRadius / minRadius)
      ? normalizeZero(Math.round((maxRadius / minRadius) * 10) / 10)
      : null;

  return {
    rawPoints,
    stabilizedPoints: pts,
    stamps,
    totalArcLengthPx: normalizeZero(Math.round(totalLen * 10) / 10),
    effectiveStampCount: stamps.length,
    stampCapReached,
    jitterReductionPct: stabilized.jitterReductionPct,
    smoothnessScore: stabilized.smoothnessScore,
    minStampRadiusPx: normalizeZero(Math.round(minRadius * 100) / 100),
    maxStampRadiusPx: normalizeZero(Math.round(maxRadius * 100) / 100),
    maxToMinWidthRatio,
    maxToMinWidthRatioLabel:
      maxToMinWidthRatio === null ? "—" : `${maxToMinWidthRatio.toFixed(1)}×`,
  };
}

// =============================================================================
// Strict JSON Scanner (byte/node/depth limits, duplicate key, lone surrogate,
// prototype pollution, overflow infinity, optional __quarantined control)
// =============================================================================

export function getUtf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

function hasLoneSurrogate(str: string): boolean {
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < str.length ? str.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1;
      } else {
        return true;
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

export function scanStrictJson(raw: string, options: JsonScanOptions): ValidationResult<unknown> {
  if (typeof raw !== "string") {
    return { ok: false, error: "JSONデータが文字列ではありません。" };
  }
  const byteLen = getUtf8ByteLength(raw);
  if (byteLen === 0) {
    return { ok: false, error: "JSONデータが空です。" };
  }
  if (byteLen > options.limits.maxBytes) {
    return {
      ok: false,
      error: `JSONサイズが上限（${options.limits.maxBytes.toLocaleString("en-US")} B）を超えています。`,
    };
  }
  if (hasLoneSurrogate(raw)) {
    return { ok: false, error: "不正なUnicodeサロゲート文字が含まれています。" };
  }

  let pos = 0;
  let nodes = 0;
  const len = raw.length;

  const skipWs = (): void => {
    while (pos < len) {
      const ch = raw.charCodeAt(pos);
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) {
        pos += 1;
      } else {
        break;
      }
    }
  };

  const countNode = (): void => {
    nodes += 1;
    if (nodes > options.limits.maxNodes) {
      throw new Error(`ノード数が上限（${options.limits.maxNodes}）を超えています。`);
    }
  };

  const parseHex4 = (): number => {
    if (pos + 4 > len) throw new Error("Unicodeエスケープが途中で切れています。");
    let code = 0;
    for (let i = 0; i < 4; i += 1) {
      const c = raw.charCodeAt(pos + i);
      let d = -1;
      if (c >= 0x30 && c <= 0x39) d = c - 0x30;
      else if (c >= 0x41 && c <= 0x46) d = c - 0x37;
      else if (c >= 0x61 && c <= 0x66) d = c - 0x57;
      else throw new Error("不正なUnicodeエスケープが含まれています。");
      code = (code << 4) | d;
    }
    pos += 4;
    return code;
  };

  const parseString = (): string => {
    if (raw.charCodeAt(pos) !== 0x22) throw new Error("文字列の開始引用符がありません。");
    pos += 1;
    let out = "";
    while (pos < len) {
      const ch = raw.charCodeAt(pos);
      if (ch === 0x22) {
        pos += 1;
        return out;
      }
      if (ch < 0x20 || ch === 0x7f) {
        throw new Error("文字列に制御文字が含まれています。");
      }
      if (ch === 0x5c) {
        pos += 1;
        if (pos >= len) throw new Error("エスケープが途中で切れています。");
        const esc = raw.charCodeAt(pos);
        pos += 1;
        switch (esc) {
          case 0x22:
            out += '"';
            break;
          case 0x5c:
            out += "\\";
            break;
          case 0x2f:
            out += "/";
            break;
          case 0x62:
            out += "\b";
            break;
          case 0x66:
            out += "\f";
            break;
          case 0x6e:
            out += "\n";
            break;
          case 0x72:
            out += "\r";
            break;
          case 0x74:
            out += "\t";
            break;
          case 0x75: {
            const code = parseHex4();
            if (code >= 0xd800 && code <= 0xdbff) {
              if (
                pos + 2 > len ||
                raw.charCodeAt(pos) !== 0x5c ||
                raw.charCodeAt(pos + 1) !== 0x75
              ) {
                throw new Error("孤立サロゲート（上位のみ）が検出されました。");
              }
              pos += 2;
              const low = parseHex4();
              if (low < 0xdc00 || low > 0xdfff) {
                throw new Error("不正なサロゲートペアが検出されました。");
              }
              out += String.fromCharCode(code, low);
            } else if (code >= 0xdc00 && code <= 0xdfff) {
              throw new Error("孤立サロゲート（下位のみ）が検出されました。");
            } else {
              if (code < 0x20 || code === 0x7f) {
                throw new Error("制御文字エスケープは許可されていません。");
              }
              out += String.fromCharCode(code);
            }
            break;
          }
          default:
            throw new Error("不正なエスケープシーケンスです。");
        }
      } else {
        out += raw[pos];
        pos += 1;
      }
    }
    throw new Error("文字列が閉じられていません。");
  };

  const parseNumber = (): number => {
    const start = pos;
    if (raw.charCodeAt(pos) === 0x2d) pos += 1;
    if (pos >= len) throw new Error("数値が不正です。");
    if (raw.charCodeAt(pos) === 0x30) {
      pos += 1;
    } else if (raw.charCodeAt(pos) >= 0x31 && raw.charCodeAt(pos) <= 0x39) {
      pos += 1;
      while (pos < len && raw.charCodeAt(pos) >= 0x30 && raw.charCodeAt(pos) <= 0x39) pos += 1;
    } else {
      throw new Error("数値の形式が不正です。");
    }
    if (pos < len && raw.charCodeAt(pos) === 0x2e) {
      pos += 1;
      if (pos >= len || raw.charCodeAt(pos) < 0x30 || raw.charCodeAt(pos) > 0x39) {
        throw new Error("小数の形式が不正です。");
      }
      while (pos < len && raw.charCodeAt(pos) >= 0x30 && raw.charCodeAt(pos) <= 0x39) pos += 1;
    }
    if (pos < len && (raw.charCodeAt(pos) === 0x65 || raw.charCodeAt(pos) === 0x45)) {
      pos += 1;
      if (pos < len && (raw.charCodeAt(pos) === 0x2b || raw.charCodeAt(pos) === 0x2d)) pos += 1;
      if (pos >= len || raw.charCodeAt(pos) < 0x30 || raw.charCodeAt(pos) > 0x39) {
        throw new Error("指数部の形式が不正です。");
      }
      while (pos < len && raw.charCodeAt(pos) >= 0x30 && raw.charCodeAt(pos) <= 0x39) pos += 1;
    }
    const token = raw.slice(start, pos);
    const num = Number(token);
    if (!Number.isFinite(num)) {
      throw new Error("非有限数またはオーバーフロー数値が含まれています。");
    }
    return num;
  };

  const parseValue = (depth: number, inScopeMap: boolean): unknown => {
    skipWs();
    if (pos >= len) throw new Error("JSONが途中で終了しています。");
    const ch = raw.charCodeAt(pos);

    if (ch === 0x7b) {
      if (depth + 1 > options.limits.maxDepth) {
        throw new Error(`ネスト深さが上限（${options.limits.maxDepth}）を超えています。`);
      }
      countNode();
      pos += 1;
      const obj = Object.create(null) as Record<string, unknown>;
      const seenKeys = new Set<string>();
      skipWs();
      if (pos < len && raw.charCodeAt(pos) === 0x7d) {
        pos += 1;
        return obj;
      }
      while (true) {
        skipWs();
        if (pos >= len || raw.charCodeAt(pos) !== 0x22) {
          throw new Error("オブジェクトのキーが不正です。");
        }
        const key = parseString();
        if (seenKeys.has(key)) {
          throw new Error(`重複キー「${key}」は許可されていません。`);
        }
        if (key === "__quarantined" && !options.allowQuarantinedKey) {
          throw new Error("外部データに予約キー「__quarantined」は含められません。");
        }
        if (FORBIDDEN_PROTO_KEYS.has(key) && !(options.allowForbiddenKeysInMapKeys && inScopeMap)) {
          throw new Error(`禁止キー「${key}」が含まれています。`);
        }
        seenKeys.add(key);
        skipWs();
        if (pos >= len || raw.charCodeAt(pos) !== 0x3a) {
          throw new Error("オブジェクトキーの後にコロンがありません。");
        }
        pos += 1;
        const childInScopeMap =
          options.allowForbiddenKeysInMapKeys === true &&
          depth === 0 &&
          (key === "scopes" || key === "__quarantined");
        obj[key] = parseValue(depth + 1, childInScopeMap);
        skipWs();
        if (pos >= len) throw new Error("オブジェクトが閉じられていません。");
        if (raw.charCodeAt(pos) === 0x7d) {
          pos += 1;
          return obj;
        }
        if (raw.charCodeAt(pos) !== 0x2c) {
          throw new Error("オブジェクト区切りのカンマが不正です。");
        }
        pos += 1;
      }
    }

    if (ch === 0x5b) {
      if (depth + 1 > options.limits.maxDepth) {
        throw new Error(`ネスト深さが上限（${options.limits.maxDepth}）を超えています。`);
      }
      countNode();
      pos += 1;
      const arr: unknown[] = [];
      skipWs();
      if (pos < len && raw.charCodeAt(pos) === 0x5d) {
        pos += 1;
        return arr;
      }
      while (true) {
        arr.push(parseValue(depth + 1, false));
        skipWs();
        if (pos >= len) throw new Error("配列が閉じられていません。");
        if (raw.charCodeAt(pos) === 0x5d) {
          pos += 1;
          return arr;
        }
        if (raw.charCodeAt(pos) !== 0x2c) {
          throw new Error("配列区切りのカンマが不正です。");
        }
        pos += 1;
      }
    }

    if (ch === 0x22) {
      countNode();
      return parseString();
    }
    if (ch === 0x2d || (ch >= 0x30 && ch <= 0x39)) {
      countNode();
      return parseNumber();
    }
    if (raw.startsWith("true", pos)) {
      countNode();
      pos += 4;
      return true;
    }
    if (raw.startsWith("false", pos)) {
      countNode();
      pos += 5;
      return false;
    }
    if (raw.startsWith("null", pos)) {
      countNode();
      pos += 4;
      return null;
    }
    throw new Error("不正なJSONトークンです。");
  };

  try {
    const value = parseValue(0, false);
    skipWs();
    if (pos !== len) {
      return { ok: false, error: "JSONの末尾に不要な文字が含まれています。" };
    }
    return { ok: true, value };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "JSONの解析に失敗しました。",
    };
  }
}

export function isNullOrPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}

function hasControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function stripXmlIllegalChars(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d || (code >= 0x20 && code !== 0x7f)) {
      out += text[i];
    }
  }
  return out;
}

function stripControlCharsToSpace(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d) {
      out += " ";
    } else if (code >= 0x20 && code !== 0x7f) {
      out += text[i];
    }
  }
  return out.replace(/ +/g, " ");
}

function stripInvisiblePrefix(text: string): string {
  let idx = 0;
  while (idx < text.length) {
    const code = text.charCodeAt(idx);
    // Keep \t (0x09) and \r (0x0d) so sanitizeCsvCell catches them as formula starters
    if (code === 0x09 || code === 0x0d) break;
    const isInvisible =
      code <= 0x20 ||
      code === 0x7f ||
      code === 0x00a0 ||
      code === 0x3000 ||
      (code >= 0x200b && code <= 0x200d) ||
      code === 0xfeff;
    if (!isInvisible) break;
    idx += 1;
  }
  return text.slice(idx);
}

export function validatePresetLabel(raw: unknown): ValidationResult<string> {
  if (typeof raw !== "string") {
    return { ok: false, error: "ブラシ名は文字列で指定してください。" };
  }
  // Check raw string BEFORE trim() so leading/trailing \n / \r / \t cannot bypass control-char rejection
  if (hasControlChar(raw) || hasLoneSurrogate(raw)) {
    return { ok: false, error: "ブラシ名に制御文字または不正な文字は使用できません。" };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 40) {
    return { ok: false, error: "ブラシ名は1〜40文字で指定してください。" };
  }
  return { ok: true, value: trimmed };
}

export function validateBrushSettingsStrict(raw: unknown): ValidationResult<BrushDynamicsSettings> {
  if (!isNullOrPlainObject(raw)) {
    return { ok: false, error: "ブラシ設定がオブジェクトではありません。" };
  }
  for (const key of Object.keys(raw)) {
    if (!EXPECTED_SETTINGS_KEYS.has(key)) {
      return { ok: false, error: `未知の設定項目「${key}」が含まれています。` };
    }
  }
  for (const key of EXPECTED_SETTINGS_KEYS) {
    if (!Object.hasOwn(raw, key)) {
      return { ok: false, error: `必須設定項目「${key}」が欠落しています。` };
    }
  }

  for (const [key, spec] of Object.entries(NUMERIC_SPECS) as Array<
    [keyof typeof NUMERIC_SPECS, (typeof NUMERIC_SPECS)[keyof typeof NUMERIC_SPECS]]
  >) {
    const val = raw[key];
    if (typeof val !== "number" || !Number.isFinite(val)) {
      return { ok: false, error: `「${key}」は有限な数値である必要があります。` };
    }
    if (spec.integer && !Number.isInteger(val)) {
      return { ok: false, error: `「${key}」は整数である必要があります。` };
    }
    if (val < spec.min || val > spec.max) {
      return { ok: false, error: `「${key}」が許容範囲（${spec.min}..${spec.max}）外です。` };
    }
  }

  if (typeof raw.lazyCatchUp !== "boolean") {
    return { ok: false, error: "「lazyCatchUp」は真偽値である必要があります。" };
  }
  if (typeof raw.scatterBothAxes !== "boolean") {
    return { ok: false, error: "「scatterBothAxes」は真偽値である必要があります。" };
  }
  if (
    typeof raw.pressurePreset !== "string" ||
    !VALID_PRESSURE_PRESETS.has(raw.pressurePreset as PressureCurvePreset)
  ) {
    return { ok: false, error: "不正な筆圧カーブ種別です。" };
  }
  if (
    typeof raw.stabilizerMode !== "string" ||
    !VALID_STABILIZER_MODES.has(raw.stabilizerMode as StabilizerMode)
  ) {
    return { ok: false, error: "不正な手ぶれ補正モードです。" };
  }
  if (
    typeof raw.dualBrushMode !== "string" ||
    !VALID_DUAL_MODES.has(raw.dualBrushMode as DualBrushMode)
  ) {
    return { ok: false, error: "不正な二重ブラシモードです。" };
  }

  return {
    ok: true,
    value: sanitizeBrushDynamicsSettings(raw as unknown as BrushDynamicsSettings),
  };
}

export function parseBrushPackJson(raw: string): ValidationResult<BrushPackData> {
  const scanned = scanStrictJson(raw, {
    limits: PACK_JSON_LIMITS,
    allowQuarantinedKey: false,
    allowForbiddenKeysInMapKeys: false,
  });
  if (!scanned.ok) return scanned;
  const obj = scanned.value;
  if (!isNullOrPlainObject(obj)) {
    return { ok: false, error: "ルートは単一のJSONオブジェクトである必要があります。" };
  }
  for (const key of Object.keys(obj)) {
    if (!EXPECTED_PACK_KEYS.has(key)) {
      return { ok: false, error: `未知のトップレベル項目「${key}」が含まれています。` };
    }
  }
  if (obj.format !== BRUSH_DYNAMICS_FORMAT) {
    return { ok: false, error: "ブラシ設定パックの形式識別子が一致しません。" };
  }
  if (obj.version !== BRUSH_DYNAMICS_VERSION) {
    return { ok: false, error: "未対応のブラシ設定パックバージョンです。" };
  }
  const labelRes = validatePresetLabel(obj.presetName);
  if (!labelRes.ok) return labelRes;
  const settingsRes = validateBrushSettingsStrict(obj.settings);
  if (!settingsRes.ok) return settingsRes;

  return {
    ok: true,
    value: {
      format: BRUSH_DYNAMICS_FORMAT,
      version: BRUSH_DYNAMICS_VERSION,
      presetName: labelRes.value,
      settings: settingsRes.value,
    },
  };
}

// =============================================================================
// 4-Format Exports & Sanitization (JSON / CSV / Markdown / SVG)
// =============================================================================

/**
 * Single-pass regex protecting leading https?://... URLs while stripping local paths
 * (including extensionless file:///Users/alice/project v1.0, /Users/..., /home/..., /tmp/..., C:\..., \\server\share\...).
 */
const LOCAL_PATH_OR_URL_RE =
  /(^https?:\/\/[^\s"'<>]+)|(file:\/\/\/[^\n\r"'<>]+?(?=\s{2,}|$|["'<>])|\\\\[A-Za-z0-9._-]+\\[A-Za-z0-9._\-\\]+|[A-Za-z]:\\[^\s"'<>]+|\/(?:Users|home|tmp|var|etc|opt|mnt)\/[^\s"'<>]+)/gi;

export function stripLocalPathsProtectingLeadingUrl(text: string): string {
  const safe = typeof text === "string" ? text : "";
  return safe.replace(LOCAL_PATH_OR_URL_RE, (_match, leadingUrl?: string) =>
    leadingUrl ? leadingUrl : "[local-path]",
  );
}

const PURE_NEG_NUMBER_RE = /^-\d+(?:\.\d+)?$/;

export function sanitizeCsvCell(raw: string | number | boolean): string {
  if (typeof raw === "boolean") return raw ? '"true"' : '"false"';
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return '"—"';
    const numStr = String(normalizeZero(raw));
    return `"${numStr}"`;
  }
  let text = stripLocalPathsProtectingLeadingUrl(String(raw ?? ""));
  text = stripXmlIllegalChars(text);

  // Preserve pure negative numeric literal ONLY if no leading/trailing invisible prefix
  const isPureNeg = PURE_NEG_NUMBER_RE.test(text);
  let needsQuotePrefix = false;
  if (!isPureNeg) {
    const firstRaw = text[0];
    const stripped = stripInvisiblePrefix(text);
    const firstEff = stripped[0];
    if (
      firstRaw === "=" ||
      firstRaw === "+" ||
      firstRaw === "-" ||
      firstRaw === "@" ||
      firstRaw === "\t" ||
      firstRaw === "\r" ||
      firstRaw === "\n" ||
      firstEff === "=" ||
      firstEff === "+" ||
      firstEff === "-" ||
      firstEff === "@" ||
      firstEff === "\t" ||
      firstEff === "\r" ||
      (firstRaw !== undefined && stripped !== text && /^-/.test(stripped))
    ) {
      needsQuotePrefix = true;
    }
  }
  // Remove embedded BOMs after formula inspection so output keeps a single leading UTF-8 BOM
  text = text.replace(/\ufeff/g, "");
  if (needsQuotePrefix) {
    text = `'${text}`;
  }
  return `"${text.replace(/"/g, '""')}"`;
}

function decodeBasicHtmlEntities(text: string): string {
  const namedDecoded = text.replace(/&(colon|tab|newline|nbsp);?/gi, (_m, name: string) => {
    const lower = name.toLowerCase();
    if (lower === "colon") return ":";
    if (lower === "tab") return "\t";
    if (lower === "newline") return "\n";
    if (lower === "nbsp") return " ";
    return "";
  });
  return namedDecoded.replace(
    /&#(?:x([0-9a-f]+)|([0-9]+));?/gi,
    (m, hex?: string, dec?: string) => {
      const code = hex ? Number.parseInt(hex, 16) : dec ? Number.parseInt(dec, 10) : Number.NaN;
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return m;
      return String.fromCodePoint(code);
    },
  );
}

export function sanitizeMarkdownText(raw: string | number | boolean): string {
  if (typeof raw === "boolean") return raw ? "有効" : "無効";
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? String(normalizeZero(raw)) : "—";
  }
  let text = stripLocalPathsProtectingLeadingUrl(String(raw ?? ""));
  text = stripControlCharsToSpace(text);

  // Block dangerous schemes including BOM / invisible whitespace / mixed case / numeric & named HTML entity smuggling
  const normalizedForScheme = decodeBasicHtmlEntities(text).replace(
    /[\s\u00a0\u3000\u200b-\u200d\ufeff]+/g,
    "",
  );
  if (/(?:javascript|vbscript|data|file):/i.test(normalizedForScheme)) {
    text = "[blocked-scheme]";
  }

  return text.replace(/[\\|*_`<>[\]!()]/g, (ch) => `\\${ch}`);
}

export function sanitizeXmlText(raw: string): string {
  return stripXmlIllegalChars(String(raw ?? ""))
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function fmtNum(value: number, digits = 2): string {
  if (!Number.isFinite(value)) return "0";
  return normalizeZero(value).toFixed(digits);
}

export function exportBrushPackJson(presetName: string, settings: BrushDynamicsSettings): string {
  const safeSettings = sanitizeBrushDynamicsSettings(settings);
  const labelRes = validatePresetLabel(presetName);
  const safeName = labelRes.ok ? labelRes.value : "カスタムブラシ";
  const pack: BrushPackData = {
    format: BRUSH_DYNAMICS_FORMAT,
    version: BRUSH_DYNAMICS_VERSION,
    presetName: safeName,
    settings: safeSettings,
  };
  return JSON.stringify(pack, null, 2);
}

export function exportBrushPackCsv(
  presetName: string,
  settings: BrushDynamicsSettings,
  sim: BrushStrokeSimulation,
): string {
  const s = sanitizeBrushDynamicsSettings(settings);
  const rows: Array<Array<string | number | boolean>> = [
    ["項目", "値", "単位"],
    ["ブラシ名", presetName, ""],
    ["サイズ", s.sizePx, "px"],
    ["間隔", s.spacingPct, "%"],
    ["開始テーパー", s.startTaperPct, "%"],
    ["終了テーパー", s.endTaperPct, "%"],
    ["最小径", s.minDiameterPct, "%"],
    ["手ぶれ補正", STABILIZER_MODE_LABELS[s.stabilizerMode], ""],
    ["補正強度", s.stabilizerStrengthPct, "%"],
    ["加重窓幅", s.windowSize, "点"],
    ["ひも引き半径", s.lazyRadiusPx, "px"],
    ["終端追いつき", s.lazyCatchUp, ""],
    ["散布", s.scatterPx, "px"],
    ["両軸散布", s.scatterBothAxes, ""],
    ["サイズジッター", s.sizeJitterPct, "%"],
    ["角度ジッター", s.angleJitterDeg, "deg"],
    ["不透明度ジッター", s.opacityJitterPct, "%"],
    ["流量", s.flowPct, "%"],
    ["扁平率", s.roundnessPct, "%"],
    ["角度", s.angleDeg, "deg"],
    ["筆圧カーブ", PRESSURE_PRESET_LABELS[s.pressurePreset], ""],
    ["筆圧ガンマ", s.pressureGamma, ""],
    ["S字対照点", s.pressureControl, ""],
    ["二重ブラシ", DUAL_BRUSH_MODE_LABELS[s.dualBrushMode], ""],
    ["質感スケール", s.dualScalePct, "%"],
    ["質感密度", s.dualDensityPct, "%"],
    ["乱数シード", s.seed, ""],
    ["有効スタンプ数", sim.effectiveStampCount, "個"],
    ["スタンプ上限到達", sim.stampCapReached, ""],
    ["補正平滑度", sim.smoothnessScore, "点"],
    ["ジッター低減率", sim.jitterReductionPct, "%"],
    ["総弧長", sim.totalArcLengthPx, "px"],
    ["最大最小太さ比", sim.maxToMinWidthRatio === null ? "—" : sim.maxToMinWidthRatio, "倍"],
  ];
  return `\uFEFF${rows.map((row) => row.map(sanitizeCsvCell).join(",")).join("\n")}\n`;
}

export function exportBrushPackMarkdown(
  presetName: string,
  settings: BrushDynamicsSettings,
  sim: BrushStrokeSimulation,
): string {
  const s = sanitizeBrushDynamicsSettings(settings);
  const ratio =
    sim.maxToMinWidthRatio === null || !Number.isFinite(sim.maxToMinWidthRatio)
      ? "—"
      : `${sim.maxToMinWidthRatio.toFixed(1)}×`;
  const lines = [
    `# ブラシ力学設定: ${sanitizeMarkdownText(presetName)}`,
    "",
    "| 項目 | 設定値 |",
    "| :--- | :--- |",
    `| サイズ / 間隔 | ${sanitizeMarkdownText(s.sizePx)} px / ${sanitizeMarkdownText(s.spacingPct)} % |`,
    `| 入り抜き | 開始 ${sanitizeMarkdownText(s.startTaperPct)} % / 終了 ${sanitizeMarkdownText(s.endTaperPct)} % / 最小径 ${sanitizeMarkdownText(s.minDiameterPct)} % |`,
    `| 筆圧カーブ | ${sanitizeMarkdownText(PRESSURE_PRESET_LABELS[s.pressurePreset])}（ガンマ ${sanitizeMarkdownText(s.pressureGamma)} / 対照点 ${sanitizeMarkdownText(s.pressureControl)}） |`,
    `| 手ぶれ補正 | ${sanitizeMarkdownText(STABILIZER_MODE_LABELS[s.stabilizerMode])}（強度 ${sanitizeMarkdownText(s.stabilizerStrengthPct)} % / 窓 ${sanitizeMarkdownText(s.windowSize)} / 半径 ${sanitizeMarkdownText(s.lazyRadiusPx)} px） |`,
    `| 散布・ジッター | 散布 ${sanitizeMarkdownText(s.scatterPx)} px（両軸: ${sanitizeMarkdownText(s.scatterBothAxes)}）/ サイズ ${sanitizeMarkdownText(s.sizeJitterPct)} % / 角度 ${sanitizeMarkdownText(s.angleJitterDeg)} deg / 不透明度 ${sanitizeMarkdownText(s.opacityJitterPct)} % |`,
    `| 先端・流量 | 流量 ${sanitizeMarkdownText(s.flowPct)} % / 扁平率 ${sanitizeMarkdownText(s.roundnessPct)} % / 角度 ${sanitizeMarkdownText(s.angleDeg)} deg |`,
    `| 二重ブラシ質感 | ${sanitizeMarkdownText(DUAL_BRUSH_MODE_LABELS[s.dualBrushMode])}（スケール ${sanitizeMarkdownText(s.dualScalePct)} % / 密度 ${sanitizeMarkdownText(s.dualDensityPct)} %） |`,
    `| 乱数シード | ${sanitizeMarkdownText(s.seed)} |`,
    "",
    "## 線質指標",
    `- 有効スタンプ数: ${sanitizeMarkdownText(sim.effectiveStampCount)}${sim.stampCapReached ? "（上限到達）" : ""}`,
    `- 補正平滑度: ${sanitizeMarkdownText(sim.smoothnessScore)} / 100`,
    `- ジッター低減率: ${sanitizeMarkdownText(sim.jitterReductionPct)} %`,
    `- 最大/最小太さ比: ${sanitizeMarkdownText(ratio)}`,
    `- 総弧長: ${sanitizeMarkdownText(sim.totalArcLengthPx)} px`,
  ];
  return `${lines.join("\n")}\n`;
}

export function buildStrokePolylinePoints(points: readonly StrokePoint[]): string {
  const out: string[] = [];
  for (const pt of points) {
    if (pt && Number.isFinite(pt.x) && Number.isFinite(pt.y)) {
      out.push(`${fmtNum(pt.x, 1)},${fmtNum(pt.y, 1)}`);
    }
  }
  return out.join(" ");
}

export function buildPressureCurvePolyline(
  preset: PressureCurvePreset,
  gamma: number,
  control: number,
  width = 160,
  height = 84,
  pad = 8,
): string {
  const safeW = Number.isFinite(width) && width > pad * 2 ? width : 160;
  const safeH = Number.isFinite(height) && height > pad * 2 ? height : 84;
  const innerW = safeW - pad * 2;
  const innerH = safeH - pad * 2;
  const coords: string[] = [];
  for (let i = 0; i <= 40; i += 1) {
    const p = i / 40;
    const yVal = evaluatePressureCurve(p, preset, gamma, control);
    const x = pad + p * innerW;
    const y = pad + (1 - yVal) * innerH;
    coords.push(`${fmtNum(x, 1)},${fmtNum(y, 1)}`);
  }
  return coords.join(" ");
}

const EXPORT_SVG_HEX = {
  bg: "#141518",
  grid: "#2b2f37",
  rawLine: "#d9a441",
  stabLine: "#4b8df8",
  stampFill: "#e6e8ec",
  stampDual: "#6ba5ff",
  text: "#b0b6c2",
} as const;

export function exportBrushPackSvg(
  presetName: string,
  settings: BrushDynamicsSettings,
  sim: BrushStrokeSimulation,
  showRawOverlay = true,
  width = 240,
  height = 84,
): string {
  const safeW = Number.isFinite(width) && width >= 40 ? Math.round(width) : 240;
  const safeH = Number.isFinite(height) && height >= 40 ? Math.round(height) : 84;
  const s = sanitizeBrushDynamicsSettings(settings);
  const label = sanitizeXmlText(stripLocalPathsProtectingLeadingUrl(presetName));
  const rawPts = buildStrokePolylinePoints(sim.rawPoints);
  const stabPts = buildStrokePolylinePoints(sim.stabilizedPoints);

  const stampNodes = sim.stamps
    .map((st) => {
      const fill = s.dualBrushMode === "off" ? EXPORT_SVG_HEX.stampFill : EXPORT_SVG_HEX.stampDual;
      return `<ellipse cx="${fmtNum(st.x, 1)}" cy="${fmtNum(st.y, 1)}" rx="${fmtNum(Math.max(0.2, st.radiusX), 2)}" ry="${fmtNum(Math.max(0.2, st.radiusY), 2)}" fill="${fill}" fill-opacity="${fmtNum(st.opacity, 3)}" transform="rotate(${fmtNum(st.angleDeg, 1)} ${fmtNum(st.x, 1)} ${fmtNum(st.y, 1)})"/>`;
    })
    .join("");

  const rawOverlay =
    showRawOverlay && rawPts
      ? `<polyline fill="none" stroke="${EXPORT_SVG_HEX.rawLine}" stroke-width="1" stroke-dasharray="3 2" points="${rawPts}"/>`
      : "";
  const stabOverlay = stabPts
    ? `<polyline fill="none" stroke="${EXPORT_SVG_HEX.stabLine}" stroke-width="1" points="${stabPts}"/>`
    : "";

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${safeW} ${safeH}" width="${safeW}" height="${safeH}" role="img" aria-label="${label}" data-dual-brush-mode="${s.dualBrushMode}" data-dual-scale="${s.dualScalePct}" data-dual-density="${s.dualDensityPct}" data-stamp-cap-reached="${sim.stampCapReached ? "true" : "false"}">`,
    `<rect width="${safeW}" height="${safeH}" fill="${EXPORT_SVG_HEX.bg}" rx="3"/>`,
    `<line x1="0" y1="${fmtNum(safeH / 2, 1)}" x2="${safeW}" y2="${fmtNum(safeH / 2, 1)}" stroke="${EXPORT_SVG_HEX.grid}" stroke-width="1"/>`,
    stampNodes,
    rawOverlay,
    stabOverlay,
    `<text x="6" y="${safeH - 5}" fill="${EXPORT_SVG_HEX.text}" font-size="10" font-family="sans-serif">${label}</text>`,
    `</svg>`,
  ].join("");
}
