export type HalftoneShape = "circle" | "line" | "square" | "diamond" | "star" | "cross" | "noise";
export type HalftoneGradientType = "none" | "linear" | "radial";
export type SpeedlineMode = "radial" | "parallel" | "flash";
export type LayerBlendMode = "normal" | "multiply" | "screen" | "overlay";
export type ToneColorToken = "ink" | "paper" | "accent" | "cyan" | "amber" | "purple" | "emerald";
export type ScreentoneLayerKind = "halftone" | "speedline";

export interface NormalizedPoint {
  readonly x: number;
  readonly y: number;
}

export interface HalftoneParams {
  readonly lpi: number;
  readonly angleDeg: number;
  readonly shape: HalftoneShape;
  readonly density: number;
  readonly gradientType: HalftoneGradientType;
  readonly gradientAngleDeg: number;
  readonly gradientStart: number;
  readonly gradientEnd: number;
  readonly invert: boolean;
}

export interface SpeedlineParams {
  readonly mode: SpeedlineMode;
  readonly center: NormalizedPoint;
  readonly ellipseRx: number;
  readonly ellipseRy: number;
  readonly lineCount: number;
  readonly lineWidth: number;
  readonly taper: number;
  readonly angleDeg: number;
  readonly jitter: number;
  readonly seed: number;
}

export interface ScreentoneLayer {
  readonly id: string;
  readonly name: string;
  readonly kind: ScreentoneLayerKind;
  readonly visible: boolean;
  readonly locked: boolean;
  readonly opacity: number;
  readonly blendMode: LayerBlendMode;
  readonly colorToken: ToneColorToken;
  readonly halftone: HalftoneParams;
  readonly speedline: SpeedlineParams;
}

export interface ScreentoneProjectData {
  readonly version: 1;
  readonly enabled: boolean;
  readonly locked: boolean;
  readonly selectedLayerId: string | null;
  readonly layers: readonly ScreentoneLayer[];
}

export interface ScreentoneSharePack {
  readonly format: "shitateya-screentone-pack";
  readonly version: 1;
  readonly enabled: boolean;
  readonly locked: boolean;
  readonly selectedLayerId: string | null;
  readonly layers: readonly ScreentoneLayer[];
}

export interface ScreentonePreset {
  readonly id: string;
  readonly name: string;
  readonly note: string;
  readonly enabled: boolean;
  readonly layers: readonly ScreentoneLayer[];
}

export interface JsonSafetyLimits {
  readonly maxUtf8Bytes: number;
  readonly maxNodes: number;
  readonly maxDepth: number;
}

export interface ValidationResult<T> {
  readonly ok: boolean;
  readonly value?: T;
  readonly error?: string;
}

export interface SpeedlinePolygon {
  readonly index: number;
  readonly points: readonly NormalizedPoint[];
  readonly svgPoints: string;
}

export interface SpeedlineGeometry {
  readonly mode: SpeedlineMode;
  readonly lines: readonly SpeedlinePolygon[];
  readonly centerActual: NormalizedPoint;
  readonly centerDisplay: NormalizedPoint;
  readonly offCanvas: boolean;
}

export interface HalftonePatternDescriptor {
  readonly tilePx: number;
  readonly angleDeg: number;
  readonly shape: HalftoneShape;
  readonly effectiveDensity: number;
  readonly dotRadiusPx: number;
  readonly noiseDots: readonly {
    readonly index: number;
    readonly x: number;
    readonly y: number;
    readonly r: number;
  }[];
  readonly gradientType: HalftoneGradientType;
  readonly gradientAngleDeg: number;
  readonly startOpacity: number;
  readonly endOpacity: number;
}

export const SCREENTONE_STORAGE_KEY = "shitateya:screentoneSpeedlines:v1";
export const SCREENTONE_PACK_FORMAT = "shitateya-screentone-pack";
export const SCREENTONE_VERSION = 1 as const;

export const MAX_LAYERS_PER_PROJECT = 16;
export const MAX_HISTORY_STEPS = 50;
export const MAX_LAYER_NAME_LEN = 48;

export const LPI_MIN = 10;
export const LPI_MAX = 150;
export const HALFTONE_ANGLE_MIN = 0;
export const HALFTONE_ANGLE_MAX = 180;
export const DENSITY_MIN = 0.05;
export const DENSITY_MAX = 1.0;
export const OPACITY_MIN = 0.05;
export const OPACITY_MAX = 1.0;
export const GRAD_ANGLE_MIN = 0;
export const GRAD_ANGLE_MAX = 360;

export const CENTER_MIN = -1.0;
export const CENTER_MAX = 2.0;
export const CENTER_DISPLAY_MIN = 0.04;
export const CENTER_DISPLAY_MAX = 0.96;
export const ELLIPSE_R_MIN = 0.02;
export const ELLIPSE_R_MAX = 0.95;
export const LINE_COUNT_MIN = 12;
export const LINE_COUNT_MAX = 240;
export const LINE_WIDTH_MIN = 0.5;
export const LINE_WIDTH_MAX = 16;
export const TAPER_MIN = 0.0;
export const TAPER_MAX = 1.0;
export const JITTER_MIN = 0.0;
export const JITTER_MAX = 1.0;
export const SEED_MIN = 0;
export const SEED_MAX = 999_999;
export const DEFAULT_SEED = 42;

export const MAX_PACK_UTF8_BYTES = 1_048_576; // 1 MiB
export const MAX_PACK_NODES = 10_000;
export const MAX_PACK_DEPTH = 16;

export const MAX_STORAGE_UTF8_BYTES = 4_194_304; // 4 MiB
export const MAX_STORAGE_NODES = 100_000;
export const MAX_STORAGE_DEPTH = 16;

export const PACK_JSON_LIMITS: JsonSafetyLimits = {
  maxUtf8Bytes: MAX_PACK_UTF8_BYTES,
  maxNodes: MAX_PACK_NODES,
  maxDepth: MAX_PACK_DEPTH,
};

export const STORAGE_JSON_LIMITS: JsonSafetyLimits = {
  maxUtf8Bytes: MAX_STORAGE_UTF8_BYTES,
  maxNodes: MAX_STORAGE_NODES,
  maxDepth: MAX_STORAGE_DEPTH,
};

export const HALFTONE_SHAPE_OPTIONS: readonly {
  readonly id: HalftoneShape;
  readonly label: string;
}[] = [
  { id: "circle", label: "円形" },
  { id: "line", label: "線" },
  { id: "square", label: "四角" },
  { id: "diamond", label: "ダイヤ" },
  { id: "star", label: "星" },
  { id: "cross", label: "クロス" },
  { id: "noise", label: "砂目" },
];

export const GRADIENT_TYPE_OPTIONS: readonly {
  readonly id: HalftoneGradientType;
  readonly label: string;
}[] = [
  { id: "none", label: "なし" },
  { id: "linear", label: "線形" },
  { id: "radial", label: "放射" },
];

export const SPEEDLINE_MODE_OPTIONS: readonly {
  readonly id: SpeedlineMode;
  readonly label: string;
}[] = [
  { id: "radial", label: "集中線" },
  { id: "parallel", label: "平行流線" },
  { id: "flash", label: "フラッシュ" },
];

export const BLEND_MODE_OPTIONS: readonly {
  readonly id: LayerBlendMode;
  readonly label: string;
}[] = [
  { id: "normal", label: "通常" },
  { id: "multiply", label: "乗算" },
  { id: "screen", label: "スクリーン" },
  { id: "overlay", label: "オーバーレイ" },
];

export const SCREENTONE_COLOR_OPTIONS: readonly {
  readonly id: ToneColorToken;
  readonly label: string;
  readonly cssVar: string;
  readonly exportColor: string;
}[] = [
  { id: "ink", label: "黒インク", cssVar: "var(--canvas-hud-fg)", exportColor: "#111111" },
  { id: "paper", label: "白インク", cssVar: "var(--bg-surface)", exportColor: "#ffffff" },
  { id: "accent", label: "ブルー", cssVar: "var(--accent-focus)", exportColor: "#2563eb" },
  { id: "cyan", label: "シアン", cssVar: "var(--tone-cyan-fg)", exportColor: "#0284c7" },
  { id: "amber", label: "アンバー", cssVar: "var(--tone-amber-fg)", exportColor: "#d97706" },
  { id: "purple", label: "パープル", cssVar: "var(--tone-purple-fg)", exportColor: "#7c3aed" },
  { id: "emerald", label: "エメラルド", cssVar: "var(--tone-emerald-fg)", exportColor: "#059669" },
];

const VALID_SHAPES = new Set<HalftoneShape>(HALFTONE_SHAPE_OPTIONS.map((o) => o.id));
const VALID_GRADIENTS = new Set<HalftoneGradientType>(GRADIENT_TYPE_OPTIONS.map((o) => o.id));
const VALID_SPEED_MODES = new Set<SpeedlineMode>(SPEEDLINE_MODE_OPTIONS.map((o) => o.id));
const VALID_BLENDS = new Set<LayerBlendMode>(BLEND_MODE_OPTIONS.map((o) => o.id));
const VALID_COLORS = new Set<ToneColorToken>(SCREENTONE_COLOR_OPTIONS.map((o) => o.id));
const VALID_KINDS = new Set<ScreentoneLayerKind>(["halftone", "speedline"]);
const FORBIDDEN_KEYS = new Set<string>(["__proto__", "constructor", "prototype"]);

