export type GroundReflectionPresetId =
  | "studio_product"
  | "glossy_table"
  | "dramatic_long_shadow"
  | "soft_contact_only"
  | "neon_floor_glow";

export interface GroundReflectionConfig {
  readonly enabled: boolean;
  readonly bypassed: boolean;
  readonly presetId: GroundReflectionPresetId | null;
  // Ground Cast Shadow
  readonly shadowEnabled: boolean;
  readonly shadowOpacity: number;
  readonly shadowSkewDeg: number;
  readonly shadowScaleY: number;
  readonly shadowBlurPx: number;
  readonly contactTightness: number;
  readonly shadowColorHex: string;
  readonly groundOffsetPx: number;
  // Glossy Floor Mirror Reflection
  readonly reflectionEnabled: boolean;
  readonly reflectionOpacity: number;
  readonly reflectionHeightRatio: number;
  readonly reflectionFadeCurve: number;
  readonly reflectionBlurPx: number;
  readonly reflectionGapPx: number;
}

export type GroundReflectionParamsPatch = Partial<Omit<GroundReflectionConfig, "presetId">>;

export interface GroundReflectionPresetMeta {
  readonly id: GroundReflectionPresetId;
  readonly label: string;
  readonly description: string;
  readonly values: Omit<GroundReflectionConfig, "enabled" | "bypassed" | "presetId">;
}

export interface GroundReflectionImageDataLike {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

export interface GroundContentBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly baseMinX: number;
  readonly baseMaxX: number;
}

export const GROUND_OPAQUE_ALPHA_THRESHOLD = 12;

export const GROUND_SHADOW_OPACITY_MIN = 0;
export const GROUND_SHADOW_OPACITY_MAX = 1;
export const GROUND_SHADOW_SKEW_MIN = -65;
export const GROUND_SHADOW_SKEW_MAX = 65;
export const GROUND_SHADOW_SCALE_Y_MIN = 0.1;
export const GROUND_SHADOW_SCALE_Y_MAX = 1.2;
export const GROUND_SHADOW_BLUR_MIN = 0;
export const GROUND_SHADOW_BLUR_MAX = 40;
export const GROUND_CONTACT_TIGHTNESS_MIN = 0;
export const GROUND_CONTACT_TIGHTNESS_MAX = 1;
export const GROUND_OFFSET_PX_MIN = -40;
export const GROUND_OFFSET_PX_MAX = 80;

export const GROUND_REFLECTION_OPACITY_MIN = 0;
export const GROUND_REFLECTION_OPACITY_MAX = 1;
export const GROUND_REFLECTION_HEIGHT_RATIO_MIN = 0.1;
export const GROUND_REFLECTION_HEIGHT_RATIO_MAX = 1.0;
export const GROUND_REFLECTION_FADE_CURVE_MIN = 0.5;
export const GROUND_REFLECTION_FADE_CURVE_MAX = 3.0;
export const GROUND_REFLECTION_BLUR_MIN = 0;
export const GROUND_REFLECTION_BLUR_MAX = 24;
export const GROUND_REFLECTION_GAP_MIN = -20;
export const GROUND_REFLECTION_GAP_MAX = 40;

export const DEFAULT_GROUND_SHADOW_COLOR_HEX = "#090d16";

const VALID_PRESET_IDS = new Set<GroundReflectionPresetId>([
  "studio_product",
  "glossy_table",
  "dramatic_long_shadow",
  "soft_contact_only",
  "neon_floor_glow",
]);

