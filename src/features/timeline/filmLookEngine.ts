export type FilmGrainSize = "35mm" | "16mm" | "8mm";

export type FilmLookPresetId =
  | "cinema_2383"
  | "warm_35mm"
  | "neon_night_halation"
  | "retro_8mm"
  | "silver_bw"
  | "documentary_natural";

export interface FilmLookSpec {
  readonly enabled: boolean;
  readonly presetId: FilmLookPresetId | null;
  /** Highlight halation intensity (0..1) */
  readonly halationStrength: number;
  /** Bright highlight threshold for halation extraction (0.5..0.98) */
  readonly halationThreshold: number;
  /** Red-orange halation bleed spread radius ratio (0.1..1.0) */
  readonly halationSpread: number;
  /** Halation crimson-to-amber hue shift (-20..20) */
  readonly halationHueShift: number;
  /** Optical bloom / mist diffusion intensity (0..1) */
  readonly bloomStrength: number;
  /** Optical bloom spread radius ratio (0.1..1.0) */
  readonly bloomRadius: number;
  /** Silver-halide film grain intensity (0..1) */
  readonly grainAmount: number;
  /** Film gauge controlling grain cell size and prominence */
  readonly grainSize: FilmGrainSize;
  /** Print warmth shift (-1..1; positive = warm golden, negative = cool cyan) */
  readonly warmth: number;
  /** Filmic lifted black floor (0..0.35) */
  readonly shadowFade: number;
  /** Optical lens radial corner darkening (0..1) */
  readonly vignette: number;
  /** Optional teal-shadow / warm-highlight cinema print split-tone (-1..1) */
  readonly splitTone?: number;
  /** Optional panchromatic silver-halide monochrome output */
  readonly monochrome?: boolean;
}

export type FilmLookParams = Omit<FilmLookSpec, "enabled" | "presetId">;

export interface FilmGrainSizeOption {
  readonly id: FilmGrainSize;
  readonly label: string;
  readonly cellPx: number;
  readonly strengthScale: number;
}

export interface FilmLookPreset {
  readonly id: FilmLookPresetId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly swatchColors: readonly [string, string, string];
  readonly spec: FilmLookSpec;
}

