export type CropAspectPresetId =
  "free" | "original" | "1:1" | "16:9" | "9:16" | "4:5" | "3:2" | "4:3" | "21:9";

export type CropGuideOverlay = "thirds" | "golden" | "diagonal" | "grid" | "none";

export type Rotate90Steps = 0 | 1 | 2 | 3;

export interface NormalizedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CropStraightenConfig {
  enabled: boolean;
  aspectPreset: CropAspectPresetId;
  customRatio?: number;
  /** Normalized crop rectangle (0..1) relative to the post-90°-rotation canvas */
  rect: NormalizedRect;
  /** Straighten rotation angle in degrees (-45..+45) */
  straightenDeg: number;
  /** Clockwise 90-degree rotation steps (0 = 0°, 1 = 90° CW, 2 = 180°, 3 = 270° CW / 90° CCW) */
  rotate90Steps: Rotate90Steps;
  flipHorizontal: boolean;
  flipVertical: boolean;
  /** Automatically constrain crop rectangle inside the largest inscribed rect when straightening */
  autoConstrainedInscribed: boolean;
  guideOverlay: CropGuideOverlay;
}

export interface CropAspectPresetMeta {
  readonly id: CropAspectPresetId;
  readonly label: string;
  readonly ratio: number | null;
}

export interface CropGuideOverlayMeta {
  readonly id: CropGuideOverlay;
  readonly label: string;
}

export interface InscribedRectResult {
  x: number;
  y: number;
  width: number;
  height: number;
  pixels: PixelRect;
  normalized: NormalizedRect;
}

export interface EffectiveCropDimensions {
  width: number;
  height: number;
  cropPixelRect: PixelRect;
  effectiveRect: NormalizedRect;
  orientedCanvasWidth: number;
  orientedCanvasHeight: number;
  inscribedBounds: NormalizedRect;
}

