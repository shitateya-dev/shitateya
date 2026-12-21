/**
 * Photoshop-grade non-destructive Layer Styles (`fx`) model & RGBA8 pixel compositor.
 *
 * Pure TypeScript, zero DOM/IO dependencies:
 * - Drop Shadow (angle, distance, spread, blur, color, opacity)
 * - Stroke Outline (outside / center / inside, circular EDT anti-aliased size, color, opacity)
 * - Outer Glow (spread, blur, color, opacity)
 * - Color Overlay (color, opacity, normal/multiply/screen/overlay blend modes)
 * - Gradient Overlay (2-stop angled linear gradient aligned to layer silhouette, opacity, blend modes)
 * - Bevel & Emboss (inner / outer / emboss, exact SDF height gradient lighting)
 *
 * Lighting angle convention (Photoshop compatible):
 * - 0 deg = light from right (+X); shadow casts left (-X)
 * - 90 deg = light from top (-Y); shadow casts down (+Y)
 * - 120-135 deg = light from top-left; highlight on top-left rim, shadow cast bottom-right
 */

export type LayerStyleBlendMode = "normal" | "multiply" | "screen" | "overlay";

export type LayerStrokePosition = "outside" | "center" | "inside";

export type LayerBevelStyle = "inner" | "outer" | "emboss";

export type LayerStyleKey =
  "dropShadow" | "stroke" | "outerGlow" | "colorOverlay" | "gradientOverlay" | "bevelEmboss";

export type LayerStylePresetId =
  | "youtube-punch-title"
  | "neon-cyber-glow"
  | "gold-metallic-emboss"
  | "sticker-cutout"
  | "editorial-soft-shadow";

export interface DropShadowStyle {
  enabled: boolean;
  colorHex: string;
  /** Opacity in [0, 1] */
  opacity: number;
  /** Light source angle in degrees [-180, 180] */
  angleDeg: number;
  /** Cast offset distance in pixels [0, 128] */
  distancePx: number;
  /** Choke / spread percentage [0, 100] */
  spreadPct: number;
  /** Softness blur radius in pixels [0, 128] */
  blurPx: number;
}

export interface StrokeStyle {
  enabled: boolean;
  colorHex: string;
  /** Opacity in [0, 1] */
  opacity: number;
  /** Outline thickness in pixels [1, 64] */
  sizePx: number;
  position: LayerStrokePosition;
}

export interface OuterGlowStyle {
  enabled: boolean;
  colorHex: string;
  /** Opacity in [0, 1] */
  opacity: number;
  /** Halo spread / choke percentage [0, 100] */
  spreadPct: number;
  /** Softness blur radius in pixels [0, 128] */
  blurPx: number;
}

export interface ColorOverlayStyle {
  enabled: boolean;
  colorHex: string;
  /** Opacity in [0, 1] */
  opacity: number;
  blendMode: LayerStyleBlendMode;
}

export interface GradientOverlayStyle {
  enabled: boolean;
  startHex: string;
  endHex: string;
  /** Linear gradient direction in degrees [-180, 180] (90 = top-to-bottom) */
  angleDeg: number;
  /** Opacity in [0, 1] */
  opacity: number;
  blendMode: LayerStyleBlendMode;
}

export interface BevelEmbossStyle {
  enabled: boolean;
  /** Bevel slope width/depth in pixels [1, 48] */
  depthPx: number;
  /** Light source angle in degrees [-180, 180] */
  angleDeg: number;
  /** Highlight intensity in [0, 1] */
  highlightOpacity: number;
  /** Shadow intensity in [0, 1] */
  shadowOpacity: number;
  style: LayerBevelStyle;
}

export interface LayerStyleConfig {
  enabled: boolean;
  dropShadow: DropShadowStyle;
  stroke: StrokeStyle;
  outerGlow: OuterGlowStyle;
  colorOverlay: ColorOverlayStyle;
  gradientOverlay: GradientOverlayStyle;
  bevelEmboss: BevelEmbossStyle;
}

export interface LayerStyleCatalogMeta {
  readonly key: LayerStyleKey;
  readonly label: string;
  readonly englishLabel: string;
  readonly summary: string;
}

export interface LayerStylePreset {
  readonly id: LayerStylePresetId;
  readonly label: string;
  readonly englishLabel: string;
  readonly description: string;
  readonly config: LayerStyleConfig;
}

export interface LayerStyleCssPreview {
  readonly filter: string;
  readonly textShadow: string;
  readonly boxShadow: string;
  readonly backgroundImage: string;
  readonly backgroundColor: string;
  readonly borderColor: string;
  readonly borderWidthPx: number;
  readonly activeLabels: readonly string[];
}

export const LAYER_STYLE_CATALOG: readonly LayerStyleCatalogMeta[] = [
  {
    key: "dropShadow",
    label: "ドロップシャドウ",
    englishLabel: "Drop Shadow",
    summary: "レイヤー背面に方向とぼかし付きの影を落として立体感を出します",
  },
  {
    key: "stroke",
    label: "境界線（縁取り）",
    englishLabel: "Stroke",
    summary: "輪郭の外側・中央・内側にくっきりした縁取りを描画します",
  },
  {
    key: "outerGlow",
    label: "光彩（外側）",
    englishLabel: "Outer Glow",
    summary: "輪郭の周囲へネオン風や発光感のあるハローを広げます",
  },
  {
    key: "colorOverlay",
    label: "カラーオーバーレイ",
    englishLabel: "Color Overlay",
    summary: "単色を指定のブレンドモードでレイヤー全面へ重ねます",
  },
  {
    key: "gradientOverlay",
    label: "グラデーションオーバーレイ",
    englishLabel: "Gradient Overlay",
    summary: "角度付きの 2 色グラデーションをレイヤー領域へ重ねます",
  },
  {
    key: "bevelEmboss",
    label: "ベベルとエンボス",
    englishLabel: "Bevel & Emboss",
    summary: "輪郭に光のハイライトと陰影を付けて立体的な質感を作ります",
  },
];

