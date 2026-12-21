/**
 * DaVinci Resolve-grade Color Science Engine for:
 * 1. Auto White Balance (Robust Luminance-Weighted / Percentile Gray-World & White-Point Pick)
 * 2. Shot-to-Shot Color Match (Reinhard CIE L*a*b* Statistical Color Transfer)
 * 3. Interactive Split-Screen Reference Wipe Compositing (Vertical & Horizontal)
 *
 * Pure TypeScript module with zero DOM/I/O dependencies; every RGBA transform
 * is strictly non-destructive and preserves alpha channels verbatim.
 */

export interface WhiteBalanceSolution {
  /** Linear-light red channel multiplier */
  readonly rGain: number;
  /** Linear-light green channel multiplier */
  readonly gGain: number;
  /** Linear-light blue channel multiplier */
  readonly bGain: number;
  /** Color temperature shift in [-100, +100] (negative = cooler/blue, positive = warmer/amber) */
  readonly temperatureDelta: number;
  /** Color tint shift in [-100, +100] (negative = greener, positive = more magenta) */
  readonly tintDelta: number;
}

export interface ColorStatsLab {
  readonly meanL: number;
  readonly stdL: number;
  readonly meanA: number;
  readonly stdA: number;
  readonly meanB: number;
  readonly stdB: number;
}

export type WipeOrientation = "vertical" | "horizontal";

export type TestPlateVariant =
  "warm-cast" | "daylight" | "golden-hour" | "cool-cinema" | "studio-contrast";