export interface CropStraightenRgbaResult {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

export const STRAIGHTEN_MIN_DEG = -45;
export const STRAIGHTEN_MAX_DEG = 45;
export const MIN_CROP_PIXEL_SIZE = 1;

const FULL_NORMALIZED_RECT: NormalizedRect = { x: 0, y: 0, width: 1, height: 1 };
const ANGLE_EPS = 1e-7;
const RECT_EPS = 1e-7;
const SAMPLE_BOUNDS_EPS = 1e-5;

export const CROP_ASPECT_PRESETS: readonly CropAspectPresetMeta[] = [
  { id: "free", label: "自由", ratio: null },
  { id: "original", label: "元比率", ratio: null },
  { id: "1:1", label: "1:1", ratio: 1 },
  { id: "16:9", label: "16:9", ratio: 16 / 9 },
  { id: "9:16", label: "9:16", ratio: 9 / 16 },
  { id: "4:5", label: "4:5", ratio: 4 / 5 },
  { id: "3:2", label: "3:2", ratio: 3 / 2 },
  { id: "4:3", label: "4:3", ratio: 4 / 3 },
  { id: "21:9", label: "21:9", ratio: 21 / 9 },
];

export const CROP_GUIDE_OVERLAYS: readonly CropGuideOverlayMeta[] = [
  { id: "thirds", label: "三分割" },
  { id: "golden", label: "黄金比" },
  { id: "diagonal", label: "対角線" },
  { id: "grid", label: "方眼" },
  { id: "none", label: "なし" },
];

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function sanitizeCanvasDimension(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1;
  return Math.max(1, Math.round(value));
}

export function normalizeRotate90Steps(steps: number): Rotate90Steps {
  const mod = ((Math.trunc(steps) % 4) + 4) % 4;
  return mod as Rotate90Steps;
}

export function clampStraightenDeg(angleDeg: number): number {
  const clamped = clamp(angleDeg, STRAIGHTEN_MIN_DEG, STRAIGHTEN_MAX_DEG);
  return Math.abs(clamped) < ANGLE_EPS ? 0 : Math.round(clamped * 1000) / 1000;
}

export function createDefaultCropStraightenConfig(
  guideOverlay: CropGuideOverlay = "thirds",
): CropStraightenConfig {
  return {
    enabled: true,
    aspectPreset: "free",
    rect: { ...FULL_NORMALIZED_RECT },
    straightenDeg: 0,
    rotate90Steps: 0,
    flipHorizontal: false,
    flipVertical: false,
    autoConstrainedInscribed: true,
    guideOverlay,
  };
}

export function cloneCropStraightenConfig(config: CropStraightenConfig): CropStraightenConfig {
  return {
    ...config,
    rect: { ...config.rect },
  };
}

export function getOrientedCanvasDimensions(
  canvasWidth: number,
  canvasHeight: number,
  rotate90Steps: Rotate90Steps,
): { width: number; height: number } {
  const safeW = sanitizeCanvasDimension(canvasWidth);
  const safeH = sanitizeCanvasDimension(canvasHeight);
  const steps = normalizeRotate90Steps(rotate90Steps);
  if (steps % 2 === 1) {
    return { width: safeH, height: safeW };
  }
  return { width: safeW, height: safeH };
}

export function isIdentityCropStraightenConfig(config: CropStraightenConfig): boolean {
  const rectIsFull =
    Math.abs(config.rect.x) < RECT_EPS &&
    Math.abs(config.rect.y) < RECT_EPS &&
    Math.abs(config.rect.width - 1) < RECT_EPS &&
    Math.abs(config.rect.height - 1) < RECT_EPS;

  return (
    rectIsFull &&
    Math.abs(config.straightenDeg) < ANGLE_EPS &&
    normalizeRotate90Steps(config.rotate90Steps) === 0 &&
    !config.flipHorizontal &&
    !config.flipVertical
  );
}

export function hasActiveCropStraighten(config: CropStraightenConfig): boolean {
  return config.enabled && !isIdentityCropStraightenConfig(config);
}

export function resolveCropAspectRatio(
  aspectPreset: CropAspectPresetId,
  canvasWidth: number,
  canvasHeight: number,
  customRatio?: number,
): number | null {
  if (typeof customRatio === "number" && Number.isFinite(customRatio) && customRatio > 0) {
    return customRatio;
  }
  if (aspectPreset === "free") {
    return null;
  }
  if (aspectPreset === "original") {
    const safeW = sanitizeCanvasDimension(canvasWidth);
    const safeH = sanitizeCanvasDimension(canvasHeight);
    return safeW / safeH;
  }
  const found = CROP_ASPECT_PRESETS.find((preset) => preset.id === aspectPreset);
  return found?.ratio ?? null;
}

/**
 * Computes the exact largest-area axis-aligned rectangle inscribed inside a
 * rectangle of size `(width, height)` rotated by `angleDeg` around its center.
 *
 * Necessary and sufficient containment for centered half-extents `(a, b)` inside
 * rotated half-extents `(A, B) = (width/2, height/2)` with `c = cos(|θ|)`, `s = sin(|θ|)`:
 *   1) a * c + b * s <= A
 *   2) a * s + b * c <= B
 *
 * Maximizing area `4ab` over this feasible polygon yields exact closed-form solutions:
 *   - If `B <= A * sin(2|θ|)`: half-constrained by short side B -> `a = B/(2s), b = B/(2c)`
 *   - If `A <= B * sin(2|θ|)`: half-constrained by short side A -> `a = A/(2c), b = A/(2s)`
 *   - Otherwise: active intersection of (1) and (2):
 *     `a = (A*c - B*s) / (c^2 - s^2)`, `b = (B*c - A*s) / (c^2 - s^2)`
 */
export function computeMaxInscribedRect(
  width: number,
  height: number,
  angleDeg: number,
): InscribedRectResult {
  const safeW = Math.max(1, Number.isFinite(width) ? width : 1);
  const safeH = Math.max(1, Number.isFinite(height) ? height : 1);

  const normalizedAngle = Math.abs(angleDeg) % 180;
  const acuteDeg = normalizedAngle > 90 ? 180 - normalizedAngle : normalizedAngle;

  if (acuteDeg < ANGLE_EPS) {
    const pixels: PixelRect = { x: 0, y: 0, width: safeW, height: safeH };
    return {
      x: 0,
      y: 0,
      width: safeW,
      height: safeH,
      pixels,
      normalized: { ...FULL_NORMALIZED_RECT },
    };
  }

  // Handle exact 90° safely as a rotated rectangle
  if (Math.abs(acuteDeg - 90) < ANGLE_EPS) {
    const inW = Math.min(safeW, safeH);
    const inH = Math.min(safeW, safeH);
    const x = (safeW - inW) / 2;
    const y = (safeH - inH) / 2;
    return {
      x,
      y,
      width: inW,
      height: inH,
      pixels: { x, y, width: inW, height: inH },
      normalized: {
        x: x / safeW,
        y: y / safeH,
        width: inW / safeW,
        height: inH / safeH,
      },
    };
  }

  const rad = (acuteDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const sin2a = 2 * s * c;

  const halfA = safeW / 2;
  const halfB = safeH / 2;

  let a: number;
  let b: number;

  if (halfB <= halfA * sin2a + 1e-12) {
    a = halfB / (2 * s);
    b = halfB / (2 * c);
  } else if (halfA <= halfB * sin2a + 1e-12) {
    a = halfA / (2 * c);
    b = halfA / (2 * s);
  } else {
    const cos2a = c * c - s * s;
    a = (halfA * c - halfB * s) / cos2a;
    b = (halfB * c - halfA * s) / cos2a;
  }

  const inscribedW = clamp(2 * a, 1, safeW);
  const inscribedH = clamp(2 * b, 1, safeH);
  const x = (safeW - inscribedW) / 2;
  const y = (safeH - inscribedH) / 2;

  return {
    x,
    y,
    width: inscribedW,
    height: inscribedH,
    pixels: {
      x,
      y,
      width: inscribedW,
      height: inscribedH,
    },
    normalized: {
      x: x / safeW,
      y: y / safeH,
      width: inscribedW / safeW,
      height: inscribedH / safeH,
    },
  };
}

function clampNormalizedBounds(bounds?: NormalizedRect): NormalizedRect {
  if (!bounds) return { ...FULL_NORMALIZED_RECT };
  const x = clamp(bounds.x, 0, 1);
  const y = clamp(bounds.y, 0, 1);
  const width = clamp(bounds.width, 0, 1 - x);
  const height = clamp(bounds.height, 0, 1 - y);
  return {
    x,
    y,
    width: Math.max(1e-6, width),
    height: Math.max(1e-6, height),
  };
}

/**
 * Constrains a normalized crop rectangle inside `bounds` while maintaining an exact
 * pixel aspect ratio (`targetAspect = pixelWidth / pixelHeight`) when provided.
 */
export function constrainCropRectToAspect(
  rect: NormalizedRect,
  canvasWidth: number,
  canvasHeight: number,
  targetAspect: number | null,
  bounds?: NormalizedRect,
): NormalizedRect {
  const safeW = sanitizeCanvasDimension(canvasWidth);
  const safeH = sanitizeCanvasDimension(canvasHeight);
  const safeBounds = clampNormalizedBounds(bounds);

  const bx = safeBounds.x * safeW;
  const by = safeBounds.y * safeH;
  const bw = Math.max(MIN_CROP_PIXEL_SIZE, safeBounds.width * safeW);
  const bh = Math.max(MIN_CROP_PIXEL_SIZE, safeBounds.height * safeH);

  const rawW = clamp(rect.width * safeW, MIN_CROP_PIXEL_SIZE, safeW);
  const rawH = clamp(rect.height * safeH, MIN_CROP_PIXEL_SIZE, safeH);
  const centerX = (rect.x + rect.width / 2) * safeW;
  const centerY = (rect.y + rect.height / 2) * safeH;

  let outW: number;
  let outH: number;

  if (targetAspect !== null && Number.isFinite(targetAspect) && targetAspect > 0) {
    const availW = Math.min(rawW, bw);
    const availH = Math.min(rawH, bh);

    if (availW / availH >= targetAspect) {
      outH = availH;
      outW = availH * targetAspect;
    } else {
      outW = availW;
      outH = availW / targetAspect;
    }

    // Enforce minimum size while preserving aspect ratio within bounds
    const maxFitH = bw / bh >= targetAspect ? bh : bw / targetAspect;
    const maxFitW = maxFitH * targetAspect;
    outW = clamp(outW, Math.min(MIN_CROP_PIXEL_SIZE, maxFitW), maxFitW);
    outH = outW / targetAspect;
  } else {
    outW = clamp(rawW, Math.min(MIN_CROP_PIXEL_SIZE, bw), bw);
    outH = clamp(rawH, Math.min(MIN_CROP_PIXEL_SIZE, bh), bh);
  }

  const x = clamp(centerX - outW / 2, bx, bx + bw - outW);
  const y = clamp(centerY - outH / 2, by, by + bh - outH);

  return {
    x: x / safeW,
    y: y / safeH,
    width: outW / safeW,
    height: outH / safeH,
  };
}

function getBoundsForConfig(
  orientedWidth: number,
  orientedHeight: number,
  config: CropStraightenConfig,
): { normalized: NormalizedRect; inscribed: InscribedRectResult } {
  const inscribed = computeMaxInscribedRect(orientedWidth, orientedHeight, config.straightenDeg);
  if (config.autoConstrainedInscribed) {
    return { normalized: inscribed.normalized, inscribed };
  }
  return {
    normalized: { ...FULL_NORMALIZED_RECT },
    inscribed: {
      x: 0,
      y: 0,
      width: orientedWidth,
      height: orientedHeight,
      pixels: { x: 0, y: 0, width: orientedWidth, height: orientedHeight },
      normalized: { ...FULL_NORMALIZED_RECT },
    },
  };
}

/**
 * Computes effective output dimensions, pixel crop rectangle, oriented canvas size,
 * and active inscribed bounds for a given source canvas size and crop/straighten config.
 */
export function computeEffectiveCropOutputDimensions(
  canvasWidth: number,
  canvasHeight: number,
  config: CropStraightenConfig,
): EffectiveCropDimensions {
  const safeW = sanitizeCanvasDimension(canvasWidth);
  const safeH = sanitizeCanvasDimension(canvasHeight);

  if (!config.enabled) {
    return {
      width: safeW,
      height: safeH,
      cropPixelRect: { x: 0, y: 0, width: safeW, height: safeH },
      effectiveRect: { ...FULL_NORMALIZED_RECT },
      orientedCanvasWidth: safeW,
      orientedCanvasHeight: safeH,
      inscribedBounds: { ...FULL_NORMALIZED_RECT },
    };
  }

  const oriented = getOrientedCanvasDimensions(safeW, safeH, config.rotate90Steps);
  const { normalized: boundsNorm, inscribed } = getBoundsForConfig(
    oriented.width,
    oriented.height,
    config,
  );
  const targetAspect = resolveCropAspectRatio(
    config.aspectPreset,
    oriented.width,
    oriented.height,
    config.customRatio,
  );

  const effectiveRect = constrainCropRectToAspect(
    config.rect,
    oriented.width,
    oriented.height,
    targetAspect,
    boundsNorm,
  );

  const rawX = effectiveRect.x * oriented.width;
  const rawY = effectiveRect.y * oriented.height;
  const rawW = effectiveRect.width * oriented.width;
  const rawH = effectiveRect.height * oriented.height;

  const isStraightened = Math.abs(config.straightenDeg) >= ANGLE_EPS;
  const maxAllowedW =
    isStraightened && config.autoConstrainedInscribed
      ? Math.max(1, Math.floor(inscribed.width + 1e-7))
      : oriented.width;
  const maxAllowedH =
    isStraightened && config.autoConstrainedInscribed
      ? Math.max(1, Math.floor(inscribed.height + 1e-7))
      : oriented.height;

  const outW =
    isStraightened && config.autoConstrainedInscribed
      ? clamp(Math.floor(rawW + 1e-7), 1, maxAllowedW)
      : clamp(Math.round(rawW), 1, maxAllowedW);
  const outH =
    isStraightened && config.autoConstrainedInscribed
      ? clamp(Math.floor(rawH + 1e-7), 1, maxAllowedH)
      : clamp(Math.round(rawH), 1, maxAllowedH);

  const cropX =
    isStraightened && config.autoConstrainedInscribed
      ? clamp(rawX, inscribed.x, Math.max(inscribed.x, inscribed.x + inscribed.width - outW))
      : clamp(Math.round(rawX), 0, Math.max(0, oriented.width - outW));
  const cropY =
    isStraightened && config.autoConstrainedInscribed
      ? clamp(rawY, inscribed.y, Math.max(inscribed.y, inscribed.y + inscribed.height - outH))
      : clamp(Math.round(rawY), 0, Math.max(0, oriented.height - outH));

  return {
    width: outW,
    height: outH,
    cropPixelRect: {
      x: cropX,
      y: cropY,
      width: outW,
      height: outH,
    },
    effectiveRect,
    orientedCanvasWidth: oriented.width,
    orientedCanvasHeight: oriented.height,
    inscribedBounds: boundsNorm,
  };
}

function unrotate90Coords(
  u: number,
  v: number,
  srcWidth: number,
  srcHeight: number,
  steps: Rotate90Steps,
): [number, number] {
  switch (steps) {
    case 0:
      return [u, v];
    case 1:
      // Forward 90° CW: (xs, ys) -> (srcH - 1 - ys, xs)
      return [v, srcHeight - 1 - u];
    case 2:
      // Forward 180°: (xs, ys) -> (srcW - 1 - xs, srcH - 1 - ys)
      return [srcWidth - 1 - u, srcHeight - 1 - v];
    case 3:
      // Forward 270° CW (90° CCW): (xs, ys) -> (ys, srcW - 1 - xs)
      return [srcWidth - 1 - v, u];
  }
}

/**
 * Applies non-destructive 90° rotation, horizontal/vertical flip, straighten rotation
 * with bilinear resampling, and normalized crop to an RGBA8 pixel buffer.
 *
 * - Never mutates `srcRgba`.
 * - Returns an exact byte-for-byte copy when disabled or at identity settings.
 * - Uses lossless exact pixel mapping when `straightenDeg === 0`.
 * - Guarantees zero out-of-bounds transparent/black corner pixels when
 *   `autoConstrainedInscribed` is enabled.
 */
export function applyCropStraightenToRgbaBuffer(
  srcRgba: Uint8ClampedArray,
  width: number,
  height: number,
  config: CropStraightenConfig,
): CropStraightenRgbaResult {
  const safeW = sanitizeCanvasDimension(width);
  const safeH = sanitizeCanvasDimension(height);

  if (!config.enabled || isIdentityCropStraightenConfig(config)) {
    return {
      data: new Uint8ClampedArray(srcRgba),
      width: safeW,
      height: safeH,
    };
  }

  const effective = computeEffectiveCropOutputDimensions(safeW, safeH, config);
  const { width: outW, height: outH, cropPixelRect } = effective;
  const orientedW = effective.orientedCanvasWidth;
  const orientedH = effective.orientedCanvasHeight;
  const steps = normalizeRotate90Steps(config.rotate90Steps);
  const flipH = config.flipHorizontal;
  const flipV = config.flipVertical;

  const outData = new Uint8ClampedArray(outW * outH * 4);
  const isStraightened = Math.abs(config.straightenDeg) >= ANGLE_EPS;

  if (!isStraightened) {
    // Lossless integer coordinate copy path (crop + 90° rotate + flip)
    const startX = Math.round(cropPixelRect.x);
    const startY = Math.round(cropPixelRect.y);

    for (let oy = 0; oy < outH; oy += 1) {
      const yOriented = startY + oy;
      const yFlipped = flipV ? orientedH - 1 - yOriented : yOriented;

      for (let ox = 0; ox < outW; ox += 1) {
        const xOriented = startX + ox;
        const xFlipped = flipH ? orientedW - 1 - xOriented : xOriented;
        const [sx, sy] = unrotate90Coords(xFlipped, yFlipped, safeW, safeH, steps);

        const dstIdx = (oy * outW + ox) * 4;
        if (sx < 0 || sx >= safeW || sy < 0 || sy >= safeH) {
          continue;
        }
        const srcIdx = (sy * safeW + sx) * 4;
        outData[dstIdx] = srcRgba[srcIdx];
        outData[dstIdx + 1] = srcRgba[srcIdx + 1];
        outData[dstIdx + 2] = srcRgba[srcIdx + 2];
        outData[dstIdx + 3] = srcRgba[srcIdx + 3];
      }
    }

    return { data: outData, width: outW, height: outH };
  }

  // Bilinear resampled straighten + flip + 90° rotate + crop path
  const rad = (clampStraightenDeg(config.straightenDeg) * Math.PI) / 180;
  const cosT = Math.cos(rad);
  const sinT = Math.sin(rad);
  const halfOW = orientedW / 2;
  const halfOH = orientedH / 2;
  const maxUO = orientedW - 1;
  const maxVO = orientedH - 1;
  const maxSrcX = safeW - 1;
  const maxSrcY = safeH - 1;

  for (let oy = 0; oy < outH; oy += 1) {
    const dy = cropPixelRect.y + oy + 0.5 - halfOH;

    for (let ox = 0; ox < outW; ox += 1) {
      const dx = cropPixelRect.x + ox + 0.5 - halfOW;

      // Inverse CW rotation in screen coordinates (+x right, +y down)
      const xOrientedCont = halfOW + dx * cosT + dy * sinT;
      const yOrientedCont = halfOH - dx * sinT + dy * cosT;

      // Convert continuous [0.5 .. W - 0.5] to pixel-center [0 .. W - 1]
      const rawUO = xOrientedCont - 0.5;
      const rawVO = yOrientedCont - 0.5;

      const dstIdx = (oy * outW + ox) * 4;
      if (
        rawUO < -SAMPLE_BOUNDS_EPS ||
        rawUO > maxUO + SAMPLE_BOUNDS_EPS ||
        rawVO < -SAMPLE_BOUNDS_EPS ||
        rawVO > maxVO + SAMPLE_BOUNDS_EPS
      ) {
        // Out of bounds (only reachable when autoConstrainedInscribed is false)
        continue;
      }

      const uo = clamp(rawUO, 0, maxUO);
      const vo = clamp(rawVO, 0, maxVO);

      const uf = flipH ? maxUO - uo : uo;
      const vf = flipV ? maxVO - vo : vo;

      const [rawUs, rawVs] = unrotate90Coords(uf, vf, safeW, safeH, steps);
      const us = clamp(rawUs, 0, maxSrcX);
      const vs = clamp(rawVs, 0, maxSrcY);

      const x0 = Math.floor(us);
      const y0 = Math.floor(vs);
      const x1 = Math.min(maxSrcX, x0 + 1);
      const y1 = Math.min(maxSrcY, y0 + 1);
      const fx = us - x0;
      const fy = vs - y0;
      const invFx = 1 - fx;
      const invFy = 1 - fy;

      const w00 = invFx * invFy;
      const w10 = fx * invFy;
      const w01 = invFx * fy;
      const w11 = fx * fy;

      const i00 = (y0 * safeW + x0) * 4;
      const i10 = (y0 * safeW + x1) * 4;
      const i01 = (y1 * safeW + x0) * 4;
      const i11 = (y1 * safeW + x1) * 4;

      outData[dstIdx] = Math.round(
        srcRgba[i00] * w00 + srcRgba[i10] * w10 + srcRgba[i01] * w01 + srcRgba[i11] * w11,
      );
      outData[dstIdx + 1] = Math.round(
        srcRgba[i00 + 1] * w00 +
          srcRgba[i10 + 1] * w10 +
          srcRgba[i01 + 1] * w01 +
          srcRgba[i11 + 1] * w11,
      );
      outData[dstIdx + 2] = Math.round(
        srcRgba[i00 + 2] * w00 +
          srcRgba[i10 + 2] * w10 +
          srcRgba[i01 + 2] * w01 +
          srcRgba[i11 + 2] * w11,
      );
      outData[dstIdx + 3] = Math.round(
        srcRgba[i00 + 3] * w00 +
          srcRgba[i10 + 3] * w10 +
          srcRgba[i01 + 3] * w01 +
          srcRgba[i11 + 3] * w11,
      );
    }
  }

  return { data: outData, width: outW, height: outH };
}

/**
 * Selects an aspect-ratio preset and fits the largest centered aspect-locked
 * rectangle inside the active bounds so switching presets never shrinks the crop box.
 */
export function selectCropAspectPreset(
  config: CropStraightenConfig,
  preset: CropAspectPresetId,
  canvasWidth: number,
  canvasHeight: number,
): CropStraightenConfig {
  const oriented = getOrientedCanvasDimensions(canvasWidth, canvasHeight, config.rotate90Steps);
  const { normalized: bounds } = getBoundsForConfig(oriented.width, oriented.height, config);
  const targetAspect = resolveCropAspectRatio(preset, oriented.width, oriented.height);

  const baseRect: NormalizedRect =
    preset === "free"
      ? constrainCropRectToAspect(config.rect, oriented.width, oriented.height, null, bounds)
      : constrainCropRectToAspect(bounds, oriented.width, oriented.height, targetAspect, bounds);

  return {
    ...config,
    aspectPreset: preset,
    customRatio: undefined,
    rect: baseRect,
  };
}

/**
 * Swaps crop orientation between landscape and portrait (`横↔縦`).
 */
export function swapCropOrientation(
  config: CropStraightenConfig,
  canvasWidth: number,
  canvasHeight: number,
): CropStraightenConfig {
  const oriented = getOrientedCanvasDimensions(canvasWidth, canvasHeight, config.rotate90Steps);
  const { normalized: bounds } = getBoundsForConfig(oriented.width, oriented.height, config);

  if (config.aspectPreset === "16:9" && !config.customRatio) {
    return selectCropAspectPreset(config, "9:16", canvasWidth, canvasHeight);
  }
  if (config.aspectPreset === "9:16" && !config.customRatio) {
    return selectCropAspectPreset(config, "16:9", canvasWidth, canvasHeight);
  }
  if (config.aspectPreset === "1:1" && !config.customRatio) {
    return cloneCropStraightenConfig(config);
  }

  if (config.aspectPreset === "free" && !config.customRatio) {
    const pixelW = config.rect.width * oriented.width;
    const pixelH = config.rect.height * oriented.height;
    const centerX = config.rect.x + config.rect.width / 2;
    const centerY = config.rect.y + config.rect.height / 2;
    const swappedW = pixelH / oriented.width;
    const swappedH = pixelW / oriented.height;
    const swappedRect = constrainCropRectToAspect(
      {
        x: centerX - swappedW / 2,
        y: centerY - swappedH / 2,
        width: swappedW,
        height: swappedH,
      },
      oriented.width,
      oriented.height,
      null,
      bounds,
    );
    return {
      ...config,
      rect: swappedRect,
    };
  }

  const currentAspect = resolveCropAspectRatio(
    config.aspectPreset,
    oriented.width,
    oriented.height,
    config.customRatio,
  );
  if (!currentAspect) {
    return cloneCropStraightenConfig(config);
  }

  const basePresetAspect = resolveCropAspectRatio(
    config.aspectPreset,
    oriented.width,
    oriented.height,
  );
  const invertedAspect = 1 / currentAspect;
  const restoredToBase =
    basePresetAspect !== null && Math.abs(invertedAspect - basePresetAspect) < 1e-4;
  const nextCustomRatio = restoredToBase ? undefined : invertedAspect;
  const nextRect = constrainCropRectToAspect(
    bounds,
    oriented.width,
    oriented.height,
    invertedAspect,
    bounds,
  );

  return {
    ...config,
    customRatio: nextCustomRatio,
    rect: nextRect,
  };
}

/**
 * Updates the straighten angle (-45°..+45°) and automatically constrains the crop
 * rectangle inside the inscribed bounds when `autoConstrainedInscribed` is enabled.
 */
export function setStraightenAngle(
  config: CropStraightenConfig,
  angleDeg: number,
  canvasWidth: number,
  canvasHeight: number,
): CropStraightenConfig {
  const nextAngle = clampStraightenDeg(angleDeg);
  const nextConfig: CropStraightenConfig = {
    ...config,
    straightenDeg: nextAngle,
  };
  const oriented = getOrientedCanvasDimensions(canvasWidth, canvasHeight, nextConfig.rotate90Steps);
  const { normalized: bounds } = getBoundsForConfig(oriented.width, oriented.height, nextConfig);
  const targetAspect = resolveCropAspectRatio(
    nextConfig.aspectPreset,
    oriented.width,
    oriented.height,
    nextConfig.customRatio,
  );

  // When returning to 0° with autoConstrainedInscribed and matching previous inscribed rect,
  // or tightening as angle grows, constrain cleanly within active bounds.
  const baseRect =
    nextAngle === 0 && isRectMatchingBounds(config, canvasWidth, canvasHeight)
      ? constrainCropRectToAspect(bounds, oriented.width, oriented.height, targetAspect, bounds)
      : constrainCropRectToAspect(
          nextConfig.rect,
          oriented.width,
          oriented.height,
          targetAspect,
          bounds,
        );

  return {
    ...nextConfig,
    rect: baseRect,
  };
}

function isRectMatchingBounds(
  config: CropStraightenConfig,
  canvasWidth: number,
  canvasHeight: number,
): boolean {
  const oriented = getOrientedCanvasDimensions(canvasWidth, canvasHeight, config.rotate90Steps);
  const { normalized: bounds } = getBoundsForConfig(oriented.width, oriented.height, config);
  const targetAspect = resolveCropAspectRatio(
    config.aspectPreset,
    oriented.width,
    oriented.height,
    config.customRatio,
  );
  const maxRect = constrainCropRectToAspect(
    bounds,
    oriented.width,
    oriented.height,
    targetAspect,
    bounds,
  );
  return (
    Math.abs(config.rect.x - maxRect.x) < 1e-3 &&
    Math.abs(config.rect.y - maxRect.y) < 1e-3 &&
    Math.abs(config.rect.width - maxRect.width) < 1e-3 &&
    Math.abs(config.rect.height - maxRect.height) < 1e-3
  );
}

export function setAutoConstrainedInscribed(
  config: CropStraightenConfig,
  autoConstrainedInscribed: boolean,
  canvasWidth: number,
  canvasHeight: number,
): CropStraightenConfig {
  const nextConfig: CropStraightenConfig = {
    ...config,
    autoConstrainedInscribed,
  };
  const oriented = getOrientedCanvasDimensions(canvasWidth, canvasHeight, nextConfig.rotate90Steps);
  const { normalized: bounds } = getBoundsForConfig(oriented.width, oriented.height, nextConfig);
  const targetAspect = resolveCropAspectRatio(
    nextConfig.aspectPreset,
    oriented.width,
    oriented.height,
    nextConfig.customRatio,
  );

  return {
    ...nextConfig,
    rect: constrainCropRectToAspect(
      nextConfig.rect,
      oriented.width,
      oriented.height,
      targetAspect,
      bounds,
    ),
  };
}

export function rotateCrop90(
  config: CropStraightenConfig,
  direction: "cw" | "ccw",
  canvasWidth: number,
  canvasHeight: number,
): CropStraightenConfig {
  const delta = direction === "cw" ? 1 : -1;
  const nextSteps = normalizeRotate90Steps(config.rotate90Steps + delta);
  const nextConfig: CropStraightenConfig = {
    ...config,
    rotate90Steps: nextSteps,
  };
  const oriented = getOrientedCanvasDimensions(canvasWidth, canvasHeight, nextSteps);
  const { normalized: bounds } = getBoundsForConfig(oriented.width, oriented.height, nextConfig);
  const targetAspect = resolveCropAspectRatio(
    nextConfig.aspectPreset,
    oriented.width,
    oriented.height,
    nextConfig.customRatio,
  );

  return {
    ...nextConfig,
    rect: constrainCropRectToAspect(
      nextConfig.rect,
      oriented.width,
      oriented.height,
      targetAspect,
      bounds,
    ),
  };
}

export function toggleCropFlip(
  config: CropStraightenConfig,
  axis: "horizontal" | "vertical",
): CropStraightenConfig {
  return {
    ...config,
    rect: { ...config.rect },
    flipHorizontal: axis === "horizontal" ? !config.flipHorizontal : config.flipHorizontal,
    flipVertical: axis === "vertical" ? !config.flipVertical : config.flipVertical,
  };
}

export function updateCropRect(
  config: CropStraightenConfig,
  nextRect: NormalizedRect,
  canvasWidth: number,
  canvasHeight: number,
): CropStraightenConfig {
  const oriented = getOrientedCanvasDimensions(canvasWidth, canvasHeight, config.rotate90Steps);
  const { normalized: bounds } = getBoundsForConfig(oriented.width, oriented.height, config);
  const targetAspect = resolveCropAspectRatio(
    config.aspectPreset,
    oriented.width,
    oriented.height,
    config.customRatio,
  );

  return {
    ...config,
    rect: constrainCropRectToAspect(
      nextRect,
      oriented.width,
      oriented.height,
      targetAspect,
      bounds,
    ),
  };
}

export function setCropGuideOverlay(
  config: CropStraightenConfig,
  guideOverlay: CropGuideOverlay,
): CropStraightenConfig {
  return {
    ...config,
    rect: { ...config.rect },
    guideOverlay,
  };
}

export function toggleCropStraightenEnabled(config: CropStraightenConfig): CropStraightenConfig {
  return {
    ...config,
    rect: { ...config.rect },
    enabled: !config.enabled,
  };
}

export function resetCropStraightenConfig(
  guideOverlay: CropGuideOverlay = "thirds",
): CropStraightenConfig {
  return createDefaultCropStraightenConfig(guideOverlay);
}
