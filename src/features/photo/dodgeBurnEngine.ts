/**
 * Pure-TypeScript Non-Destructive Dodge / Burn / Sponge Local Exposure & Saturation Engine.
 *
 * Operates in normalized 0..1 image coordinates so strokes scale identically across
 * preview zoom levels, canvas resolutions, and full-resolution PNG exports.
 * Zero React or DOM dependencies.
 */

export interface DodgeBurnPixelBufferLike {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

export interface DodgeBurnPoint {
  readonly x: number;
  readonly y: number;
}

export type DodgeBurnToolMode = "dodge" | "burn" | "sponge_saturate" | "sponge_desaturate";

export type TonalRangeTarget = "shadows" | "midtones" | "highlights";

export interface DodgeBurnStroke {
  readonly id: string;
  readonly mode: DodgeBurnToolMode;
  readonly range: TonalRangeTarget;
  /** Brush exposure / flow strength (5..100) */
  readonly exposurePct: number;
  /** Normalized brush radius relative to min(width, height), clamped to 0.002..0.45 */
  readonly radiusNorm: number;
  /** Brush hardness 0..100 */
  readonly hardness: number;
  /** Preserve hue/chroma naturally during Dodge/Burn */
  readonly protectTones: boolean;
  readonly points: readonly DodgeBurnPoint[];
}

export interface LayerDodgeBurnState {
  readonly enabled: boolean;
  readonly mode: DodgeBurnToolMode;
  readonly range: TonalRangeTarget;
  readonly exposurePct: number;
  readonly radiusPx: number;
  readonly hardness: number;
  readonly protectTones: boolean;
  readonly showBeforeOriginal: boolean;
  readonly strokes: readonly DodgeBurnStroke[];
}

export interface ApplyDodgeBurnOptions {
  readonly enabled?: boolean;
}

export const DODGE_BURN_EXPOSURE_MIN = 5;
export const DODGE_BURN_EXPOSURE_MAX = 100;
export const DODGE_BURN_DEFAULT_EXPOSURE = 50;

export const DODGE_BURN_RADIUS_PX_MIN = 8;
export const DODGE_BURN_RADIUS_PX_MAX = 160;
export const DODGE_BURN_DEFAULT_RADIUS_PX = 36;

export const DODGE_BURN_HARDNESS_MIN = 0;
export const DODGE_BURN_HARDNESS_MAX = 100;
export const DODGE_BURN_DEFAULT_HARDNESS = 35;

export const DODGE_BURN_NORMALIZED_RADIUS_MIN = 0.002;
export const DODGE_BURN_NORMALIZED_RADIUS_MAX = 0.45;
export const DODGE_BURN_MAX_STROKES_PER_LAYER = 200;

export const DODGE_BURN_MODE_LABELS: Readonly<Record<DodgeBurnToolMode, string>> = {
  dodge: "覆い焼き (明るく)",
  burn: "焼き込み (暗く)",
  sponge_saturate: "彩度アップ",
  sponge_desaturate: "彩度ダウン",
};

export const TONAL_RANGE_LABELS: Readonly<Record<TonalRangeTarget, string>> = {
  shadows: "シャドウ",
  midtones: "中間調",
  highlights: "ハイライト",
};

export function clampDodgeBurnNumber(
  value: number,
  min: number,
  max: number,
  fallback: number,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

export function clampDodgeBurnPoint(point: DodgeBurnPoint): DodgeBurnPoint {
  return {
    x: clampDodgeBurnNumber(point.x, 0, 1, 0.5),
    y: clampDodgeBurnNumber(point.y, 0, 1, 0.5),
  };
}

export function isDodgeBurnToolMode(value: unknown): value is DodgeBurnToolMode {
  return (
    value === "dodge" ||
    value === "burn" ||
    value === "sponge_saturate" ||
    value === "sponge_desaturate"
  );
}

export function isTonalRangeTarget(value: unknown): value is TonalRangeTarget {
  return value === "shadows" || value === "midtones" || value === "highlights";
}

export function dodgeBurnRadiusPxToNormalized(
  radiusPx: number,
  width: number,
  height: number,
): number {
  const refDim = Math.max(1, Math.min(width, height));
  return clampDodgeBurnNumber(
    radiusPx / refDim,
    DODGE_BURN_NORMALIZED_RADIUS_MIN,
    DODGE_BURN_NORMALIZED_RADIUS_MAX,
    0.05,
  );
}

export function dodgeBurnNormalizedToRadiusPx(
  radiusNorm: number,
  width: number,
  height: number,
): number {
  const refDim = Math.max(1, Math.min(width, height));
  const safeNorm = clampDodgeBurnNumber(
    radiusNorm,
    DODGE_BURN_NORMALIZED_RADIUS_MIN,
    DODGE_BURN_NORMALIZED_RADIUS_MAX,
    0.05,
  );
  return Math.max(1, safeNorm * refDim);
}

export function createDefaultLayerDodgeBurnState(): LayerDodgeBurnState {
  return {
    enabled: true,
    mode: "dodge",
    range: "midtones",
    exposurePct: DODGE_BURN_DEFAULT_EXPOSURE,
    radiusPx: DODGE_BURN_DEFAULT_RADIUS_PX,
    hardness: DODGE_BURN_DEFAULT_HARDNESS,
    protectTones: true,
    showBeforeOriginal: false,
    strokes: [],
  };
}

export function hasActiveDodgeBurn(state: LayerDodgeBurnState | null | undefined): boolean {
  if (!state) return false;
  return state.enabled && !state.showBeforeOriginal && state.strokes.length > 0;
}

function normalizePointRecord(raw: unknown): DodgeBurnPoint | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.x !== "number" || typeof rec.y !== "number") return null;
  if (!Number.isFinite(rec.x) || !Number.isFinite(rec.y)) return null;
  return clampDodgeBurnPoint({ x: rec.x, y: rec.y });
}

