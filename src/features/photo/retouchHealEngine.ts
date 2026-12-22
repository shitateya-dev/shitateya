/**
 * Pure-TypeScript Non-Destructive Spot Healing Brush & Clone Stamp Retouch Engine.
 *
 * Operates in normalized 0..1 image coordinates so retouch strokes scale cleanly
 * across preview zoom levels, canvas resolutions, and full-resolution PNG exports.
 * Zero React or DOM dependencies.
 */

export interface RetouchPixelBufferLike {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

export interface NormalizedPoint {
  readonly x: number;
  readonly y: number;
}

export type RetouchMode = "spot_heal" | "clone_stamp";

export interface SpotHealStroke {
  readonly id: string;
  readonly kind: "spot_heal";
  readonly points: readonly NormalizedPoint[];
  /** Normalized radius relative to min(imageWidth, imageHeight), clamped to 0.002..0.45 */
  readonly radius: number;
  /** Brush hardness 0..100 */
  readonly hardness: number;
  /** Brush opacity 10..100 (accepts 0..100 in engine) */
  readonly opacity: number;
  /** Surround color/brightness & texture blending strength 0..100 */
  readonly blendStrength: number;
}

export interface CloneStampStroke {
  readonly id: string;
  readonly kind: "clone_stamp";
  readonly source: NormalizedPoint;
  readonly targetStart: NormalizedPoint;
  readonly points: readonly NormalizedPoint[];
  /** Normalized radius relative to min(imageWidth, imageHeight), clamped to 0.002..0.45 */
  readonly radius: number;
  /** Brush hardness 0..100 */
  readonly hardness: number;
  /** Brush opacity 10..100 (accepts 0..100 in engine) */
  readonly opacity: number;
  readonly aligned: boolean;
}

export type RetouchStroke = SpotHealStroke | CloneStampStroke;

export interface LayerRetouchHealState {
  readonly enabled: boolean;
  readonly activeMode: RetouchMode;
  readonly radiusPx: number;
  readonly hardness: number;
  readonly opacity: number;
  readonly blendStrength: number;
  readonly aligned: boolean;
  readonly cloneSource: NormalizedPoint | null;
  readonly strokes: readonly RetouchStroke[];
  readonly showBeforeOriginal: boolean;
}

export interface ApplyRetouchOptions {
  readonly enabled?: boolean;
}

export const RETOUCH_RADIUS_PX_MIN = 6;
export const RETOUCH_RADIUS_PX_MAX = 120;
export const RETOUCH_DEFAULT_RADIUS_PX = 28;
export const RETOUCH_HARDNESS_MIN = 0;
export const RETOUCH_HARDNESS_MAX = 100;
export const RETOUCH_DEFAULT_HARDNESS = 65;
export const RETOUCH_OPACITY_MIN = 10;
export const RETOUCH_OPACITY_MAX = 100;
export const RETOUCH_DEFAULT_OPACITY = 100;
export const RETOUCH_BLEND_STRENGTH_MIN = 0;
export const RETOUCH_BLEND_STRENGTH_MAX = 100;
export const RETOUCH_DEFAULT_BLEND_STRENGTH = 85;
export const RETOUCH_NORMALIZED_RADIUS_MIN = 0.002;
export const RETOUCH_NORMALIZED_RADIUS_MAX = 0.45;
export const RETOUCH_MAX_STROKES_PER_LAYER = 160;

export function clampNumber(value: number, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

export function clampNormalizedPoint(point: NormalizedPoint): NormalizedPoint {
  return {
    x: clampNumber(point.x, 0, 1, 0.5),
    y: clampNumber(point.y, 0, 1, 0.5),
  };
}

export function radiusPxToNormalized(radiusPx: number, width: number, height: number): number {
  const refDim = Math.max(1, Math.min(width, height));
  return clampNumber(
    radiusPx / refDim,
    RETOUCH_NORMALIZED_RADIUS_MIN,
    RETOUCH_NORMALIZED_RADIUS_MAX,
    0.04,
  );
}

export function normalizedToRadiusPx(radius: number, width: number, height: number): number {
  const refDim = Math.max(1, Math.min(width, height));
  const safeNorm = clampNumber(
    radius,
    RETOUCH_NORMALIZED_RADIUS_MIN,
    RETOUCH_NORMALIZED_RADIUS_MAX,
    0.04,
  );
  return Math.max(1, safeNorm * refDim);
}

export function createDefaultLayerRetouchHealState(): LayerRetouchHealState {
  return {
    enabled: true,
    activeMode: "spot_heal",
    radiusPx: RETOUCH_DEFAULT_RADIUS_PX,
    hardness: RETOUCH_DEFAULT_HARDNESS,
    opacity: RETOUCH_DEFAULT_OPACITY,
    blendStrength: RETOUCH_DEFAULT_BLEND_STRENGTH,
    aligned: true,
    cloneSource: null,
    strokes: [],
    showBeforeOriginal: false,
  };
}

export function hasActiveRetouchHeal(state: LayerRetouchHealState | null | undefined): boolean {
  if (!state) return false;
  return state.enabled && !state.showBeforeOriginal && state.strokes.length > 0;
}

function normalizePointRecord(raw: unknown): NormalizedPoint | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.x !== "number" || typeof rec.y !== "number") return null;
  if (!Number.isFinite(rec.x) || !Number.isFinite(rec.y)) return null;
  return clampNormalizedPoint({ x: rec.x, y: rec.y });
}

