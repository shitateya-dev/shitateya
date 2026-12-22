export type PhotoDetailPresetId =
  | "landscape_dehaze"
  | "portrait_soft_skin"
  | "product_crisp_sharp"
  | "lowlight_denoise"
  | "thumbnail_pop";

export interface PhotoDetailDehazeSpec {
  readonly enabled: boolean;
  readonly presetId: PhotoDetailPresetId | "custom";
  readonly showBeforeOriginal: boolean;
  /** Midtone local micro-contrast (-100..+100) */
  readonly clarity: number;
  /** Medium-frequency surface crispness (-100..+100) */
  readonly texture: number;
  /** Atmospheric haze removal / mist addition (-100..+100) */
  readonly dehaze: number;
  /** Unsharp Mask amount (0..200) */
  readonly sharpenAmount: number;
  /** Unsharp Mask radius in px (0.5..4.0) */
  readonly sharpenRadius: number;
  /** Unsharp Mask luminance edge threshold (0..40) */
  readonly sharpenThreshold: number;
  /** Edge-preserving luminance noise reduction (0..100) */
  readonly lumaNoiseReduction: number;
  /** YCbCr Cb/Cr chroma speckle noise reduction (0..100) */
  readonly chromaNoiseReduction: number;
}

export interface PhotoDetailPresetDefinition {
  readonly id: PhotoDetailPresetId;
  readonly label: string;
  readonly description: string;
  readonly params: {
    readonly clarity: number;
    readonly texture: number;
    readonly dehaze: number;
    readonly sharpenAmount: number;
    readonly sharpenRadius: number;
    readonly sharpenThreshold: number;
    readonly lumaNoiseReduction: number;
    readonly chromaNoiseReduction: number;
  };
}