const UTF8_ENCODER = new TextEncoder();

export function normalizeZero(v: number): number {
  return Object.is(v, -0) ? 0 : v;
}

export function clampFinite(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return normalizeZero(Math.min(max, Math.max(min, value)));
}

export function clampIntFinite(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return normalizeZero(Math.min(max, Math.max(min, Math.round(value))));
}

export function hasControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

export function truncateByCodePoints(text: string, maxLen: number): string {
  const cps = Array.from(text);
  if (cps.length <= maxLen) return text;
  return cps.slice(0, maxLen).join("");
}

export function countCodePoints(text: string): number {
  return Array.from(text).length;
}

export function validateLayerName(raw: string): ValidationResult<string> {
  if (typeof raw !== "string") {
    return { ok: false, error: "レイヤー名は文字列で入力してください。" };
  }
  if (hasLoneSurrogate(raw)) {
    return { ok: false, error: "レイヤー名に不正な文字が含まれています。" };
  }
  if (hasControlChar(raw)) {
    return { ok: false, error: "レイヤー名に制御文字は使用できません。" };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: "レイヤー名は1〜48文字で入力してください。" };
  }
  if (countCodePoints(trimmed) > MAX_LAYER_NAME_LEN) {
    return { ok: false, error: `レイヤー名は最大${MAX_LAYER_NAME_LEN}文字までです。` };
  }
  return { ok: true, value: trimmed };
}

export function buildDuplicateLayerName(sourceName: string): string {
  const suffix = " コピー";
  const base = sourceName.trim() || "レイヤー";
  const combined = `${base}${suffix}`;
  if (countCodePoints(combined) <= MAX_LAYER_NAME_LEN) {
    return combined;
  }
  const keepCount = Math.max(1, MAX_LAYER_NAME_LEN - countCodePoints(suffix));
  return `${truncateByCodePoints(base, keepCount)}${suffix}`;
}

export function resolveColorOption(token: ToneColorToken) {
  return SCREENTONE_COLOR_OPTIONS.find((o) => o.id === token) ?? SCREENTONE_COLOR_OPTIONS[0];
}

export function createDefaultHalftoneParams(): HalftoneParams {
  return {
    lpi: 60,
    angleDeg: 45,
    shape: "circle",
    density: 0.35,
    gradientType: "none",
    gradientAngleDeg: 90,
    gradientStart: 0.85,
    gradientEnd: 0.05,
    invert: false,
  };
}

export function createDefaultSpeedlineParams(): SpeedlineParams {
  return {
    mode: "radial",
    center: { x: 0.5, y: 0.5 },
    ellipseRx: 0.24,
    ellipseRy: 0.28,
    lineCount: 96,
    lineWidth: 4.0,
    taper: 0.85,
    angleDeg: 18,
    jitter: 0.35,
    seed: DEFAULT_SEED,
  };
}

let layerIdCounter = 1;

export function generateLayerId(
  kind: ScreentoneLayerKind,
  existingIds?: ReadonlySet<string>,
): string {
  for (let i = 0; i < 1000; i += 1) {
    const candidate = `${kind}-${Date.now().toString(36)}-${layerIdCounter++}`;
    if (!existingIds?.has(candidate)) {
      return candidate;
    }
  }
  return `${kind}-${layerIdCounter++}`;
}

export function createDefaultLayer(
  kind: ScreentoneLayerKind,
  overrides?: Partial<ScreentoneLayer>,
): ScreentoneLayer {
  const isTone = kind === "halftone";
  return {
    id: overrides?.id ?? generateLayerId(kind),
    name: overrides?.name ?? (isTone ? "網点トーン" : "集中線・流線"),
    kind,
    visible: overrides?.visible ?? true,
    locked: overrides?.locked ?? false,
    opacity: overrides?.opacity ?? (isTone ? 0.65 : 0.88),
    blendMode: overrides?.blendMode ?? "normal",
    colorToken: overrides?.colorToken ?? "ink",
    halftone: overrides?.halftone
      ? cloneHalftone(overrides.halftone)
      : createDefaultHalftoneParams(),
    speedline: overrides?.speedline
      ? cloneSpeedline(overrides.speedline)
      : createDefaultSpeedlineParams(),
  };
}

export function createDefaultProjectData(): ScreentoneProjectData {
  return {
    version: SCREENTONE_VERSION,
    enabled: false,
    locked: false,
    selectedLayerId: null,
    layers: [],
  };
}

export function cloneHalftone(h: HalftoneParams): HalftoneParams {
  return {
    lpi: h.lpi,
    angleDeg: h.angleDeg,
    shape: h.shape,
    density: h.density,
    gradientType: h.gradientType,
    gradientAngleDeg: h.gradientAngleDeg,
    gradientStart: h.gradientStart,
    gradientEnd: h.gradientEnd,
    invert: h.invert,
  };
}

export function cloneSpeedline(s: SpeedlineParams): SpeedlineParams {
  return {
    mode: s.mode,
    center: { x: s.center.x, y: s.center.y },
    ellipseRx: s.ellipseRx,
    ellipseRy: s.ellipseRy,
    lineCount: s.lineCount,
    lineWidth: s.lineWidth,
    taper: s.taper,
    angleDeg: s.angleDeg,
    jitter: s.jitter,
    seed: s.seed,
  };
}

export function cloneLayer(layer: ScreentoneLayer): ScreentoneLayer {
  return {
    id: layer.id,
    name: layer.name,
    kind: layer.kind,
    visible: layer.visible,
    locked: layer.locked,
    opacity: layer.opacity,
    blendMode: layer.blendMode,
    colorToken: layer.colorToken,
    halftone: cloneHalftone(layer.halftone),
    speedline: cloneSpeedline(layer.speedline),
  };
}

export function cloneProjectData(data: ScreentoneProjectData): ScreentoneProjectData {
  return {
    version: SCREENTONE_VERSION,
    enabled: data.enabled,
    locked: data.locked,
    selectedLayerId: data.selectedLayerId,
    layers: data.layers.map(cloneLayer),
  };
}

export function projectDataEqual(a: ScreentoneProjectData, b: ScreentoneProjectData): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export const SCREENTONE_BUILTIN_PRESETS: readonly ScreentonePreset[] = [
  {
    id: "action_impact",
    name: "衝撃集中線",
    note: "60LPI網点トーン＋高密度の集中線",
    enabled: true,
    layers: [
      {
        id: "preset-impact-tone",
        name: "60線背景網点",
        kind: "halftone",
        visible: true,
        locked: false,
        opacity: 0.42,
        blendMode: "multiply",
        colorToken: "ink",
        halftone: {
          lpi: 60,
          angleDeg: 45,
          shape: "circle",
          density: 0.35,
          gradientType: "radial",
          gradientAngleDeg: 0,
          gradientStart: 0.15,
          gradientEnd: 0.9,
          invert: false,
        },
        speedline: createDefaultSpeedlineParams(),
      },
      {
        id: "preset-impact-lines",
        name: "衝撃集中線",
        kind: "speedline",
        visible: true,
        locked: false,
        opacity: 0.92,
        blendMode: "normal",
        colorToken: "ink",
        halftone: createDefaultHalftoneParams(),
        speedline: {
          mode: "radial",
          center: { x: 0.5, y: 0.48 },
          ellipseRx: 0.22,
          ellipseRy: 0.26,
          lineCount: 120,
          lineWidth: 4.5,
          taper: 0.9,
          angleDeg: 0,
          jitter: 0.42,
          seed: 101,
        },
      },
    ],
  },
  {
    id: "speed_dash",
    name: "疾走流線",
    note: "スピード感のある平行流線",
    enabled: true,
    layers: [
      {
        id: "preset-dash-lines",
        name: "疾走流線",
        kind: "speedline",
        visible: true,
        locked: false,
        opacity: 0.85,
        blendMode: "normal",
        colorToken: "ink",
        halftone: createDefaultHalftoneParams(),
        speedline: {
          mode: "parallel",
          center: { x: 0.5, y: 0.5 },
          ellipseRx: 0.2,
          ellipseRy: 0.2,
          lineCount: 84,
          lineWidth: 3.0,
          taper: 0.78,
          angleDeg: 14,
          jitter: 0.48,
          seed: 202,
        },
      },
    ],
  },
  {
    id: "dramatic_flash",
    name: "劇的フラッシュ",
    note: "強調用のウニフラッシュ効果線",
    enabled: true,
    layers: [
      {
        id: "preset-flash-burst",
        name: "ウニフラッシュ",
        kind: "speedline",
        visible: true,
        locked: false,
        opacity: 0.95,
        blendMode: "normal",
        colorToken: "ink",
        halftone: createDefaultHalftoneParams(),
        speedline: {
          mode: "flash",
          center: { x: 0.5, y: 0.5 },
          ellipseRx: 0.18,
          ellipseRy: 0.22,
          lineCount: 64,
          lineWidth: 6.5,
          taper: 0.95,
          angleDeg: 0,
          jitter: 0.5,
          seed: 303,
        },
      },
    ],
  },
  {
    id: "classic_60lpi",
    name: "定番60線網点",
    note: "円形 60LPI 45° 濃度35%の標準トーン",
    enabled: true,
    layers: [
      {
        id: "preset-classic-60",
        name: "定番60線網点",
        kind: "halftone",
        visible: true,
        locked: false,
        opacity: 0.6,
        blendMode: "normal",
        colorToken: "ink",
        halftone: {
          lpi: 60,
          angleDeg: 45,
          shape: "circle",
          density: 0.35,
          gradientType: "none",
          gradientAngleDeg: 90,
          gradientStart: 0.85,
          gradientEnd: 0.05,
          invert: false,
        },
        speedline: createDefaultSpeedlineParams(),
      },
    ],
  },
  {
    id: "sunset_grad_tone",
    name: "夕景グラデトーン",
    note: "上から下へ薄くなる線形グラデ網点",
    enabled: true,
    layers: [
      {
        id: "preset-sunset-grad",
        name: "夕景グラデ網点",
        kind: "halftone",
        visible: true,
        locked: false,
        opacity: 0.65,
        blendMode: "multiply",
        colorToken: "amber",
        halftone: {
          lpi: 50,
          angleDeg: 30,
          shape: "circle",
          density: 0.55,
          gradientType: "linear",
          gradientAngleDeg: 180,
          gradientStart: 0.95,
          gradientEnd: 0.08,
          invert: false,
        },
        speedline: createDefaultSpeedlineParams(),
      },
    ],
  },
  {
    id: "suspense_noise",
    name: "不穏砂目トーン",
    note: "周囲を暗くする放射グラデ砂目",
    enabled: true,
    layers: [
      {
        id: "preset-suspense-noise",
        name: "不穏砂目トーン",
        kind: "halftone",
        visible: true,
        locked: false,
        opacity: 0.72,
        blendMode: "normal",
        colorToken: "ink",
        halftone: {
          lpi: 45,
          angleDeg: 0,
          shape: "noise",
          density: 0.58,
          gradientType: "radial",
          gradientAngleDeg: 0,
          gradientStart: 0.1,
          gradientEnd: 0.95,
          invert: false,
        },
        speedline: createDefaultSpeedlineParams(),
      },
    ],
  },
];