export const GROUND_REFLECTION_PRESETS: readonly GroundReflectionPresetMeta[] = [
  {
    id: "studio_product",
    label: "スタジオ商品撮影",
    description: "自然な斜め接地影と足元の密着影に、控えめなアクリル床反射を添える定番仕上げ",
    values: {
      shadowEnabled: true,
      shadowOpacity: 0.52,
      shadowSkewDeg: 24,
      shadowScaleY: 0.36,
      shadowBlurPx: 10,
      contactTightness: 0.78,
      shadowColorHex: "#090d16",
      groundOffsetPx: 0,
      reflectionEnabled: true,
      reflectionOpacity: 0.28,
      reflectionHeightRatio: 0.42,
      reflectionFadeCurve: 1.9,
      reflectionBlurPx: 2,
      reflectionGapPx: 1,
    },
  },
  {
    id: "glossy_table",
    label: "艶ありテーブル反射",
    description: "ガラスやピアノブラック天板のようなクッキリ長い鏡面リフレクションと締まった足元影",
    values: {
      shadowEnabled: true,
      shadowOpacity: 0.38,
      shadowSkewDeg: 0,
      shadowScaleY: 0.18,
      shadowBlurPx: 5,
      contactTightness: 0.85,
      shadowColorHex: "#06080f",
      groundOffsetPx: 0,
      reflectionEnabled: true,
      reflectionOpacity: 0.68,
      reflectionHeightRatio: 0.75,
      reflectionFadeCurve: 1.25,
      reflectionBlurPx: 1,
      reflectionGapPx: 0,
    },
  },
  {
    id: "dramatic_long_shadow",
    label: "斜めロングシャドウ",
    description: "低い角度のスポットライトで斜め方向へ大きく伸びる立体的なキャストシャドウ",
    values: {
      shadowEnabled: true,
      shadowOpacity: 0.62,
      shadowSkewDeg: 52,
      shadowScaleY: 0.68,
      shadowBlurPx: 14,
      contactTightness: 0.72,
      shadowColorHex: "#090d16",
      groundOffsetPx: 0,
      reflectionEnabled: false,
      reflectionOpacity: 0,
      reflectionHeightRatio: 0.4,
      reflectionFadeCurve: 1.8,
      reflectionBlurPx: 3,
      reflectionGapPx: 2,
    },
  },
  {
    id: "soft_contact_only",
    label: "足元ソフト接地影のみ",
    description: "反射なしで足元だけを自然に接地させ、浮き感を消すバナー・サムネイル向け仕上げ",
    values: {
      shadowEnabled: true,
      shadowOpacity: 0.58,
      shadowSkewDeg: 0,
      shadowScaleY: 0.22,
      shadowBlurPx: 12,
      contactTightness: 0.92,
      shadowColorHex: "#080b12",
      groundOffsetPx: 0,
      reflectionEnabled: false,
      reflectionOpacity: 0,
      reflectionHeightRatio: 0.35,
      reflectionFadeCurve: 2.0,
      reflectionBlurPx: 4,
      reflectionGapPx: 2,
    },
  },
  {
    id: "neon_floor_glow",
    label: "ネオン床反射",
    description: "濡れたステージや暗所フロアのように柔らかく広がる高輝度リフレクションと深い影",
    values: {
      shadowEnabled: true,
      shadowOpacity: 0.48,
      shadowSkewDeg: -30,
      shadowScaleY: 0.45,
      shadowBlurPx: 18,
      contactTightness: 0.6,
      shadowColorHex: "#120926",
      groundOffsetPx: 2,
      reflectionEnabled: true,
      reflectionOpacity: 0.78,
      reflectionHeightRatio: 0.88,
      reflectionFadeCurve: 0.95,
      reflectionBlurPx: 5,
      reflectionGapPx: 3,
    },
  },
];

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function asFiniteNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function normalizeHexColor(
  raw: unknown,
  fallback = DEFAULT_GROUND_SHADOW_COLOR_HEX,
): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(trimmed)) return trimmed;
  if (/^#[0-9a-f]{3}$/.test(trimmed)) {
    const r = trimmed[1];
    const g = trimmed[2];
    const b = trimmed[3];
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return fallback;
}

function parseHexRgb(hex: string): readonly [number, number, number] {
  const normalized = normalizeHexColor(hex);
  const r = Number.parseInt(normalized.slice(1, 3), 16);
  const g = Number.parseInt(normalized.slice(3, 5), 16);
  const b = Number.parseInt(normalized.slice(5, 7), 16);
  return [r, g, b];
}

export function createDefaultGroundReflectionConfig(): GroundReflectionConfig {
  return {
    enabled: false,
    bypassed: false,
    presetId: null,
    shadowEnabled: true,
    shadowOpacity: 0.45,
    shadowSkewDeg: 22,
    shadowScaleY: 0.38,
    shadowBlurPx: 10,
    contactTightness: 0.65,
    shadowColorHex: DEFAULT_GROUND_SHADOW_COLOR_HEX,
    groundOffsetPx: 0,
    reflectionEnabled: false,
    reflectionOpacity: 0.48,
    reflectionHeightRatio: 0.55,
    reflectionFadeCurve: 1.6,
    reflectionBlurPx: 2,
    reflectionGapPx: 2,
  };
}

export function cloneGroundReflectionConfig(
  config: GroundReflectionConfig,
): GroundReflectionConfig {
  return { ...config };
}

export function resetGroundReflectionConfig(): GroundReflectionConfig {
  return createDefaultGroundReflectionConfig();
}