export function normalizeRetouchStroke(raw: unknown): RetouchStroke | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  const id = typeof rec.id === "string" && rec.id.trim().length > 0 ? rec.id : null;
  if (!id) return null;

  const rawPoints = Array.isArray(rec.points) ? rec.points : [];
  const points: NormalizedPoint[] = [];
  for (const item of rawPoints) {
    const pt = normalizePointRecord(item);
    if (pt) points.push(pt);
  }
  if (points.length === 0) return null;

  const radius = clampNumber(
    typeof rec.radius === "number" ? rec.radius : 0.04,
    RETOUCH_NORMALIZED_RADIUS_MIN,
    RETOUCH_NORMALIZED_RADIUS_MAX,
    0.04,
  );
  const hardness = clampNumber(
    typeof rec.hardness === "number" ? rec.hardness : RETOUCH_DEFAULT_HARDNESS,
    RETOUCH_HARDNESS_MIN,
    RETOUCH_HARDNESS_MAX,
    RETOUCH_DEFAULT_HARDNESS,
  );
  const opacity = clampNumber(
    typeof rec.opacity === "number" ? rec.opacity : RETOUCH_DEFAULT_OPACITY,
    0,
    RETOUCH_OPACITY_MAX,
    RETOUCH_DEFAULT_OPACITY,
  );

  if (rec.kind === "spot_heal") {
    const blendStrength = clampNumber(
      typeof rec.blendStrength === "number" ? rec.blendStrength : RETOUCH_DEFAULT_BLEND_STRENGTH,
      RETOUCH_BLEND_STRENGTH_MIN,
      RETOUCH_BLEND_STRENGTH_MAX,
      RETOUCH_DEFAULT_BLEND_STRENGTH,
    );
    return {
      id,
      kind: "spot_heal",
      points,
      radius,
      hardness,
      opacity,
      blendStrength,
    };
  }

  if (rec.kind === "clone_stamp") {
    const source = normalizePointRecord(rec.source);
    const targetStart = normalizePointRecord(rec.targetStart) ?? points[0];
    if (!source || !targetStart) return null;
    return {
      id,
      kind: "clone_stamp",
      source,
      targetStart,
      points,
      radius,
      hardness,
      opacity,
      aligned: typeof rec.aligned === "boolean" ? rec.aligned : true,
    };
  }

  return null;
}

