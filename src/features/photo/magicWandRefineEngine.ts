import { hexToRgba, rgbaToHex } from "./selectionGeometry";

export type MagicWandSampleMode = "seed_pixel" | "color_range";

export type MagicWandActionMode = "remove_selected_bg" | "keep_selected_subject";

export type MagicWandPresetId =
  "white_bg_cutout" | "chroma_key_cutout" | "soft_edge_cutout" | "defringe_1px_cutout";

export interface MagicWandConfig {
  enabled: boolean;
  /** Normalized horizontal seed coordinate in [0, 1]. */
  seedX: number;
  /** Normalized vertical seed coordinate in [0, 1]. */
  seedY: number;
  /** Target color hex (#RRGGBB) used in color_range mode and displayed as swatch. */
  targetColorHex: string;
  sampleMode: MagicWandSampleMode;
  /** Color distance tolerance in [0, 255]. */
  tolerance: number;
  /** True = 4-connected flood-fill from seed; false = global color-range selection. */
  contiguous: boolean;
  /** Gaussian feather radius in pixels [0, 30]. */
  featherPx: number;
  /** Morphological dilation (> 0) / erosion (< 0) in pixels [-20, +20]. */
  expandContractPx: number;
  /** Edge contrast S-curve tightening percentage [0, 100]. */
  edgeContrastPct: number;
  invertMask: boolean;
  actionMode: MagicWandActionMode;
}

export interface RefineMaskOptions {
  expandContractPx: number;
  featherPx: number;
  edgeContrastPct: number;
  invertMask: boolean;
}

export interface MagicWandPresetDescriptor {
  readonly id: MagicWandPresetId;
  readonly label: string;
  readonly description: string;
  readonly patch: Readonly<Partial<MagicWandConfig>>;
}

export interface MagicWandCoverageStats {
  selectedPixels: number;
  partialPixels: number;
  totalPixels: number;
  coveragePct: number;
}

export interface MagicWandPreviewSample {
  readonly projectId: string;
  readonly layerId: string | null;
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8ClampedArray;
}

export const MAGIC_WAND_TOLERANCE_MIN = 0;
export const MAGIC_WAND_TOLERANCE_MAX = 255;
export const MAGIC_WAND_FEATHER_MIN = 0;
export const MAGIC_WAND_FEATHER_MAX = 30;
export const MAGIC_WAND_EXPAND_MIN = -20;
export const MAGIC_WAND_EXPAND_MAX = 20;
export const MAGIC_WAND_CONTRAST_MIN = 0;
export const MAGIC_WAND_CONTRAST_MAX = 100;

const INV_SQRT3 = 1 / Math.sqrt(3);

export const MAGIC_WAND_PRESETS: readonly MagicWandPresetDescriptor[] = [
  {
    id: "white_bg_cutout",
    label: "白背景透過",
    description: "白・明灰の連続背景を素早く透過",
    patch: {
      enabled: true,
      targetColorHex: "#FFFFFF",
      sampleMode: "seed_pixel",
      tolerance: 32,
      contiguous: true,
      featherPx: 1,
      expandContractPx: 0,
      edgeContrastPct: 20,
      invertMask: false,
      actionMode: "remove_selected_bg",
    },
  },
  {
    id: "chroma_key_cutout",
    label: "緑・青背景抜き",
    description: "画面全体の近似クロマキー色を広域透過",
    patch: {
      enabled: true,
      targetColorHex: "#00B140",
      sampleMode: "color_range",
      tolerance: 72,
      contiguous: false,
      featherPx: 1.5,
      expandContractPx: 1,
      edgeContrastPct: 35,
      invertMask: false,
      actionMode: "remove_selected_bg",
    },
  },
  {
    id: "soft_edge_cutout",
    label: "ソフト輪郭抜き",
    description: "人物・柔らかい輪郭をフェザー付きで残す",
    patch: {
      enabled: true,
      sampleMode: "seed_pixel",
      tolerance: 42,
      contiguous: true,
      featherPx: 4,
      expandContractPx: 0,
      edgeContrastPct: 10,
      invertMask: false,
      actionMode: "keep_selected_subject",
    },
  },
  {
    id: "defringe_1px_cutout",
    label: "フチ1px詰め",
    description: "背景マスクを1px拡張して白フチを除去",
    patch: {
      enabled: true,
      targetColorHex: "#FFFFFF",
      sampleMode: "seed_pixel",
      tolerance: 36,
      contiguous: true,
      featherPx: 1,
      expandContractPx: 1,
      edgeContrastPct: 45,
      invertMask: false,
      actionMode: "remove_selected_bg",
    },
  },
] as const;

