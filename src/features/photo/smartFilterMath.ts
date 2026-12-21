/**
 * Photoshop-grade non-destructive Smart Filter Stack math engine (RGBA8).
 *
 * Pure TypeScript pixel processing & immutable stack manipulation:
 * 1. unsharp_mask  — Gaussian unsharp mask (Amount / Radius / Threshold)
 * 2. denoise       — Edge-preserving bilateral approximation (Strength / Spatial Radius)
 * 3. film_grain    — Deterministic seeded luminance-aware film grain (Amount / Size / Monochrome / Seed)
 * 4. vignette      — Peripheral darkening/brightening with highlight protection (Amount / Midpoint / Roundness / Feather / Highlight Protection)
 * 5. gradient_map  — Luminance-to-multi-stop gradient mapping (6 presets + custom 2-3 stops + Strength)
 * 6. motion_blur   — Directional linear motion blur (Angle deg / Distance px)
 */

export type SmartFilterKind =
  "unsharp_mask" | "denoise" | "film_grain" | "vignette" | "gradient_map" | "motion_blur";

export type GradientMapPresetId =
  "cinema_teal_orange" | "sepia" | "classic_mono" | "cyber_neon" | "sunset" | "aizome";

export interface GradientMapStop {
  /** Normalized luminance position in [0, 1] */
  position: number;
  /** Hex color string (#rrggbb) */
  colorHex: string;
}

export interface GradientMapPreset {
  readonly id: GradientMapPresetId;
  readonly label: string;
  readonly englishLabel: string;
  readonly stops: readonly GradientMapStop[];
}

export interface UnsharpMaskParams {
  /** Sharpening strength percentage [0..500] */
  amount: number;
  /** Gaussian blur radius in pixels [0.5..20] */
  radius: number;
  /** Minimum tonal difference before sharpening [0..255] */
  threshold: number;
}

export interface DenoiseParams {
  /** Noise reduction strength [0..100] */
  strength: number;
  /** Spatial kernel radius in pixels [1..8] */
  spatialRadius: number;
}

export interface FilmGrainParams {
  /** Grain intensity [0..100] */
  amount: number;
  /** Grain clump size in pixels [1..6] */
  size: number;
  /** Monochrome silver-halide grain vs color dye grain */
  monochrome: boolean;
  /** Deterministic PRNG seed */
  seed: number;
}

export interface VignetteParams {
  /** Peripheral darkening (-100..0) or brightening (0..+100) */
  amount: number;
  /** Distance from center where transition is centered [0..100] */
  midpoint: number;
  /** Shape roundness: -100 rectangular, 0 aspect-ellipse, +100 circular */
  roundness: number;
  /** Transition softness [0..100] */
  feather: number;
  /** Protects bright peripheral highlights from excessive darkening [0..100] */
  highlightProtection: number;
}

export interface GradientMapParams {
  presetId: GradientMapPresetId | "custom";
  /** 2 to 3 gradient stops sorted by position */
  stops: readonly GradientMapStop[];
  /** Blend strength [0..100] */
  strength: number;
}

export interface MotionBlurParams {
  /** Motion direction angle in degrees [-180..180] */
  angleDeg: number;
  /** Blur travel distance in pixels [0..100] */
  distance: number;
}

export interface SmartFilterParamsMap {
  unsharp_mask: UnsharpMaskParams;
  denoise: DenoiseParams;
  film_grain: FilmGrainParams;
  vignette: VignetteParams;
  gradient_map: GradientMapParams;
  motion_blur: MotionBlurParams;
}

interface SmartFilterEntryBase {
  id: string;
  enabled: boolean;
}

export type SmartFilterEntry =
  | (SmartFilterEntryBase & { kind: "unsharp_mask"; params: UnsharpMaskParams })
  | (SmartFilterEntryBase & { kind: "denoise"; params: DenoiseParams })
  | (SmartFilterEntryBase & { kind: "film_grain"; params: FilmGrainParams })
  | (SmartFilterEntryBase & { kind: "vignette"; params: VignetteParams })
  | (SmartFilterEntryBase & { kind: "gradient_map"; params: GradientMapParams })
  | (SmartFilterEntryBase & { kind: "motion_blur"; params: MotionBlurParams });

export interface SmartFilterStack {
  bypass: boolean;
  filters: readonly SmartFilterEntry[];
}

export interface SmartFilterCatalogMeta {
  readonly kind: SmartFilterKind;
  readonly label: string;
  readonly englishLabel: string;
  readonly summary: string;
}