export const LAYER_STYLE_BLEND_MODES: readonly {
  readonly id: LayerStyleBlendMode;
  readonly label: string;
}[] = [
  { id: "normal", label: "通常" },
  { id: "multiply", label: "乗算" },
  { id: "screen", label: "スクリーン" },
  { id: "overlay", label: "オーバーレイ" },
];

export const LAYER_STROKE_POSITIONS: readonly {
  readonly id: LayerStrokePosition;
  readonly label: string;
}[] = [
  { id: "outside", label: "外側" },
  { id: "center", label: "中央" },
  { id: "inside", label: "内側" },
];

export const LAYER_BEVEL_STYLES: readonly {
  readonly id: LayerBevelStyle;
  readonly label: string;
}[] = [
  { id: "inner", label: "内側ベベル" },
  { id: "outer", label: "外側ベベル" },
  { id: "emboss", label: "エンボス" },
];

export function createDefaultLayerStyleConfig(): LayerStyleConfig {
  return {
    enabled: true,
    dropShadow: {
      enabled: false,
      colorHex: "#000000",
      opacity: 0.72,
      angleDeg: 135,
      distancePx: 6,
      spreadPct: 12,
      blurPx: 10,
    },
    stroke: {
      enabled: false,
      colorHex: "#ffffff",
      opacity: 1,
      sizePx: 4,
      position: "outside",
    },
    outerGlow: {
      enabled: false,
      colorHex: "#00e5ff",
      opacity: 0.85,
      spreadPct: 15,
      blurPx: 12,
    },
    colorOverlay: {
      enabled: false,
      colorHex: "#ff4d4f",
      opacity: 0.85,
      blendMode: "normal",
    },
    gradientOverlay: {
      enabled: false,
      startHex: "#ffe680",
      endHex: "#d47313",
      angleDeg: 90,
      opacity: 0.9,
      blendMode: "normal",
    },
    bevelEmboss: {
      enabled: false,
      depthPx: 4,
      angleDeg: 135,
      highlightOpacity: 0.85,
      shadowOpacity: 0.65,
      style: "inner",
    },
  };
}

export function cloneLayerStyleConfig(config: LayerStyleConfig): LayerStyleConfig {
  return {
    enabled: config.enabled,
    dropShadow: { ...config.dropShadow },
    stroke: { ...config.stroke },
    outerGlow: { ...config.outerGlow },
    colorOverlay: { ...config.colorOverlay },
    gradientOverlay: { ...config.gradientOverlay },
    bevelEmboss: { ...config.bevelEmboss },
  };
}

export function toggleLayerStyleMaster(config: LayerStyleConfig): LayerStyleConfig {
  const next = cloneLayerStyleConfig(config);
  next.enabled = !next.enabled;
  return next;
}

export function toggleLayerStyleEffect(
  config: LayerStyleConfig,
  key: LayerStyleKey,
  enabled?: boolean,
): LayerStyleConfig {
  const next = cloneLayerStyleConfig(config);
  const target = next[key];
  target.enabled = enabled ?? !target.enabled;
  return next;
}

export function updateLayerStyleEffect<K extends LayerStyleKey>(
  config: LayerStyleConfig,
  key: K,
  patch: Partial<LayerStyleConfig[K]>,
): LayerStyleConfig {
  const next = cloneLayerStyleConfig(config);
  next[key] = { ...next[key], ...patch };
  return next;
}

export function countEnabledLayerStyles(config: LayerStyleConfig): number {
  let count = 0;
  for (const item of LAYER_STYLE_CATALOG) {
    if (config[item.key].enabled) {
      count += 1;
    }
  }
  return count;
}

export function hasActiveLayerStyles(config: LayerStyleConfig): boolean {
  if (!config.enabled) {
    return false;
  }
  return countEnabledLayerStyles(config) > 0;
}

function buildPresetConfig(
  overrides: Partial<{
    dropShadow: Partial<DropShadowStyle>;
    stroke: Partial<StrokeStyle>;
    outerGlow: Partial<OuterGlowStyle>;
    colorOverlay: Partial<ColorOverlayStyle>;
    gradientOverlay: Partial<GradientOverlayStyle>;
    bevelEmboss: Partial<BevelEmbossStyle>;
  }>,
): LayerStyleConfig {
  const base = createDefaultLayerStyleConfig();
  return {
    enabled: true,
    dropShadow: { ...base.dropShadow, ...overrides.dropShadow },
    stroke: { ...base.stroke, ...overrides.stroke },
    outerGlow: { ...base.outerGlow, ...overrides.outerGlow },
    colorOverlay: { ...base.colorOverlay, ...overrides.colorOverlay },
    gradientOverlay: { ...base.gradientOverlay, ...overrides.gradientOverlay },
    bevelEmboss: { ...base.bevelEmboss, ...overrides.bevelEmboss },
  };
}