export function normalizeDodgeBurnStroke(raw: unknown): DodgeBurnStroke | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  const id = typeof rec.id === "string" && rec.id.trim().length > 0 ? rec.id : null;
  if (!id) return null;
  if (!isDodgeBurnToolMode(rec.mode)) return null;

  const rawPoints = Array.isArray(rec.points) ? rec.points : [];
  const points: DodgeBurnPoint[] = [];
  for (const item of rawPoints) {
    const pt = normalizePointRecord(item);
    if (pt) points.push(pt);
  }
  if (points.length === 0) return null;

  const range: TonalRangeTarget = isTonalRangeTarget(rec.range) ? rec.range : "midtones";
  const exposurePct = clampDodgeBurnNumber(
    typeof rec.exposurePct === "number" ? rec.exposurePct : DODGE_BURN_DEFAULT_EXPOSURE,
    DODGE_BURN_EXPOSURE_MIN,
    DODGE_BURN_EXPOSURE_MAX,
    DODGE_BURN_DEFAULT_EXPOSURE,
  );
  const radiusNorm = clampDodgeBurnNumber(
    typeof rec.radiusNorm === "number" ? rec.radiusNorm : 0.05,
    DODGE_BURN_NORMALIZED_RADIUS_MIN,
    DODGE_BURN_NORMALIZED_RADIUS_MAX,
    0.05,
  );
  const hardness = clampDodgeBurnNumber(
    typeof rec.hardness === "number" ? rec.hardness : DODGE_BURN_DEFAULT_HARDNESS,
    DODGE_BURN_HARDNESS_MIN,
    DODGE_BURN_HARDNESS_MAX,
    DODGE_BURN_DEFAULT_HARDNESS,
  );
  const protectTones = typeof rec.protectTones === "boolean" ? rec.protectTones : true;

  return {
    id,
    mode: rec.mode,
    range,
    exposurePct,
    radiusNorm,
    hardness,
    protectTones,
    points,
  };
}

