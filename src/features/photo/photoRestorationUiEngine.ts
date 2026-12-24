export const PHOTO_RESTORATION_FORMAT = "shitateya.photoRestorationRaw" as const;
export const PHOTO_RESTORATION_SCHEMA_VERSION = 1 as const;

export const PHOTO_RESTORATION_PACK_MAX_UTF8_BYTES = 1_048_576; // 1 MiB
export const PHOTO_RESTORATION_PACK_MAX_NODES = 10_000;
export const PHOTO_RESTORATION_STORAGE_MAX_UTF8_BYTES = 4 * 1_048_576; // 4 MiB
export const PHOTO_RESTORATION_STORAGE_MAX_NODES = 100_000;
export const PHOTO_RESTORATION_MAX_DEPTH = 16;

export const PHOTO_RESTORATION_ZOOM_LEVELS = [100, 200, 400] as const;
export type PhotoRestorationZoomLevel = (typeof PHOTO_RESTORATION_ZOOM_LEVELS)[number];

export const PHOTO_RESTORATION_LIMITS = Object.freeze({
  lumaStrength: { min: 0, max: 100, step: 1, integer: true },
  chromaStrength: { min: 0, max: 100, step: 1, integer: true },
  patchRadius: { min: 1, max: 3, step: 1, integer: true },
  dehaze: { min: 0, max: 100, step: 1, integer: true },
  clarity: { min: -100, max: 100, step: 1, integer: true },
  sharpenAmount: { min: 0, max: 200, step: 1, integer: true },
  sharpenRadius: { min: 0.5, max: 5.0, step: 0.1, integer: false },
  sharpenThreshold: { min: 0, max: 25, step: 1, integer: true },
} as const);

export interface PhotoRestorationRecipe {
  readonly lumaStrength: number;
  readonly chromaStrength: number;
  readonly patchRadius: number;
  readonly dehaze: number;
  readonly clarity: number;
  readonly sharpenAmount: number;
  readonly sharpenRadius: number;
  readonly sharpenThreshold: number;
}

export type PhotoRestorationParamKey = keyof PhotoRestorationRecipe;

export type PhotoRestorationPresetId =
  "night_iso" | "portrait_skin" | "haze_backlight" | "arch_sharp" | "product_macro" | "film_clean";

export interface PhotoRestorationPresetDefinition {
  readonly id: PhotoRestorationPresetId;
  readonly label: string;
  readonly description: string;
  readonly recipe: PhotoRestorationRecipe;
}

export const DEFAULT_PHOTO_RESTORATION_RECIPE: PhotoRestorationRecipe = Object.freeze({
  lumaStrength: 0,
  chromaStrength: 0,
  patchRadius: 1,
  dehaze: 0,
  clarity: 0,
  sharpenAmount: 0,
  sharpenRadius: 1.2,
  sharpenThreshold: 4,
});

export const PHOTO_RESTORATION_PRESETS: readonly PhotoRestorationPresetDefinition[] = Object.freeze(
  [
    {
      id: "night_iso",
      label: "高感度夜景",
      description: "暗所の輝度ざらつきとカラーノイズを抑え、街灯の輪郭を保ちます",
      recipe: Object.freeze({
        lumaStrength: 68,
        chromaStrength: 82,
        patchRadius: 2,
        dehaze: 18,
        clarity: 12,
        sharpenAmount: 45,
        sharpenRadius: 1.1,
        sharpenThreshold: 12,
      }),
    },
    {
      id: "portrait_skin",
      label: "ポートレート美肌",
      description: "肌の細かなムラを滑らかに整え、目元の印象だけを引き締めます",
      recipe: Object.freeze({
        lumaStrength: 42,
        chromaStrength: 55,
        patchRadius: 2,
        dehaze: 6,
        clarity: -18,
        sharpenAmount: 38,
        sharpenRadius: 0.9,
        sharpenThreshold: 14,
      }),
    },
    {
      id: "haze_backlight",
      label: "逆光・霧のかすみ除去",
      description: "白く霞んだ遠景のコントラストを回復し、引き締まった階調にします",
      recipe: Object.freeze({
        lumaStrength: 16,
        chromaStrength: 24,
        patchRadius: 1,
        dehaze: 65,
        clarity: 32,
        sharpenAmount: 72,
        sharpenRadius: 1.5,
        sharpenThreshold: 6,
      }),
    },
    {
      id: "arch_sharp",
      label: "建築シャープ",
      description: "直線構造と外壁の質感を引き立てつつ、空のノイズ増幅を防ぎます",
      recipe: Object.freeze({
        lumaStrength: 12,
        chromaStrength: 20,
        patchRadius: 1,
        dehaze: 28,
        clarity: 44,
        sharpenAmount: 125,
        sharpenRadius: 1.0,
        sharpenThreshold: 8,
      }),
    },
    {
      id: "product_macro",
      label: "商品マクロ",
      description: "素材の微細テクスチャを明瞭化し、背景のボケ部分を静かに保ちます",
      recipe: Object.freeze({
        lumaStrength: 22,
        chromaStrength: 35,
        patchRadius: 1,
        dehaze: 20,
        clarity: 38,
        sharpenAmount: 110,
        sharpenRadius: 0.8,
        sharpenThreshold: 10,
      }),
    },
    {
      id: "film_clean",
      label: "フィルムクリーン",
      description: "粒状感を大きく失わず色ノイズを整え、自然な立体感に仕上げます",
      recipe: Object.freeze({
        lumaStrength: 32,
        chromaStrength: 74,
        patchRadius: 3,
        dehaze: 14,
        clarity: 16,
        sharpenAmount: 58,
        sharpenRadius: 1.8,
        sharpenThreshold: 9,
      }),
    },
  ],
);

export interface PhotoRestorationImageBuffer {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

export interface PhotoRestorationMetrics {
  readonly lumaNoiseReductionPct: number;
  readonly chromaNoiseReductionPct: number;
  readonly edgeSharpnessDeltaPct: number;
  readonly flatNoiseDeltaPct: number;
  readonly contrastRecoveryPct: number;
  readonly meanColorDelta: number;
  readonly flatLumaNoiseBefore: number;
  readonly flatLumaNoiseAfter: number;
  readonly chromaNoiseBefore: number;
  readonly chromaNoiseAfter: number;
  readonly edgeGradientBefore: number;
  readonly edgeGradientAfter: number;
}

export interface PhotoRestorationPreviewResult {
  readonly usedFallbackTestImage: boolean;
  readonly before: PhotoRestorationImageBuffer;
  readonly after: PhotoRestorationImageBuffer;
  readonly metrics: PhotoRestorationMetrics;
}

export interface PhotoRestorationPackPayload {
  readonly format: typeof PHOTO_RESTORATION_FORMAT;
  readonly schemaVersion: typeof PHOTO_RESTORATION_SCHEMA_VERSION;
  readonly label: string;
  readonly updatedAt: string;
  readonly recipe: PhotoRestorationRecipe;
  readonly metrics: PhotoRestorationMetrics;
}

export interface PhotoRestorationSvgTheme {
  readonly bg: string;
  readonly surface: string;
  readonly border: string;
  readonly textPrimary: string;
  readonly textSecondary: string;
  readonly accent: string;
  readonly ok: string;
  readonly warn: string;
}

export const DARK_SVG_THEME: PhotoRestorationSvgTheme = Object.freeze({
  bg: "#141518",
  surface: "#1e2024",
  border: "#343841",
  textPrimary: "#e6e8ec",
  textSecondary: "#b0b6c2",
  accent: "#4b8df8",
  ok: "#3fb97a",
  warn: "#d9a441",
});

export const LIGHT_SVG_THEME: PhotoRestorationSvgTheme = Object.freeze({
  bg: "#eef1f6",
  surface: "#ffffff",
  border: "#cbd5e1",
  textPrimary: "#0f172a",
  textSecondary: "#334155",
  accent: "#1d4ed8",
  ok: "#065f46",
  warn: "#92400e",
});

const PROTO_POLLUTION_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const UTF8_ENCODER = new TextEncoder();

export function utf8ByteLength(text: string): number {
  return UTF8_ENCODER.encode(text).length;
}

export function isNeutralRecipe(recipe: PhotoRestorationRecipe): boolean {
  return (
    recipe.lumaStrength === 0 &&
    recipe.chromaStrength === 0 &&
    recipe.dehaze === 0 &&
    recipe.clarity === 0 &&
    recipe.sharpenAmount === 0
  );
}

export function areRecipesEqual(a: PhotoRestorationRecipe, b: PhotoRestorationRecipe): boolean {
  return (
    a.lumaStrength === b.lumaStrength &&
    a.chromaStrength === b.chromaStrength &&
    a.patchRadius === b.patchRadius &&
    a.dehaze === b.dehaze &&
    a.clarity === b.clarity &&
    a.sharpenAmount === b.sharpenAmount &&
    Math.abs(a.sharpenRadius - b.sharpenRadius) < 1e-9 &&
    a.sharpenThreshold === b.sharpenThreshold
  );
}

export function detectActivePresetId(
  recipe: PhotoRestorationRecipe,
): PhotoRestorationPresetId | "custom" {
  for (const preset of PHOTO_RESTORATION_PRESETS) {
    if (areRecipesEqual(recipe, preset.recipe)) {
      return preset.id;
    }
  }
  return "custom";
}

export function validateRecipeParamValue(
  key: PhotoRestorationParamKey,
  rawText: string,
): { ok: true; value: number } | { ok: false; error: string } {
  const trimmed = rawText.trim();
  const label = PARAM_LABELS[key];
  const limit = PHOTO_RESTORATION_LIMITS[key];
  if (trimmed.length === 0) {
    return {
      ok: false,
      error: `${label}が空欄です。${limit.min}〜${limit.max} の数値を入力してください。`,
    };
  }
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) {
    return {
      ok: false,
      error: `${label}は有効な数値（${limit.min}〜${limit.max}）で入力してください。`,
    };
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num)) {
    return {
      ok: false,
      error: `${label}は有限な数値で入力してください。`,
    };
  }
  if (limit.integer && !Number.isInteger(num)) {
    return {
      ok: false,
      error: `${label}は ${limit.min}〜${limit.max} の整数で入力してください。`,
    };
  }
  if (num < limit.min || num > limit.max) {
    return {
      ok: false,
      error: `${label}は ${limit.min}〜${limit.max} の範囲で入力してください。`,
    };
  }
  const rounded = limit.integer ? Math.round(num) : Math.round(num * 10) / 10;
  return { ok: true, value: rounded };
}