function clampNumber(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

function normalizeHexColor(hex: string, fallback = "#FFFFFF"): string {
  const cleaned = hex.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return `#${cleaned.toUpperCase()}`;
  }
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    const expanded = cleaned[0] + cleaned[0] + cleaned[1] + cleaned[1] + cleaned[2] + cleaned[2];
    return `#${expanded.toUpperCase()}`;
  }
  return fallback;
}

export function createDefaultMagicWandConfig(): MagicWandConfig {
  return {
    enabled: false,
    seedX: 0.02,
    seedY: 0.02,
    targetColorHex: "#FFFFFF",
    sampleMode: "seed_pixel",
    tolerance: 32,
    contiguous: true,
    featherPx: 0,
    expandContractPx: 0,
    edgeContrastPct: 0,
    invertMask: false,
    actionMode: "remove_selected_bg",
  };
}

export function cloneMagicWandConfig(config: MagicWandConfig): MagicWandConfig {
  return { ...config };
}

export function sanitizeMagicWandConfig(config: MagicWandConfig): MagicWandConfig {
  return {
    enabled: Boolean(config.enabled),
    seedX: clampNumber(config.seedX, 0, 1, 0.02),
    seedY: clampNumber(config.seedY, 0, 1, 0.02),
    targetColorHex: normalizeHexColor(config.targetColorHex),
    sampleMode: config.sampleMode === "color_range" ? "color_range" : "seed_pixel",
    tolerance: Math.round(
      clampNumber(config.tolerance, MAGIC_WAND_TOLERANCE_MIN, MAGIC_WAND_TOLERANCE_MAX, 32),
    ),
    contiguous: Boolean(config.contiguous),
    featherPx: Number(
      clampNumber(config.featherPx, MAGIC_WAND_FEATHER_MIN, MAGIC_WAND_FEATHER_MAX, 0).toFixed(1),
    ),
    expandContractPx: Math.round(
      clampNumber(config.expandContractPx, MAGIC_WAND_EXPAND_MIN, MAGIC_WAND_EXPAND_MAX, 0),
    ),
    edgeContrastPct: Math.round(
      clampNumber(config.edgeContrastPct, MAGIC_WAND_CONTRAST_MIN, MAGIC_WAND_CONTRAST_MAX, 0),
    ),
    invertMask: Boolean(config.invertMask),
    actionMode:
      config.actionMode === "keep_selected_subject"
        ? "keep_selected_subject"
        : "remove_selected_bg",
  };
}

export function resetMagicWandConfig(): MagicWandConfig {
  return createDefaultMagicWandConfig();
}

export function applyMagicWandPreset(
  presetId: MagicWandPresetId,
  current?: MagicWandConfig,
): MagicWandConfig {
  const base = current ? sanitizeMagicWandConfig(current) : createDefaultMagicWandConfig();
  const preset = MAGIC_WAND_PRESETS.find((item) => item.id === presetId);
  if (!preset) return base;
  return sanitizeMagicWandConfig({
    ...base,
    ...preset.patch,
  });
}

export function isMatchingMagicWandPreset(
  config: MagicWandConfig,
  presetId: MagicWandPresetId,
): boolean {
  const preset = MAGIC_WAND_PRESETS.find((item) => item.id === presetId);
  if (!preset) return false;
  const safe = sanitizeMagicWandConfig(config);
  for (const [key, expected] of Object.entries(preset.patch)) {
    const typedKey = key as keyof MagicWandConfig;
    if (safe[typedKey] !== expected) {
      return false;
    }
  }
  return true;
}

export function normalizedSeedToPixelCoords(
  seedX: number,
  seedY: number,
  width: number,
  height: number,
): { x: number; y: number } {
  const safeW = Math.max(1, Math.floor(width));
  const safeH = Math.max(1, Math.floor(height));
  const nx = clampNumber(seedX, 0, 1, 0);
  const ny = clampNumber(seedY, 0, 1, 0);
  return {
    x: Math.max(0, Math.min(safeW - 1, Math.round(nx * (safeW - 1)))),
    y: Math.max(0, Math.min(safeH - 1, Math.round(ny * (safeH - 1)))),
  };
}