// ---------------------------------------------------------------------------
// Deterministic PRNG & Geometry Generation
// ---------------------------------------------------------------------------

export function createSeededRng(seed: number): () => number {
  let state = clampIntFinite(seed, SEED_MIN, SEED_MAX, DEFAULT_SEED) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function buildHalftonePatternDescriptor(
  params: HalftoneParams,
  canvasWidth: number,
): HalftonePatternDescriptor {
  const safeW = Number.isFinite(canvasWidth) && canvasWidth > 0 ? canvasWidth : 1920;
  const lpi = clampIntFinite(params.lpi, LPI_MIN, LPI_MAX, 60);
  const angleDeg = clampFinite(params.angleDeg, HALFTONE_ANGLE_MIN, HALFTONE_ANGLE_MAX, 45);
  const rawDensity = clampFinite(params.density, DENSITY_MIN, DENSITY_MAX, 0.35);
  const effectiveDensity =
    params.gradientType === "none" && params.invert
      ? clampFinite(1 - rawDensity, DENSITY_MIN, DENSITY_MAX, 0.65)
      : rawDensity;
  // Scale tile size proportionally to LPI relative to a 300dpi-inspired visual mapping
  const tilePx = clampFinite((safeW / lpi) * 0.45, 6, 48, 14);
  const dotRadiusPx = clampFinite(
    tilePx * 0.46 * Math.sqrt(effectiveDensity),
    0.7,
    tilePx * 0.48,
    3,
  );

  const noiseDots: { index: number; x: number; y: number; r: number }[] = [];
  if (params.shape === "noise") {
    const rng = createSeededRng(Math.round(lpi * 131 + angleDeg * 17 + effectiveDensity * 997));
    const count = Math.max(6, Math.round(10 + effectiveDensity * 22));
    for (let i = 0; i < count; i += 1) {
      noiseDots.push({
        index: i,
        x: normalizeZero(Number((rng() * tilePx).toFixed(2))),
        y: normalizeZero(Number((rng() * tilePx).toFixed(2))),
        r: normalizeZero(Number((0.7 + rng() * Math.max(1.2, tilePx * 0.08)).toFixed(2))),
      });
    }
  }

  const rawStart = clampFinite(params.gradientStart, 0, 1, 0.85);
  const rawEnd = clampFinite(params.gradientEnd, 0, 1, 0.05);
  const startOpacity = params.invert && params.gradientType !== "none" ? rawEnd : rawStart;
  const endOpacity = params.invert && params.gradientType !== "none" ? rawStart : rawEnd;

  return {
    tilePx: Number(tilePx.toFixed(2)),
    angleDeg,
    shape: VALID_SHAPES.has(params.shape) ? params.shape : "circle",
    effectiveDensity,
    dotRadiusPx: Number(dotRadiusPx.toFixed(2)),
    noiseDots,
    gradientType: VALID_GRADIENTS.has(params.gradientType) ? params.gradientType : "none",
    gradientAngleDeg: clampFinite(params.gradientAngleDeg, GRAD_ANGLE_MIN, GRAD_ANGLE_MAX, 90),
    startOpacity,
    endOpacity,
  };
}

export function buildHalftoneShapeSvgMarkup(
  desc: HalftonePatternDescriptor,
  fillColor: string,
): string {
  const s = desc.tilePx;
  const c = s / 2;
  const r = desc.dotRadiusPx;
  switch (desc.shape) {
    case "circle":
      return `<circle cx="${c.toFixed(2)}" cy="${c.toFixed(2)}" r="${r.toFixed(2)}" fill="${fillColor}" />`;
    case "line": {
      const h = Math.max(1, r * 1.45);
      return `<rect x="0" y="${(c - h / 2).toFixed(2)}" width="${s.toFixed(2)}" height="${h.toFixed(2)}" fill="${fillColor}" />`;
    }
    case "square": {
      const side = Math.max(1.5, r * 1.65);
      return `<rect x="${(c - side / 2).toFixed(2)}" y="${(c - side / 2).toFixed(2)}" width="${side.toFixed(2)}" height="${side.toFixed(2)}" fill="${fillColor}" />`;
    }
    case "diamond": {
      const d = Math.max(1.5, r * 1.25);
      const pts = `${c.toFixed(2)},${(c - d).toFixed(2)} ${(c + d).toFixed(2)},${c.toFixed(2)} ${c.toFixed(2)},${(c + d).toFixed(2)} ${(c - d).toFixed(2)},${c.toFixed(2)}`;
      return `<polygon points="${pts}" fill="${fillColor}" />`;
    }
    case "star": {
      const outer = Math.max(2, r * 1.35);
      const inner = outer * 0.45;
      const pts: string[] = [];
      for (let i = 0; i < 10; i += 1) {
        const rad = (i * Math.PI) / 5 - Math.PI / 2;
        const dist = i % 2 === 0 ? outer : inner;
        pts.push(
          `${(c + Math.cos(rad) * dist).toFixed(2)},${(c + Math.sin(rad) * dist).toFixed(2)}`,
        );
      }
      return `<polygon points="${pts.join(" ")}" fill="${fillColor}" />`;
    }
    case "cross": {
      const arm = Math.max(2, r * 1.28);
      const t = Math.max(1, arm * 0.42);
      return `<rect x="${(c - arm).toFixed(2)}" y="${(c - t / 2).toFixed(2)}" width="${(arm * 2).toFixed(2)}" height="${t.toFixed(2)}" fill="${fillColor}" /><rect x="${(c - t / 2).toFixed(2)}" y="${(c - arm).toFixed(2)}" width="${t.toFixed(2)}" height="${(arm * 2).toFixed(2)}" fill="${fillColor}" />`;
    }
    case "noise":
      return desc.noiseDots
        .map(
          (dot) =>
            `<circle cx="${dot.x.toFixed(2)}" cy="${dot.y.toFixed(2)}" r="${dot.r.toFixed(2)}" fill="${fillColor}" />`,
        )
        .join("");
  }
}

export function computeSpeedlineGeometry(
  params: SpeedlineParams,
  canvasWidth: number,
  canvasHeight: number,
): SpeedlineGeometry {
  const w = Number.isFinite(canvasWidth) && canvasWidth > 0 ? canvasWidth : 1920;
  const h = Number.isFinite(canvasHeight) && canvasHeight > 0 ? canvasHeight : 1080;
  const diag = Math.hypot(w, h);

  const cx = clampFinite(params.center?.x ?? 0.5, CENTER_MIN, CENTER_MAX, 0.5);
  const cy = clampFinite(params.center?.y ?? 0.5, CENTER_MIN, CENTER_MAX, 0.5);
  const offCanvas = cx < 0 || cx > 1 || cy < 0 || cy > 1;
  const centerDisplay: NormalizedPoint = {
    x: clampFinite(cx, CENTER_DISPLAY_MIN, CENTER_DISPLAY_MAX, 0.5),
    y: clampFinite(cy, CENTER_DISPLAY_MIN, CENTER_DISPLAY_MAX, 0.5),
  };

  const rx = clampFinite(params.ellipseRx, ELLIPSE_R_MIN, ELLIPSE_R_MAX, 0.24) * w;
  const ry = clampFinite(params.ellipseRy, ELLIPSE_R_MIN, ELLIPSE_R_MAX, 0.28) * h;
  const lineCount = clampIntFinite(params.lineCount, LINE_COUNT_MIN, LINE_COUNT_MAX, 96);
  const lineWidth = clampFinite(params.lineWidth, LINE_WIDTH_MIN, LINE_WIDTH_MAX, 4.0);
  const taper = clampFinite(params.taper, TAPER_MIN, TAPER_MAX, 0.85);
  const angleDeg = clampFinite(params.angleDeg, GRAD_ANGLE_MIN, GRAD_ANGLE_MAX, 18);
  const jitter = clampFinite(params.jitter, JITTER_MIN, JITTER_MAX, 0.35);
  const mode: SpeedlineMode = VALID_SPEED_MODES.has(params.mode) ? params.mode : "radial";

  const rng = createSeededRng(params.seed);
  const centerPxX = cx * w;
  const centerPxY = cy * h;
  const lines: SpeedlinePolygon[] = [];

  if (mode === "parallel") {
    const rad = (angleDeg * Math.PI) / 180;
    const ux = Math.cos(rad);
    const uy = Math.sin(rad);
    const nx = -uy;
    const ny = ux;
    const span = diag * 1.15;
    for (let i = 0; i < lineCount; i += 1) {
      const basePos = ((i + 0.5) / lineCount - 0.5) * span;
      const offsetN = basePos + (rng() - 0.5) * jitter * (span / lineCount) * 1.6;
      const halfLen = diag * (0.28 + rng() * 0.42);
      const shiftU = (rng() - 0.5) * diag * (0.25 + jitter * 0.65);
      const halfW = Math.max(0.4, lineWidth * (0.45 + rng() * (0.4 + jitter * 0.75)));
      const tipW = halfW * (1 - taper * 0.94);

      const mx = w * 0.5 + nx * offsetN + ux * shiftU;
      const my = h * 0.5 + ny * offsetN + uy * shiftU;
      const p0 = { x: (mx - ux * halfLen - nx * tipW) / w, y: (my - uy * halfLen - ny * tipW) / h };
      const p1 = { x: (mx - nx * halfW) / w, y: (my - ny * halfW) / h };
      const p2 = { x: (mx + ux * halfLen - nx * tipW) / w, y: (my + uy * halfLen - ny * tipW) / h };
      const p3 = { x: (mx + ux * halfLen + nx * tipW) / w, y: (my + uy * halfLen + ny * tipW) / h };
      const p4 = { x: (mx + nx * halfW) / w, y: (my + ny * halfW) / h };
      const p5 = { x: (mx - ux * halfLen + nx * tipW) / w, y: (my - uy * halfLen + ny * tipW) / h };
      const pts = [p0, p1, p2, p3, p4, p5].map((p) => ({
        x: normalizeZero(p.x),
        y: normalizeZero(p.y),
      }));
      lines.push({
        index: i,
        points: pts,
        svgPoints: pts.map((p) => `${(p.x * w).toFixed(1)},${(p.y * h).toFixed(1)}`).join(" "),
      });
    }
  } else {
    const baseRad = (angleDeg * Math.PI) / 180;
    const isFlash = mode === "flash";
    const farDist = diag * 1.45;
    for (let i = 0; i < lineCount; i += 1) {
      const step = (Math.PI * 2) / lineCount;
      const theta = baseRad + i * step + (rng() - 0.5) * step * jitter * 0.9;
      const cos = Math.cos(theta);
      const sin = Math.sin(theta);
      const nx = -sin;
      const ny = cos;

      const ellipseScale = isFlash
        ? 0.72 + rng() * (0.45 + jitter * 0.7)
        : 0.9 + rng() * (0.18 + jitter * 0.45);
      const innerX = centerPxX + cos * rx * ellipseScale;
      const innerY = centerPxY + sin * ry * ellipseScale;
      const outerX = centerPxX + cos * farDist;
      const outerY = centerPxY + sin * farDist;

      const outerHalfW = Math.max(
        0.5,
        lineWidth * (isFlash ? 1.15 : 0.75) * (0.55 + rng() * (0.5 + jitter * 0.9)),
      );
      const innerHalfW = outerHalfW * (1 - taper * 0.96);

      const pts: NormalizedPoint[] = [
        { x: (innerX - nx * innerHalfW) / w, y: (innerY - ny * innerHalfW) / h },
        { x: (outerX - nx * outerHalfW) / w, y: (outerY - ny * outerHalfW) / h },
        { x: (outerX + nx * outerHalfW) / w, y: (outerY + ny * outerHalfW) / h },
        { x: (innerX + nx * innerHalfW) / w, y: (innerY + ny * innerHalfW) / h },
      ].map((p) => ({
        x: normalizeZero(p.x),
        y: normalizeZero(p.y),
      }));

      lines.push({
        index: i,
        points: pts,
        svgPoints: pts.map((p) => `${(p.x * w).toFixed(1)},${(p.y * h).toFixed(1)}`).join(" "),
      });
    }
  }

  return {
    mode,
    lines,
    centerActual: { x: cx, y: cy },
    centerDisplay,
    offCanvas,
  };
}

// ---------------------------------------------------------------------------
// XML / CSS Export
// ---------------------------------------------------------------------------

export function escapeXml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function sanitizeCssComment(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) out += text[i];
  }
  return out.replaceAll("*/", "* /");
}