export const PARAM_LABELS: Readonly<Record<PhotoRestorationParamKey, string>> = Object.freeze({
  lumaStrength: "輝度ノイズ除去",
  chromaStrength: "色差ノイズ除去",
  patchRadius: "パッチ半径",
  dehaze: "かすみ除去",
  clarity: "明瞭度",
  sharpenAmount: "輪郭強調量",
  sharpenRadius: "強調半径",
  sharpenThreshold: "平坦部保護しきい値",
});

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v < 0 ? 0 : Math.min(v, 1);
}

function clampByte(v: number): number {
  if (!Number.isFinite(v)) return 0;
  const r = Math.round(v * 255);
  return r < 0 ? 0 : Math.min(r, 255);
}

/** Deterministic PRNG (Mulberry32) for reproducible test image synthesis. */
function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generates a deterministic 64x48 test photo with:
 * - Top-left: flat hazy sky with luma + chroma speckle noise
 * - Top-right: sharp architectural edges & grid on dark backdrop
 * - Bottom-left: hazy low-contrast gradient blocks
 * - Bottom-right: warm midtone surface with fine chroma noise & color contrast
 */
export function generateDeterministicRestorationTestImage(
  width = 64,
  height = 48,
): PhotoRestorationImageBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  const rng = createSeededRng(12952026);
  const halfW = Math.floor(width / 2);
  const halfH = Math.floor(height / 2);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let r = 0.5;
      let g = 0.5;
      let b = 0.5;
      const nY = (rng() - 0.5) * 0.14;
      const nC1 = (rng() - 0.5) * 0.16;
      const nC2 = (rng() - 0.5) * 0.16;

      if (x < halfW && y < halfH) {
        // Flat hazy sky with both luma & chroma noise
        r = 0.62 + nY + nC1;
        g = 0.66 + nY - nC1 * 0.4 + nC2 * 0.4;
        b = 0.72 + nY - nC2;
      } else if (x >= halfW && y < halfH) {
        // Sharp high-contrast architectural edges
        const lx = x - halfW;
        const bar = lx % 6 < 3 || Math.abs(lx - y) <= 1;
        if (bar) {
          r = 0.88;
          g = 0.87;
          b = 0.84;
        } else {
          r = 0.18;
          g = 0.21;
          b = 0.27;
        }
      } else if (x < halfW && y >= halfH) {
        // Hazy low-contrast layered blocks for dehaze testing
        const ly = (y - halfH) / Math.max(1, halfH - 1);
        const band = Math.floor((x / Math.max(1, halfW)) * 3);
        const base = band === 0 ? 0.26 : band === 1 ? 0.44 : 0.62;
        const hazeMix = 0.42;
        const val = base * (1 - hazeMix) + 0.82 * hazeMix + (ly - 0.5) * 0.08;
        r = val + nY * 0.35;
        g = val + 0.02 + nY * 0.35;
        b = val + 0.05 + nY * 0.35;
      } else {
        // Warm midtone macro swatch with chroma speckle & edge cross
        const lx = x - halfW;
        const ly = y - halfH;
        const isStripe = Math.abs(lx - halfW * 0.5) < 2 || Math.abs(ly - halfH * 0.5) < 2;
        r = (isStripe ? 0.86 : 0.64) + nY * 0.55 + nC1 * 0.9;
        g = (isStripe ? 0.48 : 0.46) + nY * 0.55 - nC1 * 0.4;
        b = (isStripe ? 0.36 : 0.38) + nY * 0.55 + nC2 * 0.9;
      }

      const idx = (y * width + x) * 4;
      data[idx] = clampByte(r);
      data[idx + 1] = clampByte(g);
      data[idx + 2] = clampByte(b);
      data[idx + 3] = 255;
    }
  }
  return { width, height, data };
}

function assertValidImageBuffer(buf: PhotoRestorationImageBuffer): void {
  if (
    !buf ||
    !Number.isInteger(buf.width) ||
    !Number.isInteger(buf.height) ||
    buf.width <= 0 ||
    buf.height <= 0 ||
    !(buf.data instanceof Uint8ClampedArray) ||
    buf.data.length !== buf.width * buf.height * 4
  ) {
    throw new Error("入力画像バッファの寸法またはデータ長が不正です。");
  }
}

function nlmDenoisePlane(
  src: Float64Array,
  width: number,
  height: number,
  strengthPct: number,
  patchRadius: number,
): Float64Array<ArrayBuffer> {
  if (strengthPct <= 0) {
    const copy = new Float64Array(src.length);
    copy.set(src);
    return copy;
  }
  const out = new Float64Array(src.length);
  const r = Math.max(1, Math.min(3, Math.round(patchRadius)));
  const search = Math.min(3, r + 1);
  // Scale h monotonically with strength and patch radius
  const h = 0.015 + (strengthPct / 100) * 0.19;
  const invH2 = 1 / (h * h);
  const patchArea = (2 * r + 1) * (2 * r + 1);

  for (let y = 0; y < height; y += 1) {
    const y0 = Math.max(0, y - search);
    const y1 = Math.min(height - 1, y + search);
    for (let x = 0; x < width; x += 1) {
      const x0 = Math.max(0, x - search);
      const x1 = Math.min(width - 1, x + search);
      let wSum = 0;
      let vSum = 0;

      for (let qy = y0; qy <= y1; qy += 1) {
        for (let qx = x0; qx <= x1; qx += 1) {
          let dist2 = 0;
          let count = 0;
          for (let py = -r; py <= r; py += 1) {
            const sy1 = y + py;
            const sy2 = qy + py;
            if (sy1 < 0 || sy1 >= height || sy2 < 0 || sy2 >= height) continue;
            const row1 = sy1 * width;
            const row2 = sy2 * width;
            for (let px = -r; px <= r; px += 1) {
              const sx1 = x + px;
              const sx2 = qx + px;
              if (sx1 < 0 || sx1 >= width || sx2 < 0 || sx2 >= width) continue;
              const d = src[row1 + sx1] - src[row2 + sx2];
              dist2 += d * d;
              count += 1;
            }
          }
          const meanDist2 = count > 0 ? dist2 / count : 0;
          const w = Math.exp(-(meanDist2 * (patchArea / Math.max(1, count))) * invH2);
          wSum += w;
          vSum += w * src[qy * width + qx];
        }
      }
      out[y * width + x] = wSum > 0 ? vSum / wSum : src[y * width + x];
    }
  }
  return out;
}