export interface ImageDataLike {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

export const MIN_HALATION_THRESHOLD = 0.5;
export const MAX_HALATION_THRESHOLD = 0.98;
export const MIN_HALATION_SPREAD = 0.1;
export const MAX_HALATION_SPREAD = 1.0;
export const MIN_HALATION_HUE_SHIFT = -20;
export const MAX_HALATION_HUE_SHIFT = 20;
export const MIN_BLOOM_RADIUS = 0.1;
export const MAX_BLOOM_RADIUS = 1.0;
export const MAX_SHADOW_FADE = 0.35;

export const FILM_GRAIN_SIZE_OPTIONS: readonly FilmGrainSizeOption[] = [
  { id: "35mm", label: "35mm 繊細", cellPx: 1, strengthScale: 0.72 },
  { id: "16mm", label: "16mm 標準", cellPx: 2, strengthScale: 1.0 },
  { id: "8mm", label: "8mm 粗め", cellPx: 3, strengthScale: 1.38 },
] as const;

const VALID_GRAIN_SIZES = new Set<FilmGrainSize>(["35mm", "16mm", "8mm"]);
const VALID_PRESET_IDS = new Set<FilmLookPresetId>([
  "cinema_2383",
  "warm_35mm",
  "neon_night_halation",
  "retro_8mm",
  "silver_bw",
  "documentary_natural",
]);

export const DEFAULT_FILM_LOOK_SPEC: FilmLookSpec = Object.freeze({
  enabled: false,
  presetId: null,
  halationStrength: 0,
  halationThreshold: 0.78,
  halationSpread: 0.45,
  halationHueShift: 0,
  bloomStrength: 0,
  bloomRadius: 0.4,
  grainAmount: 0,
  grainSize: "35mm",
  warmth: 0,
  shadowFade: 0,
  vignette: 0,
  splitTone: 0,
  monochrome: false,
});

export const FILM_LOOK_PRESETS: readonly FilmLookPreset[] = [
  {
    id: "cinema_2383",
    label: "シネマプリント 2383",
    shortLabel: "シネマ 2383",
    description:
      "暗部ティール・明部ウォームの2383プリント調に、繊細な35mm粒子と控えめなハレーションを重ねる定番劇場ルック",
    swatchColors: ["#1b4e5a", "#d68947", "#f5d6a6"],
    spec: Object.freeze({
      enabled: true,
      presetId: "cinema_2383",
      halationStrength: 0.34,
      halationThreshold: 0.78,
      halationSpread: 0.46,
      halationHueShift: -4,
      bloomStrength: 0.24,
      bloomRadius: 0.38,
      grainAmount: 0.24,
      grainSize: "35mm",
      warmth: 0.16,
      shadowFade: 0.06,
      vignette: 0.26,
      splitTone: 0.68,
      monochrome: false,
    }),
  },
  {
    id: "warm_35mm",
    label: "温暖 35mm フィルム",
    shortLabel: "温暖 35mm",
    description:
      "柔らかな黄金色のハイライト、滑らかな光学ブルーム拡散、きめ細かい35mm粒子で温もりのある質感に仕上げるルック",
    swatchColors: ["#4a3326", "#e09c50", "#fde2b4"],
    spec: Object.freeze({
      enabled: true,
      presetId: "warm_35mm",
      halationStrength: 0.42,
      halationThreshold: 0.74,
      halationSpread: 0.52,
      halationHueShift: 8,
      bloomStrength: 0.4,
      bloomRadius: 0.52,
      grainAmount: 0.28,
      grainSize: "35mm",
      warmth: 0.42,
      shadowFade: 0.08,
      vignette: 0.22,
      splitTone: 0.24,
      monochrome: false,
    }),
  },
  {
    id: "neon_night_halation",
    label: "夜景ネオンハレーション",
    shortLabel: "夜景ハレーション",
    description:
      "夜の強い光源やネオンの周囲に鮮やかな赤橙色のハレーションと幻想的なブルームを描くナイトシネマルック",
    swatchColors: ["#121629", "#e63b2e", "#ff9e5e"],
    spec: Object.freeze({
      enabled: true,
      presetId: "neon_night_halation",
      halationStrength: 0.85,
      halationThreshold: 0.65,
      halationSpread: 0.76,
      halationHueShift: -8,
      bloomStrength: 0.58,
      bloomRadius: 0.68,
      grainAmount: 0.36,
      grainSize: "16mm",
      warmth: 0.08,
      shadowFade: 0.04,
      vignette: 0.38,
      splitTone: 0.42,
      monochrome: false,
    }),
  },
  {
    id: "retro_8mm",
    label: "ノスタルジック 8mm",
    shortLabel: "レトロ 8mm",
    description:
      "持ち上げたシャドウ・温かい退色・粗めの8mm粒子と強めの周辺減光で懐かしさを演出するヴィンテージルック",
    swatchColors: ["#40362c", "#c68e56", "#edd2a8"],
    spec: Object.freeze({
      enabled: true,
      presetId: "retro_8mm",
      halationStrength: 0.52,
      halationThreshold: 0.7,
      halationSpread: 0.62,
      halationHueShift: 10,
      bloomStrength: 0.44,
      bloomRadius: 0.56,
      grainAmount: 0.68,
      grainSize: "8mm",
      warmth: 0.5,
      shadowFade: 0.22,
      vignette: 0.62,
      splitTone: 0.18,
      monochrome: false,
    }),
  },
  {
    id: "silver_bw",
    label: "銀塩モノクロフィルム",
    shortLabel: "銀塩モノクロ",
    description:
      "豊かな階調の銀塩モノクロームに有機的な16mm粒子と柔らかなハイライト拡散を加えるクラシック白黒ルック",
    swatchColors: ["#191b1f", "#7e848d", "#e8ebf0"],
    spec: Object.freeze({
      enabled: true,
      presetId: "silver_bw",
      halationStrength: 0.18,
      halationThreshold: 0.8,
      halationSpread: 0.4,
      halationHueShift: 0,
      bloomStrength: 0.34,
      bloomRadius: 0.48,
      grainAmount: 0.48,
      grainSize: "16mm",
      warmth: 0,
      shadowFade: 0.1,
      vignette: 0.34,
      splitTone: 0,
      monochrome: true,
    }),
  },
  {
    id: "documentary_natural",
    label: "自然光ドキュメンタリー",
    shortLabel: "自然光記録",
    description:
      "素直なハイライトロールオフとごく繊細な35mm粒子でデジタル映像特有の硬さを和らげる自然な仕上がり",
    swatchColors: ["#293239", "#8c9896", "#e6e4db"],
    spec: Object.freeze({
      enabled: true,
      presetId: "documentary_natural",
      halationStrength: 0.18,
      halationThreshold: 0.84,
      halationSpread: 0.34,
      halationHueShift: 4,
      bloomStrength: 0.16,
      bloomRadius: 0.32,
      grainAmount: 0.16,
      grainSize: "35mm",
      warmth: 0.08,
      shadowFade: 0.05,
      vignette: 0.14,
      splitTone: 0.12,
      monochrome: false,
    }),
  },
] as const;

function clampFinite(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

function roundTo(value: number, digits = 3): number {
  const factor = 10 ** digits;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function clampByte(value: number): number {
  if (value <= 0) return 0;
  if (value >= 255) return 255;
  return Math.round(value);
}

export function createDefaultFilmLookSpec(): FilmLookSpec {
  return { ...DEFAULT_FILM_LOOK_SPEC };
}

export function normalizeFilmLookSpec(raw: unknown): FilmLookSpec {
  if (!raw || typeof raw !== "object") {
    return createDefaultFilmLookSpec();
  }
  const obj = raw as Record<string, unknown>;
  const presetId: FilmLookPresetId | null =
    typeof obj.presetId === "string" && VALID_PRESET_IDS.has(obj.presetId as FilmLookPresetId)
      ? (obj.presetId as FilmLookPresetId)
      : null;
  const grainSize: FilmGrainSize =
    typeof obj.grainSize === "string" && VALID_GRAIN_SIZES.has(obj.grainSize as FilmGrainSize)
      ? (obj.grainSize as FilmGrainSize)
      : DEFAULT_FILM_LOOK_SPEC.grainSize;

  return {
    enabled: Boolean(obj.enabled),
    presetId,
    halationStrength: roundTo(clampFinite(obj.halationStrength, 0, 1, 0), 3),
    halationThreshold: roundTo(
      clampFinite(
        obj.halationThreshold,
        MIN_HALATION_THRESHOLD,
        MAX_HALATION_THRESHOLD,
        DEFAULT_FILM_LOOK_SPEC.halationThreshold,
      ),
      3,
    ),
    halationSpread: roundTo(
      clampFinite(
        obj.halationSpread,
        MIN_HALATION_SPREAD,
        MAX_HALATION_SPREAD,
        DEFAULT_FILM_LOOK_SPEC.halationSpread,
      ),
      3,
    ),
    halationHueShift: roundTo(
      clampFinite(obj.halationHueShift, MIN_HALATION_HUE_SHIFT, MAX_HALATION_HUE_SHIFT, 0),
      1,
    ),
    bloomStrength: roundTo(clampFinite(obj.bloomStrength, 0, 1, 0), 3),
    bloomRadius: roundTo(
      clampFinite(
        obj.bloomRadius,
        MIN_BLOOM_RADIUS,
        MAX_BLOOM_RADIUS,
        DEFAULT_FILM_LOOK_SPEC.bloomRadius,
      ),
      3,
    ),
    grainAmount: roundTo(clampFinite(obj.grainAmount, 0, 1, 0), 3),
    grainSize,
    warmth: roundTo(clampFinite(obj.warmth, -1, 1, 0), 3),
    shadowFade: roundTo(clampFinite(obj.shadowFade, 0, MAX_SHADOW_FADE, 0), 3),
    vignette: roundTo(clampFinite(obj.vignette, 0, 1, 0), 3),
    splitTone: roundTo(clampFinite(obj.splitTone, -1, 1, presetId === "cinema_2383" ? 0.68 : 0), 3),
    monochrome: typeof obj.monochrome === "boolean" ? obj.monochrome : presetId === "silver_bw",
  };
}

export function extractFilmLookParams(spec: FilmLookSpec): FilmLookParams {
  const n = normalizeFilmLookSpec(spec);
  return {
    halationStrength: n.halationStrength,
    halationThreshold: n.halationThreshold,
    halationSpread: n.halationSpread,
    halationHueShift: n.halationHueShift,
    bloomStrength: n.bloomStrength,
    bloomRadius: n.bloomRadius,
    grainAmount: n.grainAmount,
    grainSize: n.grainSize,
    warmth: n.warmth,
    shadowFade: n.shadowFade,
    vignette: n.vignette,
    splitTone: n.splitTone ?? 0,
    monochrome: Boolean(n.monochrome),
  };
}

export function cloneFilmLookParams(params: FilmLookParams): FilmLookParams {
  return {
    halationStrength: params.halationStrength,
    halationThreshold: params.halationThreshold,
    halationSpread: params.halationSpread,
    halationHueShift: params.halationHueShift,
    bloomStrength: params.bloomStrength,
    bloomRadius: params.bloomRadius,
    grainAmount: params.grainAmount,
    grainSize: params.grainSize,
    warmth: params.warmth,
    shadowFade: params.shadowFade,
    vignette: params.vignette,
    splitTone: params.splitTone ?? 0,
    monochrome: Boolean(params.monochrome),
  };
}

export function areFilmLookSpecsEqual(a: FilmLookSpec, b: FilmLookSpec): boolean {
  return (
    a.enabled === b.enabled &&
    a.presetId === b.presetId &&
    a.grainSize === b.grainSize &&
    Boolean(a.monochrome) === Boolean(b.monochrome) &&
    Math.abs(a.halationStrength - b.halationStrength) < 1e-4 &&
    Math.abs(a.halationThreshold - b.halationThreshold) < 1e-4 &&
    Math.abs(a.halationSpread - b.halationSpread) < 1e-4 &&
    Math.abs(a.halationHueShift - b.halationHueShift) < 0.05 &&
    Math.abs(a.bloomStrength - b.bloomStrength) < 1e-4 &&
    Math.abs(a.bloomRadius - b.bloomRadius) < 1e-4 &&
    Math.abs(a.grainAmount - b.grainAmount) < 1e-4 &&
    Math.abs(a.warmth - b.warmth) < 1e-4 &&
    Math.abs(a.shadowFade - b.shadowFade) < 1e-4 &&
    Math.abs(a.vignette - b.vignette) < 1e-4 &&
    Math.abs((a.splitTone ?? 0) - (b.splitTone ?? 0)) < 1e-4
  );
}

export function countFilmLookSpecDiffFields(a: FilmLookSpec, b: FilmLookSpec): number {
  let count = 0;
  if (a.enabled !== b.enabled) count += 1;
  if (Math.abs(a.halationStrength - b.halationStrength) >= 0.005) count += 1;
  if (Math.abs(a.halationThreshold - b.halationThreshold) >= 0.005) count += 1;
  if (Math.abs(a.halationSpread - b.halationSpread) >= 0.005) count += 1;
  if (Math.abs(a.halationHueShift - b.halationHueShift) >= 0.5) count += 1;
  if (Math.abs(a.bloomStrength - b.bloomStrength) >= 0.005) count += 1;
  if (Math.abs(a.bloomRadius - b.bloomRadius) >= 0.005) count += 1;
  if (Math.abs(a.grainAmount - b.grainAmount) >= 0.005) count += 1;
  if (a.grainSize !== b.grainSize) count += 1;
  if (Math.abs(a.warmth - b.warmth) >= 0.005) count += 1;
  if (Math.abs(a.shadowFade - b.shadowFade) >= 0.005) count += 1;
  if (Math.abs(a.vignette - b.vignette) >= 0.005) count += 1;
  if (Math.abs((a.splitTone ?? 0) - (b.splitTone ?? 0)) >= 0.005) count += 1;
  if (Boolean(a.monochrome) !== Boolean(b.monochrome)) count += 1;
  return count;
}

export function sanitizeFilmLookParamsWithAudit(raw: unknown): {
  params: FilmLookParams;
  adjusted: boolean;
} {
  if (!raw || typeof raw !== "object") {
    return {
      params: extractFilmLookParams(DEFAULT_FILM_LOOK_SPEC),
      adjusted: true,
    };
  }
  const obj = raw as Record<string, unknown>;
  let adjusted = false;

  const checkNum = (
    key: string,
    min: number,
    max: number,
    fallback: number,
    digits = 3,
  ): number => {
    const val = obj[key];
    if (typeof val !== "number" || !Number.isFinite(val) || val < min || val > max) {
      adjusted = true;
      return roundTo(clampFinite(val, min, max, fallback), digits);
    }
    return roundTo(val, digits);
  };

  const halationStrength = checkNum("halationStrength", 0, 1, 0, 3);
  const halationThreshold = checkNum(
    "halationThreshold",
    MIN_HALATION_THRESHOLD,
    MAX_HALATION_THRESHOLD,
    DEFAULT_FILM_LOOK_SPEC.halationThreshold,
    3,
  );
  const halationSpread = checkNum(
    "halationSpread",
    MIN_HALATION_SPREAD,
    MAX_HALATION_SPREAD,
    DEFAULT_FILM_LOOK_SPEC.halationSpread,
    3,
  );
  const halationHueShift = checkNum(
    "halationHueShift",
    MIN_HALATION_HUE_SHIFT,
    MAX_HALATION_HUE_SHIFT,
    0,
    1,
  );
  const bloomStrength = checkNum("bloomStrength", 0, 1, 0, 3);
  const bloomRadius = checkNum(
    "bloomRadius",
    MIN_BLOOM_RADIUS,
    MAX_BLOOM_RADIUS,
    DEFAULT_FILM_LOOK_SPEC.bloomRadius,
    3,
  );
  const grainAmount = checkNum("grainAmount", 0, 1, 0, 3);
  const rawGrain = obj.grainSize;
  const grainSize: FilmGrainSize =
    typeof rawGrain === "string" && VALID_GRAIN_SIZES.has(rawGrain as FilmGrainSize)
      ? (rawGrain as FilmGrainSize)
      : (() => {
          adjusted = true;
          return DEFAULT_FILM_LOOK_SPEC.grainSize;
        })();
  const warmth = checkNum("warmth", -1, 1, 0, 3);
  const shadowFade = checkNum("shadowFade", 0, MAX_SHADOW_FADE, 0, 3);
  const vignette = checkNum("vignette", 0, 1, 0, 3);

  let splitTone = 0;
  if (obj.splitTone !== undefined) {
    splitTone = checkNum("splitTone", -1, 1, 0, 3);
  }
  let monochrome = false;
  if (obj.monochrome !== undefined) {
    if (typeof obj.monochrome === "boolean") {
      monochrome = obj.monochrome;
    } else {
      adjusted = true;
    }
  }

  return {
    params: {
      halationStrength,
      halationThreshold,
      halationSpread,
      halationHueShift,
      bloomStrength,
      bloomRadius,
      grainAmount,
      grainSize,
      warmth,
      shadowFade,
      vignette,
      splitTone,
      monochrome,
    },
    adjusted,
  };
}

export function getFilmLookPresetById(presetId: FilmLookPresetId): FilmLookPreset {
  const found = FILM_LOOK_PRESETS.find((preset) => preset.id === presetId);
  return found ?? FILM_LOOK_PRESETS[0];
}

export function buildFilmLookPresetSpec(presetId: FilmLookPresetId): FilmLookSpec {
  return { ...getFilmLookPresetById(presetId).spec };
}

export function getFilmGrainSizeOption(size: FilmGrainSize): FilmGrainSizeOption {
  const found = FILM_GRAIN_SIZE_OPTIONS.find((opt) => opt.id === size);
  return found ?? FILM_GRAIN_SIZE_OPTIONS[0];
}

export function isFilmLookDefault(spec: FilmLookSpec | null | undefined): boolean {
  if (!spec) return true;
  return (
    !spec.enabled &&
    spec.presetId === null &&
    Math.abs(spec.halationStrength) < 0.004 &&
    Math.abs(spec.halationThreshold - DEFAULT_FILM_LOOK_SPEC.halationThreshold) < 0.004 &&
    Math.abs(spec.halationSpread - DEFAULT_FILM_LOOK_SPEC.halationSpread) < 0.004 &&
    Math.abs(spec.halationHueShift) < 0.05 &&
    Math.abs(spec.bloomStrength) < 0.004 &&
    Math.abs(spec.bloomRadius - DEFAULT_FILM_LOOK_SPEC.bloomRadius) < 0.004 &&
    Math.abs(spec.grainAmount) < 0.004 &&
    spec.grainSize === DEFAULT_FILM_LOOK_SPEC.grainSize &&
    Math.abs(spec.warmth) < 0.004 &&
    Math.abs(spec.shadowFade) < 0.004 &&
    Math.abs(spec.vignette) < 0.004 &&
    Math.abs(spec.splitTone ?? 0) < 0.004 &&
    !spec.monochrome
  );
}

export function hasActiveFilmLookEffect(spec: FilmLookSpec | null | undefined): boolean {
  if (!spec?.enabled) return false;
  return (
    spec.halationStrength > 0.002 ||
    spec.bloomStrength > 0.002 ||
    spec.grainAmount > 0.002 ||
    Math.abs(spec.warmth) > 0.002 ||
    spec.shadowFade > 0.002 ||
    spec.vignette > 0.002 ||
    Math.abs(spec.splitTone ?? 0) > 0.002 ||
    Boolean(spec.monochrome) ||
    spec.presetId === "silver_bw" ||
    spec.presetId === "cinema_2383"
  );
}

export function getFilmLookSummaryBadge(spec: FilmLookSpec | null | undefined): string | null {
  if (!spec?.enabled) return null;
  if (spec.presetId) {
    return getFilmLookPresetById(spec.presetId).shortLabel;
  }
  const activeParts: string[] = [];
  if (spec.halationStrength > 0.01) activeParts.push("ハレ");
  if (spec.bloomStrength > 0.01) activeParts.push("拡散");
  if (spec.grainAmount > 0.01) activeParts.push(spec.grainSize);
  if (activeParts.length === 0) return "カスタム";
  return activeParts.slice(0, 2).join("・");
}

/**
 * O(W * H) separable sliding-window box blur on a single float channel.
 * Running two passes yields a smooth, Gaussian-like optical falloff.
 */
function boxBlurHorizontal(
  src: Float32Array,
  dst: Float32Array,
  width: number,
  height: number,
  radius: number,
): void {
  const windowSize = radius * 2 + 1;
  const invWindow = 1 / windowSize;
  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * width;
    let sum = src[rowOffset] * (radius + 1);
    for (let k = 1; k <= radius; k += 1) {
      const clampedX = k < width ? k : width - 1;
      sum += src[rowOffset + clampedX];
    }
    for (let x = 0; x < width; x += 1) {
      dst[rowOffset + x] = sum * invWindow;
      const removeX = x - radius;
      const addX = x + radius + 1;
      const leftVal = src[rowOffset + Math.max(0, removeX)];
      const rightVal = src[rowOffset + Math.min(width - 1, addX)];
      sum += rightVal - leftVal;
    }
  }
}

function boxBlurVertical(
  src: Float32Array,
  dst: Float32Array,
  width: number,
  height: number,
  radius: number,
): void {
  const windowSize = radius * 2 + 1;
  const invWindow = 1 / windowSize;
  const maxY = height - 1;
  for (let x = 0; x < width; x += 1) {
    let sum = src[x] * (radius + 1);
    for (let k = 1; k <= radius; k += 1) {
      const clampedY = Math.min(k, maxY);
      sum += src[clampedY * width + x];
    }
    for (let y = 0; y < height; y += 1) {
      dst[y * width + x] = sum * invWindow;
      const removeY = y - radius;
      const addY = y + radius + 1;
      const topVal = src[Math.max(0, removeY) * width + x];
      const botVal = src[Math.min(maxY, addY) * width + x];
      sum += botVal - topVal;
    }
  }
}

function separableGaussianApproxBlur(
  buffer: Float32Array,
  scratch: Float32Array,
  width: number,
  height: number,
  radius: number,
): void {
  const safeRadius = Math.max(1, Math.min(radius, Math.max(width, height)));
  // Pass 1
  boxBlurHorizontal(buffer, scratch, width, height, safeRadius);
  boxBlurVertical(scratch, buffer, width, height, safeRadius);
  // Pass 2 for smooth optical halo falloff
  boxBlurHorizontal(buffer, scratch, width, height, safeRadius);
  boxBlurVertical(scratch, buffer, width, height, safeRadius);
}

/**
 * Deterministic 32-bit integer hash returning a value in [0, 1).
 * Zero Math.random() calls so frame rendering and tests are 100% reproducible.
 */
function deterministicHashUnit(x: number, y: number, seed: number): number {
  let h =
    Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(seed | 0, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/**
 * Triangular bell-curve noise in [-1, 1] mimicking organic silver-halide grain density.
 */
function deterministicBellNoise(x: number, y: number, seed: number): number {
  const u1 = deterministicHashUnit(x, y, seed);
  const u2 = deterministicHashUnit(x + 1013, y + 1619, seed ^ 0x5bd1e995);
  return u1 + u2 - 1;
}

/**
 * Applies DaVinci Resolve-grade Film Look processing directly to an ImageData-like buffer:
 * 1. Highlight mask extraction + separable optical red-orange Halation bleed
 * 2. Soft optical Bloom / Pro-Mist highlight diffusion
 * 3. Cinema 2383 split-tone / print warmth / panchromatic silver monochrome
 * 4. Filmic shadow fade (lifted blacks) + radial lens vignette
 * 5. Deterministic luminance-weighted 35mm / 16mm / 8mm film grain (peaks in midtones)
 *
 * Returns immediately with zero overhead and bit-identical pixels when `spec.enabled === false`.
 */
export function applyFilmLookToImageData<T extends ImageDataLike>(
  imageData: T,
  spec: FilmLookSpec | null | undefined,
  frameSeed = 0,
): T {
  if (!spec?.enabled) {
    return imageData;
  }

  const { width, height, data } = imageData;
  const pixelCount = width * height;
  if (width <= 0 || height <= 0 || data.length < pixelCount * 4) {
    return imageData;
  }

  const normalized = normalizeFilmLookSpec(spec);
  if (!hasActiveFilmLookEffect(normalized)) {
    return imageData;
  }

  const baseDim = Math.min(width, height);
  const useHalation = normalized.halationStrength > 0.002;
  const useBloom = normalized.bloomStrength > 0.002;
  const useGrain = normalized.grainAmount > 0.002;
  const useMonochrome = Boolean(normalized.monochrome) || normalized.presetId === "silver_bw";
  const splitTone = normalized.splitTone ?? 0;
  const useSplitTone = Math.abs(splitTone) > 0.002;
  const useWarmth = Math.abs(normalized.warmth) > 0.002;
  const useShadowFade = normalized.shadowFade > 0.002;
  const useVignette = normalized.vignette > 0.002;

  const scratch = useHalation || useBloom ? new Float32Array(pixelCount) : null;

  // Stage 1: Highlight Mask Extraction & Separable Red-Orange Halation
  let halationField: Float32Array | null = null;
  let halR = 1.0;
  let halG = 0.35;
  let halB = 0.05;
  if (useHalation && scratch) {
    halationField = new Float32Array(pixelCount);
    const thresh = normalized.halationThreshold;
    const invSpan = 1 / Math.max(0.02, 1 - thresh);

    for (let i = 0; i < pixelCount; i += 1) {
      const o = i * 4;
      const r = data[o];
      const g = data[o + 1];
      const b = data[o + 2];
      const luma = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      const peak = Math.max(r, g, b) / 255;
      const energy = Math.max(luma, peak * 0.94);
      if (energy > thresh) {
        const excess = Math.min(1, (energy - thresh) * invSpan);
        halationField[i] = excess * Math.sqrt(excess);
      }
    }

    const halRadius = Math.max(
      2,
      Math.min(28, Math.round(normalized.halationSpread * Math.max(6, baseDim * 0.042))),
    );
    separableGaussianApproxBlur(halationField, scratch, width, height, halRadius);

    // Map halationHueShift [-20..20] -> crimson red (-20) to warm amber-orange (+20)
    const hueT = (normalized.halationHueShift + 20) / 40;
    halR = 1.0;
    halG = 0.14 + hueT * 0.42;
    halB = 0.02 + hueT * 0.06;
  }

  // Stage 2: Optical Bloom / Pro-Mist Highlight Diffusion
  let bloomR: Float32Array | null = null;
  let bloomG: Float32Array | null = null;
  let bloomB: Float32Array | null = null;
  if (useBloom && scratch) {
    bloomR = new Float32Array(pixelCount);
    bloomG = new Float32Array(pixelCount);
    bloomB = new Float32Array(pixelCount);
    const bloomThreshold = 0.46;
    const invBloomSpan = 1 / (1 - bloomThreshold);

    for (let i = 0; i < pixelCount; i += 1) {
      const o = i * 4;
      const r = data[o];
      const g = data[o + 1];
      const b = data[o + 2];
      const luma = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      if (luma > bloomThreshold) {
        const excess = Math.min(1, (luma - bloomThreshold) * invBloomSpan);
        const weight = excess * excess;
        bloomR[i] = r * weight;
        bloomG[i] = g * weight;
        bloomB[i] = b * weight;
      }
    }

    const bloomRadiusPx = Math.max(
      2,
      Math.min(32, Math.round(normalized.bloomRadius * Math.max(8, baseDim * 0.052))),
    );
    separableGaussianApproxBlur(bloomR, scratch, width, height, bloomRadiusPx);
    separableGaussianApproxBlur(bloomG, scratch, width, height, bloomRadiusPx);
    separableGaussianApproxBlur(bloomB, scratch, width, height, bloomRadiusPx);
  }

  // Stage 3-5: Per-pixel composite (Halation + Bloom + Print Finish + Luminance-Weighted Grain)
  const grainOpt = getFilmGrainSizeOption(normalized.grainSize);
  const grainCell = grainOpt.cellPx;
  const grainBaseAmp = normalized.grainAmount * grainOpt.strengthScale * 42;
  const halationScale = normalized.halationStrength * 1.55;
  const bloomScale = normalized.bloomStrength * 0.92;
  const shadowFloor = normalized.shadowFade * 255 * 0.48;
  const shadowScale = 1 - shadowFloor / 255;
  const invWidth = 1 / width;
  const invHeight = 1 / height;
  const seedInt = Math.trunc(frameSeed) | 0;

  for (let y = 0; y < height; y += 1) {
    const ny = (y + 0.5) * invHeight - 0.5;
    const ny2 = ny * ny;
    const grainY = grainCell > 1 ? Math.floor(y / grainCell) : y;

    for (let x = 0; x < width; x += 1) {
      const i = y * width + x;
      const o = i * 4;
      let r = data[o];
      let g = data[o + 1];
      let b = data[o + 2];

      // 1. Add red-orange halation glow (soft-screen into darker surroundings)
      if (halationField) {
        const hVal = halationField[i] * halationScale;
        if (hVal > 0.0005) {
          r += hVal * halR * (255 - r * 0.42);
          g += hVal * halG * (255 - g * 0.42);
          b += hVal * halB * (255 - b * 0.42);
        }
      }

      // 2. Screen-blend soft optical bloom
      if (bloomR && bloomG && bloomB) {
        const br = Math.min(0.95, (bloomR[i] / 255) * bloomScale);
        const bg = Math.min(0.95, (bloomG[i] / 255) * bloomScale);
        const bb = Math.min(0.95, (bloomB[i] / 255) * bloomScale);
        r = 255 - (255 - Math.min(255, r)) * (1 - br);
        g = 255 - (255 - Math.min(255, g)) * (1 - bg);
        b = 255 - (255 - Math.min(255, b)) * (1 - bb);
      }

      // 3. Cinema Print Finish (Split-tone, Warmth, or Panchromatic Silver Monochrome)
      if (useMonochrome) {
        const monoRaw = 0.28 * r + 0.6 * g + 0.12 * b;
        const m = Math.max(0, Math.min(1, monoRaw / 255));
        // Gentle filmic S-curve contrast for crisp silver halide blacks & luminous highlights
        const sCurve = m + 0.065 * Math.sin(Math.PI * (2 * m - 1)) * (1 - Math.abs(2 * m - 1));
        const mono = Math.max(0, Math.min(255, sCurve * 255));
        r = mono;
        g = mono;
        b = mono;
        if (useWarmth) {
          // Optional selenium/sepia paper toning when user adjusts warmth on monochrome
          r += normalized.warmth * 16 * m;
          g += normalized.warmth * 5 * m;
          b -= normalized.warmth * 14 * m;
        }
      } else {
        const lumaNorm = Math.max(0, Math.min(1, (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255));
        if (useSplitTone) {
          const shadowWeight = (1 - lumaNorm) * (1 - lumaNorm);
          const highlightWeight = lumaNorm * lumaNorm;
          const stShift = splitTone * 22;
          // Teal shadows
          r -= stShift * 0.85 * shadowWeight;
          g += stShift * 0.34 * shadowWeight;
          b += stShift * 0.78 * shadowWeight;
          // Warm amber highlights
          r += stShift * 0.92 * highlightWeight;
          g += stShift * 0.3 * highlightWeight;
          b -= stShift * 0.72 * highlightWeight;
        }
        if (useWarmth) {
          const warmWeight = 0.38 + 0.62 * lumaNorm;
          r += normalized.warmth * 24 * warmWeight;
          g += normalized.warmth * 7 * warmWeight;
          b -= normalized.warmth * 22 * warmWeight;
        }
      }

      // 4a. Filmic Shadow Fade (lifted blacks)
      if (useShadowFade) {
        r = shadowFloor + Math.max(0, r) * shadowScale;
        g = shadowFloor + Math.max(0, g) * shadowScale;
        b = shadowFloor + Math.max(0, b) * shadowScale;
      }

      // 4b. Radial Vignette
      if (useVignette) {
        const nx = (x + 0.5) * invWidth - 0.5;
        const d2 = (nx * nx + ny2) * 4;
        if (d2 > 0.25) {
          const v = Math.min(1, (d2 - 0.25) / 1.75);
          const atten = Math.max(0.18, 1 - normalized.vignette * 0.72 * v * v);
          r *= atten;
          g *= atten;
          b *= atten;
        }
      }

      // 5. Luminance-weighted Silver-Halide Film Grain (peaks in midtones, gentler in blacks/whites)
      if (useGrain) {
        const lumaForGrain = Math.max(0, Math.min(1, (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255));
        const midtoneBell = 4 * lumaForGrain * (1 - lumaForGrain);
        const grainEnvelope = 0.18 + 0.82 * midtoneBell;
        const grainX = grainCell > 1 ? Math.floor(x / grainCell) : x;

        let nLuma = deterministicBellNoise(grainX, grainY, seedInt);
        if (grainCell > 1) {
          // Blend 78% gauge cell + 22% fine pixel grain so 16mm/8mm look organic rather than blocky
          const subNoise = deterministicBellNoise(x, y, seedInt + 31);
          nLuma = nLuma * 0.78 + subNoise * 0.22;
        }

        const deltaLuma = nLuma * grainBaseAmp * grainEnvelope;
        if (useMonochrome) {
          r += deltaLuma;
          g += deltaLuma;
          b += deltaLuma;
        } else {
          const chromaR = deterministicBellNoise(grainX, grainY, seedInt + 97) * 0.16;
          const chromaB = deterministicBellNoise(grainX, grainY, seedInt + 193) * 0.16;
          const chromaAmp = grainBaseAmp * grainEnvelope;
          r += deltaLuma + chromaR * chromaAmp;
          g += deltaLuma;
          b += deltaLuma + chromaB * chromaAmp;
        }
      }

      data[o] = clampByte(r);
      data[o + 1] = clampByte(g);
      data[o + 2] = clampByte(b);
    }
  }

  return imageData;
}