export const SMART_FILTER_CATALOG: readonly SmartFilterCatalogMeta[] = [
  {
    kind: "unsharp_mask",
    label: "アンシャープマスク",
    englishLabel: "Unsharp Mask",
    summary: "輪郭の局所コントラストを引き締め解像感を高めます",
  },
  {
    kind: "denoise",
    label: "ノイズ軽減",
    englishLabel: "Denoise",
    summary: "輪郭を保ちながら暗所や高感度のざらつきを滑らかにします",
  },
  {
    kind: "film_grain",
    label: "フィルム粒子",
    englishLabel: "Film Grain",
    summary: "中間調中心の自然な銀塩粒子テクスチャを重ねます",
  },
  {
    kind: "vignette",
    label: "周辺減光",
    englishLabel: "Vignette",
    summary: "四隅の光量を落として視線を中央の被写体へ誘導します",
  },
  {
    kind: "gradient_map",
    label: "グラデーションマップ",
    englishLabel: "Gradient Map",
    summary: "明暗の階調を多点カラーグラデーションへ変換します",
  },
  {
    kind: "motion_blur",
    label: "モーションブラー",
    englishLabel: "Motion Blur",
    summary: "指定角度と距離へ直線的な動きの残像を加えます",
  },
];

export const GRADIENT_MAP_PRESETS: readonly GradientMapPreset[] = [
  {
    id: "cinema_teal_orange",
    label: "シネマティール＆オレンジ",
    englishLabel: "Teal & Orange",
    stops: [
      { position: 0, colorHex: "#0a2233" },
      { position: 0.48, colorHex: "#2c6a73" },
      { position: 1, colorHex: "#f49d4c" },
    ],
  },
  {
    id: "sepia",
    label: "セピア",
    englishLabel: "Sepia",
    stops: [
      { position: 0, colorHex: "#1f140d" },
      { position: 0.52, colorHex: "#8b623f" },
      { position: 1, colorHex: "#f3e3c6" },
    ],
  },
  {
    id: "classic_mono",
    label: "クラシックモノクロ",
    englishLabel: "Classic Mono",
    stops: [
      { position: 0, colorHex: "#0a0a0c" },
      { position: 0.5, colorHex: "#7e8288" },
      { position: 1, colorHex: "#f6f6f4" },
    ],
  },
  {
    id: "cyber_neon",
    label: "サイバーネオン",
    englishLabel: "Cyber Neon",
    stops: [
      { position: 0, colorHex: "#140730" },
      { position: 0.52, colorHex: "#d4269e" },
      { position: 1, colorHex: "#32f0ff" },
    ],
  },
  {
    id: "sunset",
    label: "サンセット",
    englishLabel: "Sunset",
    stops: [
      { position: 0, colorHex: "#1c0e36" },
      { position: 0.52, colorHex: "#db4655" },
      { position: 1, colorHex: "#ffd166" },
    ],
  },
  {
    id: "aizome",
    label: "藍染",
    englishLabel: "Aizome",
    stops: [
      { position: 0, colorHex: "#0a152b" },
      { position: 0.5, colorHex: "#2b5284" },
      { position: 1, colorHex: "#e7eef7" },
    ],
  },
];

let nextFilterSeq = 1;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function clampByte(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 255) return 255;
  return Math.round(value);
}

function clampIndex(value: number, maxExclusive: number): number {
  if (value <= 0) return 0;
  if (value >= maxExclusive) return maxExclusive - 1;
  return value;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) {
    return x >= edge1 ? 1 : 0;
  }
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function getSmartFilterMeta(kind: SmartFilterKind): SmartFilterCatalogMeta {
  const found = SMART_FILTER_CATALOG.find((item) => item.kind === kind);
  return found ?? SMART_FILTER_CATALOG[0];
}

export function getGradientMapPreset(id: GradientMapPresetId): GradientMapPreset {
  const found = GRADIENT_MAP_PRESETS.find((preset) => preset.id === id);
  return found ?? GRADIENT_MAP_PRESETS[0];
}