export const LAYER_STYLE_PRESETS: readonly LayerStylePreset[] = [
  {
    id: "youtube-punch-title",
    label: "YouTube サムネ強縁取り＋影",
    englishLabel: "YouTube Punch Title",
    description: "くっきりした太い白縁取りと濃い黒シャドウで文字・切り抜きを強く浮かせます",
    config: buildPresetConfig({
      stroke: {
        enabled: true,
        colorHex: "#ffffff",
        opacity: 1,
        sizePx: 6,
        position: "outside",
      },
      dropShadow: {
        enabled: true,
        colorHex: "#000000",
        opacity: 0.92,
        angleDeg: 135,
        distancePx: 7,
        spreadPct: 35,
        blurPx: 8,
      },
    }),
  },
  {
    id: "neon-cyber-glow",
    label: "ネオン光彩",
    englishLabel: "Neon Cyber Glow",
    description: "シアン発光ハロー・マゼンタ縁取り・内側ベベルでサイバーネオン調に仕上げます",
    config: buildPresetConfig({
      outerGlow: {
        enabled: true,
        colorHex: "#00f0ff",
        opacity: 0.95,
        spreadPct: 22,
        blurPx: 14,
      },
      stroke: {
        enabled: true,
        colorHex: "#ff2ee6",
        opacity: 0.88,
        sizePx: 2,
        position: "outside",
      },
      bevelEmboss: {
        enabled: true,
        depthPx: 3,
        angleDeg: 120,
        highlightOpacity: 0.92,
        shadowOpacity: 0.48,
        style: "inner",
      },
    }),
  },
  {
    id: "gold-metallic-emboss",
    label: "ゴールド立体文字",
    englishLabel: "Gold Metallic Emboss",
    description: "温かみのある金グラデーションと硬質なベベル＆ソフトシャドウで金属調にします",
    config: buildPresetConfig({
      gradientOverlay: {
        enabled: true,
        startHex: "#fff2a6",
        endHex: "#b86b11",
        angleDeg: 90,
        opacity: 0.96,
        blendMode: "normal",
      },
      bevelEmboss: {
        enabled: true,
        depthPx: 4,
        angleDeg: 125,
        highlightOpacity: 0.92,
        shadowOpacity: 0.72,
        style: "inner",
      },
      stroke: {
        enabled: true,
        colorHex: "#5c3305",
        opacity: 0.85,
        sizePx: 2,
        position: "outside",
      },
      dropShadow: {
        enabled: true,
        colorHex: "#1c1003",
        opacity: 0.72,
        angleDeg: 130,
        distancePx: 5,
        spreadPct: 12,
        blurPx: 9,
      },
    }),
  },
  {
    id: "sticker-cutout",
    label: "ステッカー白フチ",
    englishLabel: "Sticker Cutout",
    description: "切り抜き素材に均一な白ステッカーフチと柔らかな浮遊シャドウを付けます",
    config: buildPresetConfig({
      stroke: {
        enabled: true,
        colorHex: "#ffffff",
        opacity: 1,
        sizePx: 8,
        position: "outside",
      },
      dropShadow: {
        enabled: true,
        colorHex: "#000000",
        opacity: 0.46,
        angleDeg: 115,
        distancePx: 6,
        spreadPct: 5,
        blurPx: 10,
      },
    }),
  },
  {
    id: "editorial-soft-shadow",
    label: "上品ソフトシャドウ",
    englishLabel: "Editorial Soft Shadow",
    description: "バナーや記事アイキャッチ向けの控えめで上品なソフトドロップシャドウです",
    config: buildPresetConfig({
      dropShadow: {
        enabled: true,
        colorHex: "#0f141e",
        opacity: 0.38,
        angleDeg: 120,
        distancePx: 8,
        spreadPct: 0,
        blurPx: 16,
      },
    }),
  },
];

export function getLayerStylePresetById(id: LayerStylePresetId): LayerStylePreset | undefined {
  return LAYER_STYLE_PRESETS.find((preset) => preset.id === id);
}

export function applyLayerStylePreset(id: LayerStylePresetId): LayerStyleConfig {
  const preset = getLayerStylePresetById(id);
  if (!preset) {
    return createDefaultLayerStyleConfig();
  }
  return cloneLayerStyleConfig(preset.config);
}

export function isMatchingLayerStylePreset(
  config: LayerStyleConfig,
  presetId: LayerStylePresetId,
): boolean {
  const preset = getLayerStylePresetById(presetId);
  if (!preset) return false;
  return JSON.stringify(config) === JSON.stringify(preset.config);
}