export interface RgbaFrameBuffer {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

// D65 reference white point (CIE 1931 2-degree observer)
const D65_XN = 0.95047;
const D65_YN = 1.0;
const D65_ZN = 1.08883;

const LAB_EPSILON = 216 / 24389;
const LAB_KAPPA = 24389 / 27;
const LAB_DELTA = 6 / 29;
const LAB_DELTA_SQ_3 = 3 * LAB_DELTA * LAB_DELTA;
const LAB_OFFSET = 4 / 29;

// Rec. 709 / sRGB luminance weights
const LUMA_R = 0.2126;
const LUMA_G = 0.7152;
const LUMA_B = 0.0722;

const MIN_CHANNEL_GAIN = 0.2;
const MAX_CHANNEL_GAIN = 6.0;
const GAIN_EPSILON = 1e-4;
const TEMP_LOG2_SCALE = 45;
const TINT_LOG2_SCALE = 55;
const MAX_REINHARD_SCALE = 4.0;
const ALPHA_MIN_THRESHOLD = 16;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function clampUnit(value: number): number {
  return clamp(value, 0, 1);
}

function normalizeSignedZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

function roundToTenth(value: number): number {
  return normalizeSignedZero(Math.round(value * 10) / 10);
}

function roundGain(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/** Converts an 8-bit sRGB channel (0..255) into linear light [0, 1]. */
export function srgbChannelToLinear(channel8: number): number {
  const s = clampUnit(channel8 / 255);
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

/** Converts a linear light channel [0, 1] into an 8-bit sRGB byte [0, 255]. */
export function linearToSrgbChannel(linear: number): number {
  const c = clampUnit(linear);
  const s = c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
  return Math.round(clampUnit(s) * 255);
}

function labF(t: number): number {
  return t > LAB_EPSILON ? Math.cbrt(t) : (LAB_KAPPA * t + 16) / 116;
}

function labFInverse(t: number): number {
  return t > LAB_DELTA ? t * t * t : LAB_DELTA_SQ_3 * (t - LAB_OFFSET);
}

/** Converts an 8-bit sRGB triple (0..255) to CIE L*a*b* (D65). */
export function srgbToLab(r: number, g: number, b: number): readonly [number, number, number] {
  const lr = srgbChannelToLinear(r);
  const lg = srgbChannelToLinear(g);
  const lb = srgbChannelToLinear(b);

  const x = (0.4124564 * lr + 0.3575761 * lg + 0.1804375 * lb) / D65_XN;
  const y = (0.2126729 * lr + 0.7151522 * lg + 0.072175 * lb) / D65_YN;
  const z = (0.0193339 * lr + 0.119192 * lg + 0.9503041 * lb) / D65_ZN;

  const fx = labF(x);
  const fy = labF(y);
  const fz = labF(z);

  const lStar = 116 * fy - 16;
  const aStar = 500 * (fx - fy);
  const bStar = 200 * (fy - fz);
  return [lStar, aStar, bStar];
}

/** Converts CIE L*a*b* (D65) back to clamped 8-bit sRGB [0..255]. */
export function labToSrgb(
  lStar: number,
  aStar: number,
  bStar: number,
): readonly [number, number, number] {
  const fy = (lStar + 16) / 116;
  const fx = fy + aStar / 500;
  const fz = fy - bStar / 200;

  const x = D65_XN * labFInverse(fx);
  const y = D65_YN * labFInverse(fy);
  const z = D65_ZN * labFInverse(fz);

  const lr = 3.2404542 * x - 1.5371385 * y - 0.4985314 * z;
  const lg = -0.969266 * x + 1.8760108 * y + 0.041556 * z;
  const lb = 0.0556434 * x - 0.2040259 * y + 1.0572252 * z;

  return [linearToSrgbChannel(lr), linearToSrgbChannel(lg), linearToSrgbChannel(lb)];
}

/** Returns an identity (no-op) white balance solution. */
export function createNeutralWhiteBalanceSolution(): WhiteBalanceSolution {
  return {
    rGain: 1,
    gGain: 1,
    bGain: 1,
    temperatureDelta: 0,
    tintDelta: 0,
  };
}

/** Formats a signed temperature/tint delta as `"+12"`, `"-4"`, or `"0"`. */
export function formatSignedColorDelta(delta: number): string {
  if (!Number.isFinite(delta)) return "0";
  const rounded = normalizeSignedZero(Math.round(delta));
  if (rounded > 0) return `+${rounded}`;
  return String(rounded);
}

function buildSolutionFromLinearReference(
  meanR: number,
  meanG: number,
  meanB: number,
): WhiteBalanceSolution {
  if (Math.max(meanR, meanG, meanB) < GAIN_EPSILON) {
    return createNeutralWhiteBalanceSolution();
  }

  const targetLuma = LUMA_R * meanR + LUMA_G * meanG + LUMA_B * meanB;
  if (targetLuma < GAIN_EPSILON) {
    return createNeutralWhiteBalanceSolution();
  }

  const rGain = clamp(
    targetLuma / Math.max(meanR, GAIN_EPSILON),
    MIN_CHANNEL_GAIN,
    MAX_CHANNEL_GAIN,
  );
  const gGain = clamp(
    targetLuma / Math.max(meanG, GAIN_EPSILON),
    MIN_CHANNEL_GAIN,
    MAX_CHANNEL_GAIN,
  );
  const bGain = clamp(
    targetLuma / Math.max(meanB, GAIN_EPSILON),
    MIN_CHANNEL_GAIN,
    MAX_CHANNEL_GAIN,
  );

  // Temperature: positive adds red / cools blue (warms up); negative reduces red / boosts blue (cools down)
  const rawTemp = Math.log2(rGain / bGain) * TEMP_LOG2_SCALE;
  // Tint: positive reduces green relative to red+blue (adds magenta); negative adds green
  const rawTint = Math.log2(((rGain + bGain) * 0.5) / gGain) * TINT_LOG2_SCALE;

  return {
    rGain: roundGain(rGain),
    gGain: roundGain(gGain),
    bGain: roundGain(bGain),
    temperatureDelta: roundToTenth(clamp(rawTemp, -100, 100)),
    tintDelta: roundToTenth(clamp(rawTint, -100, 100)),
  };
}

/**
 * Solves Automatic White Balance from an RGBA frame buffer using robust
 * luminance-weighted, percentile-trimmed linear-light Gray-World estimation.
 *
 * - Ignores transparent pixels (`alpha < 16`)
 * - Excludes clipped specular highlights (`channel >= 248`) and near-black noise (`luma < 0.015`)
 * - Trims top/bottom 5% luminance outliers when enough samples exist
 * - Weights midtone pixels more heavily than extreme shadows/highlights
 */
export function solveAutoWhiteBalanceGrayWorld(rgba: Uint8ClampedArray): WhiteBalanceSolution {
  const pixelCount = Math.floor(rgba.length / 4);
  if (pixelCount <= 0) {
    return createNeutralWhiteBalanceSolution();
  }

  interface Sample {
    readonly lr: number;
    readonly lg: number;
    readonly lb: number;
    readonly luma: number;
  }

  const strictSamples: Sample[] = [];
  const fallbackSamples: Sample[] = [];

  for (let i = 0; i < pixelCount; i += 1) {
    const offset = i * 4;
    const a = rgba[offset + 3];
    if (a < ALPHA_MIN_THRESHOLD) continue;

    const r = rgba[offset];
    const g = rgba[offset + 1];
    const b = rgba[offset + 2];

    const lr = srgbChannelToLinear(r);
    const lg = srgbChannelToLinear(g);
    const lb = srgbChannelToLinear(b);
    const luma = LUMA_R * lr + LUMA_G * lg + LUMA_B * lb;

    const sample: Sample = { lr, lg, lb, luma };
    fallbackSamples.push(sample);

    const maxCh = Math.max(r, g, b);
    const isClippedHighlight = maxCh >= 248;
    const isNearBlack = luma < 0.015 || maxCh <= 10;
    if (!isClippedHighlight && !isNearBlack) {
      strictSamples.push(sample);
    }
  }

  const candidates = strictSamples.length > 0 ? strictSamples : fallbackSamples;
  if (candidates.length === 0) {
    return createNeutralWhiteBalanceSolution();
  }

  let activeSamples = candidates;
  if (candidates.length >= 20) {
    const sorted = [...candidates].sort((a, b) => a.luma - b.luma);
    const trimCount = Math.floor(sorted.length * 0.05);
    const trimmed = sorted.slice(trimCount, sorted.length - trimCount);
    if (trimmed.length > 0) {
      activeSamples = trimmed;
    }
  }

  let weightSum = 0;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;

  for (let i = 0; i < activeSamples.length; i += 1) {
    const s = activeSamples[i];
    // Bell-shaped midtone luminance weight peaking near Y = 0.5
    const midtoneWeight = clamp(1 - Math.abs(s.luma - 0.5) * 1.4, 0.15, 1.0);
    sumR += s.lr * midtoneWeight;
    sumG += s.lg * midtoneWeight;
    sumB += s.lb * midtoneWeight;
    weightSum += midtoneWeight;
  }

  if (weightSum <= 0) {
    return createNeutralWhiteBalanceSolution();
  }

  return buildSolutionFromLinearReference(sumR / weightSum, sumG / weightSum, sumB / weightSum);
}

/**
 * Solves exact neutralizer white balance gains and temperature/tint deltas
 * from a sampled white or neutral-gray reference pixel `(r, g, b)` in 0..255.
 */
export function solveWhiteBalanceFromWhitePoint(
  r: number,
  g: number,
  b: number,
): WhiteBalanceSolution {
  const lr = srgbChannelToLinear(clamp(r, 0, 255));
  const lg = srgbChannelToLinear(clamp(g, 0, 255));
  const lb = srgbChannelToLinear(clamp(b, 0, 255));
  return buildSolutionFromLinearReference(lr, lg, lb);
}

/**
 * Applies a `WhiteBalanceSolution` to an RGBA buffer non-destructively,
 * smoothly blending from original (`strength = 0`) to full correction (`strength = 1`).
 */
export function applyWhiteBalanceToRgbaBuffer(
  rgba: Uint8ClampedArray,
  solution: WhiteBalanceSolution,
  strength = 1,
): Uint8ClampedArray {
  const s = clampUnit(strength);
  const out = new Uint8ClampedArray(rgba.length);

  if (s <= 0) {
    out.set(rgba);
    return out;
  }

  const rGain = clamp(solution.rGain, MIN_CHANNEL_GAIN, MAX_CHANNEL_GAIN);
  const gGain = clamp(solution.gGain, MIN_CHANNEL_GAIN, MAX_CHANNEL_GAIN);
  const bGain = clamp(solution.bGain, MIN_CHANNEL_GAIN, MAX_CHANNEL_GAIN);

  const pixelCount = Math.floor(rgba.length / 4);
  for (let i = 0; i < pixelCount; i += 1) {
    const offset = i * 4;
    const origR = rgba[offset];
    const origG = rgba[offset + 1];
    const origB = rgba[offset + 2];
    const origA = rgba[offset + 3];

    const corrR = linearToSrgbChannel(srgbChannelToLinear(origR) * rGain);
    const corrG = linearToSrgbChannel(srgbChannelToLinear(origG) * gGain);
    const corrB = linearToSrgbChannel(srgbChannelToLinear(origB) * bGain);

    out[offset] = Math.round(origR + (corrR - origR) * s);
    out[offset + 1] = Math.round(origG + (corrG - origG) * s);
    out[offset + 2] = Math.round(origB + (corrB - origB) * s);
    out[offset + 3] = origA;
  }

  return out;
}

/**
 * Computes accurate CIE L*a*b* channel means and population standard deviations
 * across all visible pixels (`alpha >= 16`) using Welford's numerically stable algorithm.
 */
export function analyzeShotColorStats(rgba: Uint8ClampedArray): ColorStatsLab {
  const pixelCount = Math.floor(rgba.length / 4);
  let count = 0;

  let meanL = 0;
  let meanA = 0;
  let meanB = 0;
  let m2L = 0;
  let m2A = 0;
  let m2B = 0;

  for (let i = 0; i < pixelCount; i += 1) {
    const offset = i * 4;
    if (rgba[offset + 3] < ALPHA_MIN_THRESHOLD) continue;

    const [l, a, b] = srgbToLab(rgba[offset], rgba[offset + 1], rgba[offset + 2]);
    count += 1;

    const deltaL = l - meanL;
    meanL += deltaL / count;
    m2L += deltaL * (l - meanL);

    const deltaA = a - meanA;
    meanA += deltaA / count;
    m2A += deltaA * (a - meanA);

    const deltaB = b - meanB;
    meanB += deltaB / count;
    m2B += deltaB * (b - meanB);
  }

  if (count === 0) {
    return {
      meanL: 50,
      stdL: 0,
      meanA: 0,
      stdA: 0,
      meanB: 0,
      stdB: 0,
    };
  }

  return {
    meanL,
    stdL: Math.sqrt(m2L / count),
    meanA,
    stdA: Math.sqrt(m2A / count),
    meanB,
    stdB: Math.sqrt(m2B / count),
  };
}

function computeReinhardScale(targetStd: number, referenceStd: number): number {
  if (!Number.isFinite(targetStd) || !Number.isFinite(referenceStd)) return 1;
  if (targetStd < 1e-4) return 0;
  return clamp(referenceStd / targetStd, 0, MAX_REINHARD_SCALE);
}

/**
 * Transfers luminance contrast and chromatic mood from `referenceStats` to `targetRgba`
 * using Reinhard et al. (2001) CIE L*a*b* statistical color transfer, smoothly blended
 * in perceptual Lab space by `strength` in `[0, 1]`.
 *
 * At `strength = 0`, returns an exact byte-for-byte copy of `targetRgba`.
 */
export function applyShotColorMatchToRgbaBuffer(
  targetRgba: Uint8ClampedArray,
  referenceStats: ColorStatsLab,
  strength = 1,
): Uint8ClampedArray {
  const s = clampUnit(strength);
  const out = new Uint8ClampedArray(targetRgba.length);

  if (s <= 0) {
    out.set(targetRgba);
    return out;
  }

  const targetStats = analyzeShotColorStats(targetRgba);
  const scaleL = computeReinhardScale(targetStats.stdL, referenceStats.stdL);
  const scaleA = computeReinhardScale(targetStats.stdA, referenceStats.stdA);
  const scaleB = computeReinhardScale(targetStats.stdB, referenceStats.stdB);

  const pixelCount = Math.floor(targetRgba.length / 4);
  for (let i = 0; i < pixelCount; i += 1) {
    const offset = i * 4;
    const origA = targetRgba[offset + 3];
    if (origA < ALPHA_MIN_THRESHOLD) {
      out[offset] = targetRgba[offset];
      out[offset + 1] = targetRgba[offset + 1];
      out[offset + 2] = targetRgba[offset + 2];
      out[offset + 3] = origA;
      continue;
    }

    const [l, a, b] = srgbToLab(targetRgba[offset], targetRgba[offset + 1], targetRgba[offset + 2]);

    const matchedL = clamp((l - targetStats.meanL) * scaleL + referenceStats.meanL, 0, 100);
    const matchedA = clamp((a - targetStats.meanA) * scaleA + referenceStats.meanA, -128, 127);
    const matchedB = clamp((b - targetStats.meanB) * scaleB + referenceStats.meanB, -128, 127);

    const blendedL = l + (matchedL - l) * s;
    const blendedA = a + (matchedA - a) * s;
    const blendedB = b + (matchedB - b) * s;

    const [outR, outG, outB] = labToSrgb(blendedL, blendedA, blendedB);
    out[offset] = outR;
    out[offset + 1] = outG;
    out[offset + 2] = outB;
    out[offset + 3] = origA;
  }

  return out;
}

/**
 * Composites two same-size RGBA buffers into a split-screen wipe frame.
 *
 * - `orientation = "vertical"` (左右分割): `x < splitX` uses `leftOrBeforeRgba`, `x >= splitX` uses `rightOrAfterRgba`
 * - `orientation = "horizontal"` (上下分割): `y < splitY` uses `leftOrBeforeRgba`, `y >= splitY` uses `rightOrAfterRgba`
 * - `positionPct` is clamped to `[0, 100]`.
 */
export function compositeSplitScreenWipe(
  leftOrBeforeRgba: Uint8ClampedArray,
  rightOrAfterRgba: Uint8ClampedArray,
  width: number,
  height: number,
  positionPct: number,
  orientation: WipeOrientation = "vertical",
): Uint8ClampedArray {
  const safeWidth = Math.max(0, Math.floor(width));
  const safeHeight = Math.max(0, Math.floor(height));
  if (safeWidth === 0 || safeHeight === 0) {
    return new Uint8ClampedArray(0);
  }

  const totalBytes = safeWidth * safeHeight * 4;
  const out = new Uint8ClampedArray(totalBytes);
  const clampedPct = clamp(positionPct, 0, 100);

  const splitX = Math.round((clampedPct / 100) * safeWidth);
  const splitY = Math.round((clampedPct / 100) * safeHeight);

  for (let y = 0; y < safeHeight; y += 1) {
    const rowBase = y * safeWidth;
    for (let x = 0; x < safeWidth; x += 1) {
      const offset = (rowBase + x) * 4;
      const useFirst = orientation === "vertical" ? x < splitX : y < splitY;
      const src = useFirst ? leftOrBeforeRgba : rightOrAfterRgba;
      if (offset + 3 < src.length) {
        out[offset] = src[offset];
        out[offset + 1] = src[offset + 1];
        out[offset + 2] = src[offset + 2];
        out[offset + 3] = src[offset + 3];
      }
    }
  }

  return out;
}

/**
 * Generates a deterministic studio test plate for live Color Match & Wipe preview
 * when no external canvas/frame buffer is supplied yet.
 */
export function buildColorMatchTestPlate(
  width: number,
  height: number,
  variant: TestPlateVariant = "warm-cast",
): RgbaFrameBuffer {
  const safeWidth = Math.max(1, Math.floor(width));
  const safeHeight = Math.max(1, Math.floor(height));
  const data = new Uint8ClampedArray(safeWidth * safeHeight * 4);

  for (let y = 0; y < safeHeight; y += 1) {
    const ny = y / Math.max(1, safeHeight - 1);
    for (let x = 0; x < safeWidth; x += 1) {
      const nx = x / Math.max(1, safeWidth - 1);
      const offset = (y * safeWidth + x) * 4;

      // Base studio scene: sky/backdrop gradient + neutral gray card patch + warm skin tone band
      let r: number;
      let g: number;
      let b: number;

      if (ny < 0.45) {
        // Upper backdrop gradient
        r = 95 + nx * 65;
        g = 115 + (1 - ny) * 55;
        b = 140 + (1 - nx) * 55;
      } else if (ny < 0.72) {
        // Midtone subject + neutral gray reference strip
        if (nx > 0.35 && nx < 0.65) {
          const gray = 138 + (nx - 0.5) * 40;
          r = gray;
          g = gray;
          b = gray;
        } else {
          r = 165 + nx * 35;
          g = 128 + (1 - nx) * 28;
          b = 104 + ny * 22;
        }
      } else {
        // Foreground shadow ramp
        r = 58 + nx * 70;
        g = 62 + nx * 68;
        b = 68 + nx * 64;
      }

      // Apply variant lighting / look signature
      if (variant === "warm-cast") {
        // Strong tungsten / orange lighting cast
        r = clamp(r * 1.24 + 18, 0, 255);
        g = clamp(g * 0.98 + 4, 0, 255);
        b = clamp(b * 0.68 - 6, 0, 255);
      } else if (variant === "golden-hour") {
        r = clamp(r * 1.18 + 14, 0, 255);
        g = clamp(g * 1.04 + 6, 0, 255);
        b = clamp(b * 0.78, 0, 255);
      } else if (variant === "cool-cinema") {
        r = clamp(r * 0.8 - 8, 0, 255);
        g = clamp(g * 0.96, 0, 255);
        b = clamp(b * 1.2 + 16, 0, 255);
      } else if (variant === "studio-contrast") {
        r = clamp((r - 128) * 1.32 + 132, 0, 255);
        g = clamp((g - 128) * 1.32 + 130, 0, 255);
        b = clamp((b - 128) * 1.32 + 128, 0, 255);
      }

      data[offset] = Math.round(clamp(r, 0, 255));
      data[offset + 1] = Math.round(clamp(g, 0, 255));
      data[offset + 2] = Math.round(clamp(b, 0, 255));
      data[offset + 3] = 255;
    }
  }

  return { width: safeWidth, height: safeHeight, data };
}
