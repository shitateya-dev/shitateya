/**
 * Photoshop-grade non-destructive Smart Filter Stack math engine (RGBA8).
 *
 * Pure TypeScript pixel processing & immutable stack manipulation:
 * 1. unsharp_mask  — Gaussian unsharp mask (Amount / Radius / Threshold)
 * 2. denoise       — Edge-preserving bilateral approximation (Strength / Spatial Radius)
 * 3. film_grain    — Deterministic seeded luminance-aware film grain (Amount / Size / Monochrome / Seed)
 * 4. vignette      — Peripheral darkening/brightening with highlight protection (Amount / Midpoint / Roundness / Feather / Highlight Protection)
 * 5. gradient_map         — Luminance-to-multi-stop gradient mapping (6 presets + custom 2-3 stops + Strength)
 * 6. motion_blur          — Directional linear motion blur (Angle deg / Distance px)
 * 7. tilt_shift           — Rotated focus-band selective blur (Miniature / Shallow DoF)
 * 8. halftone             — Rotated dot screen halftone (Mono comic / CMYK rosette print / Duotone poster)
 * 9. chromatic_aberration — Radial lens dispersion & linear glitch/anaglyph RGB shift
 */

export type SmartFilterKind =
  | "unsharp_mask"
  | "denoise"
  | "film_grain"
  | "vignette"
  | "gradient_map"
  | "motion_blur"
  | "tilt_shift"
  | "halftone"
  | "chromatic_aberration";

export type TiltShiftPresetId = "miniature_horizontal" | "diagonal_subject" | "vertical_band";

export type HalftoneMode = "mono" | "cmyk" | "duotone";

export type HalftonePresetId = "magazine_cmyk" | "comic_mono" | "pop_art_strong";

export type ChromaticAberrationMode = "radial" | "linear";

export type ChromaticAberrationPresetId =
  "cinema_subtle" | "retro_wide_fringe" | "cyber_linear_glitch";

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

export interface TiltShiftParams {
  /** Normalized focus band centerline position [0..1] */
  focusPosition: number;
  /** Sharp focus band width [0.05..0.8] */
  bandWidth: number;
  /** Transition width from sharp band to full blur [0.05..0.6] */
  transitionWidth: number;
  /** Focus band tilt angle in degrees [-90..90] */
  angleDeg: number;
  /** Maximum out-of-focus blur radius in pixels [1..24] */
  blurRadius: number;
  /** Overall blend strength [0..1] */
  strength: number;
}

export interface HalftoneParams {
  /** Halftone screen mode: mono comic, 4-plate CMYK rosette print, or 2-color poster */
  mode: HalftoneMode;
  /** Dot screen cell spacing in pixels [3..20] */
  dotSize: number;
  /** Base screen rotation angle in degrees [0..90] */
  angleDeg: number;
  /** Tonal contrast multiplier [0.5..2.0] */
  contrast: number;
  /** Overall blend strength [0..1] */
  strength: number;
  /** Optional dark ink color for duotone mode (#rrggbb) */
  darkColorHex?: string;
  /** Optional light paper color for duotone mode (#rrggbb) */
  lightColorHex?: string;
}

export interface ChromaticAberrationParams {
  /** Peripheral R/B shift distance in pixels [0..20] */
  amountPx: number;
  /** Radial falloff exponent [0.2..3.0]; higher keeps center crisper */
  radialFalloff: number;
  /** Linear shift angle in degrees [0..360] */
  angleDeg: number;
  /** Dispersion geometry: radial optical lens aberration or linear glitch/anaglyph */
  mode: ChromaticAberrationMode;
  /** Overall blend strength [0..1] */
  strength: number;
}

export interface TiltShiftPreset {
  readonly id: TiltShiftPresetId;
  readonly label: string;
  readonly englishLabel: string;
  readonly params: TiltShiftParams;
}

export interface HalftonePreset {
  readonly id: HalftonePresetId;
  readonly label: string;
  readonly englishLabel: string;
  readonly params: HalftoneParams;
}

export interface ChromaticAberrationPreset {
  readonly id: ChromaticAberrationPresetId;
  readonly label: string;
  readonly englishLabel: string;
  readonly params: ChromaticAberrationParams;
}

export interface SmartFilterParamsMap {
  unsharp_mask: UnsharpMaskParams;
  denoise: DenoiseParams;
  film_grain: FilmGrainParams;
  vignette: VignetteParams;
  gradient_map: GradientMapParams;
  motion_blur: MotionBlurParams;
  tilt_shift: TiltShiftParams;
  halftone: HalftoneParams;
  chromatic_aberration: ChromaticAberrationParams;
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
  | (SmartFilterEntryBase & { kind: "motion_blur"; params: MotionBlurParams })
  | (SmartFilterEntryBase & { kind: "tilt_shift"; params: TiltShiftParams })
  | (SmartFilterEntryBase & { kind: "halftone"; params: HalftoneParams })
  | (SmartFilterEntryBase & { kind: "chromatic_aberration"; params: ChromaticAberrationParams });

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
  {
    kind: "tilt_shift",
    label: "チルトシフト部分ボケ",
    englishLabel: "Tilt-Shift",
    summary: "指定したピント帯だけ鮮明に残し周囲をミニチュア風にぼかします",
  },
  {
    kind: "halftone",
    label: "網点ハーフトーン",
    englishLabel: "Halftone",
    summary: "モノクロ漫画・CMYK印刷・2色ポスター風の網点スクリーンを重ねます",
  },
  {
    kind: "chromatic_aberration",
    label: "放射状レンズ色収差",
    englishLabel: "Chromatic Aberration",
    summary: "レンズ周辺部や横方向へRGBの光学的な色ずれ演出を加えます",
  },
];

