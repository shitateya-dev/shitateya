/**
 * Pure TypeScript Chroma / Luma Keying, Spill Suppression, Matte Choke,
 * Compositing, Diagnostic View, and FFmpeg Filter Expression Engine.
 *
 * Uses ITU-R BT.709 (Rec.709) YCbCr color space for chroma distance and luminance
 * calculations so preview results align with broadcast / FFmpeg keying pipelines.
 */

export type KeyerMode = "chroma" | "luma";

export type LumaKeyMode = "black" | "white" | "band";

export type KeyerViewMode = "composite" | "matte" | "status";

export type KeyerPresetId = "green_screen" | "blue_screen" | "black_luma" | "white_luma";

export type FfmpegChromaFilterEngine = "chromakey" | "colorkey";

export interface KeyerConfig {
  enabled: boolean;
  mode: KeyerMode;
  /** Target chroma key color in #RRGGBB hex format */
  keyColorHex: string;
  /** Rec.709 Cb/Cr chroma distance radius treated as fully transparent [0..1] */
  similarity: number;
  /** Feather transition width above similarity [0..1] */
  smoothness: number;
  /** Despill strength for suppressing key-color bleed while preserving Rec.709 luma [0..1] */
  spillSuppression: number;
  /** Matte shrink (>0 erodes foreground) / expand (<0 dilates foreground) [-1..1] */
  matteChoke: number;
  /** Optional 2D separable blur feather radius on the alpha matte [0..1] */
  edgeFeather?: number;
  /** Inverts the generated key matte */
  invertMatte: boolean;
  /** Luma keying mode: black background removal, white background removal, or luma band */
  lumaMode: LumaKeyMode;
  /** Lower Rec.709 luma threshold [0..1] */
  lumaLowThreshold: number;
  /** Upper Rec.709 luma threshold [0..1] */
  lumaHighThreshold: number;
  /** Luma edge feather softness [0..1] */
  lumaSoftness: number;
  /** Output inspection view mode */
  viewMode: KeyerViewMode;
}

export interface KeyerPresetDefinition {
  readonly id: KeyerPresetId;
  readonly label: string;
  readonly shortLabel: string;
  readonly swatchHex: string;
  readonly description: string;
  readonly patch: Partial<KeyerConfig>;
}

export interface KeyColorSwatch {
  readonly id: string;
  readonly label: string;
  readonly hex: string;
}

