export type HslQualifierPresetId =
  "skin_protect_grade" | "sky_deep_blue" | "foliage_vibrant" | "crimson_accent";

export interface HslQualifierGrade {
  hueShiftDeg: number;
  saturation: number;
  exposure: number;
  temperature: number;
}

export interface HslQualifierConfig {
  enabled: boolean;
  hueCenterDeg: number;
  hueWidthDeg: number;
  hueSoftnessDeg: number;
  satMin: number;
  satMax: number;
  satSoftness: number;
  lumMin: number;
  lumMax: number;
  lumSoftness: number;
  invert: boolean;
  showMatteOverlay: boolean;
  grade: HslQualifierGrade;
}

export interface HslQualifierPresetSpec {
  readonly id: HslQualifierPresetId;
  readonly label: string;
  readonly description: string;
  readonly config: HslQualifierConfig;
}

export interface HslColor {
  readonly h: number;
  readonly s: number;
  readonly l: number;
}

export interface RgbColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface HueSpectrumSegment {
  readonly startDeg: number;
  readonly endDeg: number;
}

export const MIN_HSL_HUE_WIDTH_DEG = 5;
export const MAX_HSL_HUE_WIDTH_DEG = 180;
export const MIN_HSL_HUE_SOFTNESS_DEG = 0;
export const MAX_HSL_HUE_SOFTNESS_DEG = 60;
export const MIN_HSL_UNIT = 0;
export const MAX_HSL_UNIT = 1;
export const MIN_HSL_GRADE_HUE_SHIFT_DEG = -180;
export const MAX_HSL_GRADE_HUE_SHIFT_DEG = 180;
export const MIN_HSL_GRADE_EXPOSURE = -2;
export const MAX_HSL_GRADE_EXPOSURE = 2;

export const HSL_QUALIFIER_PRESETS: readonly HslQualifierPresetSpec[] = [
  {
    id: "skin_protect_grade",
    label: "肌色を整える",
    description: "色相 22° 付近の暖色肌域を抽出して自然な血色と明るさに整えます",
    config: {
      enabled: true,
      hueCenterDeg: 22,
      hueWidthDeg: 34,
      hueSoftnessDeg: 14,
      satMin: 0.14,
      satMax: 0.72,
      satSoftness: 0.08,
      lumMin: 0.22,
      lumMax: 0.86,
      lumSoftness: 0.1,
      invert: false,
      showMatteOverlay: false,
      grade: {
        hueShiftDeg: 2,
        saturation: 0.08,
        exposure: 0.18,
        temperature: 0.1,
      },
    },
  },
  {
    id: "sky_deep_blue",
    label: "青空を深く鮮やかに",
    description: "色相 210° 付近の青域を抽出して空の深みと鮮やかさを引き出します",
    config: {
      enabled: true,
      hueCenterDeg: 210,
      hueWidthDeg: 54,
      hueSoftnessDeg: 18,
      satMin: 0.2,
      satMax: 1.0,
      satSoftness: 0.08,
      lumMin: 0.14,
      lumMax: 0.94,
      lumSoftness: 0.1,
      invert: false,
      showMatteOverlay: false,
      grade: {
        hueShiftDeg: 8,
        saturation: 0.34,
        exposure: -0.28,
        temperature: -0.18,
      },
    },
  },
  {
    id: "foliage_vibrant",
    label: "緑の木々を生き生き",
    description: "色相 115° 付近の緑域を抽出して木々や葉の瑞々しさを強調します",
    config: {
      enabled: true,
      hueCenterDeg: 115,
      hueWidthDeg: 58,
      hueSoftnessDeg: 18,
      satMin: 0.18,
      satMax: 1.0,
      satSoftness: 0.08,
      lumMin: 0.1,
      lumMax: 0.88,
      lumSoftness: 0.1,
      invert: false,
      showMatteOverlay: false,
      grade: {
        hueShiftDeg: 10,
        saturation: 0.3,
        exposure: 0.12,
        temperature: 0.06,
      },
    },
  },
  {
    id: "crimson_accent",
    label: "赤い被写体を強調",
    description: "色相 0° 付近の赤域を抽出して衣装や小物の色替え・強調を行います",
    config: {
      enabled: true,
      hueCenterDeg: 0,
      hueWidthDeg: 36,
      hueSoftnessDeg: 14,
      satMin: 0.25,
      satMax: 1.0,
      satSoftness: 0.08,
      lumMin: 0.1,
      lumMax: 0.86,
      lumSoftness: 0.1,
      invert: false,
      showMatteOverlay: false,
      grade: {
        hueShiftDeg: -14,
        saturation: 0.36,
        exposure: 0.08,
        temperature: 0.14,
      },
    },
  },
] as const;