export function normalizeLayerRetouchHealState(raw: unknown): LayerRetouchHealState {
  const defaults = createDefaultLayerRetouchHealState();
  if (!raw || typeof raw !== "object") return defaults;
  const rec = raw as Record<string, unknown>;

  const rawStrokes = Array.isArray(rec.strokes) ? rec.strokes : [];
  const strokes: RetouchStroke[] = [];
  for (const entry of rawStrokes) {
    const normalized = normalizeRetouchStroke(entry);
    if (normalized) {
      strokes.push(normalized);
      if (strokes.length >= RETOUCH_MAX_STROKES_PER_LAYER) break;
    }
  }

  return {
    enabled: typeof rec.enabled === "boolean" ? rec.enabled : defaults.enabled,
    activeMode: rec.activeMode === "clone_stamp" ? "clone_stamp" : "spot_heal",
    radiusPx: Math.round(
      clampNumber(
        typeof rec.radiusPx === "number" ? rec.radiusPx : defaults.radiusPx,
        RETOUCH_RADIUS_PX_MIN,
        RETOUCH_RADIUS_PX_MAX,
        defaults.radiusPx,
      ),
    ),
    hardness: Math.round(
      clampNumber(
        typeof rec.hardness === "number" ? rec.hardness : defaults.hardness,
        RETOUCH_HARDNESS_MIN,
        RETOUCH_HARDNESS_MAX,
        defaults.hardness,
      ),
    ),
    opacity: Math.round(
      clampNumber(
        typeof rec.opacity === "number" ? rec.opacity : defaults.opacity,
        RETOUCH_OPACITY_MIN,
        RETOUCH_OPACITY_MAX,
        defaults.opacity,
      ),
    ),
    blendStrength: Math.round(
      clampNumber(
        typeof rec.blendStrength === "number" ? rec.blendStrength : defaults.blendStrength,
        RETOUCH_BLEND_STRENGTH_MIN,
        RETOUCH_BLEND_STRENGTH_MAX,
        defaults.blendStrength,
      ),
    ),
    aligned: typeof rec.aligned === "boolean" ? rec.aligned : defaults.aligned,
    cloneSource: normalizePointRecord(rec.cloneSource),
    strokes,
    showBeforeOriginal:
      typeof rec.showBeforeOriginal === "boolean"
        ? rec.showBeforeOriginal
        : defaults.showBeforeOriginal,
  };
}

/**
 * Smooth radial cosine/smoothstep falloff controlled by hardness (0..100).
 * Returns 1 inside the hard core, smoothly tapers to 0 at normalizedDist = 1, and 0 beyond 1.
 */
export function computeRadialFalloff(normalizedDist: number, hardness: number): number {
  if (normalizedDist >= 1) return 0;
  if (normalizedDist <= 0) return 1;
  const h = clampNumber(hardness / 100, 0, 0.995, 0.65);
  if (normalizedDist <= h) return 1;
  const u = (normalizedDist - h) / Math.max(1e-5, 1 - h);
  // Cosine feathering provides C1 continuity at both core edge and outer perimeter
  return 0.5 * (1 + Math.cos(Math.PI * u));
}

function interpolateDabCenters(
  points: readonly NormalizedPoint[],
  width: number,
  height: number,
  stepPx: number,
): Array<{ x: number; y: number }> {
  const centers: Array<{ x: number; y: number }> = [];
  if (points.length === 0) return centers;
  const maxX = Math.max(0, width - 1);
  const maxY = Math.max(0, height - 1);
  const first = {
    x: clampNumber(points[0].x, 0, 1, 0.5) * maxX,
    y: clampNumber(points[0].y, 0, 1, 0.5) * maxY,
  };
  centers.push(first);

  const safeStep = Math.max(1, stepPx);
  let prev = first;
  for (let i = 1; i < points.length; i += 1) {
    const next = {
      x: clampNumber(points[i].x, 0, 1, 0.5) * maxX,
      y: clampNumber(points[i].y, 0, 1, 0.5) * maxY,
    };
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 0.25) continue;
    const steps = Math.max(1, Math.ceil(dist / safeStep));
    for (let s = 1; s <= steps; s += 1) {
      const t = s / steps;
      centers.push({
        x: prev.x + dx * t,
        y: prev.y + dy * t,
      });
    }
    prev = next;
  }
  return centers;
}

function clampPixelCoord(v: number, maxExclusive: number): number {
  if (v < 0) return 0;
  if (v >= maxExclusive) return maxExclusive - 1;
  return v;
}