export function samplePixelHexAtNormalizedCoords(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  seedX: number,
  seedY: number,
): string {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) {
    return "#FFFFFF";
  }
  const { x, y } = normalizedSeedToPixelCoords(seedX, seedY, width, height);
  const idx = (y * width + x) * 4;
  return rgbaToHex(rgba[idx], rgba[idx + 1], rgba[idx + 2]);
}

/**
 * Normalized Euclidean RGB distance scaled to [0, 255], incorporating alpha
 * difference when either pixel is transparent so empty pixels do not bleed
 * into opaque color-matching regions.
 */
function pixelColorDistance(
  r: number,
  g: number,
  b: number,
  a: number,
  refR: number,
  refG: number,
  refB: number,
  refA: number,
): number {
  const dr = r - refR;
  const dg = g - refG;
  const db = b - refB;
  const rgbDist = Math.sqrt(dr * dr + dg * dg + db * db) * INV_SQRT3;
  if (a === refA) {
    return rgbDist;
  }
  const alphaDiff = Math.abs(a - refA);
  return Math.max(rgbDist, alphaDiff);
}

/**
 * Computes a 1-channel selection alpha mask (0..255) of length width * height.
 * - contiguous === true: fast iterative 4-connected BFS flood-fill from (seedX, seedY)
 *   comparing normalized Euclidean RGB distance against tolerance.
 * - contiguous === false (Color Range): evaluates every pixel against the target color
 *   with smooth anti-aliased smoothstep edge falloff around tolerance.
 */