export function exportSharePackJson(data: ScreentoneProjectData): string {
  const pack: ScreentoneSharePack = {
    format: SCREENTONE_PACK_FORMAT,
    version: SCREENTONE_VERSION,
    enabled: data.enabled,
    locked: data.locked,
    selectedLayerId: data.selectedLayerId,
    layers: data.layers.map(cloneLayer),
  };
  return JSON.stringify(pack, null, 2);
}

export function exportCompositeSvg(
  data: ScreentoneProjectData,
  canvasWidth: number,
  canvasHeight: number,
): string {
  const w = Math.max(1, Math.round(Number.isFinite(canvasWidth) ? canvasWidth : 1920));
  const h = Math.max(1, Math.round(Number.isFinite(canvasHeight) ? canvasHeight : 1080));
  const defs: string[] = [];
  const body: string[] = [];

  if (data.enabled) {
    // Array index 0 is backmost, last index is frontmost.
    for (let idx = 0; idx < data.layers.length; idx += 1) {
      const layer = data.layers[idx];
      if (!layer.visible) continue;
      const color = resolveColorOption(layer.colorToken).exportColor;
      const safeId = escapeXml(layer.id.replace(/[^a-zA-Z0-9_-]/g, "_"));
      const safeName = escapeXml(layer.name);
      const blendCss = `mix-blend-mode:${layer.blendMode}`;
      const op = clampFinite(layer.opacity, OPACITY_MIN, OPACITY_MAX, 1).toFixed(3);

      if (layer.kind === "halftone") {
        const desc = buildHalftonePatternDescriptor(layer.halftone, w);
        const patId = `st-pat-${safeId}-${idx}`;
        const shapeMarkup = buildHalftoneShapeSvgMarkup(desc, color);
        defs.push(
          `<pattern id="${patId}" width="${desc.tilePx}" height="${desc.tilePx}" patternUnits="userSpaceOnUse" patternTransform="rotate(${desc.angleDeg})">${shapeMarkup}</pattern>`,
        );
        let maskAttr = "";
        if (desc.gradientType === "linear") {
          const gradId = `st-grad-${safeId}-${idx}`;
          const maskId = `st-mask-${safeId}-${idx}`;
          const rad = (desc.gradientAngleDeg * Math.PI) / 180;
          const x1 = (50 - Math.sin(rad) * 50).toFixed(1);
          const y1 = (50 - Math.cos(rad) * 50).toFixed(1);
          const x2 = (50 + Math.sin(rad) * 50).toFixed(1);
          const y2 = (50 + Math.cos(rad) * 50).toFixed(1);
          defs.push(
            `<linearGradient id="${gradId}" x1="${x1}%" y1="${y1}%" x2="${x2}%" y2="${y2}%"><stop offset="0%" stop-color="#ffffff" stop-opacity="${desc.startOpacity.toFixed(3)}" /><stop offset="100%" stop-color="#ffffff" stop-opacity="${desc.endOpacity.toFixed(3)}" /></linearGradient>`,
            `<mask id="${maskId}"><rect x="0" y="0" width="${w}" height="${h}" fill="url(#${gradId})" /></mask>`,
          );
          maskAttr = ` mask="url(#${maskId})"`;
        } else if (desc.gradientType === "radial") {
          const gradId = `st-grad-${safeId}-${idx}`;
          const maskId = `st-mask-${safeId}-${idx}`;
          defs.push(
            `<radialGradient id="${gradId}" cx="50%" cy="50%" r="65%"><stop offset="0%" stop-color="#ffffff" stop-opacity="${desc.startOpacity.toFixed(3)}" /><stop offset="100%" stop-color="#ffffff" stop-opacity="${desc.endOpacity.toFixed(3)}" /></radialGradient>`,
            `<mask id="${maskId}"><rect x="0" y="0" width="${w}" height="${h}" fill="url(#${gradId})" /></mask>`,
          );
          maskAttr = ` mask="url(#${maskId})"`;
        }
        body.push(
          `<g data-layer-id="${safeId}" data-layer-name="${safeName}" data-layer-kind="halftone" opacity="${op}" style="${blendCss}"><title>${safeName}</title><rect x="0" y="0" width="${w}" height="${h}" fill="url(#${patId})"${maskAttr} /></g>`,
        );
      } else {
        const geo = computeSpeedlineGeometry(layer.speedline, w, h);
        const polys = geo.lines.map((line) => `<polygon points="${line.svgPoints}" />`).join("");
        body.push(
          `<g data-layer-id="${safeId}" data-layer-name="${safeName}" data-layer-kind="speedline" data-speedline-mode="${geo.mode}" opacity="${op}" fill="${color}" style="${blendCss}"><title>${safeName}</title>${polys}</g>`,
        );
      }
    }
  }

  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}"><defs>${defs.join("")}</defs>${body.join("")}</svg>`;
}