export function normalizeGroundReflectionConfig(raw: unknown): GroundReflectionConfig {
  const fallback = createDefaultGroundReflectionConfig();
  if (!raw || typeof raw !== "object") return fallback;
  const obj = raw as Record<string, unknown>;
  const presetCandidate = obj.presetId;
  const presetId: GroundReflectionPresetId | null =
    typeof presetCandidate === "string" &&
    VALID_PRESET_IDS.has(presetCandidate as GroundReflectionPresetId)
      ? (presetCandidate as GroundReflectionPresetId)
      : null;

  return {
    enabled: typeof obj.enabled === "boolean" ? obj.enabled : fallback.enabled,
    bypassed: typeof obj.bypassed === "boolean" ? obj.bypassed : fallback.bypassed,
    presetId,
    shadowEnabled:
      typeof obj.shadowEnabled === "boolean" ? obj.shadowEnabled : fallback.shadowEnabled,
    shadowOpacity: roundTo(
      clamp(
        asFiniteNumber(obj.shadowOpacity, fallback.shadowOpacity),
        GROUND_SHADOW_OPACITY_MIN,
        GROUND_SHADOW_OPACITY_MAX,
      ),
      3,
    ),
    shadowSkewDeg: roundTo(
      clamp(
        asFiniteNumber(obj.shadowSkewDeg, fallback.shadowSkewDeg),
        GROUND_SHADOW_SKEW_MIN,
        GROUND_SHADOW_SKEW_MAX,
      ),
      1,
    ),
    shadowScaleY: roundTo(
      clamp(
        asFiniteNumber(obj.shadowScaleY, fallback.shadowScaleY),
        GROUND_SHADOW_SCALE_Y_MIN,
        GROUND_SHADOW_SCALE_Y_MAX,
      ),
      3,
    ),
    shadowBlurPx: roundTo(
      clamp(
        asFiniteNumber(obj.shadowBlurPx, fallback.shadowBlurPx),
        GROUND_SHADOW_BLUR_MIN,
        GROUND_SHADOW_BLUR_MAX,
      ),
      1,
    ),
    contactTightness: roundTo(
      clamp(
        asFiniteNumber(obj.contactTightness, fallback.contactTightness),
        GROUND_CONTACT_TIGHTNESS_MIN,
        GROUND_CONTACT_TIGHTNESS_MAX,
      ),
      3,
    ),
    shadowColorHex: normalizeHexColor(obj.shadowColorHex, fallback.shadowColorHex),
    groundOffsetPx: Math.round(
      clamp(
        asFiniteNumber(obj.groundOffsetPx, fallback.groundOffsetPx),
        GROUND_OFFSET_PX_MIN,
        GROUND_OFFSET_PX_MAX,
      ),
    ),
    reflectionEnabled:
      typeof obj.reflectionEnabled === "boolean"
        ? obj.reflectionEnabled
        : fallback.reflectionEnabled,
    reflectionOpacity: roundTo(
      clamp(
        asFiniteNumber(obj.reflectionOpacity, fallback.reflectionOpacity),
        GROUND_REFLECTION_OPACITY_MIN,
        GROUND_REFLECTION_OPACITY_MAX,
      ),
      3,
    ),
    reflectionHeightRatio: roundTo(
      clamp(
        asFiniteNumber(obj.reflectionHeightRatio, fallback.reflectionHeightRatio),
        GROUND_REFLECTION_HEIGHT_RATIO_MIN,
        GROUND_REFLECTION_HEIGHT_RATIO_MAX,
      ),
      3,
    ),
    reflectionFadeCurve: roundTo(
      clamp(
        asFiniteNumber(obj.reflectionFadeCurve, fallback.reflectionFadeCurve),
        GROUND_REFLECTION_FADE_CURVE_MIN,
        GROUND_REFLECTION_FADE_CURVE_MAX,
      ),
      2,
    ),
    reflectionBlurPx: roundTo(
      clamp(
        asFiniteNumber(obj.reflectionBlurPx, fallback.reflectionBlurPx),
        GROUND_REFLECTION_BLUR_MIN,
        GROUND_REFLECTION_BLUR_MAX,
      ),
      1,
    ),
    reflectionGapPx: Math.round(
      clamp(
        asFiniteNumber(obj.reflectionGapPx, fallback.reflectionGapPx),
        GROUND_REFLECTION_GAP_MIN,
        GROUND_REFLECTION_GAP_MAX,
      ),
    ),
  };
}

export function hasActiveGroundReflection(config: GroundReflectionConfig): boolean {
  if (!config.enabled || config.bypassed) return false;
  const shadowActive = config.shadowEnabled && config.shadowOpacity > 0.001;
  const reflectionActive = config.reflectionEnabled && config.reflectionOpacity > 0.001;
  return shadowActive || reflectionActive;
}