export function computeMagicWandMask(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  config: MagicWandConfig,
): Uint8ClampedArray {
  const safeW = Math.max(0, Math.floor(width));
  const safeH = Math.max(0, Math.floor(height));
  const pixelCount = safeW * safeH;
  const mask = new Uint8ClampedArray(pixelCount);

  if (pixelCount === 0 || rgba.length < pixelCount * 4) {
    return mask;
  }

  const safe = sanitizeMagicWandConfig(config);
  const { x: seedPx, y: seedPy } = normalizedSeedToPixelCoords(
    safe.seedX,
    safe.seedY,
    safeW,
    safeH,
  );
  const seedIndex = seedPy * safeW + seedPx;
  const seedOffset = seedIndex * 4;

  let refR: number;
  let refG: number;
  let refB: number;
  let refA: number;

  if (safe.sampleMode === "seed_pixel") {
    refR = rgba[seedOffset];
    refG = rgba[seedOffset + 1];
    refB = rgba[seedOffset + 2];
    refA = rgba[seedOffset + 3];
  } else {
    const [tr, tg, tb] = hexToRgba(safe.targetColorHex);
    refR = tr;
    refG = tg;
    refB = tb;
    refA = 255;
  }

  const tolerance = safe.tolerance;

  if (safe.contiguous) {
    const seedDist = pixelColorDistance(
      rgba[seedOffset],
      rgba[seedOffset + 1],
      rgba[seedOffset + 2],
      rgba[seedOffset + 3],
      refR,
      refG,
      refB,
      refA,
    );
    if (seedDist > tolerance) {
      return mask;
    }

    const visited = new Uint8Array(pixelCount);
    const queue = new Int32Array(pixelCount);
    let head = 0;
    let tail = 0;

    visited[seedIndex] = 1;
    mask[seedIndex] = 255;
    queue[tail++] = seedIndex;

    while (head < tail) {
      const current = queue[head++];
      const cx = current % safeW;
      const cy = (current - cx) / safeW;

      // 4-connected neighbors: left, right, up, down
      if (cx > 0) {
        const next = current - 1;
        if (visited[next] === 0) {
          visited[next] = 1;
          const off = next * 4;
          if (
            pixelColorDistance(
              rgba[off],
              rgba[off + 1],
              rgba[off + 2],
              rgba[off + 3],
              refR,
              refG,
              refB,
              refA,
            ) <= tolerance
          ) {
            mask[next] = 255;
            queue[tail++] = next;
          }
        }
      }
      if (cx + 1 < safeW) {
        const next = current + 1;
        if (visited[next] === 0) {
          visited[next] = 1;
          const off = next * 4;
          if (
            pixelColorDistance(
              rgba[off],
              rgba[off + 1],
              rgba[off + 2],
              rgba[off + 3],
              refR,
              refG,
              refB,
              refA,
            ) <= tolerance
          ) {
            mask[next] = 255;
            queue[tail++] = next;
          }
        }
      }
      if (cy > 0) {
        const next = current - safeW;
        if (visited[next] === 0) {
          visited[next] = 1;
          const off = next * 4;
          if (
            pixelColorDistance(
              rgba[off],
              rgba[off + 1],
              rgba[off + 2],
              rgba[off + 3],
              refR,
              refG,
              refB,
              refA,
            ) <= tolerance
          ) {
            mask[next] = 255;
            queue[tail++] = next;
          }
        }
      }
      if (cy + 1 < safeH) {
        const next = current + safeW;
        if (visited[next] === 0) {
          visited[next] = 1;
          const off = next * 4;
          if (
            pixelColorDistance(
              rgba[off],
              rgba[off + 1],
              rgba[off + 2],
              rgba[off + 3],
              refR,
              refG,
              refB,
              refA,
            ) <= tolerance
          ) {
            mask[next] = 255;
            queue[tail++] = next;
          }
        }
      }
    }

    return mask;
  }

  // Non-contiguous Color Range mode with smooth anti-aliased edge falloff
  if (tolerance <= 0) {
    for (let i = 0; i < pixelCount; i += 1) {
      const off = i * 4;
      const dist = pixelColorDistance(
        rgba[off],
        rgba[off + 1],
        rgba[off + 2],
        rgba[off + 3],
        refR,
        refG,
        refB,
        refA,
      );
      mask[i] = dist === 0 ? 255 : 0;
    }
    return mask;
  }

  if (tolerance >= MAGIC_WAND_TOLERANCE_MAX) {
    mask.fill(255);
    return mask;
  }

  const falloffHalf = Math.max(1, tolerance * 0.15);
  const innerLimit = Math.max(0, tolerance - falloffHalf);
  const outerLimit = Math.min(MAGIC_WAND_TOLERANCE_MAX, tolerance + falloffHalf);
  const invBand = 1 / Math.max(1e-6, outerLimit - innerLimit);

  for (let i = 0; i < pixelCount; i += 1) {
    const off = i * 4;
    const dist = pixelColorDistance(
      rgba[off],
      rgba[off + 1],
      rgba[off + 2],
      rgba[off + 3],
      refR,
      refG,
      refB,
      refA,
    );

    if (dist <= innerLimit) {
      mask[i] = 255;
    } else if (dist >= outerLimit) {
      mask[i] = 0;
    } else {
      const t = (outerLimit - dist) * invBand;
      const smooth = t * t * (3 - 2 * t);
      mask[i] = Math.round(smooth * 255);
    }
  }

  return mask;
}

/**
 * 1D sliding-window morphological extremum (max for dilation, min for erosion)
 * in O(length) time via monotonic deque, using clamped edge replication so flat
 * regions touching the image border are never artificially shrunk.
 */
function morph1DLine(
  src: Float32Array,
  dst: Float32Array,
  startOffset: number,
  stride: number,
  length: number,
  radius: number,
  isDilation: boolean,
  dequeIdx: Int32Array,
  dequeVal: Float32Array,
): void {
  let head = 0;
  let tail = 0;

  // Prime the deque over [-radius .. radius - 1] with edge clamping
  for (let i = -radius; i < radius; i += 1) {
    const clamped = i < 0 ? 0 : i >= length ? length - 1 : i;
    const val = src[startOffset + clamped * stride];
    while (tail > head && (isDilation ? dequeVal[tail - 1] <= val : dequeVal[tail - 1] >= val)) {
      tail -= 1;
    }
    dequeIdx[tail] = i;
    dequeVal[tail] = val;
    tail += 1;
  }

  for (let x = 0; x < length; x += 1) {
    const enterPos = x + radius;
    const clampedEnter = enterPos >= length ? length - 1 : enterPos;
    const enterVal = src[startOffset + clampedEnter * stride];

    while (
      tail > head &&
      (isDilation ? dequeVal[tail - 1] <= enterVal : dequeVal[tail - 1] >= enterVal)
    ) {
      tail -= 1;
    }
    dequeIdx[tail] = enterPos;
    dequeVal[tail] = enterVal;
    tail += 1;

    const minValid = x - radius;
    while (head < tail && dequeIdx[head] < minValid) {
      head += 1;
    }

    dst[startOffset + x * stride] = dequeVal[head];
  }
}