export interface DetailDehazeImageDataLike {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

export const PHOTO_DETAIL_CLARITY_MIN = -100;
export const PHOTO_DETAIL_CLARITY_MAX = 100;
export const PHOTO_DETAIL_TEXTURE_MIN = -100;
export const PHOTO_DETAIL_TEXTURE_MAX = 100;
export const PHOTO_DETAIL_DEHAZE_MIN = -100;
export const PHOTO_DETAIL_DEHAZE_MAX = 100;
export const PHOTO_DETAIL_SHARPEN_AMOUNT_MIN = 0;
export const PHOTO_DETAIL_SHARPEN_AMOUNT_MAX = 200;
export const PHOTO_DETAIL_SHARPEN_RADIUS_MIN = 0.5;
export const PHOTO_DETAIL_SHARPEN_RADIUS_MAX = 4.0;
export const PHOTO_DETAIL_SHARPEN_THRESHOLD_MIN = 0;
export const PHOTO_DETAIL_SHARPEN_THRESHOLD_MAX = 40;
export const PHOTO_DETAIL_LUMA_NR_MIN = 0;
export const PHOTO_DETAIL_LUMA_NR_MAX = 100;
export const PHOTO_DETAIL_CHROMA_NR_MIN = 0;
export const PHOTO_DETAIL_CHROMA_NR_MAX = 100;

export const PHOTO_DETAIL_PRESETS: readonly PhotoDetailPresetDefinition[] = Object.freeze([
  {
    id: "landscape_dehaze",
    label: "風景くっきり・かすみ除去",
    description: "空気のもやを払い、遠景の立体感と黒締まりを引き出します",
    params: {
      dehaze: 48,
      clarity: 28,
      texture: 20,
      sharpenAmount: 65,
      sharpenRadius: 1.2,
      sharpenThreshold: 5,
      lumaNoiseReduction: 8,
      chromaNoiseReduction: 15,
    },
  },
  {
    id: "portrait_soft_skin",
    label: "人物・柔らかな肌質感",
    description: "細かな肌荒れを優しく整えつつ、目元の輪郭を自然に残します",
    params: {
      dehaze: 4,
      clarity: -14,
      texture: -38,
      sharpenAmount: 35,
      sharpenRadius: 1.0,
      sharpenThreshold: 12,
      lumaNoiseReduction: 22,
      chromaNoiseReduction: 25,
    },
  },
  {
    id: "product_crisp_sharp",
    label: "商品・3D鮮鋭シャープ",
    description: "素材感とエッジをくっきり際立たせ、立体的な質感に仕上げます",
    params: {
      dehaze: 18,
      clarity: 38,
      texture: 45,
      sharpenAmount: 115,
      sharpenRadius: 1.1,
      sharpenThreshold: 3,
      lumaNoiseReduction: 6,
      chromaNoiseReduction: 10,
    },
  },
  {
    id: "lowlight_denoise",
    label: "暗所高感度ノイズ低減",
    description: "ざらつきとカラーノイズを抑え、輪郭を崩さず滑らかに保ちます",
    params: {
      dehaze: 12,
      clarity: 8,
      texture: -10,
      sharpenAmount: 30,
      sharpenRadius: 1.4,
      sharpenThreshold: 14,
      lumaNoiseReduction: 68,
      chromaNoiseReduction: 75,
    },
  },
  {
    id: "thumbnail_pop",
    label: "サムネイル明瞭ポップ",
    description: "縮小表示でも視認性の高い力強いコントラストと鮮鋭感を作ります",
    params: {
      dehaze: 32,
      clarity: 52,
      texture: 35,
      sharpenAmount: 105,
      sharpenRadius: 1.5,
      sharpenThreshold: 4,
      lumaNoiseReduction: 10,
      chromaNoiseReduction: 15,
    },
  },
]);

const PRESET_BY_ID: Readonly<Record<PhotoDetailPresetId, PhotoDetailPresetDefinition>> =
  PHOTO_DETAIL_PRESETS.reduce(
    (acc, preset) => {
      acc[preset.id] = preset;
      return acc;
    },
    {} as Record<PhotoDetailPresetId, PhotoDetailPresetDefinition>,
  );

export function isPhotoDetailPresetId(value: unknown): value is PhotoDetailPresetId {
  return typeof value === "string" && value in PRESET_BY_ID;
}

export function getPhotoDetailPreset(presetId: PhotoDetailPresetId): PhotoDetailPresetDefinition {
  return PRESET_BY_ID[presetId];
}

export function clampPhotoDetailNumber(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

export function createDefaultPhotoDetailDehazeSpec(): PhotoDetailDehazeSpec {
  return {
    enabled: true,
    presetId: "custom",
    showBeforeOriginal: false,
    clarity: 0,
    texture: 0,
    dehaze: 0,
    sharpenAmount: 0,
    sharpenRadius: 1.2,
    sharpenThreshold: 4,
    lumaNoiseReduction: 0,
    chromaNoiseReduction: 0,
  };
}

export function createPhotoDetailSpecFromPreset(
  presetId: PhotoDetailPresetId,
): PhotoDetailDehazeSpec {
  const preset = PRESET_BY_ID[presetId];
  return {
    enabled: true,
    presetId: preset.id,
    showBeforeOriginal: false,
    ...preset.params,
  };
}

export function normalizePhotoDetailDehazeSpec(raw: unknown): PhotoDetailDehazeSpec {
  const defaults = createDefaultPhotoDetailDehazeSpec();
  if (!raw || typeof raw !== "object") return defaults;
  const r = raw as Record<string, unknown>;
  const presetId: PhotoDetailPresetId | "custom" = isPhotoDetailPresetId(r.presetId)
    ? r.presetId
    : "custom";

  return {
    enabled: typeof r.enabled === "boolean" ? r.enabled : defaults.enabled,
    presetId,
    showBeforeOriginal:
      typeof r.showBeforeOriginal === "boolean"
        ? r.showBeforeOriginal
        : defaults.showBeforeOriginal,
    clarity: Math.round(
      clampPhotoDetailNumber(
        r.clarity,
        PHOTO_DETAIL_CLARITY_MIN,
        PHOTO_DETAIL_CLARITY_MAX,
        defaults.clarity,
      ),
    ),
    texture: Math.round(
      clampPhotoDetailNumber(
        r.texture,
        PHOTO_DETAIL_TEXTURE_MIN,
        PHOTO_DETAIL_TEXTURE_MAX,
        defaults.texture,
      ),
    ),
    dehaze: Math.round(
      clampPhotoDetailNumber(
        r.dehaze,
        PHOTO_DETAIL_DEHAZE_MIN,
        PHOTO_DETAIL_DEHAZE_MAX,
        defaults.dehaze,
      ),
    ),
    sharpenAmount: Math.round(
      clampPhotoDetailNumber(
        r.sharpenAmount,
        PHOTO_DETAIL_SHARPEN_AMOUNT_MIN,
        PHOTO_DETAIL_SHARPEN_AMOUNT_MAX,
        defaults.sharpenAmount,
      ),
    ),
    sharpenRadius:
      Math.round(
        clampPhotoDetailNumber(
          r.sharpenRadius,
          PHOTO_DETAIL_SHARPEN_RADIUS_MIN,
          PHOTO_DETAIL_SHARPEN_RADIUS_MAX,
          defaults.sharpenRadius,
        ) * 10,
      ) / 10,
    sharpenThreshold: Math.round(
      clampPhotoDetailNumber(
        r.sharpenThreshold,
        PHOTO_DETAIL_SHARPEN_THRESHOLD_MIN,
        PHOTO_DETAIL_SHARPEN_THRESHOLD_MAX,
        defaults.sharpenThreshold,
      ),
    ),
    lumaNoiseReduction: Math.round(
      clampPhotoDetailNumber(
        r.lumaNoiseReduction,
        PHOTO_DETAIL_LUMA_NR_MIN,
        PHOTO_DETAIL_LUMA_NR_MAX,
        defaults.lumaNoiseReduction,
      ),
    ),
    chromaNoiseReduction: Math.round(
      clampPhotoDetailNumber(
        r.chromaNoiseReduction,
        PHOTO_DETAIL_CHROMA_NR_MIN,
        PHOTO_DETAIL_CHROMA_NR_MAX,
        defaults.chromaNoiseReduction,
      ),
    ),
  };
}

/**
 * Returns true if any non-zero detail/dehaze/sharpen/denoise adjustment parameter is configured.
 */
export function hasNonZeroPhotoDetailParams(
  spec: PhotoDetailDehazeSpec | null | undefined,
): boolean {
  if (!spec) return false;
  return (
    spec.clarity !== 0 ||
    spec.texture !== 0 ||
    spec.dehaze !== 0 ||
    spec.sharpenAmount > 0 ||
    spec.lumaNoiseReduction > 0 ||
    spec.chromaNoiseReduction > 0
  );
}

/**
 * Returns true only when this spec should actively transform pixels (fast-path guard).
 */
export function hasActivePhotoDetailDehaze(
  spec: PhotoDetailDehazeSpec | null | undefined,
): boolean {
  if (!spec?.enabled || spec.showBeforeOriginal) return false;
  return hasNonZeroPhotoDetailParams(spec);
}

function clampByte(v: number): number {
  if (v <= 0) return 0;
  if (v >= 255) return 255;
  return Math.round(v);
}

function clamp01(v: number): number {
  if (v <= 0) return 0;
  if (v >= 1) return 1;
  return v;
}

/**
 * Separable O(N) sliding box blur for a single Float32 plane (1 pass = horizontal + vertical).
 */
function separableBoxBlur(
  src: Float32Array,
  dst: Float32Array,
  scratch: Float32Array,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.max(1, Math.round(radius));
  const invWindow = 1 / (2 * r + 1);

  // Horizontal pass: src -> scratch
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * width;
    let sum = src[rowOff] * (r + 1);
    for (let dx = 1; dx <= r; dx += 1) {
      const xClamped = dx < width ? dx : width - 1;
      sum += src[rowOff + xClamped];
    }
    for (let x = 0; x < width; x += 1) {
      scratch[rowOff + x] = sum * invWindow;
      const addX = Math.min(x + r + 1, width - 1);
      const subX = Math.max(x - r, 0);
      sum += src[rowOff + addX] - src[rowOff + subX];
    }
  }

  // Vertical pass: scratch -> dst
  for (let x = 0; x < width; x += 1) {
    let sum = scratch[x] * (r + 1);
    for (let dy = 1; dy <= r; dy += 1) {
      const yClamped = dy < height ? dy : height - 1;
      sum += scratch[yClamped * width + x];
    }
    for (let y = 0; y < height; y += 1) {
      dst[y * width + x] = sum * invWindow;
      const addY = Math.min(y + r + 1, height - 1);
      const subY = Math.max(y - r, 0);
      sum += scratch[addY * width + x] - scratch[subY * width + x];
    }
  }
}

/**
 * Two-pass separable box blur approximating a smooth tent/Gaussian kernel in O(N).
 */
function smoothBoxBlur(
  src: Float32Array,
  dst: Float32Array,
  scratch: Float32Array,
  temp: Float32Array,
  width: number,
  height: number,
  radius: number,
): void {
  separableBoxBlur(src, temp, scratch, width, height, radius);
  separableBoxBlur(temp, dst, scratch, width, height, radius);
}

/**
 * Separable O(N) sliding-window minimum (morphological erosion) for Dark Channel estimation.
 */
function separableMinFilter(
  src: Float32Array,
  dst: Float32Array,
  scratch: Float32Array,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.max(1, Math.round(radius));
  const dequeIdx = new Int32Array(Math.max(width, height));

  // Horizontal pass
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * width;
    let head = 0;
    let tail = 0;
    const initEnd = Math.min(width - 1, r);
    for (let x = 0; x <= initEnd; x += 1) {
      const val = src[rowOff + x];
      while (tail > head && src[rowOff + dequeIdx[tail - 1]] >= val) {
        tail -= 1;
      }
      dequeIdx[tail] = x;
      tail += 1;
    }
    for (let x = 0; x < width; x += 1) {
      const left = x - r;
      while (tail > head && dequeIdx[head] < left) {
        head += 1;
      }
      scratch[rowOff + x] = src[rowOff + dequeIdx[head]];
      const nextRight = x + r + 1;
      if (nextRight < width) {
        const val = src[rowOff + nextRight];
        while (tail > head && src[rowOff + dequeIdx[tail - 1]] >= val) {
          tail -= 1;
        }
        dequeIdx[tail] = nextRight;
        tail += 1;
      }
    }
  }