function buildGaussianKernel(sigma: number): Float64Array {
  const safeSigma = Math.max(0.5, Math.min(5.0, sigma));
  const radius = Math.min(12, Math.max(1, Math.ceil(safeSigma * 2.5)));
  const kernel = new Float64Array(radius * 2 + 1);
  const invTwoSigma2 = 1 / (2 * safeSigma * safeSigma);
  let sum = 0;
  for (let i = -radius; i <= radius; i += 1) {
    const v = Math.exp(-(i * i) * invTwoSigma2);
    kernel[i + radius] = v;
    sum += v;
  }
  for (let i = 0; i < kernel.length; i += 1) {
    kernel[i] /= sum;
  }
  return kernel;
}

function gaussianBlurPlane(
  src: Float64Array,
  width: number,
  height: number,
  sigma: number,
): Float64Array {
  const kernel = buildGaussianKernel(sigma);
  const radius = (kernel.length - 1) >> 1;
  const tmp = new Float64Array(src.length);
  const out = new Float64Array(src.length);

  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      let acc = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const sx = x + k < 0 ? 0 : x + k >= width ? width - 1 : x + k;
        acc += src[row + sx] * kernel[k + radius];
      }
      tmp[row + x] = acc;
    }
  }

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let acc = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const sy = y + k < 0 ? 0 : y + k >= height ? height - 1 : y + k;
        acc += tmp[sy * width + x] * kernel[k + radius];
      }
      out[y * width + x] = acc;
    }
  }
  return out;
}

export function applyPhotoRestoration(
  input: PhotoRestorationImageBuffer,
  recipe: PhotoRestorationRecipe,
): PhotoRestorationImageBuffer {
  assertValidImageBuffer(input);
  const { width, height, data } = input;
  const pixelCount = width * height;

  if (isNeutralRecipe(recipe)) {
    return { width, height, data: new Uint8ClampedArray(data) };
  }

  // Convert RGBA -> YCbCr float planes (BT.601 full range)
  let planeY = new Float64Array(pixelCount);
  let planeCb = new Float64Array(pixelCount);
  let planeCr = new Float64Array(pixelCount);

  for (let i = 0; i < pixelCount; i += 1) {
    const idx = i * 4;
    const r = data[idx] / 255;
    const g = data[idx + 1] / 255;
    const b = data[idx + 2] / 255;
    planeY[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    planeCb[i] = -0.168736 * r - 0.331264 * g + 0.5 * b;
    planeCr[i] = 0.5 * r - 0.418688 * g - 0.081312 * b;
  }

  // Independent Luma / Chroma NLM Denoising
  if (recipe.lumaStrength > 0) {
    planeY = nlmDenoisePlane(planeY, width, height, recipe.lumaStrength, recipe.patchRadius);
  }
  if (recipe.chromaStrength > 0) {
    planeCb = nlmDenoisePlane(planeCb, width, height, recipe.chromaStrength, recipe.patchRadius);
    planeCr = nlmDenoisePlane(planeCr, width, height, recipe.chromaStrength, recipe.patchRadius);
  }

  // Convert back to RGB float planes for dehaze (keeps luma/chroma separation exact when dehaze === 0)
  const planeR = new Float64Array(pixelCount);
  const planeG = new Float64Array(pixelCount);
  const planeB = new Float64Array(pixelCount);

  if (recipe.dehaze > 0) {
    for (let i = 0; i < pixelCount; i += 1) {
      const y = planeY[i];
      const cb = planeCb[i];
      const cr = planeCr[i];
      planeR[i] = clamp01(y + 1.402 * cr);
      planeG[i] = clamp01(y - 0.344136 * cb - 0.714136 * cr);
      planeB[i] = clamp01(y + 1.772 * cb);
    }

    // Simplified Dark Channel Prior dehaze
    const dark = new Float64Array(pixelCount);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        let minVal = 1;
        for (let dy = -1; dy <= 1; dy += 1) {
          const sy = y + dy < 0 ? 0 : y + dy >= height ? height - 1 : y + dy;
          for (let dx = -1; dx <= 1; dx += 1) {
            const sx = x + dx < 0 ? 0 : x + dx >= width ? width - 1 : x + dx;
            const p = sy * width + sx;
            const m = Math.min(planeR[p], planeG[p], planeB[p]);
            if (m < minVal) minVal = m;
          }
        }
        dark[y * width + x] = minVal;
      }
    }

    let maxDark = 0.01;
    let sumBrightR = 0;
    let sumBrightG = 0;
    let sumBrightB = 0;
    let brightCount = 0;
    for (let i = 0; i < pixelCount; i += 1) {
      if (dark[i] > maxDark) maxDark = dark[i];
    }
    const airCut = maxDark * 0.9;
    for (let i = 0; i < pixelCount; i += 1) {
      if (dark[i] >= airCut) {
        sumBrightR += planeR[i];
        sumBrightG += planeG[i];
        sumBrightB += planeB[i];
        brightCount += 1;
      }
    }
    const airR = Math.max(0.65, brightCount > 0 ? sumBrightR / brightCount : 0.92);
    const airG = Math.max(0.65, brightCount > 0 ? sumBrightG / brightCount : 0.92);
    const airB = Math.max(0.65, brightCount > 0 ? sumBrightB / brightCount : 0.94);
    const airRef = Math.max(0.65, (airR + airG + airB) / 3);
    const omega = (recipe.dehaze / 100) * 0.85;

    for (let i = 0; i < pixelCount; i += 1) {
      const t = Math.max(0.22, Math.min(1, 1 - omega * (dark[i] / airRef)));
      planeR[i] = clamp01((planeR[i] - airR) / t + airR);
      planeG[i] = clamp01((planeG[i] - airG) / t + airG);
      planeB[i] = clamp01((planeB[i] - airB) / t + airB);
    }

    // Recompute YCbCr after dehaze
    for (let i = 0; i < pixelCount; i += 1) {
      const r = planeR[i];
      const g = planeG[i];
      const b = planeB[i];
      planeY[i] = 0.299 * r + 0.587 * g + 0.114 * b;
      planeCb[i] = -0.168736 * r - 0.331264 * g + 0.5 * b;
      planeCr[i] = 0.5 * r - 0.418688 * g - 0.081312 * b;
    }
  }

  // Midtone clarity (-100..+100) on Y plane only
  if (recipe.clarity !== 0) {
    const blurred = gaussianBlurPlane(planeY, width, height, 2.2);
    const strength = (recipe.clarity / 100) * 1.1;
    const nextY = new Float64Array(pixelCount);
    for (let i = 0; i < pixelCount; i += 1) {
      const y = planeY[i];
      const midWeight = 4 * y * (1 - y);
      nextY[i] = clamp01(y + strength * midWeight * (y - blurred[i]));
    }
    planeY = nextY;
  }

  // Flat-region protected halo-controlled unsharp mask on Y plane only
  if (recipe.sharpenAmount > 0) {
    const blurred = gaussianBlurPlane(planeY, width, height, recipe.sharpenRadius);
    const amount = recipe.sharpenAmount / 100;
    const thr = recipe.sharpenThreshold / 100;
    const haloLimit = 0.24;
    const nextY = new Float64Array(pixelCount);
    for (let i = 0; i < pixelCount; i += 1) {
      const y = planeY[i];
      const d = y - blurred[i];
      const absD = Math.abs(d);
      if (absD <= thr) {
        nextY[i] = y;
      } else {
        const sign = d < 0 ? -1 : 1;
        const gated = sign * (absD - thr);
        const delta = Math.tanh((gated * amount) / haloLimit) * haloLimit;
        nextY[i] = clamp01(y + delta);
      }
    }
    planeY = nextY;
  }

  // Final YCbCr -> RGBA conversion
  const out = new Uint8ClampedArray(data.length);
  for (let i = 0; i < pixelCount; i += 1) {
    const y = planeY[i];
    const cb = planeCb[i];
    const cr = planeCr[i];
    const idx = i * 4;
    out[idx] = clampByte(y + 1.402 * cr);
    out[idx + 1] = clampByte(y - 0.344136 * cb - 0.714136 * cr);
    out[idx + 2] = clampByte(y + 1.772 * cb);
    out[idx + 3] = data[idx + 3];
  }
  return { width, height, data: out };
}