function applyMorphologicalExpandContract(
  input: Float32Array,
  width: number,
  height: number,
  expandContractPx: number,
): Float32Array {
  const radius = Math.min(MAGIC_WAND_EXPAND_MAX, Math.abs(Math.round(expandContractPx)));
  if (radius <= 0) {
    return input;
  }

  const isDilation = expandContractPx > 0;
  const pixelCount = width * height;
  const temp = new Float32Array(pixelCount);
  const out = new Float32Array(pixelCount);
  const maxDim = Math.max(width, height) + radius * 2 + 2;
  const dequeIdx = new Int32Array(maxDim);
  const dequeVal = new Float32Array(maxDim);

  // Horizontal pass
  for (let y = 0; y < height; y += 1) {
    morph1DLine(input, temp, y * width, 1, width, radius, isDilation, dequeIdx, dequeVal);
  }

  // Vertical pass
  for (let x = 0; x < width; x += 1) {
    morph1DLine(temp, out, x, width, height, radius, isDilation, dequeIdx, dequeVal);
  }

  return out;
}

function buildGaussianKernel1D(featherPx: number): Float32Array {
  const sigma = Math.max(0.45, featherPx * 0.6);
  const radius = Math.max(1, Math.ceil(sigma * 2.5));
  const kernel = new Float32Array(radius * 2 + 1);
  const twoSigmaSq = 2 * sigma * sigma;
  let sum = 0;

  for (let i = -radius; i <= radius; i += 1) {
    const w = Math.exp(-(i * i) / twoSigmaSq);
    kernel[i + radius] = w;
    sum += w;
  }

  for (let i = 0; i < kernel.length; i += 1) {
    kernel[i] /= sum;
  }

  return kernel;
}

function applySeparableGaussianFeather(
  input: Float32Array,
  width: number,
  height: number,
  featherPx: number,
): Float32Array {
  if (featherPx <= 0) {
    return input;
  }

  const kernel = buildGaussianKernel1D(featherPx);
  const radius = (kernel.length - 1) >> 1;
  const pixelCount = width * height;
  const temp = new Float32Array(pixelCount);
  const out = new Float32Array(pixelCount);

  // Horizontal pass with edge clamping
  for (let y = 0; y < height; y += 1) {
    const rowBase = y * width;
    for (let x = 0; x < width; x += 1) {
      let acc = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const sx = x + k < 0 ? 0 : x + k >= width ? width - 1 : x + k;
        acc += input[rowBase + sx] * kernel[k + radius];
      }
      temp[rowBase + x] = acc;
    }
  }

  // Vertical pass with edge clamping
  for (let y = 0; y < height; y += 1) {
    const rowBase = y * width;
    for (let x = 0; x < width; x += 1) {
      let acc = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const sy = y + k < 0 ? 0 : y + k >= height ? height - 1 : y + k;
        acc += temp[sy * width + x] * kernel[k + radius];
      }
      out[rowBase + x] = acc;
    }
  }

  return out;
}

/**
 * Refines a 1-channel selection mask (0..255) through:
 * 1. Morphological dilation (expandContractPx > 0) / erosion (expandContractPx < 0)
 * 2. Separable Gaussian blur (featherPx)
 * 3. Symmetric power S-curve edge contrast tightening (edgeContrastPct)
 * 4. Optional mask inversion (invertMask)
 */