export function isDefaultGroundReflectionConfig(config: GroundReflectionConfig): boolean {
  const def = createDefaultGroundReflectionConfig();
  return (
    config.enabled === def.enabled &&
    config.bypassed === def.bypassed &&
    config.presetId === def.presetId &&
    config.shadowEnabled === def.shadowEnabled &&
    Math.abs(config.shadowOpacity - def.shadowOpacity) < 1e-4 &&
    Math.abs(config.shadowSkewDeg - def.shadowSkewDeg) < 1e-4 &&
    Math.abs(config.shadowScaleY - def.shadowScaleY) < 1e-4 &&
    Math.abs(config.shadowBlurPx - def.shadowBlurPx) < 1e-4 &&
    Math.abs(config.contactTightness - def.contactTightness) < 1e-4 &&
    config.shadowColorHex === def.shadowColorHex &&
    config.groundOffsetPx === def.groundOffsetPx &&
    config.reflectionEnabled === def.reflectionEnabled &&
    Math.abs(config.reflectionOpacity - def.reflectionOpacity) < 1e-4 &&
    Math.abs(config.reflectionHeightRatio - def.reflectionHeightRatio) < 1e-4 &&
    Math.abs(config.reflectionFadeCurve - def.reflectionFadeCurve) < 1e-4 &&
    Math.abs(config.reflectionBlurPx - def.reflectionBlurPx) < 1e-4 &&
    config.reflectionGapPx === def.reflectionGapPx
  );
}

export function applyGroundReflectionPreset(
  presetId: GroundReflectionPresetId,
): GroundReflectionConfig {
  const preset =
    GROUND_REFLECTION_PRESETS.find((item) => item.id === presetId) ?? GROUND_REFLECTION_PRESETS[0];
  return normalizeGroundReflectionConfig({
    enabled: true,
    bypassed: false,
    presetId: preset.id,
    ...preset.values,
  });
}

export function updateGroundReflectionParams(
  config: GroundReflectionConfig,
  patch: GroundReflectionParamsPatch,
): GroundReflectionConfig {
  return normalizeGroundReflectionConfig({
    ...config,
    ...patch,
    presetId: null,
  });
}

export function toggleGroundReflectionEnabled(
  config: GroundReflectionConfig,
): GroundReflectionConfig {
  return normalizeGroundReflectionConfig({
    ...config,
    enabled: !config.enabled,
  });
}

export function toggleGroundReflectionBypass(
  config: GroundReflectionConfig,
): GroundReflectionConfig {
  return normalizeGroundReflectionConfig({
    ...config,
    bypassed: !config.bypassed,
  });
}

/**
 * Automatically detects the opaque content bounding box (and bottom footprint span)
 * of a cut-out, shape, or text layer where alpha > threshold.
 */
export function detectOpaqueContentBounds(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  alphaThreshold = GROUND_OPAQUE_ALPHA_THRESHOLD,
): GroundContentBounds | null {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) return null;

  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;

  for (let y = 0; y < height; y += 1) {
    const rowBase = y * width * 4;
    for (let x = 0; x < width; x += 1) {
      if (rgba[rowBase + x * 4 + 3] > alphaThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) return null;

  const subjectH = maxY - minY + 1;
  const baseBandTop = Math.max(minY, maxY - Math.max(2, Math.round(subjectH * 0.12)));
  let baseMinX = width;
  let baseMaxX = -1;
  for (let y = baseBandTop; y <= maxY; y += 1) {
    const rowBase = y * width * 4;
    for (let x = minX; x <= maxX; x += 1) {
      if (rgba[rowBase + x * 4 + 3] > alphaThreshold) {
        if (x < baseMinX) baseMinX = x;
        if (x > baseMaxX) baseMaxX = x;
      }
    }
  }

  if (baseMaxX < baseMinX) {
    baseMinX = minX;
    baseMaxX = maxX;
  }

  return { minX, maxX, minY, maxY, baseMinX, baseMaxX };
}

function sampleAlphaBilinear(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  x: number,
  y: number,
): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = x0 + 1;
  const y1 = y0 + 1;
  const fx = x - x0;
  const fy = y - y0;

  const a00 = x0 >= 0 && x0 < width && y0 >= 0 && y0 < height ? rgba[(y0 * width + x0) * 4 + 3] : 0;
  const a10 = x1 >= 0 && x1 < width && y0 >= 0 && y0 < height ? rgba[(y0 * width + x1) * 4 + 3] : 0;
  const a01 = x0 >= 0 && x0 < width && y1 >= 0 && y1 < height ? rgba[(y1 * width + x0) * 4 + 3] : 0;
  const a11 = x1 >= 0 && x1 < width && y1 >= 0 && y1 < height ? rgba[(y1 * width + x1) * 4 + 3] : 0;

  const top = a00 * (1 - fx) + a10 * fx;
  const bot = a01 * (1 - fx) + a11 * fx;
  return (top * (1 - fy) + bot * fy) / 255;
}