function extractPlanes(buf: PhotoRestorationImageBuffer): {
  y: Float64Array;
  cb: Float64Array;
  cr: Float64Array;
} {
  const n = buf.width * buf.height;
  const y = new Float64Array(n);
  const cb = new Float64Array(n);
  const cr = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    const idx = i * 4;
    const r = buf.data[idx] / 255;
    const g = buf.data[idx + 1] / 255;
    const b = buf.data[idx + 2] / 255;
    y[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    cb[i] = -0.168736 * r - 0.331264 * g + 0.5 * b;
    cr[i] = 0.5 * r - 0.418688 * g - 0.081312 * b;
  }
  return { y, cb, cr };
}

function localGradientMap(yPlane: Float64Array, width: number, height: number): Float64Array {
  const grad = new Float64Array(width * height);
  for (let y = 0; y < height; y += 1) {
    const ym = y > 0 ? y - 1 : 0;
    const yp = y < height - 1 ? y + 1 : height - 1;
    for (let x = 0; x < width; x += 1) {
      const xm = x > 0 ? x - 1 : 0;
      const xp = x < width - 1 ? x + 1 : width - 1;
      const gx = yPlane[y * width + xp] - yPlane[y * width + xm];
      const gy = yPlane[yp * width + x] - yPlane[ym * width + x];
      grad[y * width + x] = Math.hypot(gx, gy);
    }
  }
  return grad;
}

function safeFinite(v: number, fallback = 0): number {
  return Number.isFinite(v) ? Math.round(v * 100) / 100 : fallback;
}

/**
 * Computes real before/after image quality metrics strictly from the actual pixel buffers.
 */
export function computeRestorationMetrics(
  before: PhotoRestorationImageBuffer,
  after: PhotoRestorationImageBuffer,
): PhotoRestorationMetrics {
  assertValidImageBuffer(before);
  assertValidImageBuffer(after);
  const { width, height } = before;
  if (after.width !== width || after.height !== height) {
    throw new Error("処理前後の画像寸法が一致しません。");
  }
  const n = width * height;
  const bP = extractPlanes(before);
  const aP = extractPlanes(after);
  const bGrad = localGradientMap(bP.y, width, height);
  const aGrad = localGradientMap(aP.y, width, height);

  // Determine flat vs edge masks strictly from `before` so both buffers share exact regions.
  const sorted = Array.from(bGrad).sort((u, v) => u - v);
  const flatCutoff = sorted[Math.floor(sorted.length * 0.45)] ?? 0.05;
  const edgeCutoff = Math.max(0.08, sorted[Math.floor(sorted.length * 0.8)] ?? 0.12);

  let flatCount = 0;
  let edgeCount = 0;
  let bLumaRes = 0;
  let aLumaRes = 0;
  let bChromaRes = 0;
  let aChromaRes = 0;
  let bEdgeSum = 0;
  let aEdgeSum = 0;

  for (let y = 0; y < height; y += 1) {
    const ym = y > 0 ? y - 1 : 0;
    const yp = y < height - 1 ? y + 1 : height - 1;
    for (let x = 0; x < width; x += 1) {
      const xm = x > 0 ? x - 1 : 0;
      const xp = x < width - 1 ? x + 1 : width - 1;
      const i = y * width + x;
      const g = bGrad[i];

      if (g <= flatCutoff) {
        let bYm = 0;
        let aYm = 0;
        let bCbm = 0;
        let bCrm = 0;
        let aCbm = 0;
        let aCrm = 0;
        let c = 0;
        for (let ny = ym; ny <= yp; ny += 1) {
          for (let nx = xm; nx <= xp; nx += 1) {
            const k = ny * width + nx;
            bYm += bP.y[k];
            aYm += aP.y[k];
            bCbm += bP.cb[k];
            bCrm += bP.cr[k];
            aCbm += aP.cb[k];
            aCrm += aP.cr[k];
            c += 1;
          }
        }
        bLumaRes += Math.abs(bP.y[i] - bYm / c);
        aLumaRes += Math.abs(aP.y[i] - aYm / c);
        bChromaRes += Math.hypot(bP.cb[i] - bCbm / c, bP.cr[i] - bCrm / c);
        aChromaRes += Math.hypot(aP.cb[i] - aCbm / c, aP.cr[i] - aCrm / c);
        flatCount += 1;
      }

      if (g >= edgeCutoff) {
        bEdgeSum += g;
        aEdgeSum += aGrad[i];
        edgeCount += 1;
      }
    }
  }

  let meanYB = 0;
  let meanYA = 0;
  let colorDiffSum = 0;
  for (let i = 0; i < n; i += 1) {
    meanYB += bP.y[i];
    meanYA += aP.y[i];
    const idx = i * 4;
    const dr = (after.data[idx] - before.data[idx]) / 255;
    const dg = (after.data[idx + 1] - before.data[idx + 1]) / 255;
    const db = (after.data[idx + 2] - before.data[idx + 2]) / 255;
    colorDiffSum += Math.hypot(dr, dg, db) / Math.sqrt(3);
  }
  meanYB /= n;
  meanYA /= n;

  let varYB = 0;
  let varYA = 0;
  for (let i = 0; i < n; i += 1) {
    const db = bP.y[i] - meanYB;
    const da = aP.y[i] - meanYA;
    varYB += db * db;
    varYA += da * da;
  }
  const stdYB = Math.sqrt(varYB / n);
  const stdYA = Math.sqrt(varYA / n);

  const flatLumaNoiseBefore = flatCount > 0 ? bLumaRes / flatCount : 0;
  const flatLumaNoiseAfter = flatCount > 0 ? aLumaRes / flatCount : 0;
  const chromaNoiseBefore = flatCount > 0 ? bChromaRes / flatCount : 0;
  const chromaNoiseAfter = flatCount > 0 ? aChromaRes / flatCount : 0;
  const edgeGradientBefore = edgeCount > 0 ? bEdgeSum / edgeCount : 0;
  const edgeGradientAfter = edgeCount > 0 ? aEdgeSum / edgeCount : 0;

  const eps = 1e-6;
  const lumaNoiseReductionPct =
    flatLumaNoiseBefore > eps
      ? ((flatLumaNoiseBefore - flatLumaNoiseAfter) / flatLumaNoiseBefore) * 100
      : 0;
  const chromaNoiseReductionPct =
    chromaNoiseBefore > eps
      ? ((chromaNoiseBefore - chromaNoiseAfter) / chromaNoiseBefore) * 100
      : 0;
  const edgeSharpnessDeltaPct =
    edgeGradientBefore > eps
      ? ((edgeGradientAfter - edgeGradientBefore) / edgeGradientBefore) * 100
      : 0;
  const flatNoiseDeltaPct =
    flatLumaNoiseBefore > eps
      ? ((flatLumaNoiseAfter - flatLumaNoiseBefore) / flatLumaNoiseBefore) * 100
      : 0;
  const contrastRecoveryPct = stdYB > eps ? ((stdYA - stdYB) / stdYB) * 100 : 0;
  const meanColorDelta = (colorDiffSum / n) * 100;

  return {
    lumaNoiseReductionPct: safeFinite(lumaNoiseReductionPct),
    chromaNoiseReductionPct: safeFinite(chromaNoiseReductionPct),
    edgeSharpnessDeltaPct: safeFinite(edgeSharpnessDeltaPct),
    flatNoiseDeltaPct: safeFinite(flatNoiseDeltaPct),
    contrastRecoveryPct: safeFinite(contrastRecoveryPct),
    meanColorDelta: safeFinite(meanColorDelta),
    flatLumaNoiseBefore: Math.round(flatLumaNoiseBefore * 10000) / 10000,
    flatLumaNoiseAfter: Math.round(flatLumaNoiseAfter * 10000) / 10000,
    chromaNoiseBefore: Math.round(chromaNoiseBefore * 10000) / 10000,
    chromaNoiseAfter: Math.round(chromaNoiseAfter * 10000) / 10000,
    edgeGradientBefore: Math.round(edgeGradientBefore * 10000) / 10000,
    edgeGradientAfter: Math.round(edgeGradientAfter * 10000) / 10000,
  };
}

/**
 * Generates preview buffers + metrics.
 * Uses the provided real buffer directly without falling back to the test image.
 * Falls back to the deterministic test image ONLY when `input` is null/undefined.
 */