export function normalizeLayerDodgeBurnState(raw: unknown): LayerDodgeBurnState {
  const defaults = createDefaultLayerDodgeBurnState();
  if (!raw || typeof raw !== "object") return defaults;
  const rec = raw as Record<string, unknown>;

  const rawStrokes = Array.isArray(rec.strokes) ? rec.strokes : [];
  const strokes: DodgeBurnStroke[] = [];
  for (const entry of rawStrokes) {
    const normalized = normalizeDodgeBurnStroke(entry);
    if (normalized) {
      strokes.push(normalized);
      if (strokes.length >= DODGE_BURN_MAX_STROKES_PER_LAYER) break;
    }
  }

  return {
    enabled: typeof rec.enabled === "boolean" ? rec.enabled : defaults.enabled,
    mode: isDodgeBurnToolMode(rec.mode) ? rec.mode : defaults.mode,
    range: isTonalRangeTarget(rec.range) ? rec.range : defaults.range,
    exposurePct: Math.round(
      clampDodgeBurnNumber(
        typeof rec.exposurePct === "number" ? rec.exposurePct : defaults.exposurePct,
        DODGE_BURN_EXPOSURE_MIN,
        DODGE_BURN_EXPOSURE_MAX,
        defaults.exposurePct,
      ),
    ),
    radiusPx: Math.round(
      clampDodgeBurnNumber(
        typeof rec.radiusPx === "number" ? rec.radiusPx : defaults.radiusPx,
        DODGE_BURN_RADIUS_PX_MIN,
        DODGE_BURN_RADIUS_PX_MAX,
        defaults.radiusPx,
      ),
    ),
    hardness: Math.round(
      clampDodgeBurnNumber(
        typeof rec.hardness === "number" ? rec.hardness : defaults.hardness,
        DODGE_BURN_HARDNESS_MIN,
        DODGE_BURN_HARDNESS_MAX,
        defaults.hardness,
      ),
    ),
    protectTones: typeof rec.protectTones === "boolean" ? rec.protectTones : defaults.protectTones,
    showBeforeOriginal:
      typeof rec.showBeforeOriginal === "boolean"
        ? rec.showBeforeOriginal
        : defaults.showBeforeOriginal,
    strokes,
  };
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clampDodgeBurnNumber((x - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1, 0);
  return t * t * (3 - 2 * t);
}

/**
 * Smooth tonal range weighting curve for Dodge / Burn targeting:
 * - shadows: peaks at 0..0.35 and rolls smoothly to 0 in highlights
 * - midtones: bell curve centered at 0.50 protecting pure black/white extremes
 * - highlights: peaks at 0.65..1.0 and rolls smoothly to 0 in shadows
 */
export function computeTonalRangeWeight(lumaNorm: number, range: TonalRangeTarget): number {
  const l = clampDodgeBurnNumber(lumaNorm, 0, 1, 0.5);
  if (range === "shadows") {
    return 1 - smoothstep(0.32, 0.82, l);
  }
  if (range === "highlights") {
    return smoothstep(0.18, 0.68, l);
  }
  // Midtones bell curve peaking at 0.5
  return Math.sin(Math.PI * l) ** 1.4;
}

/**
 * C1-continuous radial cosine falloff controlled by hardness (0..100).
 */
export function computeDodgeBurnRadialFalloff(normalizedDist: number, hardness: number): number {
  if (normalizedDist >= 1) return 0;
  if (normalizedDist <= 0) return 1;
  const h = clampDodgeBurnNumber(hardness / 100, 0, 0.995, 0.35);
  if (normalizedDist <= h) return 1;
  const u = (normalizedDist - h) / Math.max(1e-5, 1 - h);
  return 0.5 * (1 + Math.cos(Math.PI * u));
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = 0.5 * (max + min);
  const d = max - min;
  if (d <= 1e-6) {
    return [0, 0, l];
  }
  const s = l > 0.5 ? d / Math.max(1e-6, 2 - max - min) : d / Math.max(1e-6, max + min);
  let h = 0;
  if (max === r) {
    h = (g - b) / d + (g < b ? 6 : 0);
  } else if (max === g) {
    h = (b - r) / d + 2;
  } else {
    h = (r - g) / d + 4;
  }
  return [h / 6, clampDodgeBurnNumber(s, 0, 1, 0), clampDodgeBurnNumber(l, 0, 1, 0.5)];
}

function hueToChannel(p: number, q: number, tInput: number): number {
  let t = tInput;
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 0.5) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s <= 1e-6) {
    return [l, l, l];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    clampDodgeBurnNumber(hueToChannel(p, q, h + 1 / 3), 0, 1, l),
    clampDodgeBurnNumber(hueToChannel(p, q, h), 0, 1, l),
    clampDodgeBurnNumber(hueToChannel(p, q, h - 1 / 3), 0, 1, l),
  ];
}