export function parseHexRgb(hex: string): [number, number, number] {
  const cleaned = hex.trim().replace(/^#/, "");
  if (cleaned.length === 3) {
    const r = Number.parseInt(cleaned[0] + cleaned[0], 16);
    const g = Number.parseInt(cleaned[1] + cleaned[1], 16);
    const b = Number.parseInt(cleaned[2] + cleaned[2], 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return [r, g, b];
    }
  }
  if (cleaned.length >= 6) {
    const r = Number.parseInt(cleaned.slice(0, 2), 16);
    const g = Number.parseInt(cleaned.slice(2, 4), 16);
    const b = Number.parseInt(cleaned.slice(4, 6), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return [r, g, b];
    }
  }
  return [128, 128, 128];
}

export function normalizeGradientStops(stops: readonly GradientMapStop[]): GradientMapStop[] {
  if (stops.length === 0) {
    return [
      { position: 0, colorHex: "#000000" },
      { position: 1, colorHex: "#ffffff" },
    ];
  }
  if (stops.length === 1) {
    return [
      { position: 0, colorHex: stops[0].colorHex },
      { position: 1, colorHex: stops[0].colorHex },
    ];
  }
  return stops
    .slice(0, 3)
    .map((stop) => ({
      position: clamp(stop.position, 0, 1),
      colorHex: stop.colorHex || "#808080",
    }))
    .sort((a, b) => a.position - b.position);
}

export function buildGradientCss(stops: readonly GradientMapStop[]): string {
  const normalized = normalizeGradientStops(stops);
  const parts = normalized.map((s) => `${s.colorHex} ${Math.round(s.position * 100)}%`);
  return `linear-gradient(90deg, ${parts.join(", ")})`;
}

const DEFAULT_FILTER_PARAMS_FACTORIES: {
  [K in SmartFilterKind]: () => SmartFilterParamsMap[K];
} = {
  unsharp_mask: () => ({
    amount: 120,
    radius: 2,
    threshold: 0,
  }),
  denoise: () => ({
    strength: 45,
    spatialRadius: 2,
  }),
  film_grain: () => ({
    amount: 30,
    size: 1.5,
    monochrome: true,
    seed: 1337,
  }),
  vignette: () => ({
    amount: -45,
    midpoint: 50,
    roundness: 0,
    feather: 50,
    highlightProtection: 25,
  }),
  gradient_map: () => {
    const preset = GRADIENT_MAP_PRESETS[0];
    return {
      presetId: preset.id,
      stops: preset.stops.map((s) => ({ ...s })),
      strength: 100,
    };
  },
  motion_blur: () => ({
    angleDeg: 0,
    distance: 12,
  }),
};

export function createDefaultSmartFilterParams<K extends SmartFilterKind>(
  kind: K,
): SmartFilterParamsMap[K] {
  return DEFAULT_FILTER_PARAMS_FACTORIES[kind]();
}

function generateFilterId(kind: SmartFilterKind): string {
  const seq = nextFilterSeq;
  nextFilterSeq += 1;
  return `sf_${kind}_${seq}`;
}

export function createSmartFilterEntry(kind: SmartFilterKind, id?: string): SmartFilterEntry {
  const entryId = id ?? generateFilterId(kind);
  switch (kind) {
    case "unsharp_mask":
      return {
        id: entryId,
        kind: "unsharp_mask",
        enabled: true,
        params: createDefaultSmartFilterParams("unsharp_mask"),
      };
    case "denoise":
      return {
        id: entryId,
        kind: "denoise",
        enabled: true,
        params: createDefaultSmartFilterParams("denoise"),
      };
    case "film_grain":
      return {
        id: entryId,
        kind: "film_grain",
        enabled: true,
        params: createDefaultSmartFilterParams("film_grain"),
      };
    case "vignette":
      return {
        id: entryId,
        kind: "vignette",
        enabled: true,
        params: createDefaultSmartFilterParams("vignette"),
      };
    case "gradient_map":
      return {
        id: entryId,
        kind: "gradient_map",
        enabled: true,
        params: createDefaultSmartFilterParams("gradient_map"),
      };
    case "motion_blur":
      return {
        id: entryId,
        kind: "motion_blur",
        enabled: true,
        params: createDefaultSmartFilterParams("motion_blur"),
      };
  }
}

export function createEmptySmartFilterStack(): SmartFilterStack {
  return {
    bypass: false,
    filters: [],
  };
}

export function cloneSmartFilterEntry(entry: SmartFilterEntry, newId?: string): SmartFilterEntry {
  const id = newId ?? generateFilterId(entry.kind);
  switch (entry.kind) {
    case "unsharp_mask":
      return { ...entry, id, params: { ...entry.params } };
    case "denoise":
      return { ...entry, id, params: { ...entry.params } };
    case "film_grain":
      return { ...entry, id, params: { ...entry.params } };
    case "vignette":
      return { ...entry, id, params: { ...entry.params } };
    case "gradient_map":
      return {
        ...entry,
        id,
        params: {
          ...entry.params,
          stops: entry.params.stops.map((s) => ({ ...s })),
        },
      };
    case "motion_blur":
      return { ...entry, id, params: { ...entry.params } };
  }
}

// ---------------------------------------------------------------------------
// Immutable Stack Operations
// ---------------------------------------------------------------------------

export function addSmartFilter(
  stack: SmartFilterStack,
  kind: SmartFilterKind,
  id?: string,
): SmartFilterStack {
  return {
    ...stack,
    filters: [...stack.filters, createSmartFilterEntry(kind, id)],
  };
}

export function removeSmartFilter(stack: SmartFilterStack, filterId: string): SmartFilterStack {
  return {
    ...stack,
    filters: stack.filters.filter((entry) => entry.id !== filterId),
  };
}

export function duplicateSmartFilter(
  stack: SmartFilterStack,
  filterId: string,
  newId?: string,
): SmartFilterStack {
  const index = stack.filters.findIndex((entry) => entry.id === filterId);
  if (index === -1) return stack;
  const copy = cloneSmartFilterEntry(stack.filters[index], newId);
  const next = [...stack.filters];
  next.splice(index + 1, 0, copy);
  return {
    ...stack,
    filters: next,
  };
}

export function reorderSmartFilter(
  stack: SmartFilterStack,
  fromIndex: number,
  toIndex: number,
): SmartFilterStack {
  const len = stack.filters.length;
  if (fromIndex < 0 || fromIndex >= len || toIndex < 0 || toIndex >= len || fromIndex === toIndex) {
    return stack;
  }
  const next = [...stack.filters];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return {
    ...stack,
    filters: next,
  };
}

export function moveSmartFilter(
  stack: SmartFilterStack,
  filterId: string,
  direction: "up" | "down",
): SmartFilterStack {
  const index = stack.filters.findIndex((entry) => entry.id === filterId);
  if (index === -1) return stack;
  const target = direction === "up" ? index - 1 : index + 1;
  return reorderSmartFilter(stack, index, target);
}

export function toggleSmartFilterEnabled(
  stack: SmartFilterStack,
  filterId: string,
  enabled?: boolean,
): SmartFilterStack {
  return {
    ...stack,
    filters: stack.filters.map((entry) =>
      entry.id === filterId ? { ...entry, enabled: enabled ?? !entry.enabled } : entry,
    ),
  };
}

export function setSmartFilterStackBypass(
  stack: SmartFilterStack,
  bypass: boolean,
): SmartFilterStack {
  return {
    ...stack,
    bypass,
  };
}

export function updateSmartFilterEntry(
  stack: SmartFilterStack,
  updated: SmartFilterEntry,
): SmartFilterStack {
  return {
    ...stack,
    filters: stack.filters.map((entry) => (entry.id === updated.id ? updated : entry)),
  };
}

export function resetSmartFilterEntry(stack: SmartFilterStack, filterId: string): SmartFilterStack {
  return {
    ...stack,
    filters: stack.filters.map((entry) => {
      if (entry.id !== filterId) return entry;
      const fresh = createSmartFilterEntry(entry.kind, entry.id);
      return { ...fresh, enabled: entry.enabled };
    }),
  };
}

export function hasActiveSmartFilters(stack: SmartFilterStack): boolean {
  if (stack.bypass) return false;
  return stack.filters.some((entry) => entry.enabled);
}

// ---------------------------------------------------------------------------
// Pixel Processing Kernels (Pure, Non-Destructive RGBA8)
// ---------------------------------------------------------------------------

function buildGaussianKernel1D(sigma: number): Float32Array {
  const safeSigma = clamp(sigma, 0.25, 20);
  const radius = Math.max(1, Math.min(32, Math.ceil(safeSigma * 2.5)));
  const size = radius * 2 + 1;
  const kernel = new Float32Array(size);
  const denom = 2 * safeSigma * safeSigma;
  let sum = 0;
  for (let i = -radius; i <= radius; i += 1) {
    const w = Math.exp(-(i * i) / denom);
    kernel[i + radius] = w;
    sum += w;
  }
  for (let i = 0; i < size; i += 1) {
    kernel[i] /= sum;
  }
  return kernel;
}

function gaussianBlurRgbFloat(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  sigma: number,
): Float32Array {
  const kernel = buildGaussianKernel1D(sigma);
  const radius = (kernel.length - 1) >> 1;
  const totalPixels = width * height;
  const temp = new Float32Array(totalPixels * 3);
  const out = new Float32Array(totalPixels * 3);

  // Horizontal pass
  for (let y = 0; y < height; y += 1) {
    const rowPixelOffset = y * width;
    for (let x = 0; x < width; x += 1) {
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const sx = clampIndex(x + k, width);
        const srcIdx = (rowPixelOffset + sx) * 4;
        const w = kernel[k + radius];
        rSum += rgba[srcIdx] * w;
        gSum += rgba[srcIdx + 1] * w;
        bSum += rgba[srcIdx + 2] * w;
      }
      const dstIdx = (rowPixelOffset + x) * 3;
      temp[dstIdx] = rSum;
      temp[dstIdx + 1] = gSum;
      temp[dstIdx + 2] = bSum;
    }
  }

  // Vertical pass
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const sy = clampIndex(y + k, height);
        const srcIdx = (sy * width + x) * 3;
        const w = kernel[k + radius];
        rSum += temp[srcIdx] * w;
        gSum += temp[srcIdx + 1] * w;
        bSum += temp[srcIdx + 2] * w;
      }
      const dstIdx = (y * width + x) * 3;
      out[dstIdx] = rSum;
      out[dstIdx + 1] = gSum;
      out[dstIdx + 2] = bSum;
    }
  }

  return out;
}