function sampleBilinearRgba(
  src: Uint8ClampedArray,
  width: number,
  height: number,
  fx: number,
  fy: number,
): [number, number, number, number] {
  const cx = clampNumber(fx, 0, width - 1, 0);
  const cy = clampNumber(fy, 0, height - 1, 0);
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const tx = cx - x0;
  const ty = cy - y0;

  const i00 = (y0 * width + x0) * 4;
  const i10 = (y0 * width + x1) * 4;
  const i01 = (y1 * width + x0) * 4;
  const i11 = (y1 * width + x1) * 4;

  const w00 = (1 - tx) * (1 - ty);
  const w10 = tx * (1 - ty);
  const w01 = (1 - tx) * ty;
  const w11 = tx * ty;

  return [
    src[i00] * w00 + src[i10] * w10 + src[i01] * w01 + src[i11] * w11,
    src[i00 + 1] * w00 + src[i10 + 1] * w10 + src[i01 + 1] * w01 + src[i11 + 1] * w11,
    src[i00 + 2] * w00 + src[i10 + 2] * w10 + src[i01 + 2] * w01 + src[i11 + 2] * w11,
    src[i00 + 3] * w00 + src[i10 + 3] * w10 + src[i01 + 3] * w01 + src[i11 + 3] * w11,
  ];
}

interface RingSample {
  readonly x: number;
  readonly y: number;
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
  readonly luma: number;
  weight: number;
}

function isInsideAnyDab(
  x: number,
  y: number,
  centers: readonly { x: number; y: number }[],
  radiusSq: number,
): boolean {
  for (let i = 0; i < centers.length; i += 1) {
    const dx = x - centers[i].x;
    const dy = y - centers[i].y;
    if (dx * dx + dy * dy < radiusSq) return true;
  }
  return false;
}

function sampleLocalMeanRgb(
  src: Uint8ClampedArray,
  width: number,
  height: number,
  cx: number,
  cy: number,
): [number, number, number] {
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let count = 0;
  for (let dy = -1; dy <= 1; dy += 1) {
    const py = clampPixelCoord(cy + dy, height);
    for (let dx = -1; dx <= 1; dx += 1) {
      const px = clampPixelCoord(cx + dx, width);
      const idx = (py * width + px) * 4;
      sumR += src[idx];
      sumG += src[idx + 1];
      sumB += src[idx + 2];
      count += 1;
    }
  }
  const inv = 1 / Math.max(1, count);
  return [sumR * inv, sumG * inv, sumB * inv];
}