function samplePremulRgbaBilinear(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  x: number,
  y: number,
  out: Float32Array,
): void {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = x0 + 1;
  const y1 = y0 + 1;
  const fx = x - x0;
  const fy = y - y0;

  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;

  let r = 0;
  let g = 0;
  let b = 0;
  let a = 0;

  if (x0 >= 0 && x0 < width && y0 >= 0 && y0 < height) {
    const idx = (y0 * width + x0) * 4;
    const sa = rgba[idx + 3] / 255;
    const wt = w00 * sa;
    r += rgba[idx] * wt;
    g += rgba[idx + 1] * wt;
    b += rgba[idx + 2] * wt;
    a += wt;
  }
  if (x1 >= 0 && x1 < width && y0 >= 0 && y0 < height) {
    const idx = (y0 * width + x1) * 4;
    const sa = rgba[idx + 3] / 255;
    const wt = w10 * sa;
    r += rgba[idx] * wt;
    g += rgba[idx + 1] * wt;
    b += rgba[idx + 2] * wt;
    a += wt;
  }
  if (x0 >= 0 && x0 < width && y1 >= 0 && y1 < height) {
    const idx = (y1 * width + x0) * 4;
    const sa = rgba[idx + 3] / 255;
    const wt = w01 * sa;
    r += rgba[idx] * wt;
    g += rgba[idx + 1] * wt;
    b += rgba[idx + 2] * wt;
    a += wt;
  }
  if (x1 >= 0 && x1 < width && y1 >= 0 && y1 < height) {
    const idx = (y1 * width + x1) * 4;
    const sa = rgba[idx + 3] / 255;
    const wt = w11 * sa;
    r += rgba[idx] * wt;
    g += rgba[idx + 1] * wt;
    b += rgba[idx + 2] * wt;
    a += wt;
  }

  out[0] = r;
  out[1] = g;
  out[2] = b;
  out[3] = a;
}

/**
 * 2-pass separable prefix-sum box blur for a single-channel Float32Array (zero-padded outside bounds).
 */
function boxBlurSingleChannel(
  data: Float32Array,
  width: number,
  height: number,
  blurPx: number,
): Float32Array {
  const radius = Math.max(0, Math.round(blurPx * 0.65));
  if (radius <= 0) return data;

  const temp = new Float32Array(width * height);
  const out = new Float32Array(data);
  const prefix = new Float64Array(Math.max(width, height) + 1);
  const windowSize = radius * 2 + 1;

  for (let pass = 0; pass < 2; pass += 1) {
    // Horizontal pass: out -> temp
    for (let y = 0; y < height; y += 1) {
      const rowOffset = y * width;
      prefix[0] = 0;
      for (let x = 0; x < width; x += 1) {
        prefix[x + 1] = prefix[x] + out[rowOffset + x];
      }
      for (let x = 0; x < width; x += 1) {
        const lo = Math.max(0, x - radius);
        const hi = Math.min(width - 1, x + radius);
        temp[rowOffset + x] = (prefix[hi + 1] - prefix[lo]) / windowSize;
      }
    }

    // Vertical pass: temp -> out
    for (let x = 0; x < width; x += 1) {
      prefix[0] = 0;
      for (let y = 0; y < height; y += 1) {
        prefix[y + 1] = prefix[y] + temp[y * width + x];
      }
      for (let y = 0; y < height; y += 1) {
        const lo = Math.max(0, y - radius);
        const hi = Math.min(height - 1, y + radius);
        out[y * width + x] = (prefix[hi + 1] - prefix[lo]) / windowSize;
      }
    }
  }

  return out;
}

/**
 * 2-pass separable box blur for premultiplied 4-channel reflection buffer restricted to rows >= startRow.
 * Clamping the vertical average window to [startRow, height - 1] keeps the floor edge sharp and preserves
 * exact monotonic alpha decay downward for any blur radius.
 */