/**
 * 1. Unsharp Mask (アンシャープマスク)
 */
export function applyUnsharpMask(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  params: UnsharpMaskParams,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba);
  const amount = clamp(params.amount, 0, 500) / 100;
  const radius = clamp(params.radius, 0.5, 20);
  const threshold = clamp(params.threshold, 0, 255);

  if (width <= 0 || height <= 0 || amount <= 0 || rgba.length < width * height * 4) {
    return out;
  }

  const blurred = gaussianBlurRgbFloat(rgba, width, height, radius);
  const totalPixels = width * height;

  for (let p = 0; p < totalPixels; p += 1) {
    const i4 = p * 4;
    const i3 = p * 3;

    for (let c = 0; c < 3; c += 1) {
      const orig = rgba[i4 + c];
      const diff = orig - blurred[i3 + c];
      if (Math.abs(diff) >= threshold) {
        out[i4 + c] = clampByte(orig + diff * amount);
      }
    }
  }

  return out;
}

/**
 * 2. Edge-Preserving Denoise (バイラテラル近似平滑化によるノイズ軽減)
 */
export function applyDenoise(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  params: DenoiseParams,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba);
  const strength = clamp(params.strength, 0, 100);
  const radius = Math.round(clamp(params.spatialRadius, 1, 8));

  if (width <= 0 || height <= 0 || strength <= 0 || rgba.length < width * height * 4) {
    return out;
  }

  const sigmaSpatial = Math.max(0.8, radius * 0.85);
  const sigmaRange = 8 + strength * 0.85;
  const invTwoSigmaSpatialSq = 1 / (2 * sigmaSpatial * sigmaSpatial);
  const invTwoSigmaRangeSq = 1 / (2 * sigmaRange * sigmaRange);
  const blend = clamp(strength / 100, 0, 1);

  const spatialWeights = new Float32Array(radius * 2 + 1);
  for (let k = -radius; k <= radius; k += 1) {
    spatialWeights[k + radius] = Math.exp(-(k * k) * invTwoSigmaSpatialSq);
  }

  const totalPixels = width * height;
  const pass1 = new Float32Array(totalPixels * 3);

  // Horizontal edge-preserving bilateral pass
  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * width;
    for (let x = 0; x < width; x += 1) {
      const cIdx = (rowOffset + x) * 4;
      const cr = rgba[cIdx];
      const cg = rgba[cIdx + 1];
      const cb = rgba[cIdx + 2];

      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let wSum = 0;

      for (let k = -radius; k <= radius; k += 1) {
        const sx = clampIndex(x + k, width);
        const sIdx = (rowOffset + sx) * 4;
        const sr = rgba[sIdx];
        const sg = rgba[sIdx + 1];
        const sb = rgba[sIdx + 2];

        const dr = sr - cr;
        const dg = sg - cg;
        const db = sb - cb;
        const distSq = (dr * dr + dg * dg + db * db) / 3;
        const w = spatialWeights[k + radius] * Math.exp(-distSq * invTwoSigmaRangeSq);

        rSum += sr * w;
        gSum += sg * w;
        bSum += sb * w;
        wSum += w;
      }

      const dIdx = (rowOffset + x) * 3;
      const invW = wSum > 0 ? 1 / wSum : 1;
      pass1[dIdx] = rSum * invW;
      pass1[dIdx + 1] = gSum * invW;
      pass1[dIdx + 2] = bSum * invW;
    }
  }

  // Vertical edge-preserving bilateral pass
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const c3 = (y * width + x) * 3;
      const cr = pass1[c3];
      const cg = pass1[c3 + 1];
      const cb = pass1[c3 + 2];

      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let wSum = 0;

      for (let k = -radius; k <= radius; k += 1) {
        const sy = clampIndex(y + k, height);
        const s3 = (sy * width + x) * 3;
        const sr = pass1[s3];
        const sg = pass1[s3 + 1];
        const sb = pass1[s3 + 2];

        const dr = sr - cr;
        const dg = sg - cg;
        const db = sb - cb;
        const distSq = (dr * dr + dg * dg + db * db) / 3;
        const w = spatialWeights[k + radius] * Math.exp(-distSq * invTwoSigmaRangeSq);

        rSum += sr * w;
        gSum += sg * w;
        bSum += sb * w;
        wSum += w;
      }

      const invW = wSum > 0 ? 1 / wSum : 1;
      const fr = rSum * invW;
      const fg = gSum * invW;
      const fb = bSum * invW;

      const i4 = (y * width + x) * 4;
      out[i4] = clampByte(rgba[i4] * (1 - blend) + fr * blend);
      out[i4 + 1] = clampByte(rgba[i4 + 1] * (1 - blend) + fg * blend);
      out[i4 + 2] = clampByte(rgba[i4 + 2] * (1 - blend) + fb * blend);
    }
  }

  return out;
}