  // Vertical pass
  for (let x = 0; x < width; x += 1) {
    let head = 0;
    let tail = 0;
    const initEnd = Math.min(height - 1, r);
    for (let y = 0; y <= initEnd; y += 1) {
      const val = scratch[y * width + x];
      while (tail > head && scratch[dequeIdx[tail - 1] * width + x] >= val) {
        tail -= 1;
      }
      dequeIdx[tail] = y;
      tail += 1;
    }
    for (let y = 0; y < height; y += 1) {
      const top = y - r;
      while (tail > head && dequeIdx[head] < top) {
        head += 1;
      }
      dst[y * width + x] = scratch[dequeIdx[head] * width + x];
      const nextBottom = y + r + 1;
      if (nextBottom < height) {
        const val = scratch[nextBottom * width + x];
        while (tail > head && scratch[dequeIdx[tail - 1] * width + x] >= val) {
          tail -= 1;
        }
        dequeIdx[tail] = nextBottom;
        tail += 1;
      }
    }
  }
}

/**
 * Separable Gaussian blur for fractional Unsharp Mask radii (0.5..4.0 px).
 */
function separableGaussianBlur(
  src: Float32Array,
  dst: Float32Array,
  scratch: Float32Array,
  width: number,
  height: number,
  sigma: number,
): void {
  const safeSigma = Math.max(0.35, sigma);
  const radius = Math.max(1, Math.min(10, Math.ceil(safeSigma * 2.2)));
  const kernel = new Float32Array(radius * 2 + 1);
  const invTwoSigmaSq = 1 / (2 * safeSigma * safeSigma);
  let kSum = 0;
  for (let i = -radius; i <= radius; i += 1) {
    const w = Math.exp(-(i * i) * invTwoSigmaSq);
    kernel[i + radius] = w;
    kSum += w;
  }
  const invSum = 1 / kSum;
  for (let i = 0; i < kernel.length; i += 1) {
    kernel[i] *= invSum;
  }

  // Horizontal pass
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * width;
    for (let x = 0; x < width; x += 1) {
      let acc = 0;
      for (let k = -radius; k <= radius; k += 1) {
        let sx = x + k;
        if (sx < 0) sx = 0;
        else if (sx >= width) sx = width - 1;
        acc += src[rowOff + sx] * kernel[k + radius];
      }
      scratch[rowOff + x] = acc;
    }
  }

  // Vertical pass
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * width;
    for (let x = 0; x < width; x += 1) {
      let acc = 0;
      for (let k = -radius; k <= radius; k += 1) {
        let sy = y + k;
        if (sy < 0) sy = 0;
        else if (sy >= height) sy = height - 1;
        acc += scratch[sy * width + x] * kernel[k + radius];
      }
      dst[rowOff + x] = acc;
    }
  }
}