function interpolateDabCenters(
  points: readonly DodgeBurnPoint[],
  width: number,
  height: number,
  stepPx: number,
): Array<{ x: number; y: number }> {
  const centers: Array<{ x: number; y: number }> = [];
  if (points.length === 0) return centers;
  const maxX = Math.max(0, width - 1);
  const maxY = Math.max(0, height - 1);
  const first = {
    x: clampDodgeBurnNumber(points[0].x, 0, 1, 0.5) * maxX,
    y: clampDodgeBurnNumber(points[0].y, 0, 1, 0.5) * maxY,
  };
  centers.push(first);

  const safeStep = Math.max(1, stepPx);
  let prev = first;
  for (let i = 1; i < points.length; i += 1) {
    const next = {
      x: clampDodgeBurnNumber(points[i].x, 0, 1, 0.5) * maxX,
      y: clampDodgeBurnNumber(points[i].y, 0, 1, 0.5) * maxY,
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

function applySingleDodgeBurnStroke(
  imageData: DodgeBurnPixelBufferLike,
  stroke: DodgeBurnStroke,
): void {
  const { width, height, data } = imageData;
  const exposureNorm = clampDodgeBurnNumber(stroke.exposurePct / 100, 0, 1, 0.5);
  if (exposureNorm <= 0 || stroke.points.length === 0) return;

  const r = dodgeBurnNormalizedToRadiusPx(stroke.radiusNorm, width, height);
  const rSq = r * r;
  const centers = interpolateDabCenters(stroke.points, width, height, Math.max(1, r * 0.25));
  if (centers.length === 0) return;

  // Tight bounding box across all interpolated dabs so pixels outside are untouched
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

  // Accumulate maximum dab falloff per stroke for smooth uniform exposure along drag paths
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
        const falloff = computeDodgeBurnRadialFalloff(Math.sqrt(distSq) / r, stroke.hardness);
        const mIdx = rowOffset + (px - bbMinX);
        if (falloff > dabMask[mIdx]) {
          dabMask[mIdx] = falloff;
        }
      }
    }
  }

  for (let py = bbMinY; py <= bbMaxY; py += 1) {
    const rowOffset = (py - bbMinY) * boxW;
    for (let px = bbMinX; px <= bbMaxX; px += 1) {
      const maskVal = dabMask[rowOffset + (px - bbMinX)];
      if (maskVal <= 0) continue;

      const idx = (py * width + px) * 4;
      if (data[idx + 3] === 0) continue;

      const r0 = data[idx] / 255;
      const g0 = data[idx + 1] / 255;
      const b0 = data[idx + 2] / 255;

      let outR = r0;
      let outG = g0;
      let outB = b0;

      if (stroke.mode === "dodge" || stroke.mode === "burn") {
        const luma = 0.2126 * r0 + 0.7152 * g0 + 0.0722 * b0;
        const tonalWeight = computeTonalRangeWeight(luma, stroke.range);
        const strength = maskVal * exposureNorm * tonalWeight;
        if (strength <= 1e-6) continue;

        const amount = 0.55 * strength;

        if (stroke.protectTones) {
          const [h, s, l] = rgbToHsl(r0, g0, b0);
          if (stroke.mode === "dodge") {
            const nextL = clampDodgeBurnNumber(l + (1 - l) * amount, 0, 1, l);
            // Gently taper saturation near clipping so highlights stay clean and natural
            const highlightRoll = Math.max(0.72, 1 - Math.max(0, nextL - 0.75) * 0.9);
            const nextS = clampDodgeBurnNumber(s * highlightRoll, 0, 1, s);
            [outR, outG, outB] = hslToRgb(h, nextS, nextL);
          } else {
            const nextL = clampDodgeBurnNumber(l * (1 - amount), 0, 1, l);
            // Gently moderate deep-shadow chroma so dark tones do not turn neon
            const shadowRoll = Math.max(0.8, 1 - amount * 0.25);
            const nextS = clampDodgeBurnNumber(s * shadowRoll, 0, 1, s);
            [outR, outG, outB] = hslToRgb(h, nextS, nextL);
          }
        } else if (stroke.mode === "dodge") {
          outR = clampDodgeBurnNumber(r0 + (1 - r0) * amount, 0, 1, r0);
          outG = clampDodgeBurnNumber(g0 + (1 - g0) * amount, 0, 1, g0);
          outB = clampDodgeBurnNumber(b0 + (1 - b0) * amount, 0, 1, b0);
        } else {
          const gamma = 1 + 1.35 * strength;
          outR = clampDodgeBurnNumber(r0 ** gamma, 0, 1, r0);
          outG = clampDodgeBurnNumber(g0 ** gamma, 0, 1, g0);
          outB = clampDodgeBurnNumber(b0 ** gamma, 0, 1, b0);
        }
      } else {
        // Sponge: smooth HSL saturation boost or desaturation with radial hardness falloff
        const strength = maskVal * exposureNorm;
        if (strength <= 1e-6) continue;
        const [h, s, l] = rgbToHsl(r0, g0, b0);
        if (s <= 1e-5) {
          // Neutral gray has no chromatic hue to shift
          continue;
        }
        const nextS =
          stroke.mode === "sponge_saturate"
            ? clampDodgeBurnNumber(s + (1 - s) * 0.72 * strength, 0, 1, s)
            : clampDodgeBurnNumber(s * (1 - 0.85 * strength), 0, 1, s);
        [outR, outG, outB] = hslToRgb(h, nextS, l);
      }

      data[idx] = Math.round(clampDodgeBurnNumber(outR * 255, 0, 255, data[idx]));
      data[idx + 1] = Math.round(clampDodgeBurnNumber(outG * 255, 0, 255, data[idx + 1]));
      data[idx + 2] = Math.round(clampDodgeBurnNumber(outB * 255, 0, 255, data[idx + 2]));
    }
  }
}

/**
 * Applies a sequence of non-destructive Dodge / Burn / Sponge strokes onto an ImageData buffer.
 * Zero-overhead bit-identical pass-through when disabled or when strokes are empty.
 */
export function applyDodgeBurnStrokesToImageData(
  imageData: DodgeBurnPixelBufferLike,
  strokes: readonly DodgeBurnStroke[],
  options: ApplyDodgeBurnOptions = {},
): boolean {
  if (options.enabled === false || strokes.length === 0) {
    return false;
  }
  if (imageData.width <= 0 || imageData.height <= 0 || imageData.data.length === 0) {
    return false;
  }

  for (let i = 0; i < strokes.length; i += 1) {
    applySingleDodgeBurnStroke(imageData, strokes[i]);
  }
  return true;
}