/** Deterministic integer hash -> [-1, 1] with triangular/organic distribution */
function hashGrainCell(gx: number, gy: number, channel: number, seed: number): number {
  let h1 =
    (Math.imul(gx | 0, 374761393) ^
      Math.imul(gy | 0, 668265263) ^
      Math.imul(channel | 0, 2246822519) ^
      Math.imul(seed | 0, 3266489917)) >>>
    0;
  h1 = Math.imul(h1 ^ (h1 >>> 13), 1274126177) >>> 0;
  h1 = (h1 ^ (h1 >>> 16)) >>> 0;

  let h2 =
    (Math.imul((gx + 17) | 0, 668265263) ^
      Math.imul((gy + 31) | 0, 374761393) ^
      Math.imul((channel + 7) | 0, 3266489917) ^
      Math.imul((seed + 101) | 0, 2246822519)) >>>
    0;
  h2 = Math.imul(h2 ^ (h2 >>> 13), 1274126177) >>> 0;
  h2 = (h2 ^ (h2 >>> 16)) >>> 0;

  // Difference of two uniform [0, 1] variates yields symmetric triangular distribution in [-1, 1]
  return h1 / 4294967295 - h2 / 4294967295;
}

function sampleGrainNoise(
  x: number,
  y: number,
  size: number,
  channel: number,
  seed: number,
): number {
  if (size <= 1.01) {
    return hashGrainCell(x, y, channel, seed);
  }
  const fx = x / size;
  const fy = y / size;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;

  const n00 = hashGrainCell(x0, y0, channel, seed);
  const n10 = hashGrainCell(x0 + 1, y0, channel, seed);
  const n01 = hashGrainCell(x0, y0 + 1, channel, seed);
  const n11 = hashGrainCell(x0 + 1, y0 + 1, channel, seed);

  const nx0 = n00 + (n10 - n00) * tx;
  const nx1 = n01 + (n11 - n01) * tx;
  // Mild variance restoration after bilinear interpolation
  return clamp((nx0 + (nx1 - nx0) * ty) * 1.35, -1, 1);
}