/**
 * Pass 1: YCbCr Chroma Noise Reduction + Edge-Preserving Bilateral-Lite Luminance Noise Reduction.
 * Operates in 0..255 float RGB planes before Dehaze / Clarity / Sharpen so sensor grain is never amplified.
 */
function applyNoiseReductionPass(
  rPlane: Float32Array,
  gPlane: Float32Array,
  bPlane: Float32Array,
  width: number,
  height: number,
  lumaNR: number,
  chromaNR: number,
  scratchA: Float32Array,
  scratchB: Float32Array,
): void {
  const pixelCount = width * height;
  const yPlane = new Float32Array(pixelCount);
  const cbPlane = new Float32Array(pixelCount);
  const crPlane = new Float32Array(pixelCount);

  for (let i = 0; i < pixelCount; i += 1) {
    const r = rPlane[i];
    const g = gPlane[i];
    const b = bPlane[i];
    yPlane[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    cbPlane[i] = -0.168736 * r - 0.331264 * g + 0.5 * b;
    crPlane[i] = 0.5 * r - 0.418688 * g - 0.081312 * b;
  }

  // 1a. Chroma Noise Reduction: smooth Cb and Cr aggressively while leaving Y 100% untouched
  if (chromaNR > 0) {
    const mix = clamp01(chromaNR / 100);
    const radius = Math.max(1, Math.round(1 + mix * 4.5));
    const cbSmooth = new Float32Array(pixelCount);
    const crSmooth = new Float32Array(pixelCount);
    smoothBoxBlur(cbPlane, cbSmooth, scratchA, scratchB, width, height, radius);
    smoothBoxBlur(crPlane, crSmooth, scratchA, scratchB, width, height, radius);
    for (let i = 0; i < pixelCount; i += 1) {
      cbPlane[i] = cbPlane[i] * (1 - mix) + cbSmooth[i] * mix;
      crPlane[i] = crPlane[i] * (1 - mix) + crSmooth[i] * mix;
    }
  }

  // 1b. Luminance Noise Reduction: impulse despike + separable bilateral-lite edge-preserving filter
  if (lumaNR > 0) {
    const strength = clamp01(lumaNR / 100);
    const despiked = new Float32Array(yPlane);
    const neighbors = new Float32Array(8);

    // Subtle 3x3 outlier despike removes salt-and-pepper spikes without softening step edges
    for (let y = 1; y < height - 1; y += 1) {
      const rowOff = y * width;
      for (let x = 1; x < width - 1; x += 1) {
        const idx = rowOff + x;
        const center = yPlane[idx];
        neighbors[0] = yPlane[idx - width - 1];
        neighbors[1] = yPlane[idx - width];
        neighbors[2] = yPlane[idx - width + 1];
        neighbors[3] = yPlane[idx - 1];
        neighbors[4] = yPlane[idx + 1];
        neighbors[5] = yPlane[idx + width - 1];
        neighbors[6] = yPlane[idx + width];
        neighbors[7] = yPlane[idx + width + 1];

        let minN = neighbors[0];
        let maxN = neighbors[0];
        let sumN = 0;
        for (let k = 0; k < 8; k += 1) {
          const v = neighbors[k];
          if (v < minN) minN = v;
          if (v > maxN) maxN = v;
          sumN += v;
        }
        // Only pull pixels strictly outside all 8 neighbors (true isolated salt-and-pepper impulse)
        if (center > maxN + 12 || center < minN - 12) {
          const avgN = sumN * 0.125;
          despiked[idx] = center * (1 - strength) + avgN * strength;
        }
      }
    }

    const radius = strength >= 0.45 ? 2 : 1;
    const sigmaR = 12 + strength * 58;
    const invTwoSigmaRSq = 1 / (2 * sigmaR * sigmaR);
    const spatialW = new Float32Array(radius * 2 + 1);
    const sigmaS = Math.max(1, radius * 0.9);
    for (let k = -radius; k <= radius; k += 1) {
      spatialW[k + radius] = Math.exp(-(k * k) / (2 * sigmaS * sigmaS));
    }

    // Horizontal bilateral pass: despiked -> scratchA
    for (let y = 0; y < height; y += 1) {
      const rowOff = y * width;
      for (let x = 0; x < width; x += 1) {
        const c = despiked[rowOff + x];
        let wSum = 0;
        let vSum = 0;
        for (let k = -radius; k <= radius; k += 1) {
          let sx = x + k;
          if (sx < 0) sx = 0;
          else if (sx >= width) sx = width - 1;
          const nv = despiked[rowOff + sx];
          const diff = nv - c;
          const w = spatialW[k + radius] * Math.exp(-(diff * diff) * invTwoSigmaRSq);
          wSum += w;
          vSum += nv * w;
        }
        scratchA[rowOff + x] = wSum > 0 ? vSum / wSum : c;
      }
    }

    // Vertical bilateral pass: scratchA -> scratchB
    for (let y = 0; y < height; y += 1) {
      const rowOff = y * width;
      for (let x = 0; x < width; x += 1) {
        const c = scratchA[rowOff + x];
        let wSum = 0;
        let vSum = 0;
        for (let k = -radius; k <= radius; k += 1) {
          let sy = y + k;
          if (sy < 0) sy = 0;
          else if (sy >= height) sy = height - 1;
          const nv = scratchA[sy * width + x];
          const diff = nv - c;
          const w = spatialW[k + radius] * Math.exp(-(diff * diff) * invTwoSigmaRSq);
          wSum += w;
          vSum += nv * w;
        }
        scratchB[rowOff + x] = wSum > 0 ? vSum / wSum : c;
      }
    }

    for (let i = 0; i < pixelCount; i += 1) {
      yPlane[i] = yPlane[i] * (1 - strength) + scratchB[i] * strength;
    }
  }

  for (let i = 0; i < pixelCount; i += 1) {
    const y = yPlane[i];
    const cb = cbPlane[i];
    const cr = crPlane[i];
    rPlane[i] = Math.max(0, Math.min(255, y + 1.402 * cr));
    gPlane[i] = Math.max(0, Math.min(255, y - 0.344136 * cb - 0.714136 * cr));
    bPlane[i] = Math.max(0, Math.min(255, y + 1.772 * cb));
  }
}

/**
 * Pass 2: Dark-Channel Prior Atmospheric Veil Estimation & Transmission Recovery (Dehaze).
 * Positive dehaze removes fog/backlit veil and restores deep blacks & vivid colors.
 * Negative dehaze adds soft dreamy atmospheric mist.
 */
function applyDehazePass(
  rPlane: Float32Array,
  gPlane: Float32Array,
  bPlane: Float32Array,
  width: number,
  height: number,
  dehaze: number,
  scratchA: Float32Array,
  scratchB: Float32Array,
): void {
  const pixelCount = width * height;
  if (dehaze < 0) {
    const mist = clamp01(-dehaze / 100);
    const transmission = 1 - 0.56 * mist;
    const veilR = 235;
    const veilG = 240;
    const veilB = 247;
    const veilMix = 1 - transmission;
    for (let i = 0; i < pixelCount; i += 1) {
      rPlane[i] = Math.max(0, Math.min(255, rPlane[i] * transmission + veilR * veilMix));
      gPlane[i] = Math.max(0, Math.min(255, gPlane[i] * transmission + veilG * veilMix));
      bPlane[i] = Math.max(0, Math.min(255, bPlane[i] * transmission + veilB * veilMix));
    }
    return;
  }

  const strength = clamp01(dehaze / 100);
  const inv255 = 1 / 255;
  const minChannel = new Float32Array(pixelCount);
  for (let i = 0; i < pixelCount; i += 1) {
    const r = rPlane[i] * inv255;
    const g = gPlane[i] * inv255;
    const b = bPlane[i] * inv255;
    minChannel[i] = Math.min(r, g, b);
  }

  const patchRadius = Math.max(2, Math.min(7, Math.round(Math.min(width, height) / 40)));
  const darkChannel = new Float32Array(pixelCount);
  separableMinFilter(minChannel, darkChannel, scratchA, width, height, patchRadius);

  // Estimate atmospheric light A from top ~1% brightest pixels in the dark channel
  const hist = new Uint32Array(256);
  for (let i = 0; i < pixelCount; i += 1) {
    const bin = Math.max(0, Math.min(255, Math.floor(darkChannel[i] * 255)));
    hist[bin] += 1;
  }
  const targetTopCount = Math.max(1, Math.floor(pixelCount * 0.01));
  let accCount = 0;
  let thresholdBin = 255;
  for (let bin = 255; bin >= 0; bin -= 1) {
    accCount += hist[bin];
    if (accCount >= targetTopCount) {
      thresholdBin = bin;
      break;
    }
  }
  const darkThreshold = thresholdBin * inv255;

  let sumAr = 0;
  let sumAg = 0;
  let sumAb = 0;
  let countA = 0;
  for (let i = 0; i < pixelCount; i += 1) {
    if (darkChannel[i] >= darkThreshold) {
      sumAr += rPlane[i] * inv255;
      sumAg += gPlane[i] * inv255;
      sumAb += bPlane[i] * inv255;
      countA += 1;
    }
  }
  const atmR = countA > 0 ? Math.max(0.55, Math.min(0.99, sumAr / countA)) : 0.9;
  const atmG = countA > 0 ? Math.max(0.55, Math.min(0.99, sumAg / countA)) : 0.9;
  const atmB = countA > 0 ? Math.max(0.55, Math.min(0.99, sumAb / countA)) : 0.9;

  // Normalized dark channel & smooth transmission map refinement
  for (let i = 0; i < pixelCount; i += 1) {
    const nr = (rPlane[i] * inv255) / atmR;
    const ng = (gPlane[i] * inv255) / atmG;
    const nb = (bPlane[i] * inv255) / atmB;
    minChannel[i] = Math.min(nr, ng, nb);
  }
  separableMinFilter(minChannel, darkChannel, scratchA, width, height, patchRadius);

  const omega = 0.85 * strength;
  const tMin = Math.max(0.18, 1 - 0.78 * strength);
  const tRaw = new Float32Array(pixelCount);
  for (let i = 0; i < pixelCount; i += 1) {
    const tVal = 1 - omega * darkChannel[i];
    tRaw[i] = Math.max(tMin, Math.min(1, tVal));
  }
  const tSmooth = new Float32Array(pixelCount);
  separableBoxBlur(tRaw, tSmooth, scratchA, width, height, patchRadius);

  // Recover scene radiance J = (I - A) / t + A with subtle vibrance restoration
  const satBoost = 1 + 0.16 * strength;
  const atmR255 = atmR * 255;
  const atmG255 = atmG * 255;
  const atmB255 = atmB * 255;
  for (let i = 0; i < pixelCount; i += 1) {
    const t = Math.max(tMin, Math.min(1, tSmooth[i] * 0.75 + tRaw[i] * 0.25));
    const invT = 1 / t;
    let r = (rPlane[i] - atmR255) * invT + atmR255;
    let g = (gPlane[i] - atmG255) * invT + atmG255;
    let b = (bPlane[i] - atmB255) * invT + atmB255;

    // Gentle saturation recovery around luminance
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    r = luma + (r - luma) * satBoost;
    g = luma + (g - luma) * satBoost;
    b = luma + (b - luma) * satBoost;

    rPlane[i] = Math.max(0, Math.min(255, r));
    gPlane[i] = Math.max(0, Math.min(255, g));
    bPlane[i] = Math.max(0, Math.min(255, b));
  }
  // Keep scratchB referenced cleanly in signature for buffer reuse symmetry
  void scratchB;
}

/**
 * Pass 3: Camera Raw Clarity (wide midtone micro-contrast weighted by 4 * l * (1 - l))
 * & Texture (2px-3px medium-frequency surface crispness).
 */
function applyClarityAndTexturePass(
  rPlane: Float32Array,
  gPlane: Float32Array,
  bPlane: Float32Array,
  width: number,
  height: number,
  clarity: number,
  texture: number,
  scratchA: Float32Array,
  scratchB: Float32Array,
): void {
  const pixelCount = width * height;
  const inv255 = 1 / 255;
  const luma = new Float32Array(pixelCount);
  for (let i = 0; i < pixelCount; i += 1) {
    luma[i] = (0.299 * rPlane[i] + 0.587 * gPlane[i] + 0.114 * bPlane[i]) * inv255;
  }

  const delta = new Float32Array(pixelCount);

  if (clarity !== 0) {
    const clarityStrength = (clarity / 100) * 1.15;
    const minDim = Math.min(width, height);
    const clarityRadius = Math.max(3, Math.min(18, Math.round(minDim / 20)));
    const blurred = new Float32Array(pixelCount);
    smoothBoxBlur(luma, blurred, scratchA, scratchB, width, height, clarityRadius);
    for (let i = 0; i < pixelCount; i += 1) {
      const l = clamp01(luma[i]);
      const midtoneBell = 4 * l * (1 - l);
      const highPass = l - blurred[i];
      delta[i] += clarityStrength * highPass * midtoneBell;
    }
  }

  if (texture !== 0) {
    const textureStrength = (texture / 100) * 0.95;
    const textureRadius = Math.min(width, height) >= 160 ? 3 : 2;
    const blurred = new Float32Array(pixelCount);
    smoothBoxBlur(luma, blurred, scratchA, scratchB, width, height, textureRadius);
    for (let i = 0; i < pixelCount; i += 1) {
      const l = clamp01(luma[i]);
      const tonalGuard = Math.max(0, 4 * l * (1 - l)) ** 0.35;
      const highPass = l - blurred[i];
      delta[i] += textureStrength * highPass * tonalGuard;
    }
  }

  for (let i = 0; i < pixelCount; i += 1) {
    const d255 = delta[i] * 255;
    if (d255 === 0) continue;
    rPlane[i] = Math.max(0, Math.min(255, rPlane[i] + d255));
    gPlane[i] = Math.max(0, Math.min(255, gPlane[i] + d255));
    bPlane[i] = Math.max(0, Math.min(255, bPlane[i] + d255));
  }
}

/**
 * Pass 4: Luminance-only Unsharp Mask with exact threshold gating so flat skies stay clean.
 */
function applyUnsharpMaskPass(
  rPlane: Float32Array,
  gPlane: Float32Array,
  bPlane: Float32Array,
  width: number,
  height: number,
  amountPct: number,
  radiusPx: number,
  threshold: number,
  scratchA: Float32Array,
): void {
  const pixelCount = width * height;
  const luma = new Float32Array(pixelCount);
  for (let i = 0; i < pixelCount; i += 1) {
    luma[i] = 0.299 * rPlane[i] + 0.587 * gPlane[i] + 0.114 * bPlane[i];
  }
  const blurred = new Float32Array(pixelCount);
  separableGaussianBlur(luma, blurred, scratchA, width, height, radiusPx);

  const amount = amountPct / 100;
  for (let i = 0; i < pixelCount; i += 1) {
    const diff = luma[i] - blurred[i];
    const absDiff = diff < 0 ? -diff : diff;
    if (absDiff <= threshold) continue;
    const excess = (absDiff - threshold) * (diff < 0 ? -1 : 1);
    const delta = amount * excess;
    rPlane[i] = Math.max(0, Math.min(255, rPlane[i] + delta));
    gPlane[i] = Math.max(0, Math.min(255, gPlane[i] + delta));
    bPlane[i] = Math.max(0, Math.min(255, bPlane[i] + delta));
  }
}

/**
 * Pure non-destructive Camera Raw Detail & Dehaze processor operating on RGBA pixel buffers.
 * Exact bit-identical fast-path (returns a byte-identical copy without touching pixels) when
 * disabled, showing before-original, or all strength parameters are zero.
 */
export function applyPhotoDetailDehazeToRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  spec: PhotoDetailDehazeSpec,
): Uint8ClampedArray {
  const pixelCount = width * height;
  if (width <= 0 || height <= 0 || rgba.length < pixelCount * 4) {
    return new Uint8ClampedArray(rgba);
  }
  if (!hasActivePhotoDetailDehaze(spec)) {
    return new Uint8ClampedArray(rgba);
  }

  // Scope processing to tight opaque bounding box so transparent layer margins
  // never bleed 0-luma halos into dehaze/clarity/unsharp-mask kernels.
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * width;
    for (let x = 0; x < width; x += 1) {
      if (rgba[(rowOff + x) * 4 + 3] > 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) {
    return new Uint8ClampedArray(rgba);
  }

  const subW = maxX - minX + 1;
  const subH = maxY - minY + 1;
  const subCount = subW * subH;
  const rPlane = new Float32Array(subCount);
  const gPlane = new Float32Array(subCount);
  const bPlane = new Float32Array(subCount);
  for (let sy = 0; sy < subH; sy += 1) {
    const srcRow = (minY + sy) * width + minX;
    const dstRow = sy * subW;
    for (let sx = 0; sx < subW; sx += 1) {
      const off = (srcRow + sx) * 4;
      rPlane[dstRow + sx] = rgba[off];
      gPlane[dstRow + sx] = rgba[off + 1];
      bPlane[dstRow + sx] = rgba[off + 2];
    }
  }

  const scratchA = new Float32Array(subCount);
  const scratchB = new Float32Array(subCount);

  if (spec.lumaNoiseReduction > 0 || spec.chromaNoiseReduction > 0) {
    applyNoiseReductionPass(
      rPlane,
      gPlane,
      bPlane,
      subW,
      subH,
      spec.lumaNoiseReduction,
      spec.chromaNoiseReduction,
      scratchA,
      scratchB,
    );
  }

  if (spec.dehaze !== 0) {
    applyDehazePass(rPlane, gPlane, bPlane, subW, subH, spec.dehaze, scratchA, scratchB);
  }

  if (spec.clarity !== 0 || spec.texture !== 0) {
    applyClarityAndTexturePass(
      rPlane,
      gPlane,
      bPlane,
      subW,
      subH,
      spec.clarity,
      spec.texture,
      scratchA,
      scratchB,
    );
  }

  if (spec.sharpenAmount > 0) {
    applyUnsharpMaskPass(
      rPlane,
      gPlane,
      bPlane,
      subW,
      subH,
      spec.sharpenAmount,
      spec.sharpenRadius,
      spec.sharpenThreshold,
      scratchA,
    );
  }

  const out = new Uint8ClampedArray(rgba);
  for (let sy = 0; sy < subH; sy += 1) {
    const dstRow = (minY + sy) * width + minX;
    const srcRow = sy * subW;
    for (let sx = 0; sx < subW; sx += 1) {
      const off = (dstRow + sx) * 4;
      const alpha = rgba[off + 3];
      if (alpha > 0) {
        const idx = srcRow + sx;
        out[off] = clampByte(rPlane[idx]);
        out[off + 1] = clampByte(gPlane[idx]);
        out[off + 2] = clampByte(bPlane[idx]);
        out[off + 3] = alpha;
      }
    }
  }
  return out;
}

/**
 * In-place ImageData adapter used by photoProRenderer (live canvas preview & PNG export).
 * Guaranteed zero-mutation fast-path when inactive.
 */
export function applyPhotoDetailDehazeToImageData(
  imageData: DetailDehazeImageDataLike,
  spec: PhotoDetailDehazeSpec | null | undefined,
): boolean {
  if (!spec || !hasActivePhotoDetailDehaze(spec)) {
    return false;
  }
  const next = applyPhotoDetailDehazeToRgba(
    imageData.data,
    imageData.width,
    imageData.height,
    spec,
  );
  imageData.data.set(next);
  return true;
}