// ---------------------------------------------------------------------------
// Color, Lighting & Blend Math
// ---------------------------------------------------------------------------

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function clampRange(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

export function parseHexRgb(hex: string): [number, number, number] {
  const cleaned = hex.trim().replace(/^#/, "");
  if (cleaned.length === 3) {
    const r = Number.parseInt(cleaned[0] + cleaned[0], 16);
    const g = Number.parseInt(cleaned[1] + cleaned[1], 16);
    const b = Number.parseInt(cleaned[2] + cleaned[2], 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
      return [r / 255, g / 255, b / 255];
    }
  } else if (cleaned.length >= 6) {
    const r = Number.parseInt(cleaned.slice(0, 2), 16);
    const g = Number.parseInt(cleaned.slice(2, 4), 16);
    const b = Number.parseInt(cleaned.slice(4, 6), 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
      return [r / 255, g / 255, b / 255];
    }
  }
  return [0, 0, 0];
}

function hexToRgbaCss(hex: string, opacity: number): string {
  const [r, g, b] = parseHexRgb(hex);
  const a = clamp01(opacity);
  return `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${Number(a.toFixed(3))})`;
}

/**
 * Computes light vector (pointing toward the light source in screen space where +X is right, +Y is down)
 * and cast shadow offset for a Photoshop-compatible lighting angle.
 */
function computeLightingVectors(angleDeg: number): {
  lightX: number;
  lightY: number;
  shadowDirX: number;
  shadowDirY: number;
} {
  const rad = (angleDeg * Math.PI) / 180;
  const lightX = Math.cos(rad);
  const lightY = -Math.sin(rad);
  return {
    lightX,
    lightY,
    shadowDirX: -lightX,
    shadowDirY: -lightY,
  };
}

function blendChannel(base: number, top: number, mode: LayerStyleBlendMode): number {
  switch (mode) {
    case "multiply":
      return base * top;
    case "screen":
      return 1 - (1 - base) * (1 - top);
    case "overlay":
      return base < 0.5 ? 2 * base * top : 1 - 2 * (1 - base) * (1 - top);
    default:
      return top;
  }
}

function blendRgbWithMode(
  baseR: number,
  baseG: number,
  baseB: number,
  topR: number,
  topG: number,
  topB: number,
  opacity: number,
  mode: LayerStyleBlendMode,
): [number, number, number] {
  const op = clamp01(opacity);
  if (op <= 0) {
    return [baseR, baseG, baseB];
  }
  const br = blendChannel(baseR, topR, mode);
  const bg = blendChannel(baseG, topG, mode);
  const bb = blendChannel(baseB, topB, mode);
  return [baseR + (br - baseR) * op, baseG + (bg - baseG) * op, baseB + (bb - baseB) * op];
}

// ---------------------------------------------------------------------------
// 2D Euclidean Distance Transform (Felzenszwalb & Huttenlocher, exact O(W*H))
// ---------------------------------------------------------------------------

const EDT_INF = 1e12;

function edt1d(f: Float32Array, n: number, d: Float32Array, v: Int32Array, z: Float32Array): void {
  let k = 0;
  v[0] = 0;
  z[0] = -1e20;
  z[1] = 1e20;

  for (let q = 1; q < n; q += 1) {
    let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k -= 1;
      s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k += 1;
    v[k] = q;
    z[k] = s;
    z[k + 1] = 1e20;
  }

  k = 0;
  for (let q = 0; q < n; q += 1) {
    while (z[k + 1] < q) {
      k += 1;
    }
    const diff = q - v[k];
    d[q] = diff * diff + f[v[k]];
  }
}

/**
 * Computes exact Euclidean distance from every pixel to the nearest pixel where `predicate(alpha)` is true.
 */
function computeEuclideanDistanceField(
  alpha: Float32Array,
  width: number,
  height: number,
  targetInside: boolean,
): Float32Array {
  const total = width * height;
  const grid = new Float32Array(total);
  let hasAnyTarget = false;

  for (let i = 0; i < total; i += 1) {
    const isInside = alpha[i] >= 0.5;
    if (isInside === targetInside) {
      grid[i] = 0;
      hasAnyTarget = true;
    } else {
      grid[i] = EDT_INF;
    }
  }

  if (!hasAnyTarget) {
    const fallback = new Float32Array(total);
    fallback.fill(1e6);
    return fallback;
  }

  const maxDim = Math.max(width, height);
  const f = new Float32Array(maxDim);
  const d = new Float32Array(maxDim);
  const v = new Int32Array(maxDim);
  const z = new Float32Array(maxDim + 1);

  // Columns
  for (let x = 0; x < width; x += 1) {
    for (let y = 0; y < height; y += 1) {
      f[y] = grid[y * width + x];
    }
    edt1d(f, height, d, v, z);
    for (let y = 0; y < height; y += 1) {
      grid[y * width + x] = d[y];
    }
  }

  // Rows
  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * width;
    for (let x = 0; x < width; x += 1) {
      f[x] = grid[rowOffset + x];
    }
    edt1d(f, width, d, v, z);
    for (let x = 0; x < width; x += 1) {
      grid[rowOffset + x] = Math.sqrt(Math.max(0, d[x]));
    }
  }

  return grid;
}

// ---------------------------------------------------------------------------
// Separable 3-Pass Box Blur (Zero-Padded Alpha Gaussian Approximation, O(W*H))
// ---------------------------------------------------------------------------

function boxBlurHorizontalZeroPad(
  src: Float32Array,
  dst: Float32Array,
  width: number,
  height: number,
  radius: number,
): void {
  const windowSize = radius * 2 + 1;
  const invWindow = 1 / windowSize;

  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    let sum = 0;
    for (let dx = -radius; dx <= radius; dx += 1) {
      if (dx >= 0 && dx < width) {
        sum += src[row + dx];
      }
    }
    dst[row] = sum * invWindow;

    for (let x = 1; x < width; x += 1) {
      const leaving = x - radius - 1;
      const entering = x + radius;
      if (leaving >= 0 && leaving < width) {
        sum -= src[row + leaving];
      }
      if (entering >= 0 && entering < width) {
        sum += src[row + entering];
      }
      dst[row + x] = sum * invWindow;
    }
  }
}

function boxBlurVerticalZeroPad(
  src: Float32Array,
  dst: Float32Array,
  width: number,
  height: number,
  radius: number,
): void {
  const windowSize = radius * 2 + 1;
  const invWindow = 1 / windowSize;

  for (let x = 0; x < width; x += 1) {
    let sum = 0;
    for (let dy = -radius; dy <= radius; dy += 1) {
      if (dy >= 0 && dy < height) {
        sum += src[dy * width + x];
      }
    }
    dst[x] = sum * invWindow;

    for (let y = 1; y < height; y += 1) {
      const leaving = y - radius - 1;
      const entering = y + radius;
      if (leaving >= 0 && leaving < height) {
        sum -= src[leaving * width + x];
      }
      if (entering >= 0 && entering < height) {
        sum += src[entering * width + x];
      }
      dst[y * width + x] = sum * invWindow;
    }
  }
}