export function exportCssSnippet(data: ScreentoneProjectData): string {
  const blocks: string[] = [
    `/* Shitateya Screentone & Speedlines Studio v${SCREENTONE_VERSION} (layers: ${data.layers.length}) */`,
  ];
  const visibleLayers = data.enabled ? data.layers.filter((l) => l.visible) : [];
  if (visibleLayers.length === 0) {
    blocks.push(".shitateya-screentone-overlay { pointer-events: none; display: none; }");
    return blocks.join("\n");
  }
  visibleLayers.forEach((layer, idx) => {
    const color = resolveColorOption(layer.colorToken).exportColor;
    const safeName = sanitizeCssComment(layer.name);
    const op = clampFinite(layer.opacity, OPACITY_MIN, OPACITY_MAX, 1).toFixed(2);
    if (layer.kind === "halftone") {
      const desc = buildHalftonePatternDescriptor(layer.halftone, 1200);
      const sizePx = Math.max(4, Math.round(desc.tilePx));
      const dotPct = Math.max(8, Math.min(72, Math.round(desc.effectiveDensity * 65)));
      const bg =
        desc.shape === "line"
          ? `repeating-linear-gradient(${desc.angleDeg}deg, ${color} 0 ${Math.max(1, Math.round((sizePx * dotPct) / 100))}px, transparent ${Math.max(1, Math.round((sizePx * dotPct) / 100))}px ${sizePx}px)`
          : `radial-gradient(${color} ${dotPct}%, transparent ${dotPct + 1}%)`;
      blocks.push(
        `/* ${safeName} (${layer.halftone.lpi}LPI ${layer.halftone.shape}) */`,
        `.shitateya-tone-layer-${idx} {`,
        `  pointer-events: none;`,
        `  opacity: ${op};`,
        `  mix-blend-mode: ${layer.blendMode};`,
        `  background-image: ${bg};`,
        `  background-size: ${sizePx}px ${sizePx}px;`,
        `}`,
      );
    } else {
      const mode = layer.speedline.mode;
      blocks.push(
        `/* ${safeName} (${mode}, count=${layer.speedline.lineCount}, seed=${layer.speedline.seed}) */`,
        `.shitateya-speedline-layer-${idx} {`,
        `  pointer-events: none;`,
        `  opacity: ${op};`,
        `  mix-blend-mode: ${layer.blendMode};`,
        `  color: ${color};`,
        `  background-image: repeating-conic-gradient(from ${layer.speedline.angleDeg}deg at ${(layer.speedline.center.x * 100).toFixed(1)}% ${(layer.speedline.center.y * 100).toFixed(1)}%, currentColor 0deg 1deg, transparent 1deg ${(360 / Math.max(12, layer.speedline.lineCount)).toFixed(2)}deg);`,
        `}`,
      );
    }
  });
  return blocks.join("\n");
}

// ---------------------------------------------------------------------------
// Strict Raw JSON Lexical Safety Scanner (before JSON.parse)
// ---------------------------------------------------------------------------

interface ScannerState {
  src: string;
  pos: number;
  nodes: number;
  limits: JsonSafetyLimits;
}

function skipWs(st: ScannerState): void {
  while (st.pos < st.src.length) {
    const ch = st.src.charCodeAt(st.pos);
    if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) {
      st.pos += 1;
    } else {
      break;
    }
  }
}

function parseHex4(src: string, start: number): number | null {
  if (start + 4 > src.length) return null;
  let val = 0;
  for (let i = 0; i < 4; i += 1) {
    const c = src.charCodeAt(start + i);
    let digit = -1;
    if (c >= 0x30 && c <= 0x39) digit = c - 0x30;
    else if (c >= 0x61 && c <= 0x66) digit = c - 0x61 + 10;
    else if (c >= 0x41 && c <= 0x46) digit = c - 0x41 + 10;
    else return null;
    val = (val << 4) | digit;
  }
  return val;
}

function scanString(st: ScannerState, asKey: boolean): ValidationResult<string> {
  if (st.src.charCodeAt(st.pos) !== 0x22) {
    return { ok: false, error: "JSON文字列の形式が不正です。" };
  }
  st.pos += 1;
  let decoded = "";
  while (st.pos < st.src.length) {
    const code = st.src.charCodeAt(st.pos);
    if (code === 0x22) {
      st.pos += 1;
      if (asKey && FORBIDDEN_KEYS.has(decoded)) {
        return { ok: false, error: `危険なキー「${decoded}」が含まれているため拒否しました。` };
      }
      return { ok: true, value: decoded };
    }
    if (code <= 0x1f || code === 0x7f) {
      return { ok: false, error: "JSON文字列内に制御文字が含まれています。" };
    }
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = st.src.charCodeAt(st.pos + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        return { ok: false, error: "JSON文字列内に孤立サロゲートが含まれています。" };
      }
      decoded += st.src[st.pos] + st.src[st.pos + 1];
      st.pos += 2;
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      return { ok: false, error: "JSON文字列内に孤立サロゲートが含まれています。" };
    }
    if (code === 0x5c) {
      st.pos += 1;
      if (st.pos >= st.src.length) {
        return { ok: false, error: "JSONエスケープが途中で終わっています。" };
      }
      const esc = st.src.charCodeAt(st.pos);
      if (esc === 0x75) {
        const u = parseHex4(st.src, st.pos + 1);
        if (u === null) {
          return { ok: false, error: "不正なUnicodeエスケープです。" };
        }
        st.pos += 5;
        if (u <= 0x1f || u === 0x7f) {
          return { ok: false, error: "制御文字エスケープが含まれているため拒否しました。" };
        }
        if (u >= 0xd800 && u <= 0xdbff) {
          if (st.src.charCodeAt(st.pos) !== 0x5c || st.src.charCodeAt(st.pos + 1) !== 0x75) {
            return { ok: false, error: "孤立サロゲートエスケープが含まれています。" };
          }
          const u2 = parseHex4(st.src, st.pos + 2);
          if (u2 === null || u2 < 0xdc00 || u2 > 0xdfff) {
            return { ok: false, error: "孤立サロゲートエスケープが含まれています。" };
          }
          decoded += String.fromCharCode(u, u2);
          st.pos += 6;
          continue;
        }
        if (u >= 0xdc00 && u <= 0xdfff) {
          return { ok: false, error: "孤立サロゲートエスケープが含まれています。" };
        }
        decoded += String.fromCharCode(u);
      } else {
        st.pos += 1;
        switch (esc) {
          case 0x22:
            decoded += '"';
            break;
          case 0x5c:
            decoded += "\\";
            break;
          case 0x2f:
            decoded += "/";
            break;
          case 0x62:
          case 0x66:
          case 0x6e:
          case 0x72:
          case 0x74:
            return { ok: false, error: "制御文字エスケープが含まれているため拒否しました。" };
          default:
            return { ok: false, error: "不正なJSONエスケープシーケンスです。" };
        }
      }
      continue;
    }
    decoded += st.src[st.pos];
    st.pos += 1;
  }
  return { ok: false, error: "JSON文字列が閉じられていません。" };
}

function scanNumber(st: ScannerState): ValidationResult<null> {
  const start = st.pos;
  if (st.src[st.pos] === "-") st.pos += 1;
  if (st.pos >= st.src.length) return { ok: false, error: "JSON数値が不正です。" };
  if (st.src[st.pos] === "0") {
    st.pos += 1;
  } else if (st.src[st.pos] >= "1" && st.src[st.pos] <= "9") {
    while (st.pos < st.src.length && st.src[st.pos] >= "0" && st.src[st.pos] <= "9") {
      st.pos += 1;
    }
  } else {
    return { ok: false, error: "JSON数値が不正です。" };
  }
  if (st.src[st.pos] === ".") {
    st.pos += 1;
    const fracStart = st.pos;
    while (st.pos < st.src.length && st.src[st.pos] >= "0" && st.src[st.pos] <= "9") {
      st.pos += 1;
    }
    if (st.pos === fracStart) return { ok: false, error: "JSON小数部が不正です。" };
  }
  if (st.src[st.pos] === "e" || st.src[st.pos] === "E") {
    st.pos += 1;
    if (st.src[st.pos] === "+" || st.src[st.pos] === "-") st.pos += 1;
    const expStart = st.pos;
    while (st.pos < st.src.length && st.src[st.pos] >= "0" && st.src[st.pos] <= "9") {
      st.pos += 1;
    }
    if (st.pos === expStart) return { ok: false, error: "JSON指数部が不正です。" };
  }
  const numVal = Number(st.src.slice(start, st.pos));
  if (!Number.isFinite(numVal)) {
    return { ok: false, error: "非有限の数値（NaN/Infinity）が含まれています。" };
  }
  return { ok: true, value: null };
}