/**
 * 3. Film Grain (決定論的シード付き輝度連動フィルム粒子)
 */
export function applyFilmGrain(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  params: FilmGrainParams,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba);
  const amount = clamp(params.amount, 0, 100);
  const size = clamp(params.size, 1, 6);
  const seed = Math.trunc(Number.isFinite(params.seed) ? params.seed : 1337);
  const monochrome = Boolean(params.monochrome);

  if (width <= 0 || height <= 0 || amount <= 0 || rgba.length < width * height * 4) {
    return out;
  }

  const maxDelta = (amount / 100) * 64;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i4 = (y * width + x) * 4;
      const r = rgba[i4];
      const g = rgba[i4 + 1];
      const b = rgba[i4 + 2];

      const luma = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      // Film grain peaks in midtones and softly tapers in pure shadows/highlights
      const lumaWeight = 0.22 + 0.78 * (4 * luma * (1 - luma));
      const amp = maxDelta * lumaWeight;

      if (monochrome) {
        const delta = sampleGrainNoise(x, y, size, 0, seed) * amp;
        out[i4] = clampByte(r + delta);
        out[i4 + 1] = clampByte(g + delta);
        out[i4 + 2] = clampByte(b + delta);
      } else {
        const dR = sampleGrainNoise(x, y, size, 0, seed) * amp;
        const dG = sampleGrainNoise(x, y, size, 1, seed) * amp;
        const dB = sampleGrainNoise(x, y, size, 2, seed) * amp;
        out[i4] = clampByte(r + dR);
        out[i4 + 1] = clampByte(g + dG);
        out[i4 + 2] = clampByte(b + dB);
      }
    }
  }

  return out;
}

/**
 * 4. Vignette (周辺減光＆ハイライト保護)
 */