export const DEFAULT_HALFTONE_DARK_HEX = "#14213d";
export const DEFAULT_HALFTONE_LIGHT_HEX = "#ffd166";

export const TILT_SHIFT_PRESETS: readonly TiltShiftPreset[] = [
  {
    id: "miniature_horizontal",
    label: "ミニチュア水平",
    englishLabel: "Miniature Horizontal",
    params: {
      focusPosition: 0.5,
      bandWidth: 0.22,
      transitionWidth: 0.22,
      angleDeg: 0,
      blurRadius: 12,
      strength: 1,
    },
  },
  {
    id: "diagonal_subject",
    label: "斜め被写体強調",
    englishLabel: "Diagonal Subject",
    params: {
      focusPosition: 0.5,
      bandWidth: 0.26,
      transitionWidth: 0.24,
      angleDeg: -22,
      blurRadius: 10,
      strength: 0.95,
    },
  },
  {
    id: "vertical_band",
    label: "縦帯フォーカス",
    englishLabel: "Vertical Band",
    params: {
      focusPosition: 0.5,
      bandWidth: 0.28,
      transitionWidth: 0.22,
      angleDeg: 90,
      blurRadius: 11,
      strength: 1,
    },
  },
];

export const HALFTONE_PRESETS: readonly HalftonePreset[] = [
  {
    id: "magazine_cmyk",
    label: "雑誌 CMYK 印刷",
    englishLabel: "Magazine CMYK",
    params: {
      mode: "cmyk",
      dotSize: 6,
      angleDeg: 0,
      contrast: 1.15,
      strength: 0.9,
      darkColorHex: DEFAULT_HALFTONE_DARK_HEX,
      lightColorHex: DEFAULT_HALFTONE_LIGHT_HEX,
    },
  },
  {
    id: "comic_mono",
    label: "白黒コミック網点",
    englishLabel: "Comic Mono",
    params: {
      mode: "mono",
      dotSize: 6,
      angleDeg: 45,
      contrast: 1.25,
      strength: 1,
      darkColorHex: DEFAULT_HALFTONE_DARK_HEX,
      lightColorHex: DEFAULT_HALFTONE_LIGHT_HEX,
    },
  },
  {
    id: "pop_art_strong",
    label: "ポップアート強め",
    englishLabel: "Pop Art Strong",
    params: {
      mode: "duotone",
      dotSize: 10,
      angleDeg: 30,
      contrast: 1.45,
      strength: 1,
      darkColorHex: "#14213d",
      lightColorHex: "#ffd166",
    },
  },
];