function applySpotHealStroke(imageData: RetouchPixelBufferLike, stroke: SpotHealStroke): void {
  const { width, height, data } = imageData;
  const opacityScale = clampNumber(stroke.opacity / 100, 0, 1, 1);
  if (opacityScale <= 0 || stroke.points.length === 0) return;

  const r = normalizedToRadiusPx(stroke.radius, width, height);
  const rSq = r * r;
  const blendNorm = clampNumber(stroke.blendStrength / 100, 0, 1, 0.85);
  const centers = interpolateDabCenters(stroke.points, width, height, Math.max(1.5, r * 0.4));
  if (centers.length === 0) return;

  // Snapshot before this stroke so outer ring samples come from uncontaminated surrounding pixels
  const srcSnapshot = new Uint8ClampedArray(data);
  const ringRadii = [r * 1.22, r * 1.52];
  const angularSectors = 20;
  const epsSq = Math.max(1, r * 0.28 * (r * 0.28));

  for (let cIdx = 0; cIdx < centers.length; cIdx += 1) {
    const cx = centers[cIdx].x;
    const cy = centers[cIdx].y;

    const minX = Math.max(0, Math.floor(cx - r));
    const maxX = Math.min(width - 1, Math.ceil(cx + r));
    const minY = Math.max(0, Math.floor(cy - r));
    const maxY = Math.min(height - 1, Math.ceil(cy + r));
    if (minX > maxX || minY > maxY) continue;

    // 1. Collect surrounding clean ring samples (1.15*r .. 1.65*r)
    const ringSamples: RingSample[] = [];
    for (let ringIdx = 0; ringIdx < ringRadii.length; ringIdx += 1) {
      const sampleR = ringRadii[ringIdx];
      for (let s = 0; s < angularSectors; s += 1) {
        const theta = (s / angularSectors) * Math.PI * 2 + ringIdx * (Math.PI / angularSectors);
        const sx = Math.round(cx + Math.cos(theta) * sampleR);
        const sy = Math.round(cy + Math.sin(theta) * sampleR);
        if (sx < 0 || sx >= width || sy < 0 || sy >= height) continue;
        if (centers.length > 1 && isInsideAnyDab(sx, sy, centers, rSq * 1.04)) continue;

        const idx = (sy * width + sx) * 4;
        const sr = srcSnapshot[idx];
        const sg = srcSnapshot[idx + 1];
        const sb = srcSnapshot[idx + 2];
        const sa = srcSnapshot[idx + 3];
        const luma = 0.299 * sr + 0.587 * sg + 0.114 * sb;
        ringSamples.push({ x: sx, y: sy, r: sr, g: sg, b: sb, a: sa, luma, weight: 1 });
      }
    }

    // Fallback if dab sits tightly against border or overlaps whole stroke
    if (ringSamples.length < 4) {
      const fallbackR = r * 1.4;
      for (let s = 0; s < angularSectors; s += 1) {
        const theta = (s / angularSectors) * Math.PI * 2;
        const sx = clampPixelCoord(Math.round(cx + Math.cos(theta) * fallbackR), width);
        const sy = clampPixelCoord(Math.round(cy + Math.sin(theta) * fallbackR), height);
        const idx = (sy * width + sx) * 4;
        const sr = srcSnapshot[idx];
        const sg = srcSnapshot[idx + 1];
        const sb = srcSnapshot[idx + 2];
        const sa = srcSnapshot[idx + 3];
        const luma = 0.299 * sr + 0.587 * sg + 0.114 * sb;
        ringSamples.push({ x: sx, y: sy, r: sr, g: sg, b: sb, a: sa, luma, weight: 1 });
      }
    }

    if (ringSamples.length === 0) continue;

    // 2. Robust outlier suppression (ignore stray dark specks / glare touching the sampling ring)
    const sortedLuma = ringSamples.map((s) => s.luma).sort((a, b) => a - b);
    const medianLuma = sortedLuma[Math.floor(sortedLuma.length / 2)];
    let bestDonor: RingSample = ringSamples[0];
    let bestDonorError = Number.POSITIVE_INFINITY;

    for (let i = 0; i < ringSamples.length; i += 1) {
      const sample = ringSamples[i];
      const lumaDiff = Math.abs(sample.luma - medianLuma);
      sample.weight = 1 / (1 + (lumaDiff / 36) * (lumaDiff / 36));
      if (lumaDiff < bestDonorError) {
        bestDonorError = lumaDiff;
        bestDonor = sample;
      }
    }

    // Offset to cleanest surrounding texture donor sector
    const donorOffsetX = Math.round(bestDonor.x - cx);
    const donorOffsetY = Math.round(bestDonor.y - cy);
    // Subtle high-frequency texture transfer weight (zero net color shift on smooth gradients)
    const textureWeight = 0.38 * blendNorm;

    // 3. Directional distance-weighted ring interpolation + high-frequency texture synthesis
    for (let py = minY; py <= maxY; py += 1) {
      const dy = py - cy;
      const dySq = dy * dy;
      for (let px = minX; px <= maxX; px += 1) {
        const dx = px - cx;
        const distSq = dx * dx + dySq;
        if (distSq > rSq) continue;

        const dist = Math.sqrt(distSq);
        const falloff = computeRadialFalloff(dist / r, stroke.hardness);
        const alpha = falloff * opacityScale;
        if (alpha <= 0) continue;

        let sumW = 0;
        let sumR = 0;
        let sumG = 0;
        let sumB = 0;
        let sumA = 0;

        for (let i = 0; i < ringSamples.length; i += 1) {
          const sample = ringSamples[i];
          const sdx = px - sample.x;
          const sdy = py - sample.y;
          const invDistSq = sample.weight / (sdx * sdx + sdy * sdy + epsSq);
          sumW += invDistSq;
          sumR += sample.r * invDistSq;
          sumG += sample.g * invDistSq;
          sumB += sample.b * invDistSq;
          sumA += sample.a * invDistSq;
        }

        if (sumW <= 0) continue;
        let healedR = sumR / sumW;
        let healedG = sumG / sumW;
        let healedB = sumB / sumW;
        const healedA = sumA / sumW;

        if (textureWeight > 0) {
          const tx = clampPixelCoord(px + donorOffsetX, width);
          const ty = clampPixelCoord(py + donorOffsetY, height);
          const tIdx = (ty * width + tx) * 4;
          const [localMeanR, localMeanG, localMeanB] = sampleLocalMeanRgb(
            srcSnapshot,
            width,
            height,
            tx,
            ty,
          );
          healedR += (srcSnapshot[tIdx] - localMeanR) * textureWeight;
          healedG += (srcSnapshot[tIdx + 1] - localMeanG) * textureWeight;
          healedB += (srcSnapshot[tIdx + 2] - localMeanB) * textureWeight;
        }

        const dstIdx = (py * width + px) * 4;
        const invAlpha = 1 - alpha;
        data[dstIdx] = Math.round(
          clampNumber(data[dstIdx] * invAlpha + healedR * alpha, 0, 255, data[dstIdx]),
        );
        data[dstIdx + 1] = Math.round(
          clampNumber(data[dstIdx + 1] * invAlpha + healedG * alpha, 0, 255, data[dstIdx + 1]),
        );
        data[dstIdx + 2] = Math.round(
          clampNumber(data[dstIdx + 2] * invAlpha + healedB * alpha, 0, 255, data[dstIdx + 2]),
        );
        data[dstIdx + 3] = Math.round(
          clampNumber(data[dstIdx + 3] * invAlpha + healedA * alpha, 0, 255, data[dstIdx + 3]),
        );
      }
    }
  }
}