function scanValue(st: ScannerState, depth: number): ValidationResult<null> {
  st.nodes += 1;
  if (st.nodes > st.limits.maxNodes) {
    return { ok: false, error: `JSON要素数が上限（${st.limits.maxNodes}件）を超えています。` };
  }
  skipWs(st);
  if (st.pos >= st.src.length) {
    return { ok: false, error: "JSONが途中で終わっています。" };
  }
  const ch = st.src[st.pos];
  if (ch === "{") {
    const nextDepth = depth + 1;
    if (nextDepth > st.limits.maxDepth) {
      return {
        ok: false,
        error: `JSONのネスト深さが上限（${st.limits.maxDepth}段）を超えています。`,
      };
    }
    st.pos += 1;
    skipWs(st);
    const seenKeys = new Set<string>();
    if (st.src[st.pos] === "}") {
      st.pos += 1;
      return { ok: true, value: null };
    }
    while (true) {
      skipWs(st);
      const keyRes = scanString(st, true);
      if (!keyRes.ok || keyRes.value === undefined) return { ok: false, error: keyRes.error };
      if (seenKeys.has(keyRes.value)) {
        return { ok: false, error: `重複キー「${keyRes.value}」が含まれているため拒否しました。` };
      }
      seenKeys.add(keyRes.value);
      skipWs(st);
      if (st.src[st.pos] !== ":") {
        return { ok: false, error: "JSONオブジェクトのコロンが不足しています。" };
      }
      st.pos += 1;
      const valRes = scanValue(st, nextDepth);
      if (!valRes.ok) return valRes;
      skipWs(st);
      if (st.src[st.pos] === ",") {
        st.pos += 1;
        continue;
      }
      if (st.src[st.pos] === "}") {
        st.pos += 1;
        return { ok: true, value: null };
      }
      return { ok: false, error: "JSONオブジェクト構文が不正です。" };
    }
  }
  if (ch === "[") {
    const nextDepth = depth + 1;
    if (nextDepth > st.limits.maxDepth) {
      return {
        ok: false,
        error: `JSONのネスト深さが上限（${st.limits.maxDepth}段）を超えています。`,
      };
    }
    st.pos += 1;
    skipWs(st);
    if (st.src[st.pos] === "]") {
      st.pos += 1;
      return { ok: true, value: null };
    }
    while (true) {
      const itemRes = scanValue(st, nextDepth);
      if (!itemRes.ok) return itemRes;
      skipWs(st);
      if (st.src[st.pos] === ",") {
        st.pos += 1;
        skipWs(st);
        if (st.src[st.pos] === "]") {
          return { ok: false, error: "JSON配列末尾の余分なカンマは許可されません。" };
        }
        continue;
      }
      if (st.src[st.pos] === "]") {
        st.pos += 1;
        return { ok: true, value: null };
      }
      return { ok: false, error: "JSON配列構文が不正です。" };
    }
  }
  if (ch === '"') {
    const strRes = scanString(st, false);
    return strRes.ok ? { ok: true, value: null } : { ok: false, error: strRes.error };
  }
  if (ch === "-" || (ch >= "0" && ch <= "9")) {
    return scanNumber(st);
  }
  if (st.src.startsWith("true", st.pos)) {
    st.pos += 4;
    return { ok: true, value: null };
  }
  if (st.src.startsWith("false", st.pos)) {
    st.pos += 5;
    return { ok: true, value: null };
  }
  if (st.src.startsWith("null", st.pos)) {
    st.pos += 4;
    return { ok: true, value: null };
  }
  return { ok: false, error: "JSON構文が不正です（非有限数や未対応トークンの可能性）。" };
}

export interface StorageEnvelopeScanResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly cleanProjectEntries: ReadonlyMap<string, string>;
  readonly quarantinedProjectKeys: ReadonlySet<string>;
}

function scanValueAllowingReport(
  st: ScannerState,
  depth: number,
  issues: { forbiddenOrDup: boolean },
): ValidationResult<null> {
  st.nodes += 1;
  if (st.nodes > st.limits.maxNodes) {
    return { ok: false, error: `JSON要素数が上限（${st.limits.maxNodes}件）を超えています。` };
  }
  skipWs(st);
  if (st.pos >= st.src.length) {
    return { ok: false, error: "JSONが途中で終わっています。" };
  }
  const ch = st.src[st.pos];
  if (ch === "{") {
    const nextDepth = depth + 1;
    if (nextDepth > st.limits.maxDepth) {
      return {
        ok: false,
        error: `JSONのネスト深さが上限（${st.limits.maxDepth}段）を超えています。`,
      };
    }
    st.pos += 1;
    skipWs(st);
    const seenKeys = new Set<string>();
    if (st.src[st.pos] === "}") {
      st.pos += 1;
      return { ok: true, value: null };
    }
    while (true) {
      skipWs(st);
      const keyRes = scanString(st, false);
      if (!keyRes.ok || keyRes.value === undefined) return { ok: false, error: keyRes.error };
      if (FORBIDDEN_KEYS.has(keyRes.value) || seenKeys.has(keyRes.value)) {
        issues.forbiddenOrDup = true;
      }
      seenKeys.add(keyRes.value);
      skipWs(st);
      if (st.src[st.pos] !== ":") {
        return { ok: false, error: "JSONオブジェクトのコロンが不足しています。" };
      }
      st.pos += 1;
      const valRes = scanValueAllowingReport(st, nextDepth, issues);
      if (!valRes.ok) return valRes;
      skipWs(st);
      if (st.src[st.pos] === ",") {
        st.pos += 1;
        continue;
      }
      if (st.src[st.pos] === "}") {
        st.pos += 1;
        return { ok: true, value: null };
      }
      return { ok: false, error: "JSONオブジェクト構文が不正です。" };
    }
  }
  if (ch === "[") {
    const nextDepth = depth + 1;
    if (nextDepth > st.limits.maxDepth) {
      return {
        ok: false,
        error: `JSONのネスト深さが上限（${st.limits.maxDepth}段）を超えています。`,
      };
    }
    st.pos += 1;
    skipWs(st);
    if (st.src[st.pos] === "]") {
      st.pos += 1;
      return { ok: true, value: null };
    }
    while (true) {
      const itemRes = scanValueAllowingReport(st, nextDepth, issues);
      if (!itemRes.ok) return itemRes;
      skipWs(st);
      if (st.src[st.pos] === ",") {
        st.pos += 1;
        skipWs(st);
        if (st.src[st.pos] === "]") {
          return { ok: false, error: "JSON配列末尾の余分なカンマは許可されません。" };
        }
        continue;
      }
      if (st.src[st.pos] === "]") {
        st.pos += 1;
        return { ok: true, value: null };
      }
      return { ok: false, error: "JSON配列構文が不正です。" };
    }
  }
  if (ch === '"') {
    const strRes = scanString(st, false);
    return strRes.ok ? { ok: true, value: null } : { ok: false, error: strRes.error };
  }
  if (ch === "-" || (ch >= "0" && ch <= "9")) {
    return scanNumber(st);
  }
  if (st.src.startsWith("true", st.pos)) {
    st.pos += 4;
    return { ok: true, value: null };
  }
  if (st.src.startsWith("false", st.pos)) {
    st.pos += 5;
    return { ok: true, value: null };
  }
  if (st.src.startsWith("null", st.pos)) {
    st.pos += 4;
    return { ok: true, value: null };
  }
  return { ok: false, error: "JSON構文が不正です（非有限数や未対応トークンの可能性）。" };
}

/**
 * Scans a multi-project storage envelope under aggregate limits (4 MiB / 100,000 nodes / depth 16).
 * Unlike single-pack import, a forbidden or duplicate key inside ONE project entry quarantines
 * ONLY that project instead of wiping healthy sibling projects.
 */