export const CHROMATIC_ABERRATION_PRESETS: readonly ChromaticAberrationPreset[] = [
  {
    id: "cinema_subtle",
    label: "シネマレンズ微収差",
    englishLabel: "Cinema Subtle",
    params: {
      mode: "radial",
      amountPx: 3,
      radialFalloff: 2.0,
      angleDeg: 0,
      strength: 0.8,
    },
  },
  {
    id: "retro_wide_fringe",
    label: "レトロ広角周辺色ずれ",
    englishLabel: "Retro Wide Fringe",
    params: {
      mode: "radial",
      amountPx: 9,
      radialFalloff: 1.6,
      angleDeg: 0,
      strength: 1,
    },
  },
  {
    id: "cyber_linear_glitch",
    label: "サイバー横ずれ",
    englishLabel: "Cyber Linear Glitch",
    params: {
      mode: "linear",
      amountPx: 8,
      radialFalloff: 1.0,
      angleDeg: 0,
      strength: 1,
    },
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

export function getTiltShiftPreset(id: TiltShiftPresetId): TiltShiftPreset {
  const found = TILT_SHIFT_PRESETS.find((preset) => preset.id === id);
  return found ?? TILT_SHIFT_PRESETS[0];
}

export function getHalftonePreset(id: HalftonePresetId): HalftonePreset {
  const found = HALFTONE_PRESETS.find((preset) => preset.id === id);
  return found ?? HALFTONE_PRESETS[0];
}

export function getChromaticAberrationPreset(
  id: ChromaticAberrationPresetId,
): ChromaticAberrationPreset {
  const found = CHROMATIC_ABERRATION_PRESETS.find((preset) => preset.id === id);
  return found ?? CHROMATIC_ABERRATION_PRESETS[0];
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
  tilt_shift: () => ({
    focusPosition: 0.5,
    bandWidth: 0.24,
    transitionWidth: 0.24,
    angleDeg: 0,
    blurRadius: 10,
    strength: 1,
  }),
  halftone: () => ({
    mode: "cmyk",
    dotSize: 6,
    angleDeg: 0,
    contrast: 1.15,
    strength: 0.9,
    darkColorHex: DEFAULT_HALFTONE_DARK_HEX,
    lightColorHex: DEFAULT_HALFTONE_LIGHT_HEX,
  }),
  chromatic_aberration: () => ({
    amountPx: 5,
    radialFalloff: 1.6,
    angleDeg: 0,
    mode: "radial",
    strength: 1,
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
    case "tilt_shift":
      return {
        id: entryId,
        kind: "tilt_shift",
        enabled: true,
        params: createDefaultSmartFilterParams("tilt_shift"),
      };
    case "halftone":
      return {
        id: entryId,
        kind: "halftone",
        enabled: true,
        params: createDefaultSmartFilterParams("halftone"),
      };
    case "chromatic_aberration":
      return {
        id: entryId,
        kind: "chromatic_aberration",
        enabled: true,
        params: createDefaultSmartFilterParams("chromatic_aberration"),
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
    case "tilt_shift":
      return { ...entry, id, params: { ...entry.params } };
    case "halftone":
      return { ...entry, id, params: { ...entry.params } };
    case "chromatic_aberration":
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

export function setAllSmartFiltersEnabled(
  stack: SmartFilterStack,
  enabled: boolean,
): SmartFilterStack {
  if (stack.filters.length === 0) return stack;
  if (stack.filters.every((entry) => entry.enabled === enabled)) return stack;
  return {
    ...stack,
    filters: stack.filters.map((entry) => ({ ...entry, enabled })),
  };
}

export function clearSmartFilterStack(stack: SmartFilterStack): SmartFilterStack {
  if (stack.filters.length === 0) return stack;
  return {
    ...stack,
    filters: [],
  };
}

export function cloneSmartFilterStackWithNewIds(stack: SmartFilterStack): SmartFilterStack {
  return {
    bypass: Boolean(stack.bypass),
    filters: stack.filters.map((entry) => cloneSmartFilterEntry(entry)),
  };
}

export function applySmartFilterStackMode(
  current: SmartFilterStack,
  incoming: SmartFilterStack,
  mode: "replace" | "append",
): SmartFilterStack {
  if (mode === "replace") {
    return cloneSmartFilterStackWithNewIds(incoming);
  }
  if (incoming.filters.length === 0) {
    return current;
  }
  return {
    ...current,
    filters: [...current.filters, ...incoming.filters.map((entry) => cloneSmartFilterEntry(entry))],
  };
}

export function hasActiveSmartFilters(stack: SmartFilterStack): boolean {
  if (stack.bypass) return false;
  return stack.filters.some((entry) => entry.enabled);
}

// ---------------------------------------------------------------------------
// Stack Normalization & Serialization
// ---------------------------------------------------------------------------

function normalizeHexColor(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed) || /^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    return trimmed;
  }
  return fallback;
}

function readFiniteNumber(raw: unknown, fallback: number): number {
  return typeof raw === "number" && Number.isFinite(raw) ? raw : fallback;
}

function normalizeSmartFilterEntry(raw: unknown): SmartFilterEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Record<string, unknown>;
  const kind = candidate.kind;
  if (typeof kind !== "string") return null;
  const id =
    typeof candidate.id === "string" && candidate.id.trim().length > 0
      ? candidate.id
      : generateFilterId("unsharp_mask");
  const enabled = typeof candidate.enabled === "boolean" ? candidate.enabled : true;
  const p =
    candidate.params && typeof candidate.params === "object"
      ? (candidate.params as Record<string, unknown>)
      : {};

  switch (kind) {
    case "unsharp_mask": {
      const def = createDefaultSmartFilterParams("unsharp_mask");
      return {
        id,
        kind,
        enabled,
        params: {
          amount: clamp(readFiniteNumber(p.amount, def.amount), 0, 500),
          radius: clamp(readFiniteNumber(p.radius, def.radius), 0.5, 20),
          threshold: clamp(readFiniteNumber(p.threshold, def.threshold), 0, 255),
        },
      };
    }
    case "denoise": {
      const def = createDefaultSmartFilterParams("denoise");
      return {
        id,
        kind,
        enabled,
        params: {
          strength: clamp(readFiniteNumber(p.strength, def.strength), 0, 100),
          spatialRadius: clamp(readFiniteNumber(p.spatialRadius, def.spatialRadius), 1, 8),
        },
      };
    }
    case "film_grain": {
      const def = createDefaultSmartFilterParams("film_grain");
      return {
        id,
        kind,
        enabled,
        params: {
          amount: clamp(readFiniteNumber(p.amount, def.amount), 0, 100),
          size: clamp(readFiniteNumber(p.size, def.size), 1, 6),
          monochrome: typeof p.monochrome === "boolean" ? p.monochrome : def.monochrome,
          seed: Math.trunc(readFiniteNumber(p.seed, def.seed)),
        },
      };
    }
    case "vignette": {
      const def = createDefaultSmartFilterParams("vignette");
      return {
        id,
        kind,
        enabled,
        params: {
          amount: clamp(readFiniteNumber(p.amount, def.amount), -100, 100),
          midpoint: clamp(readFiniteNumber(p.midpoint, def.midpoint), 0, 100),
          roundness: clamp(readFiniteNumber(p.roundness, def.roundness), -100, 100),
          feather: clamp(readFiniteNumber(p.feather, def.feather), 0, 100),
          highlightProtection: clamp(
            readFiniteNumber(p.highlightProtection, def.highlightProtection),
            0,
            100,
          ),
        },
      };
    }
    case "gradient_map": {
      const def = createDefaultSmartFilterParams("gradient_map");
      const rawStops = Array.isArray(p.stops)
        ? p.stops
            .filter((item): item is Record<string, unknown> =>
              Boolean(item && typeof item === "object"),
            )
            .map((item) => ({
              position: clamp(readFiniteNumber(item.position, 0), 0, 1),
              colorHex: normalizeHexColor(item.colorHex, "#808080"),
            }))
        : def.stops;
      const presetId =
        typeof p.presetId === "string" &&
        (p.presetId === "custom" || GRADIENT_MAP_PRESETS.some((pr) => pr.id === p.presetId))
          ? (p.presetId as GradientMapPresetId | "custom")
          : def.presetId;
      return {
        id,
        kind,
        enabled,
        params: {
          presetId,
          stops: normalizeGradientStops(rawStops),
          strength: clamp(readFiniteNumber(p.strength, def.strength), 0, 100),
        },
      };
    }
    case "motion_blur": {
      const def = createDefaultSmartFilterParams("motion_blur");
      return {
        id,
        kind,
        enabled,
        params: {
          angleDeg: clamp(readFiniteNumber(p.angleDeg, def.angleDeg), -180, 180),
          distance: clamp(readFiniteNumber(p.distance, def.distance), 0, 100),
        },
      };
    }
    case "tilt_shift": {
      const def = createDefaultSmartFilterParams("tilt_shift");
      return {
        id,
        kind,
        enabled,
        params: {
          focusPosition: clamp(readFiniteNumber(p.focusPosition, def.focusPosition), 0, 1),
          bandWidth: clamp(readFiniteNumber(p.bandWidth, def.bandWidth), 0.05, 0.8),
          transitionWidth: clamp(
            readFiniteNumber(p.transitionWidth, def.transitionWidth),
            0.05,
            0.6,
          ),
          angleDeg: clamp(readFiniteNumber(p.angleDeg, def.angleDeg), -90, 90),
          blurRadius: clamp(readFiniteNumber(p.blurRadius, def.blurRadius), 1, 24),
          strength: clamp(readFiniteNumber(p.strength, def.strength), 0, 1),
        },
      };
    }
    case "halftone": {
      const def = createDefaultSmartFilterParams("halftone");
      const mode: HalftoneMode =
        p.mode === "mono" || p.mode === "cmyk" || p.mode === "duotone" ? p.mode : def.mode;
      return {
        id,
        kind,
        enabled,
        params: {
          mode,
          dotSize: clamp(readFiniteNumber(p.dotSize, def.dotSize), 3, 20),
          angleDeg: clamp(readFiniteNumber(p.angleDeg, def.angleDeg), 0, 90),
          contrast: clamp(readFiniteNumber(p.contrast, def.contrast), 0.5, 2.0),
          strength: clamp(readFiniteNumber(p.strength, def.strength), 0, 1),
          darkColorHex: normalizeHexColor(p.darkColorHex, DEFAULT_HALFTONE_DARK_HEX),
          lightColorHex: normalizeHexColor(p.lightColorHex, DEFAULT_HALFTONE_LIGHT_HEX),
        },
      };
    }
    case "chromatic_aberration": {
      const def = createDefaultSmartFilterParams("chromatic_aberration");
      const mode: ChromaticAberrationMode =
        p.mode === "radial" || p.mode === "linear" ? p.mode : def.mode;
      return {
        id,
        kind,
        enabled,
        params: {
          amountPx: clamp(readFiniteNumber(p.amountPx, def.amountPx), 0, 20),
          radialFalloff: clamp(readFiniteNumber(p.radialFalloff, def.radialFalloff), 0.2, 3.0),
          angleDeg: ((readFiniteNumber(p.angleDeg, def.angleDeg) % 360) + 360) % 360,
          mode,
          strength: clamp(readFiniteNumber(p.strength, def.strength), 0, 1),
        },
      };
    }
    default:
      return null;
  }
}

export function normalizeSmartFilterStack(raw: unknown): SmartFilterStack {
  if (!raw || typeof raw !== "object") {
    return createEmptySmartFilterStack();
  }
  const obj = raw as Record<string, unknown>;
  const bypass = typeof obj.bypass === "boolean" ? obj.bypass : false;
  const filters: SmartFilterEntry[] = [];
  if (Array.isArray(obj.filters)) {
    for (const item of obj.filters) {
      const normalized = normalizeSmartFilterEntry(item);
      if (normalized) {
        filters.push(normalized);
      }
    }
  }
  return { bypass, filters };
}

export function serializeSmartFilterStack(stack: SmartFilterStack): string {
  return JSON.stringify({
    version: 1,
    bypass: Boolean(stack.bypass),
    filters: stack.filters,
  });
}

export function deserializeSmartFilterStack(raw: unknown): SmartFilterStack {
  if (typeof raw === "string") {
    try {
      return normalizeSmartFilterStack(JSON.parse(raw));
    } catch {
      return createEmptySmartFilterStack();
    }
  }
  return normalizeSmartFilterStack(raw);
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
 * Computes 3 box-filter half-radii approximating a Gaussian kernel of standard deviation `sigma`
 * (Kovesi / Kutskir optimal multi-pass box decomposition, O(W*H) independent of radius).
 */
function computeThreePassBoxRadii(sigma: number): [number, number, number] {
  const safeSigma = clamp(sigma, 0.5, 32);
  const n = 3;
  const wIdeal = Math.sqrt((12 * safeSigma * safeSigma) / n + 1);
  let wl = Math.floor(wIdeal);
  if (wl % 2 === 0) wl -= 1;
  wl = Math.max(1, wl);
  const wu = wl + 2;
  const mIdeal = (12 * safeSigma * safeSigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4);
  const m = Math.round(mIdeal);
  const r0 = ((0 < m ? wl : wu) - 1) >> 1;
  const r1 = ((1 < m ? wl : wu) - 1) >> 1;
  const r2 = ((2 < m ? wl : wu) - 1) >> 1;
  return [Math.max(1, r0), Math.max(1, r1), Math.max(1, r2)];
}

function boxBlurHorizontalRgb(
  src: Float32Array,
  dst: Float32Array,
  width: number,
  height: number,
  radius: number,
): void {
  const win = radius * 2 + 1;
  const invWin = 1 / win;
  for (let y = 0; y < height; y += 1) {
    const rowBase = y * width;
    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    for (let k = -radius; k <= radius; k += 1) {
      const sx = clampIndex(k, width);
      const s3 = (rowBase + sx) * 3;
      rSum += src[s3];
      gSum += src[s3 + 1];
      bSum += src[s3 + 2];
    }
    const d0 = rowBase * 3;
    dst[d0] = rSum * invWin;
    dst[d0 + 1] = gSum * invWin;
    dst[d0 + 2] = bSum * invWin;

    for (let x = 1; x < width; x += 1) {
      const oldX = clampIndex(x - 1 - radius, width);
      const newX = clampIndex(x + radius, width);
      const o3 = (rowBase + oldX) * 3;
      const n3 = (rowBase + newX) * 3;
      rSum += src[n3] - src[o3];
      gSum += src[n3 + 1] - src[o3 + 1];
      bSum += src[n3 + 2] - src[o3 + 2];
      const d3 = (rowBase + x) * 3;
      dst[d3] = rSum * invWin;
      dst[d3 + 1] = gSum * invWin;
      dst[d3 + 2] = bSum * invWin;
    }
  }
}

function boxBlurVerticalRgb(
  src: Float32Array,
  dst: Float32Array,
  width: number,
  height: number,
  radius: number,
): void {
  const win = radius * 2 + 1;
  const invWin = 1 / win;
  for (let x = 0; x < width; x += 1) {
    let rSum = 0;
    let gSum = 0;
    let bSum = 0;
    for (let k = -radius; k <= radius; k += 1) {
      const sy = clampIndex(k, height);
      const s3 = (sy * width + x) * 3;
      rSum += src[s3];
      gSum += src[s3 + 1];
      bSum += src[s3 + 2];
    }
    const d0 = x * 3;
    dst[d0] = rSum * invWin;
    dst[d0 + 1] = gSum * invWin;
    dst[d0 + 2] = bSum * invWin;

    for (let y = 1; y < height; y += 1) {
      const oldY = clampIndex(y - 1 - radius, height);
      const newY = clampIndex(y + radius, height);
      const o3 = (oldY * width + x) * 3;
      const n3 = (newY * width + x) * 3;
      rSum += src[n3] - src[o3];
      gSum += src[n3 + 1] - src[o3 + 1];
      bSum += src[n3 + 2] - src[o3 + 2];
      const d3 = (y * width + x) * 3;
      dst[d3] = rSum * invWin;
      dst[d3 + 1] = gSum * invWin;
      dst[d3 + 2] = bSum * invWin;
    }
  }
}

function fastMultiPassBoxBlurRgb(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  sigma: number,
): Float32Array {
  const totalPixels = width * height;
  const bufA = new Float32Array(totalPixels * 3);
  const bufB = new Float32Array(totalPixels * 3);
  for (let p = 0; p < totalPixels; p += 1) {
    const i4 = p * 4;
    const i3 = p * 3;
    bufA[i3] = rgba[i4];
    bufA[i3 + 1] = rgba[i4 + 1];
    bufA[i3 + 2] = rgba[i4 + 2];
  }
  const radii = computeThreePassBoxRadii(sigma);
  for (const r of radii) {
    boxBlurHorizontalRgb(bufA, bufB, width, height, r);
    boxBlurVerticalRgb(bufB, bufA, width, height, r);
  }
  return bufA;
}

/**
 * 7. Tilt-Shift Selective Blur (チルトシフト部分ボケ / ミニチュア風被写界深度)
 */
export function applyTiltShiftBlur(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  params: TiltShiftParams,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba);
  const focusPosition = clamp(params.focusPosition, 0, 1);
  const bandWidth = clamp(params.bandWidth, 0.05, 0.8);
  const transitionWidth = clamp(params.transitionWidth, 0.05, 0.6);
  const angleDeg = clamp(params.angleDeg, -90, 90);
  const blurRadius = clamp(params.blurRadius, 1, 24);
  const strength = clamp(params.strength, 0, 1);

  if (width <= 0 || height <= 0 || strength <= 0 || rgba.length < width * height * 4) {
    return out;
  }

  const fullSigma = blurRadius * 0.6;
  const fullBlur = fastMultiPassBoxBlurRgb(rgba, width, height, fullSigma);
  const midBlur =
    blurRadius >= 3.5 ? fastMultiPassBoxBlurRgb(rgba, width, height, fullSigma * 0.45) : null;

  const theta = (angleDeg * Math.PI) / 180;
  const sinT = Math.sin(theta);
  const cosT = Math.cos(theta);
  const focusOffset = focusPosition - 0.5;
  const halfBand = bandWidth * 0.5;
  const outerEdge = halfBand + transitionWidth;
  const invWidth = 1 / width;
  const invHeight = 1 / height;
  const invStrength = 1 - strength;

  for (let y = 0; y < height; y += 1) {
    const ny = (y + 0.5) * invHeight - 0.5;
    const nyCos = ny * cosT;
    for (let x = 0; x < width; x += 1) {
      const nx = (x + 0.5) * invWidth - 0.5;
      const proj = nx * sinT + nyCos;
      const dist = Math.abs(proj - focusOffset);
      if (dist <= halfBand) {
        continue;
      }

      const blurFactor = smoothstep(halfBand, outerEdge, dist);
      if (blurFactor <= 0) continue;

      const p = y * width + x;
      const i4 = p * 4;
      const i3 = p * 3;
      const origR = rgba[i4];
      const origG = rgba[i4 + 1];
      const origB = rgba[i4 + 2];

      let targetR: number;
      let targetG: number;
      let targetB: number;

      if (midBlur) {
        if (blurFactor <= 0.5) {
          const t = blurFactor * 2;
          const invT = 1 - t;
          targetR = origR * invT + midBlur[i3] * t;
          targetG = origG * invT + midBlur[i3 + 1] * t;
          targetB = origB * invT + midBlur[i3 + 2] * t;
        } else {
          const t = (blurFactor - 0.5) * 2;
          const invT = 1 - t;
          targetR = midBlur[i3] * invT + fullBlur[i3] * t;
          targetG = midBlur[i3 + 1] * invT + fullBlur[i3 + 1] * t;
          targetB = midBlur[i3 + 2] * invT + fullBlur[i3 + 2] * t;
        }
      } else {
        const invF = 1 - blurFactor;
        targetR = origR * invF + fullBlur[i3] * blurFactor;
        targetG = origG * invF + fullBlur[i3 + 1] * blurFactor;
        targetB = origB * invF + fullBlur[i3 + 2] * blurFactor;
      }

      out[i4] = clampByte(origR * invStrength + targetR * strength);
      out[i4 + 1] = clampByte(origG * invStrength + targetG * strength);
      out[i4 + 2] = clampByte(origB * invStrength + targetB * strength);
    }
  }

  return out;
}

function computeHalftoneDotCoverage(ink: number, cellSize: number, dist: number): number {
  const clampedInk = clamp(ink, 0, 1);
  if (clampedInk <= 0.002) return 0;
  if (clampedInk >= 0.998) return 1;
  const dotRadius = Math.sqrt(clampedInk) * cellSize * Math.SQRT1_2;
  const aa = Math.min(0.75, cellSize * 0.16);
  return 1 - smoothstep(dotRadius - aa, dotRadius + aa, dist);
}

function sampleCmykPlateDot(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  x: number,
  y: number,
  cellSize: number,
  cosA: number,
  sinA: number,
  contrast: number,
  plate: 0 | 1 | 2 | 3,
): number {
  const u = x * cosA + y * sinA;
  const v = -x * sinA + y * cosA;
  const centerU = (Math.floor(u / cellSize) + 0.5) * cellSize;
  const centerV = (Math.floor(v / cellSize) + 0.5) * cellSize;
  const dist = Math.hypot(u - centerU, v - centerV);

  const sx = clampIndex(Math.round(centerU * cosA - centerV * sinA), width);
  const sy = clampIndex(Math.round(centerU * sinA + centerV * cosA), height);
  const s4 = (sy * width + sx) * 4;

  const rN = clamp((rgba[s4] / 255 - 0.5) * contrast + 0.5, 0, 1);
  const gN = clamp((rgba[s4 + 1] / 255 - 0.5) * contrast + 0.5, 0, 1);
  const bN = clamp((rgba[s4 + 2] / 255 - 0.5) * contrast + 0.5, 0, 1);

  const k = 1 - Math.max(rN, gN, bN);
  let ink: number;
  if (plate === 3) {
    ink = k;
  } else if (k >= 0.999) {
    ink = 0;
  } else {
    const inv = 1 / (1 - k);
    if (plate === 0) {
      ink = (1 - rN - k) * inv;
    } else if (plate === 1) {
      ink = (1 - gN - k) * inv;
    } else {
      ink = (1 - bN - k) * inv;
    }
  }
  return computeHalftoneDotCoverage(ink, cellSize, dist);
}

/**
 * 8. Halftone Screen (網点ハーフトーン: モノクロ漫画 / CMYK 4版ロゼット印刷 / 2色ポスター)
 */
export function applyHalftoneScreen(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  params: HalftoneParams,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba);
  const mode: HalftoneMode =
    params.mode === "mono" || params.mode === "cmyk" || params.mode === "duotone"
      ? params.mode
      : "cmyk";
  const cellSize = clamp(params.dotSize, 3, 20);
  const angleDeg = clamp(params.angleDeg, 0, 90);
  const contrast = clamp(params.contrast, 0.5, 2.0);
  const strength = clamp(params.strength, 0, 1);

  if (width <= 0 || height <= 0 || strength <= 0 || rgba.length < width * height * 4) {
    return out;
  }

  const invStrength = 1 - strength;

  if (mode === "cmyk") {
    // Classic offset print rosette screen angles: C=15°, M=75°, Y=0°, K=45° (+ base rotation)
    const radC = ((15 + angleDeg) * Math.PI) / 180;
    const radM = ((75 + angleDeg) * Math.PI) / 180;
    const radY = ((0 + angleDeg) * Math.PI) / 180;
    const radK = ((45 + angleDeg) * Math.PI) / 180;

    const cosC = Math.cos(radC);
    const sinC = Math.sin(radC);
    const cosM = Math.cos(radM);
    const sinM = Math.sin(radM);
    const cosY = Math.cos(radY);
    const sinY = Math.sin(radY);
    const cosK = Math.cos(radK);
    const sinK = Math.sin(radK);

    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const covC = sampleCmykPlateDot(
          rgba,
          width,
          height,
          x,
          y,
          cellSize,
          cosC,
          sinC,
          contrast,
          0,
        );
        const covM = sampleCmykPlateDot(
          rgba,
          width,
          height,
          x,
          y,
          cellSize,
          cosM,
          sinM,
          contrast,
          1,
        );
        const covY = sampleCmykPlateDot(
          rgba,
          width,
          height,
          x,
          y,
          cellSize,
          cosY,
          sinY,
          contrast,
          2,
        );
        const covK = sampleCmykPlateDot(
          rgba,
          width,
          height,
          x,
          y,
          cellSize,
          cosK,
          sinK,
          contrast,
          3,
        );

        const oneMinusK = 1 - covK;
        const htR = 255 * (1 - covC) * oneMinusK;
        const htG = 255 * (1 - covM) * oneMinusK;
        const htB = 255 * (1 - covY) * oneMinusK;

        const i4 = (y * width + x) * 4;
        out[i4] = clampByte(rgba[i4] * invStrength + htR * strength);
        out[i4 + 1] = clampByte(rgba[i4 + 1] * invStrength + htG * strength);
        out[i4 + 2] = clampByte(rgba[i4 + 2] * invStrength + htB * strength);
      }
    }
    return out;
  }

  const rad = (angleDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);
  const darkRgb = parseHexRgb(params.darkColorHex ?? DEFAULT_HALFTONE_DARK_HEX);
  const lightRgb = parseHexRgb(params.lightColorHex ?? DEFAULT_HALFTONE_LIGHT_HEX);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const u = x * cosA + y * sinA;
      const v = -x * sinA + y * cosA;
      const centerU = (Math.floor(u / cellSize) + 0.5) * cellSize;
      const centerV = (Math.floor(v / cellSize) + 0.5) * cellSize;
      const dist = Math.hypot(u - centerU, v - centerV);

      const sx = clampIndex(Math.round(centerU * cosA - centerV * sinA), width);
      const sy = clampIndex(Math.round(centerU * sinA + centerV * cosA), height);
      const s4 = (sy * width + sx) * 4;

      const luma = (0.2126 * rgba[s4] + 0.7152 * rgba[s4 + 1] + 0.0722 * rgba[s4 + 2]) / 255;
      const adjLuma = clamp((luma - 0.5) * contrast + 0.5, 0, 1);
      const cov = computeHalftoneDotCoverage(1 - adjLuma, cellSize, dist);

      let htR: number;
      let htG: number;
      let htB: number;
      if (mode === "duotone") {
        htR = lightRgb[0] + (darkRgb[0] - lightRgb[0]) * cov;
        htG = lightRgb[1] + (darkRgb[1] - lightRgb[1]) * cov;
        htB = lightRgb[2] + (darkRgb[2] - lightRgb[2]) * cov;
      } else {
        const paper = (1 - cov) * 255;
        htR = paper;
        htG = paper;
        htB = paper;
      }

      const i4 = (y * width + x) * 4;
      out[i4] = clampByte(rgba[i4] * invStrength + htR * strength);
      out[i4 + 1] = clampByte(rgba[i4 + 1] * invStrength + htG * strength);
      out[i4 + 2] = clampByte(rgba[i4 + 2] * invStrength + htB * strength);
    }
  }

  return out;
}