function boxBlurReflectionPremulRgba(
  buffer: Float32Array,
  width: number,
  height: number,
  blurPx: number,
  startRow: number,
): Float32Array {
  const radius = Math.max(0, Math.round(blurPx * 0.65));
  if (radius <= 0 || startRow >= height) return buffer;

  const clampedStart = Math.max(0, Math.min(height - 1, startRow));
  const rowCount = height - clampedStart;
  if (rowCount <= 0) return buffer;

  const temp = new Float32Array(width * height * 4);
  const out = new Float32Array(buffer);
  const prefixR = new Float64Array(Math.max(width, rowCount) + 1);
  const prefixG = new Float64Array(Math.max(width, rowCount) + 1);
  const prefixB = new Float64Array(Math.max(width, rowCount) + 1);
  const prefixA = new Float64Array(Math.max(width, rowCount) + 1);
  const hWindowSize = radius * 2 + 1;

  for (let pass = 0; pass < 2; pass += 1) {
    // Horizontal pass (rows >= clampedStart)
    for (let y = clampedStart; y < height; y += 1) {
      const rowOffset = y * width * 4;
      prefixR[0] = 0;
      prefixG[0] = 0;
      prefixB[0] = 0;
      prefixA[0] = 0;
      for (let x = 0; x < width; x += 1) {
        const idx = rowOffset + x * 4;
        prefixR[x + 1] = prefixR[x] + out[idx];
        prefixG[x + 1] = prefixG[x] + out[idx + 1];
        prefixB[x + 1] = prefixB[x] + out[idx + 2];
        prefixA[x + 1] = prefixA[x] + out[idx + 3];
      }
      for (let x = 0; x < width; x += 1) {
        const lo = Math.max(0, x - radius);
        const hi = Math.min(width - 1, x + radius);
        const dstIdx = rowOffset + x * 4;
        temp[dstIdx] = (prefixR[hi + 1] - prefixR[lo]) / hWindowSize;
        temp[dstIdx + 1] = (prefixG[hi + 1] - prefixG[lo]) / hWindowSize;
        temp[dstIdx + 2] = (prefixB[hi + 1] - prefixB[lo]) / hWindowSize;
        temp[dstIdx + 3] = (prefixA[hi + 1] - prefixA[lo]) / hWindowSize;
      }
    }

    // Vertical pass (restricted to [clampedStart, height - 1])
    for (let x = 0; x < width; x += 1) {
      prefixR[0] = 0;
      prefixG[0] = 0;
      prefixB[0] = 0;
      prefixA[0] = 0;
      for (let i = 0; i < rowCount; i += 1) {
        const idx = ((clampedStart + i) * width + x) * 4;
        prefixR[i + 1] = prefixR[i] + temp[idx];
        prefixG[i + 1] = prefixG[i] + temp[idx + 1];
        prefixB[i + 1] = prefixB[i] + temp[idx + 2];
        prefixA[i + 1] = prefixA[i] + temp[idx + 3];
      }
      for (let i = 0; i < rowCount; i += 1) {
        const lo = Math.max(0, i - radius);
        const hi = Math.min(rowCount - 1, i + radius);
        const denom = hi - lo + 1;
        const dstIdx = ((clampedStart + i) * width + x) * 4;
        out[dstIdx] = (prefixR[hi + 1] - prefixR[lo]) / denom;
        out[dstIdx + 1] = (prefixG[hi + 1] - prefixG[lo]) / denom;
        out[dstIdx + 2] = (prefixB[hi + 1] - prefixB[lo]) / denom;
        out[dstIdx + 3] = (prefixA[hi + 1] - prefixA[lo]) / denom;
      }
    }
  }

  return out;
}