function blurAlphaField(
  src: Float32Array,
  width: number,
  height: number,
  blurPx: number,
): Float32Array {
  const clampedBlur = clampRange(blurPx, 0, 128);
  if (clampedBlur < 0.25) {
    return new Float32Array(src);
  }
  const sigma = Math.max(0.5, clampedBlur * 0.5);
  const wIdeal = Math.sqrt((12 * sigma * sigma) / 3 + 1);
  let wl = Math.floor(wIdeal);
  if (wl % 2 === 0) wl -= 1;
  wl = Math.max(1, wl);
  const wu = wl + 2;
  const mIdeal = (12 * sigma * sigma - 3 * wl * wl - 12 * wl - 9) / (-4 * wl - 4);
  const m = Math.round(mIdeal);

  const current = new Float32Array(src);
  const scratch = new Float32Array(width * height);

  for (let pass = 0; pass < 3; pass += 1) {
    const boxWidth = pass < m ? wl : wu;
    const radius = Math.max(1, Math.floor((boxWidth - 1) / 2));
    boxBlurHorizontalZeroPad(current, scratch, width, height, radius);
    boxBlurVerticalZeroPad(scratch, current, width, height, radius);
  }

  return current;
}

function shiftAlphaBilinear(
  src: Float32Array,
  width: number,
  height: number,
  dx: number,
  dy: number,
): Float32Array {
  if (Math.abs(dx) < 1e-4 && Math.abs(dy) < 1e-4) {
    return new Float32Array(src);
  }
  const out = new Float32Array(width * height);
  for (let y = 0; y < height; y += 1) {
    const sy = y - dy;
    const y0 = Math.floor(sy);
    const y1 = y0 + 1;
    const fy = sy - y0;
    const rowOut = y * width;

    for (let x = 0; x < width; x += 1) {
      const sx = x - dx;
      const x0 = Math.floor(sx);
      const x1 = x0 + 1;
      const fx = sx - x0;

      const a00 = x0 >= 0 && x0 < width && y0 >= 0 && y0 < height ? src[y0 * width + x0] : 0;
      const a10 = x1 >= 0 && x1 < width && y0 >= 0 && y0 < height ? src[y0 * width + x1] : 0;
      const a01 = x0 >= 0 && x0 < width && y1 >= 0 && y1 < height ? src[y1 * width + x0] : 0;
      const a11 = x1 >= 0 && x1 < width && y1 >= 0 && y1 < height ? src[y1 * width + x1] : 0;

      const top = a00 + (a10 - a00) * fx;
      const bottom = a01 + (a11 - a01) * fx;
      out[rowOut + x] = top + (bottom - top) * fy;
    }
  }
  return out;
}

function compositeSourceOverPremul(
  canvasPremul: Float32Array,
  pixelIndex: number,
  sr: number,
  sg: number,
  sb: number,
  sa: number,
): void {
  if (sa <= 1e-6) return;
  const idx = pixelIndex * 4;
  const invSa = 1 - sa;
  canvasPremul[idx] = sr * sa + canvasPremul[idx] * invSa;
  canvasPremul[idx + 1] = sg * sa + canvasPremul[idx + 1] * invSa;
  canvasPremul[idx + 2] = sb * sa + canvasPremul[idx + 2] * invSa;
  canvasPremul[idx + 3] = sa + canvasPremul[idx + 3] * invSa;
}

function applySpreadChoke(alpha: number, spreadPct: number): number {
  const spread = clampRange(spreadPct, 0, 100) / 100;
  if (spread <= 0 || alpha <= 0) return alpha;
  const denom = Math.max(0.06, 1 - spread * 0.92);
  return clamp01(alpha / denom);
}

// ---------------------------------------------------------------------------
// Main Non-Destructive RGBA8 Pixel Compositor
// ---------------------------------------------------------------------------

/**
 * Applies Photoshop-style non-destructive layer styles (`fx`) to an RGBA8 pixel buffer.
 *
 * - Never mutates `srcRgba`.
 * - When `config.enabled === false` or all 6 sub-styles are disabled, returns an exact
 *   byte-for-byte copy of `srcRgba`.
 */