function sampleChannelBilinear(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  fx: number,
  fy: number,
  channelOffset: number,
): number {
  const maxX = width - 1;
  const maxY = height - 1;
  const cx = clamp(fx, 0, maxX);
  const cy = clamp(fy, 0, maxY);
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const x1 = Math.min(x0 + 1, maxX);
  const y1 = Math.min(y0 + 1, maxY);
  const tx = cx - x0;
  const ty = cy - y0;

  const v00 = rgba[(y0 * width + x0) * 4 + channelOffset];
  const v10 = rgba[(y0 * width + x1) * 4 + channelOffset];
  const v01 = rgba[(y1 * width + x0) * 4 + channelOffset];
  const v11 = rgba[(y1 * width + x1) * 4 + channelOffset];

  const top = v00 + (v10 - v00) * tx;
  const bot = v01 + (v11 - v01) * tx;
  return top + (bot - top) * ty;
}

/**
 * 9. Chromatic Aberration (放射状レンズ色収差 / 横ずれグリッチ・アナグリフ)
 */
export function applyChromaticAberration(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  params: ChromaticAberrationParams,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba);
  const amountPx = clamp(params.amountPx, 0, 20);
  const radialFalloff = clamp(params.radialFalloff, 0.2, 3.0);
  const angleDeg = (((Number.isFinite(params.angleDeg) ? params.angleDeg : 0) % 360) + 360) % 360;
  const mode: ChromaticAberrationMode = params.mode === "linear" ? "linear" : "radial";
  const strength = clamp(params.strength, 0, 1);

  if (
    width <= 0 ||
    height <= 0 ||
    amountPx <= 0 ||
    strength <= 0 ||
    rgba.length < width * height * 4
  ) {
    return out;
  }

  const invStrength = 1 - strength;

  if (mode === "linear") {
    const rad = (angleDeg * Math.PI) / 180;
    const shiftX = Math.cos(rad) * amountPx;
    const shiftY = Math.sin(rad) * amountPx;

    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const i4 = (y * width + x) * 4;
        const sampledR = sampleChannelBilinear(rgba, width, height, x - shiftX, y - shiftY, 0);
        const sampledB = sampleChannelBilinear(rgba, width, height, x + shiftX, y + shiftY, 2);
        out[i4] = clampByte(rgba[i4] * invStrength + sampledR * strength);
        out[i4 + 2] = clampByte(rgba[i4 + 2] * invStrength + sampledB * strength);
      }
    }
    return out;
  }

  const cx = (width - 1) * 0.5;
  const cy = (height - 1) * 0.5;
  const maxR = Math.max(1, Math.hypot(cx, cy));

  for (let y = 0; y < height; y += 1) {
    const dy = y - cy;
    for (let x = 0; x < width; x += 1) {
      const dx = x - cx;
      const r = Math.hypot(dx, dy);
      if (r <= 1e-6) continue;

      const rn = clamp(r / maxR, 0, 1);
      const shift = amountPx * rn ** radialFalloff;
      if (shift <= 1e-5) continue;

      const invR = 1 / r;
      const shiftX = dx * invR * shift;
      const shiftY = dy * invR * shift;

      const i4 = (y * width + x) * 4;
      // R channel shifts outward from lens center; B channel shifts inward; G and A stay anchored
      const sampledR = sampleChannelBilinear(rgba, width, height, x - shiftX, y - shiftY, 0);
      const sampledB = sampleChannelBilinear(rgba, width, height, x + shiftX, y + shiftY, 2);
      out[i4] = clampByte(rgba[i4] * invStrength + sampledR * strength);
      out[i4 + 2] = clampByte(rgba[i4 + 2] * invStrength + sampledB * strength);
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
    case "tilt_shift":
      return applyTiltShiftBlur(rgba, width, height, entry.params);
    case "halftone":
      return applyHalftoneScreen(rgba, width, height, entry.params);
    case "chromatic_aberration":
      return applyChromaticAberration(rgba, width, height, entry.params);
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