function buildCastShadowAlphaBuffer(
  src: Uint8ClampedArray,
  width: number,
  height: number,
  bounds: GroundContentBounds,
  config: GroundReflectionConfig,
): Float32Array {
  const alphaBuf = new Float32Array(width * height);
  const subjectH = Math.max(1, bounds.maxY - bounds.minY + 1);
  const baseY = bounds.maxY + config.groundOffsetPx;
  const skewSlope = Math.tan((config.shadowSkewDeg * Math.PI) / 180);
  const scaleY = Math.max(
    GROUND_SHADOW_SCALE_Y_MIN,
    Math.min(GROUND_SHADOW_SCALE_Y_MAX, config.shadowScaleY),
  );

  // 1. Perspective cast shadow silhouette projection
  const startRow = Math.max(0, Math.floor(baseY));
  const maxCastRow = Math.min(height - 1, Math.ceil(baseY + subjectH * scaleY) + 1);

  for (let dy = startRow; dy <= maxCastRow; dy += 1) {
    const distY = dy - baseY;
    if (distY < 0) continue;
    const hAbove = distY / scaleY;
    const sy = bounds.maxY - hAbove;
    if (sy < bounds.minY - 1 || sy > bounds.maxY + 1) continue;

    const distNorm = Math.min(1, hAbove / subjectH);
    const falloff = (1 - 0.35 * distNorm) * config.shadowOpacity;
    const shiftX = distY * skewSlope;
    const minDx = Math.max(0, Math.floor(bounds.minX + shiftX) - 1);
    const maxDx = Math.min(width - 1, Math.ceil(bounds.maxX + shiftX) + 1);
    const rowOffset = dy * width;

    for (let dx = minDx; dx <= maxDx; dx += 1) {
      const sx = dx - shiftX;
      const a = sampleAlphaBilinear(src, width, height, sx, sy);
      if (a > 0) {
        alphaBuf[rowOffset + dx] = a * falloff;
      }
    }
  }

  // 2. Separable 2-pass blur on cast silhouette
  const blurredCast = boxBlurSingleChannel(alphaBuf, width, height, config.shadowBlurPx);

  // 3. Tight contact ambient occlusion ellipse anchored along the subject's bottom footprint
  if (config.contactTightness > 0.005) {
    const cx = (bounds.baseMinX + bounds.baseMaxX) * 0.5;
    const rx = Math.max(2, (bounds.baseMaxX - bounds.baseMinX + 1) * 0.54);
    const ry = Math.max(
      1.5,
      Math.min(16, subjectH * (0.035 + (1 - config.contactTightness) * 0.085)),
    );
    const cy = baseY;
    const contactPower = 1.4 + config.contactTightness * 1.6;
    const contactPeak = config.contactTightness * Math.min(1, config.shadowOpacity * 1.25);

    const minY = Math.max(0, Math.floor(cy - ry));
    const maxY = Math.min(height - 1, Math.ceil(cy + ry));
    const minX = Math.max(0, Math.floor(cx - rx));
    const maxX = Math.min(width - 1, Math.ceil(cx + rx));

    for (let y = minY; y <= maxY; y += 1) {
      const ny = (y - cy) / ry;
      const ny2 = ny * ny;
      if (ny2 >= 1) continue;
      const rowOffset = y * width;
      for (let x = minX; x <= maxX; x += 1) {
        const nx = (x - cx) / rx;
        const d2 = nx * nx + ny2;
        if (d2 >= 1) continue;
        const aContact = (1 - d2) ** contactPower * contactPeak;
        const idx = rowOffset + x;
        const prev = blurredCast[idx];
        blurredCast[idx] = 1 - (1 - prev) * (1 - aContact);
      }
    }
  }

  return blurredCast;
}

function buildFloorReflectionPremulBuffer(
  src: Uint8ClampedArray,
  width: number,
  height: number,
  bounds: GroundContentBounds,
  config: GroundReflectionConfig,
): Float32Array {
  const reflBuf = new Float32Array(width * height * 4);
  const subjectH = Math.max(1, bounds.maxY - bounds.minY + 1);
  const baseY = bounds.maxY + config.groundOffsetPx;
  const reflStartY = baseY + config.reflectionGapPx;
  const reflMaxH = Math.max(1, subjectH * config.reflectionHeightRatio);

  const startRow = Math.max(0, Math.ceil(reflStartY));
  const endRow = Math.min(height - 1, Math.floor(reflStartY + reflMaxH));
  if (startRow > endRow) return reflBuf;

  const sampleOut = new Float32Array(4);
  const minX = Math.max(0, bounds.minX);
  const maxX = Math.min(width - 1, bounds.maxX);

  for (let dy = startRow; dy <= endRow; dy += 1) {
    const distY = dy - reflStartY;
    if (distY < 0 || distY >= reflMaxH) continue;
    const t = distY / reflMaxH;
    const fade = Math.max(0, 1 - t) ** config.reflectionFadeCurve * config.reflectionOpacity;
    if (fade <= 1e-4) continue;

    const sy = bounds.maxY - distY;
    if (sy < bounds.minY - 1 || sy > bounds.maxY + 1) continue;

    const rowOffset = dy * width * 4;
    for (let dx = minX; dx <= maxX; dx += 1) {
      samplePremulRgbaBilinear(src, width, height, dx, sy, sampleOut);
      if (sampleOut[3] <= 0) continue;
      const dstIdx = rowOffset + dx * 4;
      reflBuf[dstIdx] = sampleOut[0] * fade;
      reflBuf[dstIdx + 1] = sampleOut[1] * fade;
      reflBuf[dstIdx + 2] = sampleOut[2] * fade;
      reflBuf[dstIdx + 3] = sampleOut[3] * fade;
    }
  }

  if (config.reflectionBlurPx > 0) {
    return boxBlurReflectionPremulRgba(reflBuf, width, height, config.reflectionBlurPx, startRow);
  }
  return reflBuf;
}

/**
 * Pure RGBA buffer renderer for non-destructive Ground Perspective Cast Shadow
 * and Glossy Floor Mirror Reflection.
 */