export function processPhotoRestorationPreview(
  recipe: PhotoRestorationRecipe,
  input?: PhotoRestorationImageBuffer | null,
): PhotoRestorationPreviewResult {
  const usedFallbackTestImage = input === null || input === undefined;
  const before = usedFallbackTestImage ? generateDeterministicRestorationTestImage() : input;
  assertValidImageBuffer(before);
  const after = applyPhotoRestoration(before, recipe);
  const metrics = computeRestorationMetrics(before, after);
  return { usedFallbackTestImage, before, after, metrics };
}

/**
 * Composes a split-wipe RGBA preview where:
 * - splitPct = 0 -> 100% before
 * - splitPct = 100 -> 100% after
 * - Left side [0, splitCol) is `after`, right side [splitCol, width) is `before`
 */
export function composeSplitPreviewRgba(
  before: PhotoRestorationImageBuffer,
  after: PhotoRestorationImageBuffer,
  splitPct: number,
): PhotoRestorationImageBuffer {
  assertValidImageBuffer(before);
  assertValidImageBuffer(after);
  if (before.width !== after.width || before.height !== after.height) {
    throw new Error("処理前後の画像寸法が一致しません。");
  }
  const clamped = Number.isFinite(splitPct) ? Math.max(0, Math.min(100, splitPct)) : 50;
  const splitCol = Math.round((clamped / 100) * before.width);
  const out = new Uint8ClampedArray(before.data.length);
  for (let y = 0; y < before.height; y += 1) {
    for (let x = 0; x < before.width; x += 1) {
      const idx = (y * before.width + x) * 4;
      const src = x < splitCol ? after.data : before.data;
      out[idx] = src[idx];
      out[idx + 1] = src[idx + 1];
      out[idx + 2] = src[idx + 2];
      out[idx + 3] = src[idx + 3];
    }
  }
  return { width: before.width, height: before.height, data: out };
}

// --- Strict pre-parse JSON scanner (protects depth, node count, UTF-8 bytes, duplicates, pollution, surrogates, ctrl chars) ---

export interface StrictJsonLimits {
  readonly maxUtf8Bytes: number;
  readonly maxNodes: number;
  readonly maxDepth: number;
  readonly rejectQuarantinedKey?: boolean;
}