export function applyVignette(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  params: VignetteParams,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba);
  const amount = clamp(params.amount, -100, 100);
  const midpoint = clamp(params.midpoint, 0, 100);
  const roundness = clamp(params.roundness, -100, 100);
  const feather = clamp(params.feather, 0, 100);
  const highlightProtection = clamp(params.highlightProtection, 0, 100) / 100;

  if (width <= 0 || height <= 0 || amount === 0 || rgba.length < width * height * 4) {
    return out;
  }

  const cx = width * 0.5;
  const cy = height * 0.5;
  const invCx = 1 / Math.max(0.5, cx);
  const invCy = 1 / Math.max(0.5, cy);
  const aspect = width / Math.max(1, height);
  const aspectScaleX = Math.max(aspect, 1);
  const aspectScaleY = Math.max(1, 1 / aspect);
  const maxCircleDist = Math.hypot(aspectScaleX, aspectScaleY);

  // Midpoint controls radius center (0 -> 0.15, 50 -> 0.55, 100 -> 0.92)
  const midNorm = 0.15 + (midpoint / 100) * 0.77;
  // Feather controls transition half-width (0 -> 0.02, 100 -> 0.65)
  const halfFeather = 0.02 + (feather / 100) * 0.63;
  const innerEdge = Math.max(0, midNorm - halfFeather);
  const outerEdge = Math.min(1.45, midNorm + halfFeather);

  const strength = amount / 100;
  const roundFactor = roundness / 100; // [-1, 1]

  for (let y = 0; y < height; y += 1) {
    const ny = (y + 0.5 - cy) * invCy;
    const absNy = Math.abs(ny);
    for (let x = 0; x < width; x += 1) {
      const nx = (x + 0.5 - cx) * invCx;
      const absNx = Math.abs(nx);

      const ellipseDist = Math.hypot(nx, ny) / Math.SQRT2;
      let dist = ellipseDist;

      if (roundFactor > 0) {
        const circleDist = Math.hypot(nx * aspectScaleX, ny * aspectScaleY) / maxCircleDist;
        dist = ellipseDist * (1 - roundFactor) + circleDist * roundFactor;
      } else if (roundFactor < 0) {
        const rectDist = Math.max(absNx, absNy);
        const t = -roundFactor;
        dist = ellipseDist * (1 - t) + rectDist * t;
      }

      const mask = smoothstep(innerEdge, outerEdge, dist);
      if (mask <= 0) continue;

      const i4 = (y * width + x) * 4;
      const r = rgba[i4];
      const g = rgba[i4 + 1];
      const b = rgba[i4 + 2];

      if (strength < 0) {
        const luma = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
        const protection = highlightProtection * luma * luma * 0.75;
        const darken = clamp(-strength * mask * (1 - protection), 0, 1);
        const factor = 1 - darken;
        out[i4] = clampByte(r * factor);
        out[i4 + 1] = clampByte(g * factor);
        out[i4 + 2] = clampByte(b * factor);
      } else {
        const lift = clamp(strength * mask, 0, 1);
        out[i4] = clampByte(r + (255 - r) * lift);
        out[i4 + 1] = clampByte(g + (255 - g) * lift);
        out[i4 + 2] = clampByte(b + (255 - b) * lift);
      }
    }
  }

  return out;
}

/** Build a 256x3 RGB LUT from normalized gradient stops */
export function buildGradientMapLut(stops: readonly GradientMapStop[]): Uint8ClampedArray {
  const normalized = normalizeGradientStops(stops);
  const parsed = normalized.map((s) => ({
    position: s.position,
    rgb: parseHexRgb(s.colorHex),
  }));

  const lut = new Uint8ClampedArray(256 * 3);

  for (let i = 0; i < 256; i += 1) {
    const t = i / 255;
    let rgb: [number, number, number];

    if (t <= parsed[0].position) {
      rgb = parsed[0].rgb;
    } else if (t >= parsed[parsed.length - 1].position) {
      rgb = parsed[parsed.length - 1].rgb;
    } else {
      let left = parsed[0];
      let right = parsed[parsed.length - 1];
      for (let s = 0; s < parsed.length - 1; s += 1) {
        if (t >= parsed[s].position && t <= parsed[s + 1].position) {
          left = parsed[s];
          right = parsed[s + 1];
          break;
        }
      }
      const span = Math.max(1e-6, right.position - left.position);
      const localT = clamp((t - left.position) / span, 0, 1);
      rgb = [
        Math.round(left.rgb[0] + (right.rgb[0] - left.rgb[0]) * localT),
        Math.round(left.rgb[1] + (right.rgb[1] - left.rgb[1]) * localT),
        Math.round(left.rgb[2] + (right.rgb[2] - left.rgb[2]) * localT),
      ];
    }

    const base = i * 3;
    lut[base] = rgb[0];
    lut[base + 1] = rgb[1];
    lut[base + 2] = rgb[2];
  }

  return lut;
}

/**
 * 5. Gradient Map (輝度→多点カラーグラデーションマッピング)
 */
export function applyGradientMap(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  params: GradientMapParams,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba);
  const strength = clamp(params.strength, 0, 100) / 100;

  if (
    width <= 0 ||
    height <= 0 ||
    strength <= 0 ||
    params.stops.length === 0 ||
    rgba.length < width * height * 4
  ) {
    return out;
  }

  const lut = buildGradientMapLut(params.stops);
  const totalPixels = width * height;
  const invStrength = 1 - strength;

  for (let p = 0; p < totalPixels; p += 1) {
    const i4 = p * 4;
    const r = rgba[i4];
    const g = rgba[i4 + 1];
    const b = rgba[i4 + 2];

    const luma = clampByte(0.2126 * r + 0.7152 * g + 0.0722 * b);
    const l3 = luma * 3;
    out[i4] = clampByte(r * invStrength + lut[l3] * strength);
    out[i4 + 1] = clampByte(g * invStrength + lut[l3 + 1] * strength);
    out[i4 + 2] = clampByte(b * invStrength + lut[l3 + 2] * strength);
  }

  return out;
}

/**
 * 6. Motion Blur (角度・距離方向の線形モーションブラー)
 */