function applyCloneStampStroke(imageData: RetouchPixelBufferLike, stroke: CloneStampStroke): void {
  const { width, height, data } = imageData;
  const opacityScale = clampNumber(stroke.opacity / 100, 0, 1, 1);
  if (opacityScale <= 0 || stroke.points.length === 0) return;

  const r = normalizedToRadiusPx(stroke.radius, width, height);
  const rSq = r * r;
  const centers = interpolateDabCenters(stroke.points, width, height, Math.max(1, r * 0.25));
  if (centers.length === 0) return;

  const maxX = Math.max(0, width - 1);
  const maxY = Math.max(0, height - 1);
  const offsetX =
    (clampNumber(stroke.source.x, 0, 1, 0.5) - clampNumber(stroke.targetStart.x, 0, 1, 0.5)) * maxX;
  const offsetY =
    (clampNumber(stroke.source.y, 0, 1, 0.5) - clampNumber(stroke.targetStart.y, 0, 1, 0.5)) * maxY;

  // Compute tight bounding box across all dabs in this stroke
  let bbMinX = width;
  let bbMaxX = -1;
  let bbMinY = height;
  let bbMaxY = -1;
  for (let i = 0; i < centers.length; i += 1) {
    const c = centers[i];
    const x0 = Math.max(0, Math.floor(c.x - r));
    const x1 = Math.min(width - 1, Math.ceil(c.x + r));
    const y0 = Math.max(0, Math.floor(c.y - r));
    const y1 = Math.min(height - 1, Math.ceil(c.y + r));
    if (x0 < bbMinX) bbMinX = x0;
    if (x1 > bbMaxX) bbMaxX = x1;
    if (y0 < bbMinY) bbMinY = y0;
    if (y1 > bbMaxY) bbMaxY = y1;
  }
  if (bbMinX > bbMaxX || bbMinY > bbMaxY) return;

  const boxW = bbMaxX - bbMinX + 1;
  const boxH = bbMaxY - bbMinY + 1;
  const dabMask = new Float32Array(boxW * boxH);

  // Accumulate maximum dab falloff so overlapping dabs preserve exact stroke opacity
  for (let i = 0; i < centers.length; i += 1) {
    const cx = centers[i].x;
    const cy = centers[i].y;
    const minX = Math.max(bbMinX, Math.floor(cx - r));
    const maxPx = Math.min(bbMaxX, Math.ceil(cx + r));
    const minY = Math.max(bbMinY, Math.floor(cy - r));
    const maxPy = Math.min(bbMaxY, Math.ceil(cy + r));

    for (let py = minY; py <= maxPy; py += 1) {
      const dy = py - cy;
      const dySq = dy * dy;
      const rowOffset = (py - bbMinY) * boxW;
      for (let px = minX; px <= maxPx; px += 1) {
        const dx = px - cx;
        const distSq = dx * dx + dySq;
        if (distSq > rSq) continue;
        const falloff = computeRadialFalloff(Math.sqrt(distSq) / r, stroke.hardness);
        const mIdx = rowOffset + (px - bbMinX);
        if (falloff > dabMask[mIdx]) {
          dabMask[mIdx] = falloff;
        }
      }
    }
  }

  // Snapshot source pixels before writing so overlapping strokes never feedback-smear
  const srcSnapshot = new Uint8ClampedArray(data);

  for (let py = bbMinY; py <= bbMaxY; py += 1) {
    const rowOffset = (py - bbMinY) * boxW;
    for (let px = bbMinX; px <= bbMaxX; px += 1) {
      const maskVal = dabMask[rowOffset + (px - bbMinX)];
      if (maskVal <= 0) continue;

      const alpha = maskVal * opacityScale;
      if (alpha <= 0) continue;

      const [sr, sg, sb, sa] = sampleBilinearRgba(
        srcSnapshot,
        width,
        height,
        px + offsetX,
        py + offsetY,
      );

      const dstIdx = (py * width + px) * 4;
      const invAlpha = 1 - alpha;
      data[dstIdx] = Math.round(data[dstIdx] * invAlpha + sr * alpha);
      data[dstIdx + 1] = Math.round(data[dstIdx + 1] * invAlpha + sg * alpha);
      data[dstIdx + 2] = Math.round(data[dstIdx + 2] * invAlpha + sb * alpha);
      data[dstIdx + 3] = Math.round(data[dstIdx + 3] * invAlpha + sa * alpha);
    }
  }
}