function clampRange(value: number, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function clampByteFloat(value: number): number {
  if (value <= 0) return 0;
  if (value >= 255) return 255;
  return value;
}

function clampUnit(value: number): number {
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x < edge0 ? 0 : 1;
  const t = clampUnit((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Normalizes any hue angle in degrees onto `[0, 360)`.
 */
export function normalizeHueDeg(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  const wrapped = ((deg % 360) + 360) % 360;
  return wrapped >= 360 ? 0 : wrapped;
}

/**
 * Shortest angular distance between two hues on the 360° circle (`0..180`).
 */
export function circularHueDistanceDeg(hueA: number, hueB: number): number {
  const a = normalizeHueDeg(hueA);
  const b = normalizeHueDeg(hueB);
  const diff = Math.abs(a - b);
  return diff > 180 ? 360 - diff : diff;
}

/**
 * Exact sRGB (`0..255`) to HSL (`h: 0..360`, `s: 0..1`, `l: 0..1`).
 */
export function rgbToHsl(r: number, g: number, b: number): HslColor {
  const rn = clampByteFloat(r) / 255;
  const gn = clampByteFloat(g) / 255;
  const bn = clampByteFloat(b) / 255;

  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) * 0.5;
  const d = max - min;

  if (d <= 1e-7) {
    return { h: 0, s: 0, l };
  }

  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let hRaw: number;
  if (max === rn) {
    hRaw = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
  } else if (max === gn) {
    hRaw = ((bn - rn) / d + 2) * 60;
  } else {
    hRaw = ((rn - gn) / d + 4) * 60;
  }

  return {
    h: normalizeHueDeg(hRaw),
    s: clampUnit(s),
    l: clampUnit(l),
  };
}

function hueChannelToRgb(p: number, q: number, tInput: number): number {
  let t = tInput;
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 0.5) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

/**
 * Exact HSL (`h: 0..360`, `s: 0..1`, `l: 0..1`) to floating-point RGB (`0..255`).
 */
export function hslToRgb(h: number, s: number, l: number): RgbColor {
  const sat = clampUnit(s);
  const lum = clampUnit(l);
  if (sat <= 1e-7) {
    const v = lum * 255;
    return { r: v, g: v, b: v };
  }

  const q = lum < 0.5 ? lum * (1 + sat) : lum + sat - lum * sat;
  const p = 2 * lum - q;
  const hk = normalizeHueDeg(h) / 360;

  return {
    r: hueChannelToRgb(p, q, hk + 1 / 3) * 255,
    g: hueChannelToRgb(p, q, hk) * 255,
    b: hueChannelToRgb(p, q, hk - 1 / 3) * 255,
  };
}

export function createDefaultHslQualifierConfig(): HslQualifierConfig {
  return {
    enabled: false,
    hueCenterDeg: 210,
    hueWidthDeg: 48,
    hueSoftnessDeg: 16,
    satMin: 0.15,
    satMax: 1.0,
    satSoftness: 0.08,
    lumMin: 0.1,
    lumMax: 0.92,
    lumSoftness: 0.1,
    invert: false,
    showMatteOverlay: false,
    grade: {
      hueShiftDeg: 0,
      saturation: 0,
      exposure: 0,
      temperature: 0,
    },
  };
}

export function cloneHslQualifierConfig(config: HslQualifierConfig): HslQualifierConfig {
  return {
    ...config,
    grade: { ...config.grade },
  };
}

export interface HslQualifierCompareOptions {
  readonly ignoreMatteOverlay?: boolean;
}

export function diffHslQualifierFields(
  a: HslQualifierConfig,
  b: HslQualifierConfig,
  options: HslQualifierCompareOptions = {},
): string[] {
  const diffs: string[] = [];
  if (a.enabled !== b.enabled) diffs.push("enabled");
  if (circularHueDistanceDeg(a.hueCenterDeg, b.hueCenterDeg) >= 0.5) diffs.push("hueCenterDeg");
  if (Math.abs(a.hueWidthDeg - b.hueWidthDeg) >= 0.5) diffs.push("hueWidthDeg");
  if (Math.abs(a.hueSoftnessDeg - b.hueSoftnessDeg) >= 0.5) diffs.push("hueSoftnessDeg");
  if (Math.abs(a.satMin - b.satMin) >= 0.001) diffs.push("satMin");
  if (Math.abs(a.satMax - b.satMax) >= 0.001) diffs.push("satMax");
  if (Math.abs(a.satSoftness - b.satSoftness) >= 0.001) diffs.push("satSoftness");
  if (Math.abs(a.lumMin - b.lumMin) >= 0.001) diffs.push("lumMin");
  if (Math.abs(a.lumMax - b.lumMax) >= 0.001) diffs.push("lumMax");
  if (Math.abs(a.lumSoftness - b.lumSoftness) >= 0.001) diffs.push("lumSoftness");
  if (a.invert !== b.invert) diffs.push("invert");
  if (!options.ignoreMatteOverlay && a.showMatteOverlay !== b.showMatteOverlay) {
    diffs.push("showMatteOverlay");
  }
  if (Math.abs(a.grade.hueShiftDeg - b.grade.hueShiftDeg) >= 0.5) diffs.push("grade.hueShiftDeg");
  if (Math.abs(a.grade.saturation - b.grade.saturation) >= 0.001) diffs.push("grade.saturation");
  if (Math.abs(a.grade.exposure - b.grade.exposure) >= 0.001) diffs.push("grade.exposure");
  if (Math.abs(a.grade.temperature - b.grade.temperature) >= 0.001) diffs.push("grade.temperature");
  return diffs;
}

export function areHslQualifierConfigsEqual(
  a: HslQualifierConfig,
  b: HslQualifierConfig,
  options: HslQualifierCompareOptions = {},
): boolean {
  return diffHslQualifierFields(a, b, options).length === 0;
}

export function matchHslQualifierPresetId(config: HslQualifierConfig): HslQualifierPresetId | null {
  for (const preset of HSL_QUALIFIER_PRESETS) {
    if (areHslQualifierConfigsEqual(config, preset.config, { ignoreMatteOverlay: true })) {
      return preset.id;
    }
  }
  return null;
}

export interface SanitizedHslQualifierResult {
  readonly config: HslQualifierConfig;
  readonly clampedCount: number;
}

export function sanitizeHslQualifierConfigWithStats(raw: unknown): SanitizedHslQualifierResult {
  const defaults = createDefaultHslQualifierConfig();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { config: defaults, clampedCount: 1 };
  }
  const obj = raw as Record<string, unknown>;
  const rawGrade =
    obj.grade && typeof obj.grade === "object" && !Array.isArray(obj.grade)
      ? (obj.grade as Record<string, unknown>)
      : {};
  let clampedCount = 0;

  const takeNum = (
    value: unknown,
    min: number,
    max: number,
    fallback: number,
    roundDigits?: number,
  ): number => {
    if (value === undefined) return fallback;
    if (typeof value !== "number" || !Number.isFinite(value)) {
      clampedCount += 1;
      return fallback;
    }
    let next = value;
    if (next < min) {
      next = min;
      clampedCount += 1;
    } else if (next > max) {
      next = max;
      clampedCount += 1;
    }
    return roundDigits !== undefined ? roundTo(next, roundDigits) : Math.round(next);
  };

  let hueCenterDeg = defaults.hueCenterDeg;
  if (obj.hueCenterDeg !== undefined) {
    if (typeof obj.hueCenterDeg !== "number" || !Number.isFinite(obj.hueCenterDeg)) {
      clampedCount += 1;
    } else {
      const normalized = Math.round(normalizeHueDeg(obj.hueCenterDeg)) % 360;
      if (obj.hueCenterDeg < 0 || obj.hueCenterDeg >= 360) {
        clampedCount += 1;
      }
      hueCenterDeg = normalized;
    }
  }

  let satMin = takeNum(obj.satMin, MIN_HSL_UNIT, MAX_HSL_UNIT, defaults.satMin, 3);
  let satMax = takeNum(obj.satMax, MIN_HSL_UNIT, MAX_HSL_UNIT, defaults.satMax, 3);
  if (satMin > satMax) {
    const tmp = satMin;
    satMin = satMax;
    satMax = tmp;
    clampedCount += 1;
  }

  let lumMin = takeNum(obj.lumMin, MIN_HSL_UNIT, MAX_HSL_UNIT, defaults.lumMin, 3);
  let lumMax = takeNum(obj.lumMax, MIN_HSL_UNIT, MAX_HSL_UNIT, defaults.lumMax, 3);
  if (lumMin > lumMax) {
    const tmp = lumMin;
    lumMin = lumMax;
    lumMax = tmp;
    clampedCount += 1;
  }

  return {
    config: {
      enabled: typeof obj.enabled === "boolean" ? obj.enabled : defaults.enabled,
      hueCenterDeg,
      hueWidthDeg: takeNum(
        obj.hueWidthDeg,
        MIN_HSL_HUE_WIDTH_DEG,
        MAX_HSL_HUE_WIDTH_DEG,
        defaults.hueWidthDeg,
      ),
      hueSoftnessDeg: takeNum(
        obj.hueSoftnessDeg,
        MIN_HSL_HUE_SOFTNESS_DEG,
        MAX_HSL_HUE_SOFTNESS_DEG,
        defaults.hueSoftnessDeg,
      ),
      satMin,
      satMax,
      satSoftness: takeNum(obj.satSoftness, MIN_HSL_UNIT, MAX_HSL_UNIT, defaults.satSoftness, 3),
      lumMin,
      lumMax,
      lumSoftness: takeNum(obj.lumSoftness, MIN_HSL_UNIT, MAX_HSL_UNIT, defaults.lumSoftness, 3),
      invert: typeof obj.invert === "boolean" ? obj.invert : defaults.invert,
      showMatteOverlay: false,
      grade: {
        hueShiftDeg: takeNum(
          rawGrade.hueShiftDeg,
          MIN_HSL_GRADE_HUE_SHIFT_DEG,
          MAX_HSL_GRADE_HUE_SHIFT_DEG,
          0,
        ),
        saturation: takeNum(rawGrade.saturation, -1, 1, 0, 3),
        exposure: takeNum(rawGrade.exposure, MIN_HSL_GRADE_EXPOSURE, MAX_HSL_GRADE_EXPOSURE, 0, 3),
        temperature: takeNum(rawGrade.temperature, -1, 1, 0, 3),
      },
    },
    clampedCount,
  };
}

export function normalizeHslQualifierConfig(raw: unknown): HslQualifierConfig {
  const defaults = createDefaultHslQualifierConfig();
  if (!raw || typeof raw !== "object") {
    return defaults;
  }
  const obj = raw as Record<string, unknown>;
  const rawGrade =
    obj.grade && typeof obj.grade === "object" ? (obj.grade as Record<string, unknown>) : {};

  const rawSatMin = clampRange(obj.satMin as number, MIN_HSL_UNIT, MAX_HSL_UNIT, defaults.satMin);
  const rawSatMax = clampRange(obj.satMax as number, MIN_HSL_UNIT, MAX_HSL_UNIT, defaults.satMax);
  const satMin = roundTo(Math.min(rawSatMin, rawSatMax), 3);
  const satMax = roundTo(Math.max(rawSatMin, rawSatMax), 3);

  const rawLumMin = clampRange(obj.lumMin as number, MIN_HSL_UNIT, MAX_HSL_UNIT, defaults.lumMin);
  const rawLumMax = clampRange(obj.lumMax as number, MIN_HSL_UNIT, MAX_HSL_UNIT, defaults.lumMax);
  const lumMin = roundTo(Math.min(rawLumMin, rawLumMax), 3);
  const lumMax = roundTo(Math.max(rawLumMin, rawLumMax), 3);

  const hueCenterDeg =
    typeof obj.hueCenterDeg === "number" && Number.isFinite(obj.hueCenterDeg)
      ? Math.round(normalizeHueDeg(obj.hueCenterDeg))
      : defaults.hueCenterDeg;

  return {
    enabled: typeof obj.enabled === "boolean" ? obj.enabled : defaults.enabled,
    hueCenterDeg,
    hueWidthDeg: Math.round(
      clampRange(
        obj.hueWidthDeg as number,
        MIN_HSL_HUE_WIDTH_DEG,
        MAX_HSL_HUE_WIDTH_DEG,
        defaults.hueWidthDeg,
      ),
    ),
    hueSoftnessDeg: Math.round(
      clampRange(
        obj.hueSoftnessDeg as number,
        MIN_HSL_HUE_SOFTNESS_DEG,
        MAX_HSL_HUE_SOFTNESS_DEG,
        defaults.hueSoftnessDeg,
      ),
    ),
    satMin,
    satMax,
    satSoftness: roundTo(
      clampRange(obj.satSoftness as number, MIN_HSL_UNIT, MAX_HSL_UNIT, defaults.satSoftness),
      3,
    ),
    lumMin,
    lumMax,
    lumSoftness: roundTo(
      clampRange(obj.lumSoftness as number, MIN_HSL_UNIT, MAX_HSL_UNIT, defaults.lumSoftness),
      3,
    ),
    invert: typeof obj.invert === "boolean" ? obj.invert : defaults.invert,
    showMatteOverlay:
      typeof obj.showMatteOverlay === "boolean" ? obj.showMatteOverlay : defaults.showMatteOverlay,
    grade: {
      hueShiftDeg: Math.round(
        clampRange(
          rawGrade.hueShiftDeg as number,
          MIN_HSL_GRADE_HUE_SHIFT_DEG,
          MAX_HSL_GRADE_HUE_SHIFT_DEG,
          0,
        ),
      ),
      saturation: roundTo(clampRange(rawGrade.saturation as number, -1, 1, 0), 3),
      exposure: roundTo(
        clampRange(rawGrade.exposure as number, MIN_HSL_GRADE_EXPOSURE, MAX_HSL_GRADE_EXPOSURE, 0),
        3,
      ),
      temperature: roundTo(clampRange(rawGrade.temperature as number, -1, 1, 0), 3),
    },
  };
}

export function buildHslQualifierPresetConfig(presetId: HslQualifierPresetId): HslQualifierConfig {
  const preset = HSL_QUALIFIER_PRESETS.find((item) => item.id === presetId);
  return cloneHslQualifierConfig(preset ? preset.config : createDefaultHslQualifierConfig());
}

export function hasActiveHslQualifierGrade(grade: HslQualifierGrade): boolean {
  return (
    Math.abs(grade.hueShiftDeg) > 0.01 ||
    Math.abs(grade.saturation) > 0.001 ||
    Math.abs(grade.exposure) > 0.001 ||
    Math.abs(grade.temperature) > 0.001
  );
}

export function isHslQualifierDefault(config: HslQualifierConfig): boolean {
  const defaults = createDefaultHslQualifierConfig();
  return (
    config.enabled === defaults.enabled &&
    circularHueDistanceDeg(config.hueCenterDeg, defaults.hueCenterDeg) < 0.5 &&
    Math.abs(config.hueWidthDeg - defaults.hueWidthDeg) < 0.5 &&
    Math.abs(config.hueSoftnessDeg - defaults.hueSoftnessDeg) < 0.5 &&
    Math.abs(config.satMin - defaults.satMin) < 0.001 &&
    Math.abs(config.satMax - defaults.satMax) < 0.001 &&
    Math.abs(config.satSoftness - defaults.satSoftness) < 0.001 &&
    Math.abs(config.lumMin - defaults.lumMin) < 0.001 &&
    Math.abs(config.lumMax - defaults.lumMax) < 0.001 &&
    Math.abs(config.lumSoftness - defaults.lumSoftness) < 0.001 &&
    config.invert === defaults.invert &&
    config.showMatteOverlay === defaults.showMatteOverlay &&
    !hasActiveHslQualifierGrade(config.grade)
  );
}

/**
 * Splits a circular hue band `[centerDeg - halfSpanDeg, centerDeg + halfSpanDeg]`
 * into 1 or 2 non-wrapping segments within `[0, 360]` for spectrum bar visualization.
 */
export function computeHueSpectrumSegments(
  centerDeg: number,
  halfSpanDeg: number,
): HueSpectrumSegment[] {
  const clampedHalf = Math.max(0, Math.min(180, halfSpanDeg));
  if (clampedHalf <= 0) return [];
  if (clampedHalf >= 180) {
    return [{ startDeg: 0, endDeg: 360 }];
  }
  const center = normalizeHueDeg(centerDeg);
  const start = center - clampedHalf;
  const end = center + clampedHalf;

  if (start < 0) {
    return [
      { startDeg: 360 + start, endDeg: 360 },
      { startDeg: 0, endDeg: end },
    ];
  }
  if (end > 360) {
    return [
      { startDeg: start, endDeg: 360 },
      { startDeg: 0, endDeg: end - 360 },
    ];
  }
  return [{ startDeg: start, endDeg: end }];
}

function evaluateRangeMask(value: number, min: number, max: number, softness: number): number {
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  const soft = Math.max(0, softness);

  let lowMask = 1;
  if (value < lo) {
    lowMask = soft <= 1e-6 ? 0 : smoothstep(lo - soft, lo, value);
  }

  let highMask = 1;
  if (value > hi) {
    highMask = soft <= 1e-6 ? 0 : 1 - smoothstep(hi, hi + soft, value);
  }

  return lowMask * highMask;
}

function evaluateMaskFromHsl(
  h: number,
  s: number,
  l: number,
  hueCenterDeg: number,
  hueHalfWidthDeg: number,
  hueSoftnessDeg: number,
  satMin: number,
  satMax: number,
  satSoftness: number,
  lumMin: number,
  lumMax: number,
  lumSoftness: number,
  invert: boolean,
): number {
  const hueDist = circularHueDistanceDeg(h, hueCenterDeg);
  let hueMask: number;
  if (hueDist <= hueHalfWidthDeg) {
    hueMask = 1;
  } else if (hueSoftnessDeg <= 1e-6 || hueDist >= hueHalfWidthDeg + hueSoftnessDeg) {
    hueMask = 0;
  } else {
    hueMask = 1 - smoothstep(hueHalfWidthDeg, hueHalfWidthDeg + hueSoftnessDeg, hueDist);
  }

  const satMask = evaluateRangeMask(s, satMin, satMax, satSoftness);
  const lumMask = evaluateRangeMask(l, lumMin, lumMax, lumSoftness);

  const rawMask = hueMask * satMask * lumMask;
  const mask = invert ? 1 - rawMask : rawMask;
  return clampUnit(mask);
}

/**
 * Pure per-pixel HSL qualifier mask evaluator in `[0, 1]`.
 * Uses exact RGB->HSL conversion, circular hue distance (`0° == 360°`),
 * smoothstep feathering on Hue / Saturation / Luminance, and optional inversion.
 */
export function evaluateHslQualifierMask(
  r: number,
  g: number,
  b: number,
  config: HslQualifierConfig,
): number {
  const { h, s, l } = rgbToHsl(r, g, b);
  const hueCenter = normalizeHueDeg(config.hueCenterDeg);
  const hueHalfWidth =
    clampRange(config.hueWidthDeg, MIN_HSL_HUE_WIDTH_DEG, MAX_HSL_HUE_WIDTH_DEG, 48) * 0.5;
  const hueSoftness = clampRange(
    config.hueSoftnessDeg,
    MIN_HSL_HUE_SOFTNESS_DEG,
    MAX_HSL_HUE_SOFTNESS_DEG,
    16,
  );
  const satMin = clampRange(config.satMin, MIN_HSL_UNIT, MAX_HSL_UNIT, 0.15);
  const satMax = clampRange(config.satMax, MIN_HSL_UNIT, MAX_HSL_UNIT, 1.0);
  const satSoftness = clampRange(config.satSoftness, MIN_HSL_UNIT, MAX_HSL_UNIT, 0.08);
  const lumMin = clampRange(config.lumMin, MIN_HSL_UNIT, MAX_HSL_UNIT, 0.1);
  const lumMax = clampRange(config.lumMax, MIN_HSL_UNIT, MAX_HSL_UNIT, 0.92);
  const lumSoftness = clampRange(config.lumSoftness, MIN_HSL_UNIT, MAX_HSL_UNIT, 0.1);

  return evaluateMaskFromHsl(
    h,
    s,
    l,
    hueCenter,
    hueHalfWidth,
    hueSoftness,
    satMin,
    satMax,
    satSoftness,
    lumMin,
    lumMax,
    lumSoftness,
    config.invert,
  );
}

/**
 * Fast in-place RGBA pixel processor applying selective secondary HSL grading
 * (hue shift, saturation, exposure, temperature) weighted by the qualifier mask,
 * plus optional highlight matte preview (selected pixels full color, unselected neutral gray).
 * Zero-cost early exit when `!config.enabled`.
 */
export function applyHslQualifierToRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  config: HslQualifierConfig,
): void {
  if (!config.enabled || width <= 0 || height <= 0) return;

  const hasGrade = hasActiveHslQualifierGrade(config.grade);
  const showMatte = config.showMatteOverlay;
  if (!hasGrade && !showMatte) return;

  const hueCenter = normalizeHueDeg(config.hueCenterDeg);
  const hueHalfWidth =
    clampRange(config.hueWidthDeg, MIN_HSL_HUE_WIDTH_DEG, MAX_HSL_HUE_WIDTH_DEG, 48) * 0.5;
  const hueSoftness = clampRange(
    config.hueSoftnessDeg,
    MIN_HSL_HUE_SOFTNESS_DEG,
    MAX_HSL_HUE_SOFTNESS_DEG,
    16,
  );
  const satMin = clampRange(config.satMin, MIN_HSL_UNIT, MAX_HSL_UNIT, 0.15);
  const satMax = clampRange(config.satMax, MIN_HSL_UNIT, MAX_HSL_UNIT, 1.0);
  const satSoftness = clampRange(config.satSoftness, MIN_HSL_UNIT, MAX_HSL_UNIT, 0.08);
  const lumMin = clampRange(config.lumMin, MIN_HSL_UNIT, MAX_HSL_UNIT, 0.1);
  const lumMax = clampRange(config.lumMax, MIN_HSL_UNIT, MAX_HSL_UNIT, 0.92);
  const lumSoftness = clampRange(config.lumSoftness, MIN_HSL_UNIT, MAX_HSL_UNIT, 0.1);
  const invert = config.invert;

  const hueShiftDeg = clampRange(
    config.grade.hueShiftDeg,
    MIN_HSL_GRADE_HUE_SHIFT_DEG,
    MAX_HSL_GRADE_HUE_SHIFT_DEG,
    0,
  );
  const satFactor = 1 + clampRange(config.grade.saturation, -1, 1, 0);
  const exposureGain =
    2 ** clampRange(config.grade.exposure, MIN_HSL_GRADE_EXPOSURE, MAX_HSL_GRADE_EXPOSURE, 0);
  const tempShift = clampRange(config.grade.temperature, -1, 1, 0) * 28;
  const hasHslAdjust = Math.abs(hueShiftDeg) > 0.01 || Math.abs(satFactor - 1) > 0.001;

  const pixelCount = Math.min(width * height, Math.floor(rgba.length / 4));
  for (let i = 0; i < pixelCount; i += 1) {
    const idx = i * 4;
    const origR = rgba[idx];
    const origG = rgba[idx + 1];
    const origB = rgba[idx + 2];

    const { h, s, l } = rgbToHsl(origR, origG, origB);
    const mask = evaluateMaskFromHsl(
      h,
      s,
      l,
      hueCenter,
      hueHalfWidth,
      hueSoftness,
      satMin,
      satMax,
      satSoftness,
      lumMin,
      lumMax,
      lumSoftness,
      invert,
    );

    if (mask <= 0 && !showMatte) {
      continue;
    }

    let outR = origR;
    let outG = origG;
    let outB = origB;

    if (hasGrade && mask > 0) {
      let gr = origR;
      let gg = origG;
      let gb = origB;

      if (hasHslAdjust) {
        const shifted = hslToRgb(normalizeHueDeg(h + hueShiftDeg), clampUnit(s * satFactor), l);
        gr = shifted.r;
        gg = shifted.g;
        gb = shifted.b;
      }

      gr = clampByteFloat(gr * exposureGain + tempShift);
      gg = clampByteFloat(gg * exposureGain);
      gb = clampByteFloat(gb * exposureGain - tempShift);

      outR = origR + (gr - origR) * mask;
      outG = origG + (gg - origG) * mask;
      outB = origB + (gb - origB) * mask;
    }

    if (showMatte) {
      const outside = 1 - mask;
      if (outside > 0.001) {
        // Highlight Matte mode: selected pixels stay full color, unselected dim to neutral studio gray
        const gray = 0.2126 * outR + 0.7152 * outG + 0.0722 * outB;
        const dimGray = gray * 0.35 + 42;
        outR = outR * mask + dimGray * outside;
        outG = outG * mask + dimGray * outside;
        outB = outB * mask + dimGray * outside;
      }
    }

    rgba[idx] = Math.round(clampByteFloat(outR));
    rgba[idx + 1] = Math.round(clampByteFloat(outG));
    rgba[idx + 2] = Math.round(clampByteFloat(outB));
  }
}