export function applyGroundShadowAndReflectionToRgba(
  src: Uint8ClampedArray,
  width: number,
  height: number,
  config: GroundReflectionConfig,
): Uint8ClampedArray {
  const totalBytes = width * height * 4;
  if (width <= 0 || height <= 0 || src.length < totalBytes) {
    return new Uint8ClampedArray(src);
  }

  const normalized = normalizeGroundReflectionConfig(config);
  if (!hasActiveGroundReflection(normalized)) {
    return new Uint8ClampedArray(src);
  }

  const bounds = detectOpaqueContentBounds(src, width, height, GROUND_OPAQUE_ALPHA_THRESHOLD);
  if (!bounds) {
    return new Uint8ClampedArray(src);
  }

  const renderShadow = normalized.shadowEnabled && normalized.shadowOpacity > 0.001;
  const renderReflection = normalized.reflectionEnabled && normalized.reflectionOpacity > 0.001;

  const shadowAlpha = renderShadow
    ? buildCastShadowAlphaBuffer(src, width, height, bounds, normalized)
    : null;
  const reflectionPremul = renderReflection
    ? buildFloorReflectionPremulBuffer(src, width, height, bounds, normalized)
    : null;

  const [shadowR, shadowG, shadowB] = parseHexRgb(normalized.shadowColorHex);
  const out = new Uint8ClampedArray(totalBytes);
  const pixelCount = width * height;

  // Composite back-to-front in premultiplied space:
  // 1. Floor Mirror Reflection -> 2. Ground Cast Shadow + Contact AO -> 3. Crisp Foreground Subject
  for (let i = 0; i < pixelCount; i += 1) {
    const idx = i * 4;
    const fgA = src[idx + 3];

    // Fast path: 100% opaque foreground pixel stays bit-exact untouched!
    if (fgA === 255) {
      out[idx] = src[idx];
      out[idx + 1] = src[idx + 1];
      out[idx + 2] = src[idx + 2];
      out[idx + 3] = 255;
      continue;
    }

    let accR = 0;
    let accG = 0;
    let accB = 0;
    let accA = 0;

    // 1. Reflection layer
    if (reflectionPremul) {
      const ra = reflectionPremul[idx + 3];
      if (ra > 1e-5) {
        accR = reflectionPremul[idx];
        accG = reflectionPremul[idx + 1];
        accB = reflectionPremul[idx + 2];
        accA = ra;
      }
    }

    // 2. Shadow over reflection
    if (shadowAlpha) {
      const sa = Math.max(0, Math.min(1, shadowAlpha[i]));
      if (sa > 1e-5) {
        const invSa = 1 - sa;
        accR = shadowR * sa + accR * invSa;
        accG = shadowG * sa + accG * invSa;
        accB = shadowB * sa + accB * invSa;
        accA = sa + accA * invSa;
      }
    }

    // 3. Foreground subject over (shadow + reflection)
    if (fgA > 0) {
      const fa = fgA / 255;
      const invFa = 1 - fa;
      accR = src[idx] * fa + accR * invFa;
      accG = src[idx + 1] * fa + accG * invFa;
      accB = src[idx + 2] * fa + accB * invFa;
      accA = fa + accA * invFa;
    }

    if (accA <= 1e-5) {
      out[idx] = 0;
      out[idx + 1] = 0;
      out[idx + 2] = 0;
      out[idx + 3] = 0;
    } else {
      const clampedA = Math.min(1, accA);
      out[idx] = Math.max(0, Math.min(255, Math.round(accR / clampedA)));
      out[idx + 1] = Math.max(0, Math.min(255, Math.round(accG / clampedA)));
      out[idx + 2] = Math.max(0, Math.min(255, Math.round(accB / clampedA)));
      out[idx + 3] = Math.max(0, Math.min(255, Math.round(clampedA * 255)));
    }
  }

  return out;
}

/**
 * Pure ImageData renderer for Ground Perspective Cast Shadow & Glossy Floor Mirror Reflection.
 * Returns a fresh ImageData (or ImageData-like object in headless Node environments) without mutating `src`.
 */
export function applyGroundShadowAndReflectionToImageData<T extends GroundReflectionImageDataLike>(
  src: T,
  config: GroundReflectionConfig,
): T {
  const renderedData = applyGroundShadowAndReflectionToRgba(
    src.data,
    src.width,
    src.height,
    config,
  );
  if (typeof ImageData === "function" && src instanceof ImageData) {
    const copy = new Uint8ClampedArray(renderedData.length);
    copy.set(renderedData);
    return new ImageData(copy, src.width, src.height) as unknown as T;
  }
  return {
    ...src,
    width: src.width,
    height: src.height,
    data: renderedData,
  };
}