/**
 * Applies a sequence of non-destructive Spot Healing & Clone Stamp strokes onto an ImageData buffer.
 * Zero-overhead no-op (bit-identical pixel preservation) when disabled or when strokes are empty.
 */
export function applyRetouchStrokesToImageData(
  imageData: RetouchPixelBufferLike,
  strokes: readonly RetouchStroke[],
  options: ApplyRetouchOptions = {},
): boolean {
  if (options.enabled === false || strokes.length === 0) {
    return false;
  }
  if (imageData.width <= 0 || imageData.height <= 0 || imageData.data.length === 0) {
    return false;
  }

  for (let i = 0; i < strokes.length; i += 1) {
    const stroke = strokes[i];
    if (stroke.kind === "spot_heal") {
      applySpotHealStroke(imageData, stroke);
    } else if (stroke.kind === "clone_stamp") {
      applyCloneStampStroke(imageData, stroke);
    }
  }
  return true;
}

export function createQuickDemoSpotHealStroke(
  radiusPx: number,
  hardness: number,
  opacity: number,
  blendStrength: number,
): SpotHealStroke {
  return {
    id: `retouch_demo_heal_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    kind: "spot_heal",
    points: [
      { x: 0.48, y: 0.48 },
      { x: 0.52, y: 0.52 },
    ],
    radius: clampNumber(
      radiusPx / 640,
      RETOUCH_NORMALIZED_RADIUS_MIN,
      RETOUCH_NORMALIZED_RADIUS_MAX,
      0.055,
    ),
    hardness: clampNumber(hardness, RETOUCH_HARDNESS_MIN, RETOUCH_HARDNESS_MAX, 65),
    opacity: clampNumber(opacity, RETOUCH_OPACITY_MIN, RETOUCH_OPACITY_MAX, 100),
    blendStrength: clampNumber(
      blendStrength,
      RETOUCH_BLEND_STRENGTH_MIN,
      RETOUCH_BLEND_STRENGTH_MAX,
      85,
    ),
  };
}