function isJsonWhitespace(ch: number): boolean {
  return ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function isDisallowedControlCode(code: number): boolean {
  return (
    (code >= 0x00 && code <= 0x08) ||
    code === 0x0b ||
    code === 0x0c ||
    (code >= 0x0e && code <= 0x1f) ||
    code === 0x7f
  );
}

export function scanAndParseStrictJson(
  raw: string,
  limits: StrictJsonLimits,
): { ok: true; value: unknown } | { ok: false; error: string } {
  if (typeof raw !== "string") {
    return { ok: false, error: "JSON 入力が文字列ではありません。" };
  }
  if (utf8ByteLength(raw) > limits.maxUtf8Bytes) {
    return {
      ok: false,
      error: `JSON サイズが上限（${limits.maxUtf8Bytes.toLocaleString("ja-JP")} バイト）を超えています。`,
    };
  }
  if (raw.trim().length === 0) {
    return { ok: false, error: "JSON が空です。" };
  }

  let i = 0;
  const len = raw.length;
  let nodes = 0;

  const bumpNodes = (): string | null => {
    nodes += 1;
    if (nodes > limits.maxNodes) {
      return `JSON の要素数が上限（${limits.maxNodes.toLocaleString("ja-JP")}）を超えています。`;
    }
    return null;
  };

  const skipWs = () => {
    while (i < len && isJsonWhitespace(raw.charCodeAt(i))) {
      i += 1;
    }
  };

  const parseHex4 = (): number | null => {
    if (i + 4 > len) return null;
    const slice = raw.slice(i, i + 4);
    if (!/^[0-9a-fA-F]{4}$/.test(slice)) return null;
    i += 4;
    return Number.parseInt(slice, 16);
  };

  const scanString = (
    isKey: boolean,
  ): { ok: true; decoded: string } | { ok: false; error: string } => {
    if (raw.charCodeAt(i) !== 0x22) {
      return { ok: false, error: "文字列の開始引用符が不足しています。" };
    }
    i += 1;
    let decoded = "";
    while (i < len) {
      const code = raw.charCodeAt(i);
      if (code === 0x22) {
        i += 1;
        return { ok: true, decoded };
      }
      if (code <= 0x1f || code === 0x7f) {
        return { ok: false, error: "JSON 文字列内に不正な制御文字が含まれています。" };
      }
      if (isHighSurrogate(code)) {
        const next = i + 1 < len ? raw.charCodeAt(i + 1) : -1;
        if (!isLowSurrogate(next)) {
          return { ok: false, error: "JSON 文字列内に孤立サロゲートが含まれています。" };
        }
        decoded += raw.slice(i, i + 2);
        i += 2;
        continue;
      }
      if (isLowSurrogate(code)) {
        return { ok: false, error: "JSON 文字列内に孤立サロゲートが含まれています。" };
      }
      if (code === 0x5c) {
        i += 1;
        if (i >= len) {
          return { ok: false, error: "JSON 文字列のエスケープが途中で終了しています。" };
        }
        const esc = raw.charCodeAt(i);
        i += 1;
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
            return {
              ok: false,
              error: "JSON 文字列内に不正な制御文字エスケープが含まれています。",
            };
          case 0x66:
            return {
              ok: false,
              error: "JSON 文字列内に不正な制御文字エスケープが含まれています。",
            };
          case 0x6e:
            if (isKey) return { ok: false, error: "JSON キー内に制御文字は使用できません。" };
            decoded += "\n";
            break;
          case 0x72:
            if (isKey) return { ok: false, error: "JSON キー内に制御文字は使用できません。" };
            decoded += "\r";
            break;
          case 0x74:
            if (isKey) return { ok: false, error: "JSON キー内に制御文字は使用できません。" };
            decoded += "\t";
            break;
          case 0x75: {
            const u = parseHex4();
            if (u === null) {
              return { ok: false, error: "不正な Unicode エスケープが含まれています。" };
            }
            if (isHighSurrogate(u)) {
              if (i + 2 > len || raw.charCodeAt(i) !== 0x5c || raw.charCodeAt(i + 1) !== 0x75) {
                return { ok: false, error: "Unicode エスケープに孤立サロゲートが含まれています。" };
              }
              i += 2;
              const u2 = parseHex4();
              if (u2 === null || !isLowSurrogate(u2)) {
                return { ok: false, error: "Unicode エスケープに孤立サロゲートが含まれています。" };
              }
              decoded += String.fromCharCode(u, u2);
            } else if (isLowSurrogate(u)) {
              return { ok: false, error: "Unicode エスケープに孤立サロゲートが含まれています。" };
            } else if (
              isDisallowedControlCode(u) ||
              (isKey && (u === 0x09 || u === 0x0a || u === 0x0d))
            ) {
              return { ok: false, error: "Unicode エスケープに不正な制御文字が含まれています。" };
            } else {
              decoded += String.fromCharCode(u);
            }
            break;
          }
          default:
            return { ok: false, error: "JSON 文字列内に未知のエスケープ文字が含まれています。" };
        }
        continue;
      }
      decoded += raw[i];
      i += 1;
    }
    return { ok: false, error: "JSON 文字列が閉じられていません。" };
  };

  const scanValue = (depth: number): string | null => {
    skipWs();
    if (i >= len) return "JSON が途中で終了しています。";
    const ch = raw.charCodeAt(i);

    if (ch === 0x7b) {
      // '{'
      const nextDepth = depth + 1;
      if (nextDepth > limits.maxDepth) {
        return `JSON のネスト深さが上限（${limits.maxDepth}）を超えています。`;
      }
      const nErr = bumpNodes();
      if (nErr) return nErr;
      i += 1;
      skipWs();
      if (i >= len) return "JSON オブジェクトが閉じられていません。";
      if (raw.charCodeAt(i) === 0x7d) {
        i += 1;
        return null;
      }
      const seenKeys = new Set<string>();
      while (i < len) {
        skipWs();
        if (i >= len || raw.charCodeAt(i) !== 0x22) {
          return "JSON オブジェクトのキーが不正です（末尾カンマまたは引用符不足）。";
        }
        const keyRes = scanString(true);
        if (!keyRes.ok) return keyRes.error;
        if (PROTO_POLLUTION_KEYS.has(keyRes.decoded)) {
          return `禁止された危険なキー（${keyRes.decoded}）が含まれています。`;
        }
        if (limits.rejectQuarantinedKey && keyRes.decoded === "__quarantined") {
          return "隔離マーカー（__quarantined）を含む JSON は読み込めません。";
        }
        if (seenKeys.has(keyRes.decoded)) {
          return `JSON オブジェクト内に重複したキー（${keyRes.decoded}）があります。`;
        }
        seenKeys.add(keyRes.decoded);
        skipWs();
        if (i >= len || raw.charCodeAt(i) !== 0x3a) {
          return "JSON オブジェクトにコロン（:）がありません。";
        }
        i += 1;
        const valErr = scanValue(nextDepth);
        if (valErr) return valErr;
        skipWs();
        if (i >= len) return "JSON オブジェクトが閉じられていません。";
        const sep = raw.charCodeAt(i);
        if (sep === 0x7d) {
          i += 1;
          return null;
        }
        if (sep !== 0x2c) {
          return "JSON オブジェクトの区切り文字が不正です。";
        }
        i += 1;
      }
      return "JSON オブジェクトが閉じられていません。";
    }

    if (ch === 0x5b) {
      // '['
      const nextDepth = depth + 1;
      if (nextDepth > limits.maxDepth) {
        return `JSON のネスト深さが上限（${limits.maxDepth}）を超えています。`;
      }
      const nErr = bumpNodes();
      if (nErr) return nErr;
      i += 1;
      skipWs();
      if (i >= len) return "JSON 配列が閉じられていません。";
      if (raw.charCodeAt(i) === 0x5d) {
        i += 1;
        return null;
      }
      while (i < len) {
        const valErr = scanValue(nextDepth);
        if (valErr) return valErr;
        skipWs();
        if (i >= len) return "JSON 配列が閉じられていません。";
        const sep = raw.charCodeAt(i);
        if (sep === 0x5d) {
          i += 1;
          return null;
        }
        if (sep !== 0x2c) {
          return "JSON 配列の区切り文字が不正です。";
        }
        i += 1;
        skipWs();
        if (i >= len || raw.charCodeAt(i) === 0x5d) {
          return "JSON 配列に末尾カンマが含まれています。";
        }
      }
      return "JSON 配列が閉じられていません。";
    }

    if (ch === 0x22) {
      const nErr = bumpNodes();
      if (nErr) return nErr;
      const strRes = scanString(false);
      return strRes.ok ? null : strRes.error;
    }

    if (ch === 0x74 && raw.startsWith("true", i)) {
      const nErr = bumpNodes();
      if (nErr) return nErr;
      i += 4;
      return null;
    }
    if (ch === 0x66 && raw.startsWith("false", i)) {
      const nErr = bumpNodes();
      if (nErr) return nErr;
      i += 5;
      return null;
    }
    if (ch === 0x6e && raw.startsWith("null", i)) {
      const nErr = bumpNodes();
      if (nErr) return nErr;
      i += 4;
      return null;
    }

    if (ch === 0x2d || (ch >= 0x30 && ch <= 0x39)) {
      const nErr = bumpNodes();
      if (nErr) return nErr;
      const start = i;
      if (raw.charCodeAt(i) === 0x2d) i += 1;
      if (i >= len) return "JSON 数値が不正です。";
      if (raw.charCodeAt(i) === 0x30) {
        i += 1;
      } else if (raw.charCodeAt(i) >= 0x31 && raw.charCodeAt(i) <= 0x39) {
        while (i < len && raw.charCodeAt(i) >= 0x30 && raw.charCodeAt(i) <= 0x39) i += 1;
      } else {
        return "JSON 数値が不正です。";
      }
      if (i < len && raw.charCodeAt(i) === 0x2e) {
        i += 1;
        if (i >= len || raw.charCodeAt(i) < 0x30 || raw.charCodeAt(i) > 0x39) {
          return "JSON 数値の小数部が不正です。";
        }
        while (i < len && raw.charCodeAt(i) >= 0x30 && raw.charCodeAt(i) <= 0x39) i += 1;
      }
      if (i < len && (raw.charCodeAt(i) === 0x65 || raw.charCodeAt(i) === 0x45)) {
        i += 1;
        if (i < len && (raw.charCodeAt(i) === 0x2b || raw.charCodeAt(i) === 0x2d)) i += 1;
        if (i >= len || raw.charCodeAt(i) < 0x30 || raw.charCodeAt(i) > 0x39) {
          return "JSON 数値の指数部が不正です。";
        }
        while (i < len && raw.charCodeAt(i) >= 0x30 && raw.charCodeAt(i) <= 0x39) i += 1;
      }
      const numVal = Number(raw.slice(start, i));
      if (!Number.isFinite(numVal)) {
        return "JSON 内に非有限数（Infinity / オーバーフロー）が含まれています。";
      }
      return null;
    }

    return "JSON 構文が不正です。";
  };

  const err = scanValue(0);
  if (err) return { ok: false, error: err };
  skipWs();
  if (i < len) {
    return { ok: false, error: "JSON ルート要素の末尾に余分な文字があります。" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: "JSON の解析に失敗しました。" };
  }
  return { ok: true, value: parsed };
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function validateRecipeStrict(
  value: unknown,
): { ok: true; recipe: PhotoRestorationRecipe } | { ok: false; error: string } {
  if (!isPlainRecord(value)) {
    return { ok: false, error: "レシピ情報がオブジェクトではありません。" };
  }
  if (Object.hasOwn(value, "__quarantined")) {
    return { ok: false, error: "隔離マーカーを含むデータは読み込めません。" };
  }
  const keys = Object.keys(value);
  const expectedKeys = Object.keys(PHOTO_RESTORATION_LIMITS) as PhotoRestorationParamKey[];
  for (const k of expectedKeys) {
    if (!Object.hasOwn(value, k)) {
      return { ok: false, error: `レシピ項目「${PARAM_LABELS[k]}」が不足しています。` };
    }
    const rawNum = value[k];
    if (typeof rawNum !== "number" || !Number.isFinite(rawNum)) {
      return { ok: false, error: `レシピ項目「${PARAM_LABELS[k]}」が有限な数値ではありません。` };
    }
    const lim = PHOTO_RESTORATION_LIMITS[k];
    if (lim.integer && !Number.isInteger(rawNum)) {
      return { ok: false, error: `レシピ項目「${PARAM_LABELS[k]}」は整数である必要があります。` };
    }
    if (rawNum < lim.min || rawNum > lim.max) {
      return {
        ok: false,
        error: `レシピ項目「${PARAM_LABELS[k]}」が許容範囲（${lim.min}〜${lim.max}）外です。`,
      };
    }
  }
  for (const k of keys) {
    if (!Object.hasOwn(PHOTO_RESTORATION_LIMITS, k)) {
      return { ok: false, error: `未知のレシピ項目「${String(k)}」が含まれています。` };
    }
  }
  return {
    ok: true,
    recipe: {
      lumaStrength: value.lumaStrength as number,
      chromaStrength: value.chromaStrength as number,
      patchRadius: value.patchRadius as number,
      dehaze: value.dehaze as number,
      clarity: value.clarity as number,
      sharpenAmount: value.sharpenAmount as number,
      sharpenRadius: Math.round((value.sharpenRadius as number) * 10) / 10,
      sharpenThreshold: value.sharpenThreshold as number,
    },
  };
}

export function validateAndParseRestorationPackJson(
  raw: string,
): { ok: true; payload: PhotoRestorationPackPayload } | { ok: false; error: string } {
  const scanned = scanAndParseStrictJson(raw, {
    maxUtf8Bytes: PHOTO_RESTORATION_PACK_MAX_UTF8_BYTES,
    maxNodes: PHOTO_RESTORATION_PACK_MAX_NODES,
    maxDepth: PHOTO_RESTORATION_MAX_DEPTH,
    rejectQuarantinedKey: true,
  });
  if (!scanned.ok) return scanned;
  const obj = scanned.value;
  if (!isPlainRecord(obj)) {
    return { ok: false, error: "パック JSON のルートはオブジェクトである必要があります。" };
  }
  if ("__quarantined" in obj) {
    return { ok: false, error: "隔離マーカー（__quarantined）を含む JSON は読み込めません。" };
  }
  if (obj.format !== PHOTO_RESTORATION_FORMAT) {
    return { ok: false, error: "写真修復スタジオの JSON 形式識別子が一致しません。" };
  }
  if (obj.schemaVersion !== PHOTO_RESTORATION_SCHEMA_VERSION) {
    return { ok: false, error: "未対応のスキーマバージョンです。" };
  }
  if (typeof obj.label !== "string" || obj.label.trim().length === 0) {
    return { ok: false, error: "レシピ名が不正です。" };
  }
  if (typeof obj.updatedAt !== "string") {
    return { ok: false, error: "更新日時が不正です。" };
  }
  const recipeRes = validateRecipeStrict(obj.recipe);
  if (!recipeRes.ok) return recipeRes;

  const rawMetrics = obj.metrics;
  if (!isPlainRecord(rawMetrics)) {
    return { ok: false, error: "画質指標情報が不正です。" };
  }
  const metricKeys: Array<keyof PhotoRestorationMetrics> = [
    "lumaNoiseReductionPct",
    "chromaNoiseReductionPct",
    "edgeSharpnessDeltaPct",
    "flatNoiseDeltaPct",
    "contrastRecoveryPct",
    "meanColorDelta",
    "flatLumaNoiseBefore",
    "flatLumaNoiseAfter",
    "chromaNoiseBefore",
    "chromaNoiseAfter",
    "edgeGradientBefore",
    "edgeGradientAfter",
  ];
  for (const mk of metricKeys) {
    if (typeof rawMetrics[mk] !== "number" || !Number.isFinite(rawMetrics[mk])) {
      return { ok: false, error: `画質指標「${mk}」が有限な数値ではありません。` };
    }
  }

  return {
    ok: true,
    payload: {
      format: PHOTO_RESTORATION_FORMAT,
      schemaVersion: PHOTO_RESTORATION_SCHEMA_VERSION,
      label: obj.label,
      updatedAt: obj.updatedAt,
      recipe: recipeRes.recipe,
      metrics: {
        lumaNoiseReductionPct: rawMetrics.lumaNoiseReductionPct as number,
        chromaNoiseReductionPct: rawMetrics.chromaNoiseReductionPct as number,
        edgeSharpnessDeltaPct: rawMetrics.edgeSharpnessDeltaPct as number,
        flatNoiseDeltaPct: rawMetrics.flatNoiseDeltaPct as number,
        contrastRecoveryPct: rawMetrics.contrastRecoveryPct as number,
        meanColorDelta: rawMetrics.meanColorDelta as number,
        flatLumaNoiseBefore: rawMetrics.flatLumaNoiseBefore as number,
        flatLumaNoiseAfter: rawMetrics.flatLumaNoiseAfter as number,
        chromaNoiseBefore: rawMetrics.chromaNoiseBefore as number,
        chromaNoiseAfter: rawMetrics.chromaNoiseAfter as number,
        edgeGradientBefore: rawMetrics.edgeGradientBefore as number,
        edgeGradientAfter: rawMetrics.edgeGradientAfter as number,
      },
    },
  };
}

// --- Hardened Exporters (JSON / CSV / Markdown / SVG) ---

/**
 * Strips local filesystem paths (including extension-less `file:///` URIs)
 * while preserving `http(s)://` URLs and normal text like `v1.0` or `1/2`.
 * Uses single-pass alternation so literal tokens are never collided or erased.
 */
export function sanitizeLocalPaths(input: string): string {
  return input.replace(
    /(https?:\/\/[^\s"'<>|)\]]+)|file:\/\/\/[^\s"'<>|)\]]+|[A-Za-z]:\\(?:[^\s"'<>|)\]]+\\?)+|(?:^|(?<=[\s"'`(「『]))(?:\/Users\/|\/home\/)[^\s"'<>|)\]]+/gi,
    (match, httpUrl: string | undefined) => (httpUrl ? match : "[ローカルパス省略]"),
  );
}

function formatMetricNumber(val: number, suffix = "%"): string {
  if (!Number.isFinite(val)) return "—";
  const sign = val > 0 ? "+" : "";
  return `${sign}${val.toFixed(2)}${suffix}`;
}

function isCsvIgnorableLeadChar(code: number): boolean {
  // Never skip \t (0x09) or \r (0x0d) so leading whitespace/NBSP/BOM cannot hide them
  if (code === 0x09 || code === 0x0d) return false;
  return (
    code <= 0x20 ||
    code === 0x7f ||
    code === 0x00a0 ||
    (code >= 0x200b && code <= 0x200d) ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

function stripLeadingIgnorableCsv(value: string): string {
  let idx = 0;
  while (idx < value.length && isCsvIgnorableLeadChar(value.charCodeAt(idx))) {
    idx += 1;
  }
  return value.slice(idx);
}

function stripBomAndControlChars(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (
      code === 0xfeff ||
      (code >= 0x00 && code <= 0x08) ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      code === 0x7f
    ) {
      continue;
    }
    out += value[i];
  }
  return out;
}

export function escapeCsvCell(value: string | number): string {
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "—";
  }
  const sanitized = sanitizeLocalPaths(value);
  // Inspect first char after skipping non-tab/non-CR whitespace, NBSP, fullwidth, zero-width, BOM, and control chars
  const stripped = stripLeadingIgnorableCsv(sanitized);
  const startsFormula =
    stripped.startsWith("\t") ||
    stripped.startsWith("\r") ||
    stripped.startsWith("=") ||
    stripped.startsWith("+") ||
    stripped.startsWith("-") ||
    stripped.startsWith("@");
  const guarded = startsFormula ? `'${sanitized}` : sanitized;
  if (/[",\r\n]/.test(guarded)) {
    return `"${guarded.replaceAll('"', '""')}"`;
  }
  return guarded;
}

export function escapeMarkdownCell(value: string | number): string {
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "—";
  }
  // Step 1: sanitize local paths FIRST
  let text = sanitizeLocalPaths(value);
  // Step 2: flatten newlines and strip BOM / control chars before scheme neutralization
  text = stripBomAndControlChars(text.replace(/[\r\n]+/g, " "));
  // Step 3: single-pass HTML & Markdown table escape (never double-escape)
  text = text.replace(/[&<>|`[\]]/g, (ch) => {
    switch (ch) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case "|":
        return "\\|";
      case "`":
        return "\\`";
      case "[":
        return "\\[";
      case "]":
        return "\\]";
      default:
        return ch;
    }
  });
  // Step 4: neutralize dangerous URL schemes AFTER `&` escaping so `&#58;` is never double-escaped
  return text.replace(/\b(javascript|vbscript|data|file)\s*:/gi, (_, scheme) => `${scheme}&#58;`);
}

export function escapeXml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      case "'":
        return "&apos;";
      default:
        return ch;
    }
  });
}