export function applyLayerStylesToRgbaBuffer(
  srcRgba: Uint8ClampedArray,
  width: number,
  height: number,
  config: LayerStyleConfig,
): Uint8ClampedArray {
  if (width <= 0 || height <= 0 || srcRgba.length < width * height * 4) {
    return new Uint8ClampedArray(srcRgba);
  }
  if (!hasActiveLayerStyles(config)) {
    return new Uint8ClampedArray(srcRgba);
  }

  const total = width * height;
  const srcAlpha = new Float32Array(total);
  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;

  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      const i = row + x;
      const a = srcRgba[i * 4 + 3] / 255;
      srcAlpha[i] = a;
      if (a > 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  // Empty transparent buffer: nothing to style
  if (maxX < minX || maxY < minY) {
    return new Uint8ClampedArray(srcRgba);
  }

  // Compute exact Euclidean distance fields only when stroke, bevel, or spread needs them
  const needsOutsideDist =
    (config.stroke.enabled &&
      (config.stroke.position === "outside" || config.stroke.position === "center")) ||
    (config.bevelEmboss.enabled &&
      (config.bevelEmboss.style === "outer" || config.bevelEmboss.style === "emboss")) ||
    (config.outerGlow.enabled && config.outerGlow.spreadPct > 0);

  const needsInsideDist =
    (config.stroke.enabled &&
      (config.stroke.position === "inside" || config.stroke.position === "center")) ||
    config.bevelEmboss.enabled;

  const distToInside = needsOutsideDist
    ? computeEuclideanDistanceField(srcAlpha, width, height, true)
    : null;
  const distToOutside = needsInsideDist
    ? computeEuclideanDistanceField(srcAlpha, width, height, false)
    : null;

  // Premultiplied float RGBA canvas for accurate back-to-front compositing
  const canvasPremul = new Float32Array(total * 4);

  // -------------------------------------------------------------------------
  // 1. Drop Shadow (behind everything)
  // -------------------------------------------------------------------------
  if (config.dropShadow.enabled && clamp01(config.dropShadow.opacity) > 0) {
    const ds = config.dropShadow;
    const [sr, sg, sb] = parseHexRgb(ds.colorHex);
    const opacity = clamp01(ds.opacity);
    const { shadowDirX, shadowDirY } = computeLightingVectors(ds.angleDeg);
    const dist = clampRange(ds.distancePx, 0, 128);
    const shifted = shiftAlphaBilinear(
      srcAlpha,
      width,
      height,
      shadowDirX * dist,
      shadowDirY * dist,
    );
    const blurred = blurAlphaField(shifted, width, height, ds.blurPx);

    for (let i = 0; i < total; i += 1) {
      const choked = applySpreadChoke(blurred[i], ds.spreadPct);
      const sa = choked * opacity;
      if (sa > 0) {
        compositeSourceOverPremul(canvasPremul, i, sr, sg, sb, sa);
      }
    }
  }

  // -------------------------------------------------------------------------
  // 2. Outer Glow (behind layer fill & outside stroke)
  // -------------------------------------------------------------------------
  if (config.outerGlow.enabled && clamp01(config.outerGlow.opacity) > 0) {
    const og = config.outerGlow;
    const [gr, gg, gb] = parseHexRgb(og.colorHex);
    const opacity = clamp01(og.opacity);
    const blurRadius = Math.max(1, clampRange(og.blurPx, 0, 128));
    let glowSeed = srcAlpha;

    if (og.spreadPct > 0 && distToInside) {
      const expandRadius =
        (clampRange(og.spreadPct, 0, 100) / 100) * Math.max(1, blurRadius * 0.45);
      glowSeed = new Float32Array(total);
      for (let i = 0; i < total; i += 1) {
        glowSeed[i] = Math.max(srcAlpha[i], clamp01(expandRadius + 0.5 - distToInside[i]));
      }
    }

    const blurredGlow = blurAlphaField(glowSeed, width, height, blurRadius);
    for (let i = 0; i < total; i += 1) {
      const choked = applySpreadChoke(blurredGlow[i], og.spreadPct * 0.75);
      const outerMask = clamp01(choked * (1 - srcAlpha[i] * 0.85));
      const ga = outerMask * opacity;
      if (ga > 0) {
        compositeSourceOverPremul(canvasPremul, i, gr, gg, gb, ga);
      }
    }
  }

  // -------------------------------------------------------------------------
  // 3. Outside Stroke (behind layer fill so seam stays crisp)
  // -------------------------------------------------------------------------
  if (
    config.stroke.enabled &&
    config.stroke.position === "outside" &&
    clamp01(config.stroke.opacity) > 0 &&
    distToInside
  ) {
    const st = config.stroke;
    const [strR, strG, strB] = parseHexRgb(st.colorHex);
    const opacity = clamp01(st.opacity);
    const radius = clampRange(st.sizePx, 0.5, 64);

    for (let i = 0; i < total; i += 1) {
      const dilated = clamp01(radius + 0.5 - distToInside[i]);
      const mask = Math.max(0, dilated - srcAlpha[i]);
      const sa = mask * opacity;
      if (sa > 0) {
        compositeSourceOverPremul(canvasPremul, i, strR, strG, strB, sa);
      }
    }
  }

  // -------------------------------------------------------------------------
  // 4. Layer Fill + Color Overlay + Gradient Overlay
  // -------------------------------------------------------------------------
  const colorOverlayActive =
    config.colorOverlay.enabled && clamp01(config.colorOverlay.opacity) > 0;
  const colorOverlayRgb = colorOverlayActive
    ? parseHexRgb(config.colorOverlay.colorHex)
    : ([0, 0, 0] as [number, number, number]);

  const gradientOverlayActive =
    config.gradientOverlay.enabled && clamp01(config.gradientOverlay.opacity) > 0;
  const gradStartRgb = gradientOverlayActive
    ? parseHexRgb(config.gradientOverlay.startHex)
    : ([0, 0, 0] as [number, number, number]);
  const gradEndRgb = gradientOverlayActive
    ? parseHexRgb(config.gradientOverlay.endHex)
    : ([0, 0, 0] as [number, number, number]);

  const gradRad = (config.gradientOverlay.angleDeg * Math.PI) / 180;
  // Angle 90 deg -> top-to-bottom (0, +1); 0 deg -> left-to-right (+1, 0)
  const gradDirX = Math.cos(gradRad);
  const gradDirY = Math.sin(gradRad);
  const bboxW = Math.max(1, maxX - minX);
  const bboxH = Math.max(1, maxY - minY);
  const halfSpan = Math.max(0.5, (Math.abs(gradDirX) + Math.abs(gradDirY)) * 0.5);

  for (let y = minY; y <= maxY; y += 1) {
    const row = y * width;
    const ny = (y - minY) / bboxH - 0.5;
    for (let x = minX; x <= maxX; x += 1) {
      const i = row + x;
      const a = srcAlpha[i];
      if (a <= 0) continue;

      const idx = i * 4;
      let r = srcRgba[idx] / 255;
      let g = srcRgba[idx + 1] / 255;
      let b = srcRgba[idx + 2] / 255;

      if (colorOverlayActive) {
        [r, g, b] = blendRgbWithMode(
          r,
          g,
          b,
          colorOverlayRgb[0],
          colorOverlayRgb[1],
          colorOverlayRgb[2],
          config.colorOverlay.opacity,
          config.colorOverlay.blendMode,
        );
      }

      if (gradientOverlayActive) {
        const nx = (x - minX) / bboxW - 0.5;
        const proj = nx * gradDirX + ny * gradDirY;
        const t = clamp01(0.5 + proj / (2 * halfSpan));
        const gr = gradStartRgb[0] + (gradEndRgb[0] - gradStartRgb[0]) * t;
        const gg = gradStartRgb[1] + (gradEndRgb[1] - gradStartRgb[1]) * t;
        const gb = gradStartRgb[2] + (gradEndRgb[2] - gradStartRgb[2]) * t;
        [r, g, b] = blendRgbWithMode(
          r,
          g,
          b,
          gr,
          gg,
          gb,
          config.gradientOverlay.opacity,
          config.gradientOverlay.blendMode,
        );
      }

      compositeSourceOverPremul(canvasPremul, i, r, g, b, a);
    }
  }

  // -------------------------------------------------------------------------
  // 5. Bevel & Emboss (SDF height map + Sobel directional lighting)
  // -------------------------------------------------------------------------
  if (
    config.bevelEmboss.enabled &&
    (clamp01(config.bevelEmboss.highlightOpacity) > 0 ||
      clamp01(config.bevelEmboss.shadowOpacity) > 0) &&
    distToOutside
  ) {
    const bv = config.bevelEmboss;
    const depth = clampRange(bv.depthPx, 1, 48);
    const hlOpacity = clamp01(bv.highlightOpacity);
    const shOpacity = clamp01(bv.shadowOpacity);
    const { lightX, lightY } = computeLightingVectors(bv.angleDeg);

    const heightField = new Float32Array(total);
    for (let i = 0; i < total; i += 1) {
      const isInside = srcAlpha[i] >= 0.5;
      const sdf = isInside
        ? Math.max(0, distToOutside[i] - 0.5)
        : distToInside
          ? -Math.max(0, distToInside[i] - 0.5)
          : -depth - 1;

      if (bv.style === "inner") {
        heightField[i] = isInside ? clamp01(sdf / depth) : 0;
      } else if (bv.style === "outer") {
        heightField[i] = isInside ? 1 : clamp01(1 + sdf / depth);
      } else {
        // emboss spans [-depth, +depth] across the boundary
        heightField[i] = clamp01(0.5 + sdf / (2 * depth));
      }
    }

    for (let y = 0; y < height; y += 1) {
      const ym1 = Math.max(0, y - 1);
      const yp1 = Math.min(height - 1, y + 1);
      for (let x = 0; x < width; x += 1) {
        const xm1 = Math.max(0, x - 1);
        const xp1 = Math.min(width - 1, x + 1);
        const i = y * width + x;

        const a = srcAlpha[i];
        let bevelMask = 0;
        if (bv.style === "inner") {
          bevelMask = a;
        } else if (bv.style === "outer") {
          const outerCoverage = distToInside ? clamp01(depth + 0.5 - distToInside[i]) : 0;
          bevelMask = Math.max(0, outerCoverage - a);
        } else {
          const outerCoverage = distToInside ? clamp01(depth + 0.5 - distToInside[i]) : 0;
          bevelMask = Math.max(a, outerCoverage);
        }

        if (bevelMask <= 1e-4) continue;

        const hTL = heightField[ym1 * width + xm1];
        const hT = heightField[ym1 * width + x];
        const hTR = heightField[ym1 * width + xp1];
        const hL = heightField[y * width + xm1];
        const hR = heightField[y * width + xp1];
        const hBL = heightField[yp1 * width + xm1];
        const hB = heightField[yp1 * width + x];
        const hBR = heightField[yp1 * width + xp1];

        const gx = hTR + 2 * hR + hBR - (hTL + 2 * hL + hBL);
        const gy = hBL + 2 * hB + hBR - (hTL + 2 * hT + hTR);

        // Downhill outward-facing normal
        const nx = -gx;
        const ny = -gy;
        const slopeMag = Math.hypot(nx, ny);
        if (slopeMag <= 1e-4) continue;

        const slopeStrength = Math.min(1, slopeMag * 0.45);
        const dot = (nx * lightX + ny * lightY) / slopeMag;
        const lit = dot * slopeStrength;

        if (lit > 0 && hlOpacity > 0) {
          compositeSourceOverPremul(canvasPremul, i, 1, 1, 1, clamp01(lit * hlOpacity * bevelMask));
        } else if (lit < 0 && shOpacity > 0) {
          compositeSourceOverPremul(
            canvasPremul,
            i,
            0,
            0,
            0,
            clamp01(-lit * shOpacity * bevelMask),
          );
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // 6. Center / Inside Stroke (above layer fill)
  // -------------------------------------------------------------------------
  if (
    config.stroke.enabled &&
    (config.stroke.position === "center" || config.stroke.position === "inside") &&
    clamp01(config.stroke.opacity) > 0 &&
    distToOutside
  ) {
    const st = config.stroke;
    const [strR, strG, strB] = parseHexRgb(st.colorHex);
    const opacity = clamp01(st.opacity);
    const size = clampRange(st.sizePx, 0.5, 64);

    if (st.position === "inside") {
      for (let i = 0; i < total; i += 1) {
        const a = srcAlpha[i];
        if (a <= 0) continue;
        const mask = clamp01(size + 0.5 - distToOutside[i]) * a;
        const sa = mask * opacity;
        if (sa > 0) {
          compositeSourceOverPremul(canvasPremul, i, strR, strG, strB, sa);
        }
      }
    } else if (distToInside) {
      // Center stroke straddles boundary evenly (+/- size/2)
      const half = size * 0.5;
      for (let i = 0; i < total; i += 1) {
        const isInside = srcAlpha[i] >= 0.5;
        const distToEdge = isInside
          ? Math.max(0, distToOutside[i] - 0.5)
          : Math.max(0, distToInside[i] - 0.5);
        const mask = clamp01(half + 0.5 - distToEdge);
        const sa = mask * opacity;
        if (sa > 0) {
          compositeSourceOverPremul(canvasPremul, i, strR, strG, strB, sa);
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Unpremultiply float canvas back to straight RGBA8
  // -------------------------------------------------------------------------
  const output = new Uint8ClampedArray(srcRgba.length);
  for (let i = 0; i < total; i += 1) {
    const idx = i * 4;
    const a = clamp01(canvasPremul[idx + 3]);
    if (a <= 1e-6) {
      output[idx] = 0;
      output[idx + 1] = 0;
      output[idx + 2] = 0;
      output[idx + 3] = 0;
    } else {
      output[idx] = Math.round(clamp01(canvasPremul[idx] / a) * 255);
      output[idx + 1] = Math.round(clamp01(canvasPremul[idx + 1] / a) * 255);
      output[idx + 2] = Math.round(clamp01(canvasPremul[idx + 2] / a) * 255);
      output[idx + 3] = Math.round(a * 255);
    }
  }

  return output;
}

// ---------------------------------------------------------------------------
// Live CSS Preview Serialization (for Miniature Preview Badge)
// ---------------------------------------------------------------------------

/**
 * Serializes a `LayerStyleConfig` into CSS properties suitable for a live miniature preview badge.
 */
export function serializeLayerStyleCssPreview(config: LayerStyleConfig): LayerStyleCssPreview {
  if (!hasActiveLayerStyles(config)) {
    return {
      filter: "none",
      textShadow: "none",
      boxShadow: "none",
      backgroundImage: "none",
      backgroundColor: "#e6e8ec",
      borderColor: "transparent",
      borderWidthPx: 0,
      activeLabels: [],
    };
  }

  const filters: string[] = [];
  const textShadows: string[] = [];
  const boxShadows: string[] = [];
  const activeLabels: string[] = [];

  if (config.dropShadow.enabled) {
    const ds = config.dropShadow;
    const { shadowDirX, shadowDirY } = computeLightingVectors(ds.angleDeg);
    const dx = Math.round(shadowDirX * ds.distancePx * 10) / 10;
    const dy = Math.round(shadowDirY * ds.distancePx * 10) / 10;
    const blur = Math.max(0, Math.round(ds.blurPx * 0.65));
    const color = hexToRgbaCss(ds.colorHex, ds.opacity);
    filters.push(`drop-shadow(${dx}px ${dy}px ${blur}px ${color})`);
    textShadows.push(`${dx}px ${dy}px ${blur}px ${color}`);
    boxShadows.push(`${dx}px ${dy}px ${blur}px ${color}`);
    activeLabels.push("ドロップシャドウ");
  }

  if (config.outerGlow.enabled) {
    const og = config.outerGlow;
    const blur = Math.max(2, Math.round(og.blurPx * 0.75));
    const spread = Math.round((og.spreadPct / 100) * 4);
    const color = hexToRgbaCss(og.colorHex, og.opacity);
    filters.push(`drop-shadow(0px 0px ${blur}px ${color})`);
    textShadows.push(`0px 0px ${blur}px ${color}`);
    boxShadows.push(`0px 0px ${blur}px ${spread}px ${color}`);
    activeLabels.push("光彩（外側）");
  }

  let borderColor = "transparent";
  let borderWidthPx = 0;
  if (config.stroke.enabled) {
    const st = config.stroke;
    borderColor = hexToRgbaCss(st.colorHex, st.opacity);
    borderWidthPx = Math.max(1, Math.min(8, Math.round(st.sizePx * 0.65)));
    if (st.position === "inside") {
      boxShadows.push(`inset 0 0 0 ${borderWidthPx}px ${borderColor}`);
    } else {
      boxShadows.push(`0 0 0 ${borderWidthPx}px ${borderColor}`);
    }
    activeLabels.push("境界線");
  }

  if (config.bevelEmboss.enabled) {
    const bv = config.bevelEmboss;
    const { lightX, lightY } = computeLightingVectors(bv.angleDeg);
    const depth = Math.max(1, Math.min(4, Math.round(bv.depthPx * 0.6)));
    const hx = Math.round(lightX * depth);
    const hy = Math.round(lightY * depth);
    const hl = `rgba(255, 255, 255, ${Number(clamp01(bv.highlightOpacity * 0.85).toFixed(2))})`;
    const sh = `rgba(0, 0, 0, ${Number(clamp01(bv.shadowOpacity * 0.85).toFixed(2))})`;
    boxShadows.push(`inset ${-hx}px ${-hy}px ${depth}px ${hl}`);
    boxShadows.push(`inset ${hx}px ${hy}px ${depth}px ${sh}`);
    textShadows.push(`${hx}px ${hy}px 1px ${hl}`);
    textShadows.push(`${-hx}px ${-hy}px 1px ${sh}`);
    activeLabels.push("ベベル");
  }

  let backgroundColor = "#e6e8ec";
  let backgroundImage = "none";

  if (config.colorOverlay.enabled) {
    backgroundColor = hexToRgbaCss(config.colorOverlay.colorHex, config.colorOverlay.opacity);
    activeLabels.push("カラー");
  }

  if (config.gradientOverlay.enabled) {
    const gr = config.gradientOverlay;
    // CSS linear-gradient 180deg = top-to-bottom, matching our angleDeg=90 convention
    const cssAngle = Math.round((gr.angleDeg + 90 + 360) % 360);
    const startCss = hexToRgbaCss(gr.startHex, gr.opacity);
    const endCss = hexToRgbaCss(gr.endHex, gr.opacity);
    backgroundImage = `linear-gradient(${cssAngle}deg, ${startCss}, ${endCss})`;
    activeLabels.push("グラデーション");
  }

  return {
    filter: filters.length > 0 ? filters.join(" ") : "none",
    textShadow: textShadows.length > 0 ? textShadows.join(", ") : "none",
    boxShadow: boxShadows.length > 0 ? boxShadows.join(", ") : "none",
    backgroundImage,
    backgroundColor,
    borderColor,
    borderWidthPx,
    activeLabels,
  };
}