export interface RgbaImageData {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

export type KeyerBackgroundFill =
  | {
      readonly kind: "checkerboard";
      readonly cellSize?: number;
      readonly colorA?: readonly [number, number, number];
      readonly colorB?: readonly [number, number, number];
    }
  | {
      readonly kind: "solid";
      readonly rgba: readonly [number, number, number, number];
    }
  | {
      readonly kind: "image";
      readonly image: RgbaImageData;
    };

export interface KeyerMatteStats {
  readonly totalPixels: number;
  readonly transparentPixels: number;
  readonly partialPixels: number;
  readonly opaquePixels: number;
  readonly transparentRatio: number;
  readonly partialRatio: number;
  readonly opaqueRatio: number;
}

export interface KeyerRenderResult {
  /** Keyed straight RGBA buffer (despilled RGB + keyed alpha) */
  readonly keyed: RgbaImageData;
  /** Output buffer matching config.viewMode (composite / matte / status) */
  readonly display: RgbaImageData;
  /** Quality distribution of the generated matte */
  readonly stats: KeyerMatteStats;
}

export interface KeyedPixelResult {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
  readonly matte: number;
}

export interface FfmpegKeyerFilterOptions {
  readonly chromaFilter?: FfmpegChromaFilterEngine;
}

// Rec.709 (ITU-R BT.709) luma coefficients
const REC709_KR = 0.2126;
const REC709_KG = 0.7152;
const REC709_KB = 0.0722;
const REC709_CB_DIVISOR = 2 * (1 - REC709_KB); // 1.8556
const REC709_CR_DIVISOR = 2 * (1 - REC709_KR); // 1.5748

const DEFAULT_GREEN_HEX = "#00b140";
const DEFAULT_BLUE_HEX = "#0047bb";
const MAX_CHOKE_RADIUS_PX = 4;
const MAX_FEATHER_RADIUS_PX = 8;

export const KEY_COLOR_SWATCHES: readonly KeyColorSwatch[] = [
  { id: "broadcast_green", label: "放送グリーン", hex: "#00b140" },
  { id: "pure_green", label: "スタジオグリーン", hex: "#00ff00" },
  { id: "broadcast_blue", label: "放送ブルー", hex: "#0047bb" },
  { id: "pure_blue", label: "スタジオブルー", hex: "#0000ff" },
  { id: "magenta", label: "マゼンタ", hex: "#ff00ff" },
  { id: "cyan", label: "シアン", hex: "#00b5d8" },
];

export const KEYER_PRESETS: readonly KeyerPresetDefinition[] = [
  {
    id: "green_screen",
    label: "グリーンバック",
    shortLabel: "緑",
    swatchHex: DEFAULT_GREEN_HEX,
    description: "グリーンバック透過 + 緑スピル抑制",
    patch: {
      enabled: true,
      mode: "chroma",
      keyColorHex: DEFAULT_GREEN_HEX,
      similarity: 0.28,
      smoothness: 0.07,
      spillSuppression: 0.65,
      matteChoke: 0,
      invertMatte: false,
    },
  },
  {
    id: "blue_screen",
    label: "ブルーバック",
    shortLabel: "青",
    swatchHex: DEFAULT_BLUE_HEX,
    description: "ブルーバック透過 + 青スピル抑制",
    patch: {
      enabled: true,
      mode: "chroma",
      keyColorHex: DEFAULT_BLUE_HEX,
      similarity: 0.22,
      smoothness: 0.07,
      spillSuppression: 0.65,
      matteChoke: 0,
      invertMatte: false,
    },
  },
  {
    id: "black_luma",
    label: "黒背景抜き",
    shortLabel: "黒",
    swatchHex: "#101216",
    description: "黒背景を明度基準で透過（ロゴ・炎・光学素材向け）",
    patch: {
      enabled: true,
      mode: "luma",
      lumaMode: "black",
      lumaLowThreshold: 0.12,
      lumaHighThreshold: 1,
      lumaSoftness: 0.08,
      matteChoke: 0,
      invertMatte: false,
    },
  },
  {
    id: "white_luma",
    label: "白背景抜き",
    shortLabel: "白",
    swatchHex: "#f2f4f8",
    description: "白背景を明度基準で透過（線画・紙素材向け）",
    patch: {
      enabled: true,
      mode: "luma",
      lumaMode: "white",
      lumaLowThreshold: 0,
      lumaHighThreshold: 0.88,
      lumaSoftness: 0.08,
      matteChoke: 0,
      invertMatte: false,
    },
  },
];

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

function smoothstep01(t: number): number {
  const x = clamp01(t);
  return x * x * (3 - 2 * x);
}

export function createDefaultKeyerConfig(): KeyerConfig {
  return {
    enabled: true,
    mode: "chroma",
    keyColorHex: DEFAULT_GREEN_HEX,
    similarity: 0.28,
    smoothness: 0.07,
    spillSuppression: 0.65,
    matteChoke: 0,
    edgeFeather: 0,
    invertMatte: false,
    lumaMode: "black",
    lumaLowThreshold: 0.12,
    lumaHighThreshold: 0.88,
    lumaSoftness: 0.08,
    viewMode: "composite",
  };
}

export function normalizeHexColor(hex: string, fallback = DEFAULT_GREEN_HEX): string {
  const trimmed = hex.trim();
  const six = /^#?([0-9a-fA-F]{6})$/.exec(trimmed);
  if (six) {
    return `#${six[1].toLowerCase()}`;
  }
  const three = /^#?([0-9a-fA-F]{3})$/.exec(trimmed);
  if (three) {
    const [r, g, b] = three[1].toLowerCase().split("");
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return fallback;
}

export function normalizeKeyerConfig(
  partial: Partial<KeyerConfig> | null | undefined,
): KeyerConfig {
  const base = createDefaultKeyerConfig();
  if (!partial) return base;

  const mode: KeyerMode = partial.mode === "luma" ? "luma" : "chroma";
  const lumaMode: LumaKeyMode =
    partial.lumaMode === "white" || partial.lumaMode === "band" ? partial.lumaMode : "black";
  const viewMode: KeyerViewMode =
    partial.viewMode === "matte" || partial.viewMode === "status" ? partial.viewMode : "composite";

  return {
    enabled: partial.enabled ?? base.enabled,
    mode,
    keyColorHex: normalizeHexColor(partial.keyColorHex ?? base.keyColorHex, base.keyColorHex),
    similarity: clamp(partial.similarity ?? base.similarity, 0, 1),
    smoothness: clamp(partial.smoothness ?? base.smoothness, 0, 1),
    spillSuppression: clamp(partial.spillSuppression ?? base.spillSuppression, 0, 1),
    matteChoke: clamp(partial.matteChoke ?? base.matteChoke, -1, 1),
    edgeFeather: clamp01(partial.edgeFeather ?? base.edgeFeather ?? 0),
    invertMatte: Boolean(partial.invertMatte ?? base.invertMatte),
    lumaMode,
    lumaLowThreshold: clamp01(partial.lumaLowThreshold ?? base.lumaLowThreshold),
    lumaHighThreshold: clamp01(partial.lumaHighThreshold ?? base.lumaHighThreshold),
    lumaSoftness: clamp01(partial.lumaSoftness ?? base.lumaSoftness),
    viewMode,
  };
}

export function applyKeyerPreset(current: KeyerConfig, presetId: KeyerPresetId): KeyerConfig {
  const preset = KEYER_PRESETS.find((item) => item.id === presetId);
  if (!preset) return normalizeKeyerConfig(current);
  return normalizeKeyerConfig({
    ...current,
    ...preset.patch,
  });
}

export function parseHexColorBytes(hex: string): [number, number, number] {
  const normalized = normalizeHexColor(hex);
  return [
    Number.parseInt(normalized.slice(1, 3), 16),
    Number.parseInt(normalized.slice(3, 5), 16),
    Number.parseInt(normalized.slice(5, 7), 16),
  ];
}

export function rgbBytesToHex(rgb: readonly [number, number, number]): string {
  const toByte = (v: number) =>
    Math.round(clamp(v, 0, 255))
      .toString(16)
      .padStart(2, "0");
  return `#${toByte(rgb[0])}${toByte(rgb[1])}${toByte(rgb[2])}`;
}

export function parseHexColor(hex: string): [number, number, number] {
  const normalized = normalizeHexColor(hex);
  const r = Number.parseInt(normalized.slice(1, 3), 16) / 255;
  const g = Number.parseInt(normalized.slice(3, 5), 16) / 255;
  const b = Number.parseInt(normalized.slice(5, 7), 16) / 255;
  return [r, g, b];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const toByte = (v: number) =>
    Math.round(clamp01(v) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`;
}

/**
 * Converts normalized RGB [0..1] to ITU-R BT.709 YCbCr:
 * Y in [0..1], Cb in [-0.5..0.5], Cr in [-0.5..0.5].
 */
export function rgbToYCbCr709(r: number, g: number, b: number): [number, number, number] {
  const cr0 = clamp01(r);
  const cg0 = clamp01(g);
  const cb0 = clamp01(b);
  const y = REC709_KR * cr0 + REC709_KG * cg0 + REC709_KB * cb0;
  const cb = (cb0 - y) / REC709_CB_DIVISOR;
  const cr = (cr0 - y) / REC709_CR_DIVISOR;
  return [y, cb, cr];
}

export function computeRec709Luma(r: number, g: number, b: number): number {
  return REC709_KR * clamp01(r) + REC709_KG * clamp01(g) + REC709_KB * clamp01(b);
}

/**
 * Euclidean distance in Rec.709 (Cb, Cr) chromaticity plane between two RGB [0..1] colors.
 */
export function computeChromaDistance709(
  rgb: readonly [number, number, number],
  keyRgb: readonly [number, number, number],
): number {
  const [, cb, cr] = rgbToYCbCr709(rgb[0], rgb[1], rgb[2]);
  const [, keyCb, keyCr] = rgbToYCbCr709(keyRgb[0], keyRgb[1], keyRgb[2]);
  return Math.hypot(cb - keyCb, cr - keyCr);
}

/**
 * Computes raw chroma matte alpha in [0..1] from Rec.709 Cb/Cr distance.
 * 0 = key background (transparent), 1 = foreground (opaque).
 */
export function computeChromaMatteAlpha(
  rgb: readonly [number, number, number],
  keyRgb: readonly [number, number, number],
  similarity: number,
  smoothness: number,
): number {
  const dist = computeChromaDistance709(rgb, keyRgb);
  const sim = clamp01(similarity);
  const smooth = clamp01(smoothness);

  if (sim <= 1e-6 && smooth <= 1e-6) {
    return dist <= 1e-6 ? 0 : 1;
  }
  if (dist <= sim) {
    return 0;
  }
  if (smooth <= 1e-6 || dist >= sim + smooth) {
    return 1;
  }
  return smoothstep01((dist - sim) / smooth);
}

/**
 * Computes raw luma matte alpha in [0..1] using Rec.709 luminance.
 * - "black": removes dark background <= lowThreshold
 * - "white": removes bright background >= highThreshold
 * - "band": keeps [lowThreshold..highThreshold], removes outside
 */
export function computeLumaMatteAlpha(
  rgb: readonly [number, number, number],
  lumaMode: LumaKeyMode,
  lowThreshold: number,
  highThreshold: number,
  softness: number,
): number {
  const y = computeRec709Luma(rgb[0], rgb[1], rgb[2]);
  const soft = clamp01(softness);

  if (lumaMode === "black") {
    const low = clamp01(lowThreshold);
    if (y <= low) return 0;
    if (soft <= 1e-6 || y >= low + soft) return 1;
    return smoothstep01((y - low) / soft);
  }

  if (lumaMode === "white") {
    const high = clamp01(highThreshold);
    if (y >= high) return 0;
    if (soft <= 1e-6 || y <= high - soft) return 1;
    return smoothstep01((high - y) / soft);
  }

  const low = Math.min(clamp01(lowThreshold), clamp01(highThreshold));
  const high = Math.max(clamp01(lowThreshold), clamp01(highThreshold));

  let lowAlpha = 1;
  if (y < low) {
    if (soft <= 1e-6 || y <= low - soft) {
      lowAlpha = 0;
    } else {
      lowAlpha = smoothstep01((y - (low - soft)) / soft);
    }
  }

  let highAlpha = 1;
  if (y > high) {
    if (soft <= 1e-6 || y >= high + soft) {
      highAlpha = 0;
    } else {
      highAlpha = smoothstep01((high + soft - y) / soft);
    }
  }

  return Math.min(lowAlpha, highAlpha);
}

export type SpillChannel = "green" | "blue" | "red";

export function detectDominantSpillChannel(
  keyRgb: readonly [number, number, number],
): SpillChannel {
  const [kr, kg, kb] = keyRgb;
  if (kg >= kr && kg >= kb) return "green";
  if (kb >= kr && kb >= kg) return "blue";
  return "red";
}

/**
 * Suppresses key-color spill (green / blue / red) by clamping excess in the dominant key
 * channel toward the average of the other two channels while adding back the exact Rec.709
 * luminance offset uniformly so brightness is preserved without introducing magenta/yellow cast.
 */
export function applySpillSuppressionToRgb(
  rgb: readonly [number, number, number],
  keyRgb: readonly [number, number, number],
  strength: number,
): [number, number, number] {
  const s = clamp01(strength);
  const r = clamp01(rgb[0]);
  const g = clamp01(rgb[1]);
  const b = clamp01(rgb[2]);
  if (s <= 1e-6) {
    return [r, g, b];
  }

  const channel = detectDominantSpillChannel(keyRgb);

  if (channel === "green") {
    const avgOther = (r + b) * 0.5;
    const spill = Math.max(0, g - avgOther);
    if (spill <= 1e-6) return [r, g, b];
    const reduction = spill * s;
    const gSuppressed = g - reduction;
    const lumaDelta = REC709_KG * reduction;
    return [clamp01(r + lumaDelta), clamp01(gSuppressed + lumaDelta), clamp01(b + lumaDelta)];
  }

  if (channel === "blue") {
    const avgOther = (r + g) * 0.5;
    const spill = Math.max(0, b - avgOther);
    if (spill <= 1e-6) return [r, g, b];
    const reduction = spill * s;
    const bSuppressed = b - reduction;
    const lumaDelta = REC709_KB * reduction;
    return [clamp01(r + lumaDelta), clamp01(g + lumaDelta), clamp01(bSuppressed + lumaDelta)];
  }

  const avgOther = (g + b) * 0.5;
  const spill = Math.max(0, r - avgOther);
  if (spill <= 1e-6) return [r, g, b];
  const reduction = spill * s;
  const rSuppressed = r - reduction;
  const lumaDelta = REC709_KR * reduction;
  return [clamp01(rSuppressed + lumaDelta), clamp01(g + lumaDelta), clamp01(b + lumaDelta)];
}

/**
 * Evaluates a single RGBA [0..255] pixel with the given keyer config (without 2D spatial choke).
 */
export function evaluateKeyedPixel(
  r255: number,
  g255: number,
  b255: number,
  a255: number,
  config: KeyerConfig,
): KeyedPixelResult {
  const norm = normalizeKeyerConfig(config);
  const r = clamp01(r255 / 255);
  const g = clamp01(g255 / 255);
  const b = clamp01(b255 / 255);
  const srcAlpha = clamp01(a255 / 255);

  if (!norm.enabled) {
    return {
      r: Math.round(r * 255),
      g: Math.round(g * 255),
      b: Math.round(b * 255),
      a: Math.round(srcAlpha * 255),
      matte: 1,
    };
  }

  const keyRgb = parseHexColor(norm.keyColorHex);
  let matte =
    norm.mode === "chroma"
      ? computeChromaMatteAlpha([r, g, b], keyRgb, norm.similarity, norm.smoothness)
      : computeLumaMatteAlpha(
          [r, g, b],
          norm.lumaMode,
          norm.lumaLowThreshold,
          norm.lumaHighThreshold,
          norm.lumaSoftness,
        );

  if (norm.matteChoke !== 0 && matte > 0 && matte < 1) {
    const gamma = norm.matteChoke > 0 ? 1 + norm.matteChoke * 2.5 : 1 / (1 - norm.matteChoke * 2.5);
    matte = clamp01(matte ** gamma);
  }

  if (norm.invertMatte) {
    matte = 1 - matte;
  }

  const [outR, outG, outB] =
    norm.mode === "chroma"
      ? applySpillSuppressionToRgb([r, g, b], keyRgb, norm.spillSuppression)
      : [r, g, b];

  return {
    r: Math.round(outR * 255),
    g: Math.round(outG * 255),
    b: Math.round(outB * 255),
    a: Math.round(clamp01(srcAlpha * matte) * 255),
    matte,
  };
}

/**
 * Separable 2D morphological erosion (choke > 0) or dilation (choke < 0) on a [0..1] alpha buffer.
 * Supports smooth fractional choke strengths by interpolating between integer radii.
 */
export function applyMatteChoke2D(
  matte: Float32Array,
  width: number,
  height: number,
  choke: number,
): Float32Array {
  const c = clamp(choke, -1, 1);
  if (Math.abs(c) < 1e-4 || width <= 0 || height <= 0) {
    return matte;
  }

  const erode = c > 0;
  const scaledRadius = Math.abs(c) * MAX_CHOKE_RADIUS_PX;
  const radiusCeil = Math.max(1, Math.ceil(scaledRadius));
  const radiusFloor = Math.floor(scaledRadius);
  const frac = scaledRadius - radiusFloor;

  const morphPass = (src: Float32Array, radius: number): Float32Array => {
    if (radius <= 0) return src;
    const horiz = new Float32Array(width * height);
    const out = new Float32Array(width * height);

    for (let y = 0; y < height; y += 1) {
      const rowOffset = y * width;
      for (let x = 0; x < width; x += 1) {
        const xStart = Math.max(0, x - radius);
        const xEnd = Math.min(width - 1, x + radius);
        let best = erode ? 1 : 0;
        for (let k = xStart; k <= xEnd; k += 1) {
          const val = src[rowOffset + k];
          if (erode ? val < best : val > best) {
            best = val;
          }
        }
        horiz[rowOffset + x] = best;
      }
    }

    for (let y = 0; y < height; y += 1) {
      const yStart = Math.max(0, y - radius);
      const yEnd = Math.min(height - 1, y + radius);
      for (let x = 0; x < width; x += 1) {
        let best = erode ? 1 : 0;
        for (let k = yStart; k <= yEnd; k += 1) {
          const val = horiz[k * width + x];
          if (erode ? val < best : val > best) {
            best = val;
          }
        }
        out[y * width + x] = best;
      }
    }

    return out;
  };

  const base = radiusFloor > 0 ? morphPass(matte, radiusFloor) : matte;
  if (frac < 1e-4) {
    return base;
  }
  const upper = morphPass(matte, radiusCeil);
  const blended = new Float32Array(width * height);
  for (let i = 0; i < blended.length; i += 1) {
    blended[i] = base[i] + (upper[i] - base[i]) * frac;
  }
  return blended;
}

function boxBlurMatte2D(
  src: Float32Array,
  width: number,
  height: number,
  radius: number,
): Float32Array {
  if (radius <= 0 || width <= 0 || height <= 0) return src;
  const horiz = new Float32Array(width * height);
  const out = new Float32Array(width * height);

  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    let sum = 0;
    const initEnd = Math.min(radius, width - 1);
    for (let k = 0; k <= initEnd; k += 1) {
      sum += src[row + k];
    }
    let count = initEnd + 1;
    horiz[row] = sum / count;
    for (let x = 1; x < width; x += 1) {
      if (x + radius < width) {
        sum += src[row + x + radius];
        count += 1;
      }
      if (x > radius) {
        sum -= src[row + x - radius - 1];
        count -= 1;
      }
      horiz[row + x] = sum / Math.max(1, count);
    }
  }

  for (let x = 0; x < width; x += 1) {
    let sum = 0;
    const initEnd = Math.min(radius, height - 1);
    for (let k = 0; k <= initEnd; k += 1) {
      sum += horiz[k * width + x];
    }
    let count = initEnd + 1;
    out[x] = sum / count;
    for (let y = 1; y < height; y += 1) {
      if (y + radius < height) {
        sum += horiz[(y + radius) * width + x];
        count += 1;
      }
      if (y > radius) {
        sum -= horiz[(y - radius - 1) * width + x];
        count -= 1;
      }
      out[y * width + x] = sum / Math.max(1, count);
    }
  }

  return out;
}

/**
 * 2-pass separable box blur feathering on a `[0..1]` alpha matte buffer
 * (matches Rust `apply_matte_feather_2d` in `keying.rs`).
 */
export function applyMatteFeather2D(
  matte: Float32Array,
  width: number,
  height: number,
  feather: number,
): Float32Array {
  const f = clamp01(feather);
  if (f < 1e-4 || width <= 0 || height <= 0) {
    return matte;
  }
  const scaledRadius = f * MAX_FEATHER_RADIUS_PX;
  const radiusFloor = Math.floor(scaledRadius);
  const radiusCeil = Math.max(1, Math.ceil(scaledRadius));
  const frac = scaledRadius - radiusFloor;

  const blurOnce = (buf: Float32Array, r: number): Float32Array =>
    boxBlurMatte2D(boxBlurMatte2D(buf, width, height, r), width, height, r);

  const base = radiusFloor > 0 ? blurOnce(matte, radiusFloor) : matte;
  if (frac < 1e-4) {
    return base;
  }
  const upper = blurOnce(matte, radiusCeil);
  const blended = new Float32Array(width * height);
  for (let i = 0; i < blended.length; i += 1) {
    blended[i] = base[i] + (upper[i] - base[i]) * frac;
  }
  return blended;
}

function sampleBackgroundPixel(
  bg: KeyerBackgroundFill,
  x: number,
  y: number,
  dstWidth: number,
  dstHeight: number,
): [number, number, number, number] {
  if (bg.kind === "solid") {
    return [bg.rgba[0], bg.rgba[1], bg.rgba[2], bg.rgba[3]];
  }
  if (bg.kind === "image") {
    const img = bg.image;
    if (img.width <= 0 || img.height <= 0) {
      return [28, 30, 34, 255];
    }
    const sx = Math.min(img.width - 1, Math.floor((x / Math.max(1, dstWidth)) * img.width));
    const sy = Math.min(img.height - 1, Math.floor((y / Math.max(1, dstHeight)) * img.height));
    const idx = (sy * img.width + sx) * 4;
    return [img.data[idx], img.data[idx + 1], img.data[idx + 2], img.data[idx + 3]];
  }
  const cell = Math.max(2, Math.round(bg.cellSize ?? 8));
  const colorA = bg.colorA ?? [28, 30, 34];
  const colorB = bg.colorB ?? [42, 46, 54];
  const isOdd = ((Math.floor(x / cell) + Math.floor(y / cell)) & 1) === 1;
  const c = isOdd ? colorB : colorA;
  return [c[0], c[1], c[2], 255];
}

/**
 * Composites a straight RGBA foreground image over a solid color, checkerboard, or background image
 * using standard Porter-Duff source-over alpha blending.
 */
export function compositeRgbaOverBackground(
  foreground: RgbaImageData,
  background: KeyerBackgroundFill = { kind: "checkerboard" },
): RgbaImageData {
  const { width, height, data } = foreground;
  const out = new Uint8ClampedArray(width * height * 4);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      const fgA = data[idx + 3] / 255;
      const [bgR, bgG, bgB, bgA255] = sampleBackgroundPixel(background, x, y, width, height);
      const bgA = bgA255 / 255;
      const outA = fgA + bgA * (1 - fgA);

      if (outA <= 1e-6) {
        out[idx] = 0;
        out[idx + 1] = 0;
        out[idx + 2] = 0;
        out[idx + 3] = 0;
      } else {
        const r = (data[idx] * fgA + bgR * bgA * (1 - fgA)) / outA;
        const g = (data[idx + 1] * fgA + bgG * bgA * (1 - fgA)) / outA;
        const b = (data[idx + 2] * fgA + bgB * bgA * (1 - fgA)) / outA;
        out[idx] = Math.round(clamp(r, 0, 255));
        out[idx + 1] = Math.round(clamp(g, 0, 255));
        out[idx + 2] = Math.round(clamp(b, 0, 255));
        out[idx + 3] = Math.round(clamp01(outA) * 255);
      }
    }
  }

  return { width, height, data: out };
}

/**
 * Applies full Chroma/Luma Keying, 2D Matte Choke, Invert, Spill Suppression,
 * and produces both the keyed RGBA output and the selected viewMode display buffer.
 */
export function applyKeyerToImageData(
  source: RgbaImageData,
  config: KeyerConfig,
  background: KeyerBackgroundFill = { kind: "checkerboard" },
): KeyerRenderResult {
  const norm = normalizeKeyerConfig(config);
  const { width, height, data } = source;
  const pixelCount = width * height;
  const keyedData = new Uint8ClampedArray(pixelCount * 4);

  if (!norm.enabled) {
    keyedData.set(data);
    const keyed: RgbaImageData = { width, height, data: keyedData };
    const display = compositeRgbaOverBackground(keyed, background);
    return {
      keyed,
      display,
      stats: computeMatteStats(keyedData, pixelCount),
    };
  }

  const keyRgb = parseHexColor(norm.keyColorHex);
  const rawMatte = new Float32Array(pixelCount);

  for (let i = 0; i < pixelCount; i += 1) {
    const idx = i * 4;
    const r = data[idx] / 255;
    const g = data[idx + 1] / 255;
    const b = data[idx + 2] / 255;

    rawMatte[i] =
      norm.mode === "chroma"
        ? computeChromaMatteAlpha([r, g, b], keyRgb, norm.similarity, norm.smoothness)
        : computeLumaMatteAlpha(
            [r, g, b],
            norm.lumaMode,
            norm.lumaLowThreshold,
            norm.lumaHighThreshold,
            norm.lumaSoftness,
          );
  }

  const chokedMatte = applyMatteChoke2D(rawMatte, width, height, norm.matteChoke);
  const featheredMatte = applyMatteFeather2D(chokedMatte, width, height, norm.edgeFeather ?? 0);

  for (let i = 0; i < pixelCount; i += 1) {
    const idx = i * 4;
    const r = data[idx] / 255;
    const g = data[idx + 1] / 255;
    const b = data[idx + 2] / 255;
    const srcA = data[idx + 3] / 255;

    const finalMatte = norm.invertMatte ? 1 - featheredMatte[i] : featheredMatte[i];
    const [outR, outG, outB] =
      norm.mode === "chroma"
        ? applySpillSuppressionToRgb([r, g, b], keyRgb, norm.spillSuppression)
        : [r, g, b];

    keyedData[idx] = Math.round(outR * 255);
    keyedData[idx + 1] = Math.round(outG * 255);
    keyedData[idx + 2] = Math.round(outB * 255);
    keyedData[idx + 3] = Math.round(clamp01(srcA * finalMatte) * 255);
  }

  const keyed: RgbaImageData = { width, height, data: keyedData };
  const stats = computeMatteStats(keyedData, pixelCount);

  if (norm.viewMode === "matte") {
    const matteOut = new Uint8ClampedArray(pixelCount * 4);
    for (let i = 0; i < pixelCount; i += 1) {
      const idx = i * 4;
      const a = keyedData[idx + 3];
      matteOut[idx] = a;
      matteOut[idx + 1] = a;
      matteOut[idx + 2] = a;
      matteOut[idx + 3] = 255;
    }
    return {
      keyed,
      display: { width, height, data: matteOut },
      stats,
    };
  }

  if (norm.viewMode === "status") {
    const statusOut = new Uint8ClampedArray(pixelCount * 4);
    for (let i = 0; i < pixelCount; i += 1) {
      const idx = i * 4;
      const a = keyedData[idx + 3];
      const v = a <= 2 ? 0 : a >= 253 ? 255 : 128;
      statusOut[idx] = v;
      statusOut[idx + 1] = v;
      statusOut[idx + 2] = v;
      statusOut[idx + 3] = 255;
    }
    return {
      keyed,
      display: { width, height, data: statusOut },
      stats,
    };
  }

  return {
    keyed,
    display: compositeRgbaOverBackground(keyed, background),
    stats,
  };
}

function computeMatteStats(rgba: Uint8ClampedArray, pixelCount: number): KeyerMatteStats {
  if (pixelCount <= 0) {
    return {
      totalPixels: 0,
      transparentPixels: 0,
      partialPixels: 0,
      opaquePixels: 0,
      transparentRatio: 0,
      partialRatio: 0,
      opaqueRatio: 0,
    };
  }

  let transparentPixels = 0;
  let partialPixels = 0;
  let opaquePixels = 0;

  for (let i = 0; i < pixelCount; i += 1) {
    const a = rgba[i * 4 + 3];
    if (a <= 2) {
      transparentPixels += 1;
    } else if (a >= 253) {
      opaquePixels += 1;
    } else {
      partialPixels += 1;
    }
  }

  return {
    totalPixels: pixelCount,
    transparentPixels,
    partialPixels,
    opaquePixels,
    transparentRatio: transparentPixels / pixelCount,
    partialRatio: partialPixels / pixelCount,
    opaqueRatio: opaquePixels / pixelCount,
  };
}

/**
 * Generates an FFmpeg filtergraph expression (`chromakey` / `colorkey` + `despill`, or `lumakey`)
 * corresponding to the current KeyerConfig for future headless video export pipelines.
 */
export function buildFfmpegKeyerFilter(
  config: KeyerConfig,
  options: FfmpegKeyerFilterOptions = {},
): string {
  const norm = normalizeKeyerConfig(config);
  if (!norm.enabled) {
    return "";
  }

  const chain: string[] = ["format=rgba"];
  const fmt = (n: number) => clamp(n, 0, 1).toFixed(3);

  if (norm.mode === "chroma") {
    const engine: FfmpegChromaFilterEngine = options.chromaFilter ?? "chromakey";
    const hex0x = `0x${norm.keyColorHex.slice(1)}`;
    const similarity = clamp(norm.similarity, 0.001, 1);
    const blend = clamp(norm.smoothness, 0, 1);
    chain.push(`${engine}=color=${hex0x}:similarity=${fmt(similarity)}:blend=${fmt(blend)}`);

    const spillChannel = detectDominantSpillChannel(parseHexColor(norm.keyColorHex));
    if (norm.spillSuppression > 0.001 && (spillChannel === "green" || spillChannel === "blue")) {
      chain.push(`despill=type=${spillChannel}:mix=${fmt(norm.spillSuppression)}:expand=0.000`);
    }

    if (norm.matteChoke > 0.05) {
      chain.push("erosion=coordinates=255");
    } else if (norm.matteChoke < -0.05) {
      chain.push("dilation=coordinates=255");
    }

    if (norm.invertMatte) {
      chain.push("lut=a='negval'");
    }
  } else {
    const soft = clamp(norm.lumaSoftness, 0, 1);
    let invertNeeded = norm.invertMatte;

    if (norm.lumaMode === "black") {
      chain.push(
        `lumakey=threshold=0.000:tolerance=${fmt(norm.lumaLowThreshold)}:softness=${fmt(soft)}`,
      );
    } else if (norm.lumaMode === "white") {
      const tol = clamp01(1 - norm.lumaHighThreshold);
      chain.push(`lumakey=threshold=1.000:tolerance=${fmt(tol)}:softness=${fmt(soft)}`);
    } else {
      const low = Math.min(norm.lumaLowThreshold, norm.lumaHighThreshold);
      const high = Math.max(norm.lumaLowThreshold, norm.lumaHighThreshold);
      const center = (low + high) * 0.5;
      const halfSpan = (high - low) * 0.5;
      chain.push(
        `lumakey=threshold=${fmt(center)}:tolerance=${fmt(halfSpan)}:softness=${fmt(soft)}`,
      );
      invertNeeded = !invertNeeded;
    }

    if (norm.matteChoke > 0.05) {
      chain.push("erosion=coordinates=255");
    } else if (norm.matteChoke < -0.05) {
      chain.push("dilation=coordinates=255");
    }

    if (invertNeeded) {
      chain.push("lut=a='negval'");
    }
  }

  return chain.join(",");
}

/**
 * Generates deterministic studio test plates (foreground + studio sunset/city backdrop)
 * for interactive live preview inside ChromaKeyPanel when no external frame is wired yet.
 */
export function buildSampleStudioPlate(
  config: KeyerConfig,
  width = 160,
  height = 96,
): { foreground: RgbaImageData; background: RgbaImageData } {
  const fg = new Uint8ClampedArray(width * height * 4);
  const bg = new Uint8ClampedArray(width * height * 4);

  const isLuma = config.mode === "luma";
  const isWhiteLuma = isLuma && config.lumaMode === "white";
  const [kr, kg, kb] = parseHexColor(config.keyColorHex);
  const keyR = Math.round(kr * 255);
  const keyG = Math.round(kg * 255);
  const keyB = Math.round(kb * 255);

  const cx = width * 0.5;
  const headCy = height * 0.34;
  const headR = height * 0.17;
  const bodyCy = height * 0.88;
  const bodyRx = width * 0.22;
  const bodyRy = height * 0.42;

  for (let y = 0; y < height; y += 1) {
    const ny = y / Math.max(1, height - 1);
    for (let x = 0; x < width; x += 1) {
      const nx = x / Math.max(1, width - 1);
      const idx = (y * width + x) * 4;

      // Studio dusk gradient backdrop with subtle horizon glow
      const bgR = Math.round(28 + ny * 96 + (1 - Math.abs(nx - 0.5) * 2) * 38);
      const bgG = Math.round(42 + (1 - ny) * 52 + ny * 38);
      const bgB = Math.round(74 + (1 - ny) * 92);
      bg[idx] = clamp(bgR, 0, 255);
      bg[idx + 1] = clamp(bgG, 0, 255);
      bg[idx + 2] = clamp(bgB, 0, 255);
      bg[idx + 3] = 255;

      if (isLuma) {
        // High-contrast emblem / diamond logo on black or white backdrop
        const dx = (x - cx) / (height * 0.32);
        const dy = (y - height * 0.5) / (height * 0.32);
        const diamond = Math.abs(dx) + Math.abs(dy);
        const ring = Math.hypot(dx, dy);
        const isLogo = diamond <= 0.82 || (ring >= 0.92 && ring <= 1.12);
        const edgeFade = clamp01(1 - Math.max(0, diamond - 0.72) * 6);
        const val = isWhiteLuma
          ? isLogo
            ? Math.round(28 + (1 - edgeFade) * 35)
            : 246
          : isLogo
            ? Math.round(238 + edgeFade * 17)
            : 10;
        fg[idx] = val;
        fg[idx + 1] = val;
        fg[idx + 2] = val;
        fg[idx + 3] = 255;
      } else {
        // Studio presenter silhouette with realistic key-color edge spill halo
        const headDist = Math.hypot(x - cx, y - headCy) / headR;
        const bodyDist = Math.hypot((x - cx) / bodyRx, (y - bodyCy) / bodyRy);
        const shapeDist = Math.min(headDist, bodyDist);

        if (shapeDist <= 1.0) {
          const isHead = headDist <= bodyDist;
          const baseR = isHead ? 228 : 212;
          const baseG = isHead ? 176 : 64;
          const baseB = isHead ? 148 : 68;
          // Subtle natural green/blue spill along outer 18% rim of subject
          const spillFactor = shapeDist > 0.82 ? ((shapeDist - 0.82) / 0.18) * 0.42 : 0;
          fg[idx] = Math.round(baseR * (1 - spillFactor) + keyR * spillFactor);
          fg[idx + 1] = Math.round(baseG * (1 - spillFactor) + keyG * spillFactor);
          fg[idx + 2] = Math.round(baseB * (1 - spillFactor) + keyB * spillFactor);
          fg[idx + 3] = 255;
        } else {
          // Slight natural studio lighting gradient on chroma backdrop
          const light = 0.92 + 0.08 * (1 - Math.hypot(nx - 0.5, ny - 0.45));
          fg[idx] = Math.round(clamp(keyR * light, 0, 255));
          fg[idx + 1] = Math.round(clamp(keyG * light, 0, 255));
          fg[idx + 2] = Math.round(clamp(keyB * light, 0, 255));
          fg[idx + 3] = 255;
        }
      }
    }
  }

  return {
    foreground: { width, height, data: fg },
    background: { width, height, data: bg },
  };
}

/** Keying parameters excluding preview-only `viewMode` */
export type KeyerParams = Omit<KeyerConfig, "viewMode">;

export interface KeyerDiffField {
  readonly key: keyof KeyerParams;
  readonly label: string;
  readonly from: string;
  readonly to: string;
}

const KEYER_FLOAT_EPSILON = 1e-6;

export function pickKeyerParams(config: Partial<KeyerConfig> | null | undefined): KeyerParams {
  const normalized = normalizeKeyerConfig(config);
  const { viewMode: _ignoredViewMode, ...params } = normalized;
  return params;
}

export function applyKeyerParamsPreservingView(
  current: KeyerConfig,
  incoming: Partial<KeyerParams> | Partial<KeyerConfig>,
): KeyerConfig {
  const currentNorm = normalizeKeyerConfig(current);
  const incomingParams = pickKeyerParams(incoming);
  return normalizeKeyerConfig({
    ...incomingParams,
    viewMode: currentNorm.viewMode,
  });
}

function numbersDiffer(a: number, b: number): boolean {
  return Math.abs(a - b) > KEYER_FLOAT_EPSILON;
}

function formatLumaModeLabel(mode: LumaKeyMode): string {
  if (mode === "white") return "白背景抜き";
  if (mode === "band") return "帯域指定";
  return "黒背景抜き";
}

function formatRatioPercent(ratio: number): string {
  return `${Math.round(clamp01(ratio) * 100)}%`;
}

export function diffKeyerConfigFields(a: KeyerConfig, b: KeyerConfig): KeyerDiffField[] {
  const normA = pickKeyerParams(a);
  const normB = pickKeyerParams(b);
  const diffs: KeyerDiffField[] = [];

  if (normA.enabled !== normB.enabled) {
    diffs.push({
      key: "enabled",
      label: "有効状態",
      from: normA.enabled ? "ON" : "OFF",
      to: normB.enabled ? "ON" : "OFF",
    });
  }

  if (normA.mode !== normB.mode) {
    diffs.push({
      key: "mode",
      label: "方式",
      from: normA.mode === "chroma" ? "クロマキー" : "ルマキー",
      to: normB.mode === "chroma" ? "クロマキー" : "ルマキー",
    });
  } else if (normA.mode === "chroma") {
    if (normA.keyColorHex !== normB.keyColorHex) {
      diffs.push({
        key: "keyColorHex",
        label: "キー色",
        from: normA.keyColorHex.toUpperCase(),
        to: normB.keyColorHex.toUpperCase(),
      });
    }
    if (numbersDiffer(normA.similarity, normB.similarity)) {
      diffs.push({
        key: "similarity",
        label: "色の許容幅",
        from: normA.similarity.toFixed(2),
        to: normB.similarity.toFixed(2),
      });
    }
    if (numbersDiffer(normA.smoothness, normB.smoothness)) {
      diffs.push({
        key: "smoothness",
        label: "エッジフェザー",
        from: normA.smoothness.toFixed(2),
        to: normB.smoothness.toFixed(2),
      });
    }
    if (numbersDiffer(normA.spillSuppression, normB.spillSuppression)) {
      diffs.push({
        key: "spillSuppression",
        label: "スピル抑制",
        from: formatRatioPercent(normA.spillSuppression),
        to: formatRatioPercent(normB.spillSuppression),
      });
    }
  } else {
    if (normA.lumaMode !== normB.lumaMode) {
      diffs.push({
        key: "lumaMode",
        label: "輝度方式",
        from: formatLumaModeLabel(normA.lumaMode),
        to: formatLumaModeLabel(normB.lumaMode),
      });
    }
    const compareLow =
      normA.lumaMode === "black" ||
      normA.lumaMode === "band" ||
      normB.lumaMode === "black" ||
      normB.lumaMode === "band";
    const compareHigh =
      normA.lumaMode === "white" ||
      normA.lumaMode === "band" ||
      normB.lumaMode === "white" ||
      normB.lumaMode === "band";
    if (compareLow && numbersDiffer(normA.lumaLowThreshold, normB.lumaLowThreshold)) {
      diffs.push({
        key: "lumaLowThreshold",
        label: "暗部しきい値",
        from: normA.lumaLowThreshold.toFixed(2),
        to: normB.lumaLowThreshold.toFixed(2),
      });
    }
    if (compareHigh && numbersDiffer(normA.lumaHighThreshold, normB.lumaHighThreshold)) {
      diffs.push({
        key: "lumaHighThreshold",
        label: "明部しきい値",
        from: normA.lumaHighThreshold.toFixed(2),
        to: normB.lumaHighThreshold.toFixed(2),
      });
    }
    if (numbersDiffer(normA.lumaSoftness, normB.lumaSoftness)) {
      diffs.push({
        key: "lumaSoftness",
        label: "エッジフェザー",
        from: normA.lumaSoftness.toFixed(2),
        to: normB.lumaSoftness.toFixed(2),
      });
    }
  }

  if (numbersDiffer(normA.matteChoke, normB.matteChoke)) {
    diffs.push({
      key: "matteChoke",
      label: "マット収縮・拡張",
      from: normA.matteChoke.toFixed(2),
      to: normB.matteChoke.toFixed(2),
    });
  }

  const featherA = normA.edgeFeather ?? 0;
  const featherB = normB.edgeFeather ?? 0;
  if (numbersDiffer(featherA, featherB)) {
    diffs.push({
      key: "edgeFeather",
      label: "境界ぼかし",
      from: featherA.toFixed(2),
      to: featherB.toFixed(2),
    });
  }

  if (normA.invertMatte !== normB.invertMatte) {
    diffs.push({
      key: "invertMatte",
      label: "マット反転",
      from: normA.invertMatte ? "反転中" : "通常",
      to: normB.invertMatte ? "反転中" : "通常",
    });
  }

  return diffs;
}

export function areKeyerConfigsEqual(
  a: KeyerConfig,
  b: KeyerConfig,
  options?: { readonly includeViewMode?: boolean },
): boolean {
  const normA = normalizeKeyerConfig(a);
  const normB = normalizeKeyerConfig(b);
  if (options?.includeViewMode && normA.viewMode !== normB.viewMode) {
    return false;
  }
  return (
    normA.enabled === normB.enabled &&
    normA.mode === normB.mode &&
    normA.keyColorHex === normB.keyColorHex &&
    !numbersDiffer(normA.similarity, normB.similarity) &&
    !numbersDiffer(normA.smoothness, normB.smoothness) &&
    !numbersDiffer(normA.spillSuppression, normB.spillSuppression) &&
    !numbersDiffer(normA.matteChoke, normB.matteChoke) &&
    !numbersDiffer(normA.edgeFeather ?? 0, normB.edgeFeather ?? 0) &&
    normA.invertMatte === normB.invertMatte &&
    normA.lumaMode === normB.lumaMode &&
    !numbersDiffer(normA.lumaLowThreshold, normB.lumaLowThreshold) &&
    !numbersDiffer(normA.lumaHighThreshold, normB.lumaHighThreshold) &&
    !numbersDiffer(normA.lumaSoftness, normB.lumaSoftness)
  );
}