function safeCoord(n: number, fallback = 0): string {
  if (!Number.isFinite(n)) return String(fallback);
  return String(Math.round(n * 100) / 100);
}

export function exportRestorationJson(
  recipe: PhotoRestorationRecipe,
  metrics: PhotoRestorationMetrics,
  label: string,
  updatedAt = new Date().toISOString(),
): string {
  const payload: PhotoRestorationPackPayload = {
    format: PHOTO_RESTORATION_FORMAT,
    schemaVersion: PHOTO_RESTORATION_SCHEMA_VERSION,
    label: label.trim().length > 0 ? label.trim() : "写真修復レシピ",
    updatedAt,
    recipe: { ...recipe },
    metrics: { ...metrics },
  };
  return JSON.stringify(payload, null, 2);
}

export function exportRestorationCsv(
  recipe: PhotoRestorationRecipe,
  metrics: PhotoRestorationMetrics,
  label: string,
  updatedAt = new Date().toISOString(),
): string {
  const rows: Array<Array<string | number>> = [
    ["項目", "値", "単位・備考"],
    ["レシピ名", label, updatedAt],
    ["輝度ノイズ除去", recipe.lumaStrength, "%"],
    ["色差ノイズ除去", recipe.chromaStrength, "%"],
    ["パッチ半径", recipe.patchRadius, "px"],
    ["かすみ除去", recipe.dehaze, "%"],
    ["明瞭度", recipe.clarity, "%"],
    ["輪郭強調量", recipe.sharpenAmount, "%"],
    ["強調半径", recipe.sharpenRadius, "px"],
    ["平坦部保護しきい値", recipe.sharpenThreshold, "%"],
    [
      "輝度ノイズ低減度",
      Number.isFinite(metrics.lumaNoiseReductionPct) ? metrics.lumaNoiseReductionPct : "—",
      "%",
    ],
    [
      "色差ノイズ低減度",
      Number.isFinite(metrics.chromaNoiseReductionPct) ? metrics.chromaNoiseReductionPct : "—",
      "%",
    ],
    [
      "エッジ鮮鋭度変化",
      Number.isFinite(metrics.edgeSharpnessDeltaPct) ? metrics.edgeSharpnessDeltaPct : "—",
      "%",
    ],
    [
      "平坦部ノイズ変化",
      Number.isFinite(metrics.flatNoiseDeltaPct) ? metrics.flatNoiseDeltaPct : "—",
      "%",
    ],
    [
      "コントラスト回復度",
      Number.isFinite(metrics.contrastRecoveryPct) ? metrics.contrastRecoveryPct : "—",
      "%",
    ],
    ["平均色差", Number.isFinite(metrics.meanColorDelta) ? metrics.meanColorDelta : "—", "%"],
  ];
  const body = rows.map((row) => row.map((cell) => escapeCsvCell(cell)).join(",")).join("\n");
  // Exactly one leading UTF-8 BOM
  return `\uFEFF${body}\n`;
}