export function applyMotionBlur(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  params: MotionBlurParams,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba);
  const distance = clamp(params.distance, 0, 100);
  const angleDeg = Number.isFinite(params.angleDeg) ? params.angleDeg : 0;

  if (width <= 0 || height <= 0 || distance < 0.5 || rgba.length < width * height * 4) {
    return out;
  }

  const rad = (angleDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);

  const sampleCount = Math.max(3, Math.min(65, Math.round(distance) * 2 + 1));
  const halfDist = distance * 0.5;
  const stepDist = distance / (sampleCount - 1);

  const offsetsX = new Float32Array(sampleCount);
  const offsetsY = new Float32Array(sampleCount);
  for (let s = 0; s < sampleCount; s += 1) {
    const d = -halfDist + s * stepDist;
    offsetsX[s] = d * cosA;
    offsetsY[s] = d * sinA;
  }

  const maxX = width - 1;
  const maxY = height - 1;
  const invSamples = 1 / sampleCount;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let rAcc = 0;
      let gAcc = 0;
      let bAcc = 0;
      let aAcc = 0;

      for (let s = 0; s < sampleCount; s += 1) {
        const fx = clamp(x + offsetsX[s], 0, maxX);
        const fy = clamp(y + offsetsY[s], 0, maxY);

        const x0 = Math.floor(fx);
        const y0 = Math.floor(fy);
        const x1 = Math.min(x0 + 1, maxX);
        const y1 = Math.min(y0 + 1, maxY);
        const tx = fx - x0;
        const ty = fy - y0;

        const w00 = (1 - tx) * (1 - ty);
        const w10 = tx * (1 - ty);
        const w01 = (1 - tx) * ty;
        const w11 = tx * ty;

        const i00 = (y0 * width + x0) * 4;
        const i10 = (y0 * width + x1) * 4;
        const i01 = (y1 * width + x0) * 4;
        const i11 = (y1 * width + x1) * 4;

        const a00 = rgba[i00 + 3];
        const a10 = rgba[i10 + 3];
        const a01 = rgba[i01 + 3];
        const a11 = rgba[i11 + 3];

        const pa00 = w00 * (a00 / 255);
        const pa10 = w10 * (a10 / 255);
        const pa01 = w01 * (a01 / 255);
        const pa11 = w11 * (a11 / 255);

        rAcc += rgba[i00] * pa00 + rgba[i10] * pa10 + rgba[i01] * pa01 + rgba[i11] * pa11;
        gAcc +=
          rgba[i00 + 1] * pa00 + rgba[i10 + 1] * pa10 + rgba[i01 + 1] * pa01 + rgba[i11 + 1] * pa11;
        bAcc +=
          rgba[i00 + 2] * pa00 + rgba[i10 + 2] * pa10 + rgba[i01 + 2] * pa01 + rgba[i11 + 2] * pa11;
        aAcc += pa00 + pa10 + pa01 + pa11;
      }

      const dst = (y * width + x) * 4;
      const avgAlpha = aAcc * invSamples;
      if (aAcc > 1e-6) {
        out[dst] = clampByte(rAcc / aAcc);
        out[dst + 1] = clampByte(gAcc / aAcc);
        out[dst + 2] = clampByte(bAcc / aAcc);
        out[dst + 3] = clampByte(avgAlpha * 255);
      } else {
        out[dst] = 0;
        out[dst + 1] = 0;
        out[dst + 2] = 0;
        out[dst + 3] = 0;
      }
    }
  }

  return out;
}

/**
 * Applies a single SmartFilterEntry to an RGBA8 pixel buffer (non-destructive).
 */
export function applySingleSmartFilter(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  entry: SmartFilterEntry,
): Uint8ClampedArray {
  if (!entry.enabled) {
    return new Uint8ClampedArray(rgba);
  }
  switch (entry.kind) {
    case "unsharp_mask":
      return applyUnsharpMask(rgba, width, height, entry.params);
    case "denoise":
      return applyDenoise(rgba, width, height, entry.params);
    case "film_grain":
      return applyFilmGrain(rgba, width, height, entry.params);
    case "vignette":
      return applyVignette(rgba, width, height, entry.params);
    case "gradient_map":
      return applyGradientMap(rgba, width, height, entry.params);
    case "motion_blur":
      return applyMotionBlur(rgba, width, height, entry.params);
  }
}

/**
 * Sequentially evaluates an entire SmartFilterStack on an RGBA8 pixel buffer.
 * Never mutates the input buffer; returns an exact pixel-identical copy when
 * `stack.bypass` is true or no filters are enabled.
 */
export function applySmartFilterStack(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  stack: SmartFilterStack,
): Uint8ClampedArray {
  let current: Uint8ClampedArray = new Uint8ClampedArray(rgba);
  if (
    width <= 0 ||
    height <= 0 ||
    rgba.length < width * height * 4 ||
    !hasActiveSmartFilters(stack)
  ) {
    return current;
  }

  for (const entry of stack.filters) {
    if (!entry.enabled) continue;
    current = applySingleSmartFilter(current, width, height, entry);
  }

  return current;
}