export function scanStorageEnvelopeSafety(
  rawJson: string,
  limits: JsonSafetyLimits = STORAGE_JSON_LIMITS,
): StorageEnvelopeScanResult {
  const emptyClean = new Map<string, string>();
  const quarantined = new Set<string>();

  if (typeof rawJson !== "string" || rawJson.trim().length === 0) {
    return {
      ok: false,
      error: "ストレージデータが空です。",
      cleanProjectEntries: emptyClean,
      quarantinedProjectKeys: quarantined,
    };
  }
  const byteLen = UTF8_ENCODER.encode(rawJson).byteLength;
  if (byteLen > limits.maxUtf8Bytes) {
    return {
      ok: false,
      error: "ストレージ容量上限を超えています。",
      cleanProjectEntries: emptyClean,
      quarantinedProjectKeys: quarantined,
    };
  }

  const st: ScannerState = { src: rawJson, pos: 0, nodes: 1, limits };
  skipWs(st);
  if (st.src[st.pos] !== "{") {
    return {
      ok: false,
      error: "ストレージルートが不正です。",
      cleanProjectEntries: emptyClean,
      quarantinedProjectKeys: quarantined,
    };
  }
  st.pos += 1;
  skipWs(st);
  const rootSeen = new Set<string>();
  let versionOk = false;
  let sawProjects = false;

  if (st.src[st.pos] !== "}") {
    while (true) {
      skipWs(st);
      const keyRes = scanString(st, true);
      if (!keyRes.ok || keyRes.value === undefined) {
        return {
          ok: false,
          error: keyRes.error,
          cleanProjectEntries: emptyClean,
          quarantinedProjectKeys: quarantined,
        };
      }
      const rootKey = keyRes.value;
      if (rootSeen.has(rootKey)) {
        return {
          ok: false,
          error: "ストレージルートに重複キーがあります。",
          cleanProjectEntries: emptyClean,
          quarantinedProjectKeys: quarantined,
        };
      }
      rootSeen.add(rootKey);
      skipWs(st);
      if (st.src[st.pos] !== ":") {
        return {
          ok: false,
          error: "ストレージ構文が不正です。",
          cleanProjectEntries: emptyClean,
          quarantinedProjectKeys: quarantined,
        };
      }
      st.pos += 1;
      skipWs(st);

      if (rootKey === "version") {
        const valStart = st.pos;
        const numRes = scanNumber(st);
        if (!numRes.ok) {
          return {
            ok: false,
            error: numRes.error,
            cleanProjectEntries: emptyClean,
            quarantinedProjectKeys: quarantined,
          };
        }
        st.nodes += 1;
        versionOk = Number(st.src.slice(valStart, st.pos)) === SCREENTONE_VERSION;
      } else if (rootKey === "projects") {
        sawProjects = true;
        if (st.src[st.pos] !== "{") {
          return {
            ok: false,
            error: "projects フィールドが不正です。",
            cleanProjectEntries: emptyClean,
            quarantinedProjectKeys: quarantined,
          };
        }
        st.nodes += 1;
        if (st.nodes > limits.maxNodes) {
          return {
            ok: false,
            error: "ストレージ要素数上限を超えています。",
            cleanProjectEntries: emptyClean,
            quarantinedProjectKeys: quarantined,
          };
        }
        st.pos += 1;
        skipWs(st);
        const projSeen = new Set<string>();
        if (st.src[st.pos] !== "}") {
          while (true) {
            skipWs(st);
            const pKeyRes = scanString(st, false);
            if (!pKeyRes.ok || pKeyRes.value === undefined) {
              return {
                ok: false,
                error: pKeyRes.error,
                cleanProjectEntries: emptyClean,
                quarantinedProjectKeys: quarantined,
              };
            }
            const projKey = pKeyRes.value;
            skipWs(st);
            if (st.src[st.pos] !== ":") {
              return {
                ok: false,
                error: "projects 内の構文が不正です。",
                cleanProjectEntries: emptyClean,
                quarantinedProjectKeys: quarantined,
              };
            }
            st.pos += 1;
            skipWs(st);
            const entryStart = st.pos;
            const issues = { forbiddenOrDup: false };
            const entryRes = scanValueAllowingReport(st, 2, issues);
            if (!entryRes.ok) {
              return {
                ok: false,
                error: entryRes.error,
                cleanProjectEntries: emptyClean,
                quarantinedProjectKeys: quarantined,
              };
            }
            const entryRaw = st.src.slice(entryStart, st.pos);
            if (FORBIDDEN_KEYS.has(projKey) || projSeen.has(projKey) || issues.forbiddenOrDup) {
              emptyClean.delete(projKey);
              if (!FORBIDDEN_KEYS.has(projKey)) {
                quarantined.add(projKey);
              }
            } else {
              emptyClean.set(projKey, entryRaw);
            }
            projSeen.add(projKey);
            skipWs(st);
            if (st.src[st.pos] === ",") {
              st.pos += 1;
              continue;
            }
            if (st.src[st.pos] === "}") {
              st.pos += 1;
              break;
            }
            return {
              ok: false,
              error: "projects 末尾構文が不正です。",
              cleanProjectEntries: emptyClean,
              quarantinedProjectKeys: quarantined,
            };
          }
        } else {
          st.pos += 1;
        }
      } else {
        const otherRes = scanValueAllowingReport(st, 1, { forbiddenOrDup: false });
        if (!otherRes.ok) {
          return {
            ok: false,
            error: otherRes.error,
            cleanProjectEntries: emptyClean,
            quarantinedProjectKeys: quarantined,
          };
        }
      }

      skipWs(st);
      if (st.src[st.pos] === ",") {
        st.pos += 1;
        continue;
      }
      if (st.src[st.pos] === "}") {
        st.pos += 1;
        break;
      }
      return {
        ok: false,
        error: "ストレージルート末尾構文が不正です。",
        cleanProjectEntries: emptyClean,
        quarantinedProjectKeys: quarantined,
      };
    }
  } else {
    st.pos += 1;
  }

  skipWs(st);
  if (st.pos !== st.src.length || !versionOk || !sawProjects) {
    return {
      ok: false,
      error: "ストレージ形式またはバージョンが不正です。",
      cleanProjectEntries: new Map(),
      quarantinedProjectKeys: new Set(),
    };
  }
  return {
    ok: true,
    cleanProjectEntries: emptyClean,
    quarantinedProjectKeys: quarantined,
  };
}

export function scanRawJsonSafety(
  rawJson: string,
  limits: JsonSafetyLimits,
): ValidationResult<null> {
  if (typeof rawJson !== "string") {
    return { ok: false, error: "JSON文字列を指定してください。" };
  }
  const trimmed = rawJson.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: "JSONデータが空です。" };
  }
  const byteLen = UTF8_ENCODER.encode(rawJson).byteLength;
  if (byteLen > limits.maxUtf8Bytes) {
    return {
      ok: false,
      error: `JSONサイズが上限（${limits.maxUtf8Bytes.toLocaleString("en-US")} bytes）を超えています。`,
    };
  }
  const st: ScannerState = { src: rawJson, pos: 0, nodes: 0, limits };
  skipWs(st);
  if (st.src[st.pos] !== "{") {
    return { ok: false, error: "JSONルートは単一のオブジェクトである必要があります。" };
  }
  const res = scanValue(st, 0);
  if (!res.ok) return res;
  skipWs(st);
  if (st.pos !== st.src.length) {
    return { ok: false, error: "JSON末尾に余分なデータが含まれています。" };
  }
  return { ok: true, value: null };
}

// ---------------------------------------------------------------------------
// Strict Schema Parsing (Single Pack & Project Data)
// ---------------------------------------------------------------------------

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseFiniteInRange(
  value: unknown,
  min: number,
  max: number,
  label: string,
  integerOnly = false,
): ValidationResult<number> {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return { ok: false, error: `${label}は有限の数値で指定してください。` };
  }
  if (integerOnly && !Number.isInteger(value)) {
    return { ok: false, error: `${label}は整数で指定してください。` };
  }
  if (value < min || value > max) {
    return { ok: false, error: `${label}は ${min}〜${max} の範囲で指定してください。` };
  }
  return { ok: true, value: normalizeZero(value) };
}