export function exportRestorationMarkdown(
  recipe: PhotoRestorationRecipe,
  metrics: PhotoRestorationMetrics,
  label: string,
  updatedAt = new Date().toISOString(),
): string {
  const lines = [
    `# 写真修復・RAW現像レポート: ${escapeMarkdownCell(label)}`,
    "",
    `- 更新日時: ${escapeMarkdownCell(updatedAt)}`,
    `- 適用プリセット: ${escapeMarkdownCell(detectActivePresetId(recipe))}`,
    "",
    "## 調整レシピ",
    "",
    "| 項目 | 値 |",
    "| :--- | ---: |",
    `| 輝度ノイズ除去 | ${escapeMarkdownCell(Number.isFinite(recipe.lumaStrength) ? `${recipe.lumaStrength}%` : "—")} |`,
    `| 色差ノイズ除去 | ${escapeMarkdownCell(Number.isFinite(recipe.chromaStrength) ? `${recipe.chromaStrength}%` : "—")} |`,
    `| パッチ半径 | ${escapeMarkdownCell(Number.isFinite(recipe.patchRadius) ? `${recipe.patchRadius}px` : "—")} |`,
    `| かすみ除去 | ${escapeMarkdownCell(Number.isFinite(recipe.dehaze) ? `${recipe.dehaze}%` : "—")} |`,
    `| 明瞭度 | ${escapeMarkdownCell(Number.isFinite(recipe.clarity) ? `${recipe.clarity}%` : "—")} |`,
    `| 輪郭強調量 | ${escapeMarkdownCell(Number.isFinite(recipe.sharpenAmount) ? `${recipe.sharpenAmount}%` : "—")} |`,
    `| 強調半径 | ${escapeMarkdownCell(Number.isFinite(recipe.sharpenRadius) ? `${recipe.sharpenRadius.toFixed(1)}px` : "—")} |`,
    `| 平坦部保護しきい値 | ${escapeMarkdownCell(Number.isFinite(recipe.sharpenThreshold) ? `${recipe.sharpenThreshold}%` : "—")} |`,
    "",
    "## 画質指標（実バッファ比較）",
    "",
    "| 指標 | 変化値 |",
    "| :--- | ---: |",
    `| 輝度ノイズ低減度 | ${escapeMarkdownCell(formatMetricNumber(metrics.lumaNoiseReductionPct))} |`,
    `| 色差ノイズ低減度 | ${escapeMarkdownCell(formatMetricNumber(metrics.chromaNoiseReductionPct))} |`,
    `| エッジ鮮鋭度変化 | ${escapeMarkdownCell(formatMetricNumber(metrics.edgeSharpnessDeltaPct))} |`,
    `| 平坦部ノイズ変化 | ${escapeMarkdownCell(formatMetricNumber(metrics.flatNoiseDeltaPct))} |`,
    `| コントラスト回復度 | ${escapeMarkdownCell(formatMetricNumber(metrics.contrastRecoveryPct))} |`,
    `| 平均色差 | ${escapeMarkdownCell(formatMetricNumber(metrics.meanColorDelta))} |`,
    "",
  ];
  return lines.join("\n");
}

function resolveHexColor(color: string, fallback: string): string {
  return /^#[0-9a-fA-F]{6}$/.test(color.trim()) ? color.trim() : fallback;
}

export function exportRestorationSvg(
  recipe: PhotoRestorationRecipe,
  metrics: PhotoRestorationMetrics,
  label: string,
  theme: PhotoRestorationSvgTheme = DARK_SVG_THEME,
): string {
  const bg = resolveHexColor(theme.bg, DARK_SVG_THEME.bg);
  const surface = resolveHexColor(theme.surface, DARK_SVG_THEME.surface);
  const border = resolveHexColor(theme.border, DARK_SVG_THEME.border);
  const textPrimary = resolveHexColor(theme.textPrimary, DARK_SVG_THEME.textPrimary);
  const textSecondary = resolveHexColor(theme.textSecondary, DARK_SVG_THEME.textSecondary);
  const accent = resolveHexColor(theme.accent, DARK_SVG_THEME.accent);
  const ok = resolveHexColor(theme.ok, DARK_SVG_THEME.ok);
  const warn = resolveHexColor(theme.warn, DARK_SVG_THEME.warn);

  const safeLabel = escapeXml(sanitizeLocalPaths(label));
  const bars: Array<{ name: string; val: number; color: string }> = [
    { name: "輝度NR低減", val: metrics.lumaNoiseReductionPct, color: ok },
    { name: "色差NR低減", val: metrics.chromaNoiseReductionPct, color: ok },
    { name: "エッジ鮮鋭度", val: metrics.edgeSharpnessDeltaPct, color: accent },
    {
      name: "平坦部ノイズ",
      val: metrics.flatNoiseDeltaPct,
      color: metrics.flatNoiseDeltaPct > 5 ? warn : ok,
    },
    { name: "コントラスト回復", val: metrics.contrastRecoveryPct, color: accent },
    { name: "平均色差", val: metrics.meanColorDelta, color: textSecondary },
  ];

  const rowsSvg = bars
    .map((b, idx) => {
      const y = 78 + idx * 34;
      const finite = Number.isFinite(b.val);
      const clampedMag = finite ? Math.max(0, Math.min(100, Math.abs(b.val))) : 0;
      const w = (clampedMag / 100) * 260;
      const txt = finite ? `${b.val > 0 ? "+" : ""}${b.val.toFixed(1)}%` : "—";
      return [
        `<text x="24" y="${safeCoord(y + 14)}" fill="${textSecondary}" font-size="12" font-family="sans-serif">${escapeXml(b.name)}</text>`,
        `<rect x="148" y="${safeCoord(y + 2)}" width="260" height="14" rx="2" fill="${bg}" stroke="${border}" stroke-width="1"/>`,
        `<rect x="148" y="${safeCoord(y + 2)}" width="${safeCoord(w)}" height="14" rx="2" fill="${b.color}"/>`,
        `<text x="420" y="${safeCoord(y + 14)}" fill="${textPrimary}" font-size="12" font-family="monospace">${escapeXml(txt)}</text>`,
      ].join("");
    })
    .join("");

  const subtitle = `LumaNR:${safeCoord(recipe.lumaStrength)}% ChromaNR:${safeCoord(recipe.chromaStrength)}% Dehaze:${safeCoord(recipe.dehaze)}% Clarity:${safeCoord(recipe.clarity)}% Sharpen:${safeCoord(recipe.sharpenAmount)}%`;

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="520" height="304" viewBox="0 0 520 304">`,
    `<rect x="0" y="0" width="520" height="304" rx="6" fill="${bg}"/>`,
    `<rect x="10" y="10" width="500" height="284" rx="4" fill="${surface}" stroke="${border}" stroke-width="1"/>`,
    `<text x="24" y="36" fill="${textPrimary}" font-size="15" font-weight="600" font-family="sans-serif">${safeLabel}</text>`,
    `<text x="24" y="56" fill="${textSecondary}" font-size="11" font-family="monospace">${escapeXml(subtitle)}</text>`,
    rowsSvg,
    `</svg>`,
  ].join("");
}