export function refineSelectionMask(
  mask: Uint8ClampedArray,
  width: number,
  height: number,
  options: RefineMaskOptions,
): Uint8ClampedArray {
  const safeW = Math.max(0, Math.floor(width));
  const safeH = Math.max(0, Math.floor(height));
  const pixelCount = safeW * safeH;
  const result = new Uint8ClampedArray(pixelCount);

  if (pixelCount === 0 || mask.length < pixelCount) {
    return result;
  }

  const expandContractPx = Math.round(
    clampNumber(options.expandContractPx, MAGIC_WAND_EXPAND_MIN, MAGIC_WAND_EXPAND_MAX, 0),
  );
  const featherPx = clampNumber(
    options.featherPx,
    MAGIC_WAND_FEATHER_MIN,
    MAGIC_WAND_FEATHER_MAX,
    0,
  );
  const edgeContrastPct = clampNumber(
    options.edgeContrastPct,
    MAGIC_WAND_CONTRAST_MIN,
    MAGIC_WAND_CONTRAST_MAX,
    0,
  );
  const invertMask = Boolean(options.invertMask);

  // Fast path when all refinement ops are inactive
  if (expandContractPx === 0 && featherPx === 0 && edgeContrastPct === 0) {
    if (!invertMask) {
      result.set(mask.subarray(0, pixelCount));
    } else {
      for (let i = 0; i < pixelCount; i += 1) {
        result[i] = 255 - mask[i];
      }
    }
    return result;
  }

  let buffer: Float32Array = new Float32Array(pixelCount);
  for (let i = 0; i < pixelCount; i += 1) {
    buffer[i] = mask[i];
  }

  if (expandContractPx !== 0) {
    buffer = applyMorphologicalExpandContract(buffer, safeW, safeH, expandContractPx);
  }

  if (featherPx > 0) {
    buffer = applySeparableGaussianFeather(buffer, safeW, safeH, featherPx);
  }

  const contrastPower = 1 + (edgeContrastPct / 100) * 7;
  const applyContrast = edgeContrastPct > 0;

  for (let i = 0; i < pixelCount; i += 1) {
    let normalized = Math.max(0, Math.min(1, buffer[i] / 255));
    if (applyContrast && normalized > 0 && normalized < 1) {
      if (normalized <= 0.5) {
        normalized = 0.5 * (2 * normalized) ** contrastPower;
      } else {
        normalized = 1 - 0.5 * (2 * (1 - normalized)) ** contrastPower;
      }
    }
    const byteVal = Math.max(0, Math.min(255, Math.round(normalized * 255)));
    result[i] = invertMask ? 255 - byteVal : byteVal;
  }

  return result;
}

/**
 * Computes both raw and refined selection masks and applies the refined mask
 * non-destructively to output RGBA alpha:
 * - enabled === false -> returns an exact byte-for-byte copy of srcRgba.
 * - actionMode === "remove_selected_bg" -> clears alpha of selected pixels.
 * - actionMode === "keep_selected_subject" -> retains alpha of selected pixels.
 */
export function applyRefinedMaskToRgbaBuffer(
  srcRgba: Uint8ClampedArray,
  width: number,
  height: number,
  config: MagicWandConfig,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(srcRgba);
  const safeW = Math.max(0, Math.floor(width));
  const safeH = Math.max(0, Math.floor(height));
  const pixelCount = safeW * safeH;

  if (!config.enabled || pixelCount === 0 || srcRgba.length < pixelCount * 4) {
    return out;
  }

  const safe = sanitizeMagicWandConfig(config);
  const rawMask = computeMagicWandMask(srcRgba, safeW, safeH, safe);
  const refinedMask = refineSelectionMask(rawMask, safeW, safeH, {
    expandContractPx: safe.expandContractPx,
    featherPx: safe.featherPx,
    edgeContrastPct: safe.edgeContrastPct,
    invertMask: safe.invertMask,
  });

  const removeSelected = safe.actionMode === "remove_selected_bg";

  for (let i = 0; i < pixelCount; i += 1) {
    const m = refinedMask[i];
    const alphaOffset = i * 4 + 3;
    const srcAlpha = srcRgba[alphaOffset];
    const keepRatio = removeSelected ? (255 - m) / 255 : m / 255;
    out[alphaOffset] = Math.round(srcAlpha * keepRatio);
  }

  return out;
}

export function computeMaskCoverageStats(mask: Uint8ClampedArray): MagicWandCoverageStats {
  const totalPixels = mask.length;
  if (totalPixels === 0) {
    return {
      selectedPixels: 0,
      partialPixels: 0,
      totalPixels: 0,
      coveragePct: 0,
    };
  }

  let selectedPixels = 0;
  let partialPixels = 0;
  let weightSum = 0;

  for (let i = 0; i < totalPixels; i += 1) {
    const v = mask[i];
    weightSum += v / 255;
    if (v >= 128) {
      selectedPixels += 1;
    }
    if (v > 0 && v < 255) {
      partialPixels += 1;
    }
  }

  return {
    selectedPixels,
    partialPixels,
    totalPixels,
    coveragePct: Number(((weightSum / totalPixels) * 100).toFixed(1)),
  };
}