export function validateLayerObject(raw: unknown): ValidationResult<ScreentoneLayer> {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: "レイヤーデータが不正です。" };
  }
  if (typeof raw.id !== "string" || raw.id.trim().length === 0 || raw.id.length > 96) {
    return { ok: false, error: "レイヤーIDが不正です。" };
  }
  if (hasControlChar(raw.id) || hasLoneSurrogate(raw.id) || FORBIDDEN_KEYS.has(raw.id)) {
    return { ok: false, error: "レイヤーIDに不正な文字が含まれています。" };
  }
  const nameRes = validateLayerName(typeof raw.name === "string" ? raw.name : "");
  if (!nameRes.ok || !nameRes.value) {
    return { ok: false, error: nameRes.error };
  }
  if (typeof raw.kind !== "string" || !VALID_KINDS.has(raw.kind as ScreentoneLayerKind)) {
    return { ok: false, error: "レイヤー種別が不正です。" };
  }
  if (typeof raw.visible !== "boolean" || typeof raw.locked !== "boolean") {
    return { ok: false, error: "レイヤーの表示・ロック設定が不正です。" };
  }
  const opRes = parseFiniteInRange(raw.opacity, OPACITY_MIN, OPACITY_MAX, "不透明度");
  if (!opRes.ok || opRes.value === undefined) return { ok: false, error: opRes.error };
  if (typeof raw.blendMode !== "string" || !VALID_BLENDS.has(raw.blendMode as LayerBlendMode)) {
    return { ok: false, error: "ブレンドモードが不正です。" };
  }
  if (typeof raw.colorToken !== "string" || !VALID_COLORS.has(raw.colorToken as ToneColorToken)) {
    return { ok: false, error: "色トークンが不正です。" };
  }

  // Halftone
  if (!isPlainRecord(raw.halftone)) {
    return { ok: false, error: "網点トーン設定が不正です。" };
  }
  const h = raw.halftone;
  const lpiRes = parseFiniteInRange(h.lpi, LPI_MIN, LPI_MAX, "線数", true);
  if (!lpiRes.ok || lpiRes.value === undefined) return { ok: false, error: lpiRes.error };
  const hAngRes = parseFiniteInRange(
    h.angleDeg,
    HALFTONE_ANGLE_MIN,
    HALFTONE_ANGLE_MAX,
    "網点角度",
  );
  if (!hAngRes.ok || hAngRes.value === undefined) return { ok: false, error: hAngRes.error };
  if (typeof h.shape !== "string" || !VALID_SHAPES.has(h.shape as HalftoneShape)) {
    return { ok: false, error: "網点形状が不正です。" };
  }
  const denRes = parseFiniteInRange(h.density, DENSITY_MIN, DENSITY_MAX, "網点濃度");
  if (!denRes.ok || denRes.value === undefined) return { ok: false, error: denRes.error };
  if (
    typeof h.gradientType !== "string" ||
    !VALID_GRADIENTS.has(h.gradientType as HalftoneGradientType)
  ) {
    return { ok: false, error: "グラデーション種別が不正です。" };
  }
  const gAngRes = parseFiniteInRange(
    h.gradientAngleDeg,
    GRAD_ANGLE_MIN,
    GRAD_ANGLE_MAX,
    "グラデーション角度",
  );
  if (!gAngRes.ok || gAngRes.value === undefined) return { ok: false, error: gAngRes.error };
  const gStartRes = parseFiniteInRange(h.gradientStart, 0, 1, "開始濃度");
  if (!gStartRes.ok || gStartRes.value === undefined) return { ok: false, error: gStartRes.error };
  const gEndRes = parseFiniteInRange(h.gradientEnd, 0, 1, "終了濃度");
  if (!gEndRes.ok || gEndRes.value === undefined) return { ok: false, error: gEndRes.error };
  if (typeof h.invert !== "boolean") {
    return { ok: false, error: "反転フラグが不正です。" };
  }

  // Speedline
  if (!isPlainRecord(raw.speedline) || !isPlainRecord(raw.speedline.center)) {
    return { ok: false, error: "効果線設定が不正です。" };
  }
  const sp = raw.speedline;
  const center = sp.center as Record<string, unknown>;
  if (typeof sp.mode !== "string" || !VALID_SPEED_MODES.has(sp.mode as SpeedlineMode)) {
    return { ok: false, error: "効果線モードが不正です。" };
  }
  const cxRes = parseFiniteInRange(center.x, CENTER_MIN, CENTER_MAX, "中心X");
  if (!cxRes.ok || cxRes.value === undefined) return { ok: false, error: cxRes.error };
  const cyRes = parseFiniteInRange(center.y, CENTER_MIN, CENTER_MAX, "中心Y");
  if (!cyRes.ok || cyRes.value === undefined) return { ok: false, error: cyRes.error };
  const rxRes = parseFiniteInRange(sp.ellipseRx, ELLIPSE_R_MIN, ELLIPSE_R_MAX, "余白楕円Rx");
  if (!rxRes.ok || rxRes.value === undefined) return { ok: false, error: rxRes.error };
  const ryRes = parseFiniteInRange(sp.ellipseRy, ELLIPSE_R_MIN, ELLIPSE_R_MAX, "余白楕円Ry");
  if (!ryRes.ok || ryRes.value === undefined) return { ok: false, error: ryRes.error };
  const lcRes = parseFiniteInRange(sp.lineCount, LINE_COUNT_MIN, LINE_COUNT_MAX, "本数", true);
  if (!lcRes.ok || lcRes.value === undefined) return { ok: false, error: lcRes.error };
  const lwRes = parseFiniteInRange(sp.lineWidth, LINE_WIDTH_MIN, LINE_WIDTH_MAX, "線幅");
  if (!lwRes.ok || lwRes.value === undefined) return { ok: false, error: lwRes.error };
  const tpRes = parseFiniteInRange(sp.taper, TAPER_MIN, TAPER_MAX, "入り抜き");
  if (!tpRes.ok || tpRes.value === undefined) return { ok: false, error: tpRes.error };
  const saRes = parseFiniteInRange(sp.angleDeg, GRAD_ANGLE_MIN, GRAD_ANGLE_MAX, "効果線角度");
  if (!saRes.ok || saRes.value === undefined) return { ok: false, error: saRes.error };
  const jtRes = parseFiniteInRange(sp.jitter, JITTER_MIN, JITTER_MAX, "ばらつき");
  if (!jtRes.ok || jtRes.value === undefined) return { ok: false, error: jtRes.error };
  const sdRes = parseFiniteInRange(sp.seed, SEED_MIN, SEED_MAX, "シード", true);
  if (!sdRes.ok || sdRes.value === undefined) return { ok: false, error: sdRes.error };

  return {
    ok: true,
    value: {
      id: raw.id.trim(),
      name: nameRes.value,
      kind: raw.kind as ScreentoneLayerKind,
      visible: raw.visible,
      locked: raw.locked,
      opacity: opRes.value,
      blendMode: raw.blendMode as LayerBlendMode,
      colorToken: raw.colorToken as ToneColorToken,
      halftone: {
        lpi: lpiRes.value,
        angleDeg: hAngRes.value,
        shape: h.shape as HalftoneShape,
        density: denRes.value,
        gradientType: h.gradientType as HalftoneGradientType,
        gradientAngleDeg: gAngRes.value,
        gradientStart: gStartRes.value,
        gradientEnd: gEndRes.value,
        invert: h.invert,
      },
      speedline: {
        mode: sp.mode as SpeedlineMode,
        center: { x: cxRes.value, y: cyRes.value },
        ellipseRx: rxRes.value,
        ellipseRy: ryRes.value,
        lineCount: lcRes.value,
        lineWidth: lwRes.value,
        taper: tpRes.value,
        angleDeg: saRes.value,
        jitter: jtRes.value,
        seed: sdRes.value,
      },
    },
  };
}

export function validateProjectDataObject(raw: unknown): ValidationResult<ScreentoneProjectData> {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: "プロジェクトデータが不正です。" };
  }
  if (raw.version !== SCREENTONE_VERSION) {
    return { ok: false, error: "未対応のデータバージョンです。" };
  }
  if (typeof raw.enabled !== "boolean" || typeof raw.locked !== "boolean") {
    return { ok: false, error: "スタジオ有効・ロック設定が不正です。" };
  }
  if (!Array.isArray(raw.layers)) {
    return { ok: false, error: "レイヤー配列が不正です。" };
  }
  if (raw.layers.length > MAX_LAYERS_PER_PROJECT) {
    return {
      ok: false,
      error: `レイヤー数が上限（${MAX_LAYERS_PER_PROJECT}件）を超えています。`,
    };
  }
  const seenIds = new Set<string>();
  const layers: ScreentoneLayer[] = [];
  for (const item of raw.layers) {
    const lr = validateLayerObject(item);
    if (!lr.ok || !lr.value) return { ok: false, error: lr.error };
    if (seenIds.has(lr.value.id)) {
      return { ok: false, error: "重複したレイヤーIDが含まれています。" };
    }
    seenIds.add(lr.value.id);
    layers.push(lr.value);
  }
  let selectedLayerId: string | null = null;
  if (raw.selectedLayerId === null || raw.selectedLayerId === undefined) {
    selectedLayerId = layers.length > 0 ? layers[layers.length - 1].id : null;
  } else if (typeof raw.selectedLayerId === "string" && seenIds.has(raw.selectedLayerId)) {
    selectedLayerId = raw.selectedLayerId;
  } else {
    selectedLayerId = layers.length > 0 ? layers[layers.length - 1].id : null;
  }

  return {
    ok: true,
    value: {
      version: SCREENTONE_VERSION,
      enabled: raw.enabled,
      locked: raw.locked,
      selectedLayerId,
      layers,
    },
  };
}

export function parseSharePackJson(rawJson: string): ValidationResult<ScreentoneSharePack> {
  const safety = scanRawJsonSafety(rawJson, PACK_JSON_LIMITS);
  if (!safety.ok) {
    return { ok: false, error: safety.error };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, error: "JSONの解析に失敗しました。" };
  }
  if (!isPlainRecord(parsed)) {
    return { ok: false, error: "共有パックのルートが不正です。" };
  }
  if (parsed.format !== SCREENTONE_PACK_FORMAT) {
    return { ok: false, error: "未対応の共有パック形式です。" };
  }
  const projRes = validateProjectDataObject(parsed);
  if (!projRes.ok || !projRes.value) {
    return { ok: false, error: projRes.error };
  }
  return {
    ok: true,
    value: {
      format: SCREENTONE_PACK_FORMAT,
      version: SCREENTONE_VERSION,
      enabled: projRes.value.enabled,
      locked: projRes.value.locked,
      selectedLayerId: projRes.value.selectedLayerId,
      layers: projRes.value.layers,
    },
  };
}
