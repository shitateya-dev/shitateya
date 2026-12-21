export type LiquifyBrushMode =
  "push" | "bloat" | "pucker" | "twirl_cw" | "twirl_ccw" | "reconstruct";

export interface LiquifyBrushModeMeta {
  readonly id: LiquifyBrushMode;
  readonly label: string;
  readonly description: string;
}

export const LIQUIFY_BRUSH_MODES: readonly LiquifyBrushModeMeta[] = [
  {
    id: "push",
    label: "押し出し",
    description: "ドラッグした方向へ絵柄を滑らかに押し出します",
  },
  {
    id: "bloat",
    label: "膨張",
    description: "ブラシ中心から外側へ自然にふくらませます",
  },
  {
    id: "pucker",
    label: "収縮",
    description: "ブラシ中心へ向かって絵柄を引き締めます",
  },
  {
    id: "twirl_cw",
    label: "右渦巻き",
    description: "ブラシ範囲を時計回りに滑らかにねじります",
  },
  {
    id: "twirl_ccw",
    label: "左渦巻き",
    description: "ブラシ範囲を反時計回りに滑らかにねじります",
  },
  {
    id: "reconstruct",
    label: "復元",
    description: "なぞった部分のゆがみを元の形へ滑らかに戻します",
  },
] as const;

export interface LiquifyStroke {
  readonly id: string;
  readonly mode: LiquifyBrushMode;
  /** Normalized center X (0..1) */
  readonly x: number;
  /** Normalized center Y (0..1) */
  readonly y: number;
  /** Normalized drag vector X (-0.5..0.5, used by push) */
  readonly dx: number;
  /** Normalized drag vector Y (-0.5..0.5, used by push) */
  readonly dy: number;
  /** Normalized brush radius (0.04..0.5) */
  readonly radius: number;
  /** Brush strength (1..100) */
  readonly strength: number;
  /** Smoothly taper displacement to 0 at image boundaries (0 and 1) */
  readonly pinEdges: boolean;
}

export interface LiquifyConfig {
  readonly enabled: boolean;
  /** Global warp intensity multiplier (0..100%) */
  readonly intensity: number;
  /** Global edge pinning protection so image boundaries never tear */
  readonly pinEdges: boolean;
  /** Non-destructive ordered stroke list */
  readonly strokes: readonly LiquifyStroke[];
}

export type LiquifyPresetId = "portrait_slim" | "eye_pop" | "thumb_punch" | "swirl_accent";

export interface LiquifyPresetMeta {
  readonly id: LiquifyPresetId;
  readonly label: string;
  readonly description: string;
  readonly config: LiquifyConfig;
}

export interface LiquifyDisplacementField {
  readonly gridW: number;
  readonly gridH: number;
  /** Backward source X offset in normalized [0..1] units (srcU = u + dx) */
  readonly dx: Float32Array;
  /** Backward source Y offset in normalized [0..1] units (srcV = v + dy) */
  readonly dy: Float32Array;
  /** True when displacement is identically zero everywhere */
  readonly isIdentity: boolean;
}

export const LIQUIFY_DEFAULT_GRID_SIZE = 33;
export const LIQUIFY_MIN_GRID_SIZE = 5;
export const LIQUIFY_MAX_GRID_SIZE = 129;

export const LIQUIFY_RADIUS_MIN = 0.04;
export const LIQUIFY_RADIUS_MAX = 0.5;
export const LIQUIFY_DEFAULT_RADIUS = 0.18;

export const LIQUIFY_STRENGTH_MIN = 1;
export const LIQUIFY_STRENGTH_MAX = 100;
export const LIQUIFY_DEFAULT_STRENGTH = 60;

export const LIQUIFY_INTENSITY_MIN = 0;
export const LIQUIFY_INTENSITY_MAX = 100;
export const LIQUIFY_DEFAULT_INTENSITY = 100;

export const LIQUIFY_MAX_STROKES = 256;

const EDGE_PIN_MARGIN = 0.1;
const MAX_DISPLACEMENT_ABS = 0.45;
const IDENTITY_EPSILON = 1e-6;

const VALID_LIQUIFY_MODES = new Set<LiquifyBrushMode>(LIQUIFY_BRUSH_MODES.map((m) => m.id));

let strokeSeqCounter = 0;

function nextLiquifyStrokeId(): string {
  strokeSeqCounter += 1;
  return `liq_${strokeSeqCounter}`;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export function clampLiquifyRadius(value: number): number {
  return roundTo(clamp(value, LIQUIFY_RADIUS_MIN, LIQUIFY_RADIUS_MAX), 3);
}

export function clampLiquifyStrength(value: number): number {
  return Math.round(clamp(value, LIQUIFY_STRENGTH_MIN, LIQUIFY_STRENGTH_MAX));
}

export function clampLiquifyIntensity(value: number): number {
  return Math.round(clamp(value, LIQUIFY_INTENSITY_MIN, LIQUIFY_INTENSITY_MAX));
}

export function createDefaultLiquifyConfig(): LiquifyConfig {
  return {
    enabled: true,
    intensity: LIQUIFY_DEFAULT_INTENSITY,
    pinEdges: true,
    strokes: [],
  };
}

export function cloneLiquifyConfig(config: LiquifyConfig): LiquifyConfig {
  return {
    enabled: Boolean(config.enabled),
    intensity: clampLiquifyIntensity(config.intensity),
    pinEdges: Boolean(config.pinEdges),
    strokes: config.strokes.map((stroke) => ({ ...stroke })),
  };
}

export function createLiquifyStroke(
  input: Omit<LiquifyStroke, "id"> & { id?: string },
): LiquifyStroke {
  const mode: LiquifyBrushMode = VALID_LIQUIFY_MODES.has(input.mode) ? input.mode : "push";
  return {
    id: input.id && input.id.trim().length > 0 ? input.id.trim() : nextLiquifyStrokeId(),
    mode,
    x: roundTo(clamp(input.x, 0, 1), 4),
    y: roundTo(clamp(input.y, 0, 1), 4),
    dx: roundTo(clamp(input.dx, -0.5, 0.5), 4),
    dy: roundTo(clamp(input.dy, -0.5, 0.5), 4),
    radius: clampLiquifyRadius(input.radius),
    strength: clampLiquifyStrength(input.strength),
    pinEdges: Boolean(input.pinEdges),
  };
}

export function sanitizeLiquifyStroke(raw: unknown, fallbackIndex = 0): LiquifyStroke | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.mode !== "string" || !VALID_LIQUIFY_MODES.has(obj.mode as LiquifyBrushMode)) {
    return null;
  }
  const x = typeof obj.x === "number" && Number.isFinite(obj.x) ? obj.x : 0.5;
  const y = typeof obj.y === "number" && Number.isFinite(obj.y) ? obj.y : 0.5;
  const dx = typeof obj.dx === "number" && Number.isFinite(obj.dx) ? obj.dx : 0;
  const dy = typeof obj.dy === "number" && Number.isFinite(obj.dy) ? obj.dy : 0;
  const radius =
    typeof obj.radius === "number" && Number.isFinite(obj.radius)
      ? obj.radius
      : LIQUIFY_DEFAULT_RADIUS;
  const strength =
    typeof obj.strength === "number" && Number.isFinite(obj.strength)
      ? obj.strength
      : LIQUIFY_DEFAULT_STRENGTH;
  const id =
    typeof obj.id === "string" && obj.id.trim().length > 0
      ? obj.id.trim()
      : `liq_restored_${fallbackIndex + 1}`;

  return createLiquifyStroke({
    id,
    mode: obj.mode as LiquifyBrushMode,
    x,
    y,
    dx,
    dy,
    radius,
    strength,
    pinEdges: typeof obj.pinEdges === "boolean" ? obj.pinEdges : true,
  });
}

export function normalizeLiquifyConfig(raw: unknown): LiquifyConfig {
  const defaults = createDefaultLiquifyConfig();
  if (!raw || typeof raw !== "object") {
    return defaults;
  }
  const obj = raw as Record<string, unknown>;
  const rawStrokes = Array.isArray(obj.strokes) ? obj.strokes : [];
  const strokes: LiquifyStroke[] = [];
  const limit = Math.min(rawStrokes.length, LIQUIFY_MAX_STROKES);
  for (let i = 0; i < limit; i += 1) {
    const clean = sanitizeLiquifyStroke(rawStrokes[i], i);
    if (clean) {
      strokes.push(clean);
    }
  }
  return {
    enabled: typeof obj.enabled === "boolean" ? obj.enabled : defaults.enabled,
    intensity:
      typeof obj.intensity === "number" && Number.isFinite(obj.intensity)
        ? clampLiquifyIntensity(obj.intensity)
        : defaults.intensity,
    pinEdges: typeof obj.pinEdges === "boolean" ? obj.pinEdges : defaults.pinEdges,
    strokes,
  };
}

export function hasActiveLiquify(config: LiquifyConfig | null | undefined): boolean {
  if (!config) return false;
  return Boolean(config.enabled && config.intensity > 0 && config.strokes.length > 0);
}

export function isIdentityLiquifyConfig(config: LiquifyConfig | null | undefined): boolean {
  if (!config) return true;
  return config.strokes.length === 0;
}

export function appendLiquifyStroke(
  config: LiquifyConfig,
  strokeInput: Omit<LiquifyStroke, "id"> & { id?: string },
): LiquifyConfig {
  const stroke = createLiquifyStroke(strokeInput);
  const baseStrokes =
    config.strokes.length >= LIQUIFY_MAX_STROKES
      ? config.strokes.slice(config.strokes.length - LIQUIFY_MAX_STROKES + 1)
      : config.strokes;
  return {
    enabled: true,
    intensity: clampLiquifyIntensity(config.intensity),
    pinEdges: Boolean(config.pinEdges),
    strokes: [...baseStrokes, stroke],
  };
}

export function undoLastLiquifyStroke(config: LiquifyConfig): LiquifyConfig {
  if (config.strokes.length === 0) {
    return cloneLiquifyConfig(config);
  }
  return {
    ...cloneLiquifyConfig(config),
    strokes: config.strokes.slice(0, -1),
  };
}

export function toggleLiquifyEnabled(config: LiquifyConfig): LiquifyConfig {
  return {
    ...cloneLiquifyConfig(config),
    enabled: !config.enabled,
  };
}

export function resetLiquifyConfig(): LiquifyConfig {
  return createDefaultLiquifyConfig();
}

export const LIQUIFY_PRESETS: readonly LiquifyPresetMeta[] = [
  {
    id: "portrait_slim",
    label: "輪郭スリム微調整",
    description: "左右の輪郭を内側へ自然に引き締めます",
    config: {
      enabled: true,
      intensity: 100,
      pinEdges: true,
      strokes: [
        {
          id: "preset_portrait_slim_l",
          mode: "push",
          x: 0.28,
          y: 0.56,
          dx: 0.06,
          dy: -0.01,
          radius: 0.22,
          strength: 62,
          pinEdges: true,
        },
        {
          id: "preset_portrait_slim_r",
          mode: "push",
          x: 0.72,
          y: 0.56,
          dx: -0.06,
          dy: -0.01,
          radius: 0.22,
          strength: 62,
          pinEdges: true,
        },
      ],
    },
  },
  {
    id: "eye_pop",
    label: "中央ポイント強調",
    description: "中央付近を膨張させて印象的に強調します",
    config: {
      enabled: true,
      intensity: 100,
      pinEdges: true,
      strokes: [
        {
          id: "preset_eye_pop_center",
          mode: "bloat",
          x: 0.5,
          y: 0.46,
          dx: 0,
          dy: 0,
          radius: 0.24,
          strength: 68,
          pinEdges: true,
        },
      ],
    },
  },
  {
    id: "thumb_punch",
    label: "サムネ立体ポップ",
    description: "中央を立体的にふくらませ左右を引き締めます",
    config: {
      enabled: true,
      intensity: 100,
      pinEdges: true,
      strokes: [
        {
          id: "preset_thumb_punch_center",
          mode: "bloat",
          x: 0.5,
          y: 0.5,
          dx: 0,
          dy: 0,
          radius: 0.3,
          strength: 75,
          pinEdges: true,
        },
        {
          id: "preset_thumb_punch_l",
          mode: "pucker",
          x: 0.2,
          y: 0.5,
          dx: 0,
          dy: 0,
          radius: 0.2,
          strength: 38,
          pinEdges: true,
        },
        {
          id: "preset_thumb_punch_r",
          mode: "pucker",
          x: 0.8,
          y: 0.5,
          dx: 0,
          dy: 0,
          radius: 0.2,
          strength: 38,
          pinEdges: true,
        },
      ],
    },
  },
  {
    id: "swirl_accent",
    label: "渦巻きアクセント",
    description: "中心から滑らかな渦巻き演出を加えます",
    config: {
      enabled: true,
      intensity: 100,
      pinEdges: true,
      strokes: [
        {
          id: "preset_swirl_accent_cw",
          mode: "twirl_cw",
          x: 0.5,
          y: 0.5,
          dx: 0,
          dy: 0,
          radius: 0.34,
          strength: 76,
          pinEdges: true,
        },
      ],
    },
  },
] as const;

export function applyLiquifyPreset(
  presetId: LiquifyPresetId,
  current?: LiquifyConfig,
): LiquifyConfig {
  const found = LIQUIFY_PRESETS.find((item) => item.id === presetId);
  if (!found) {
    return current ? cloneLiquifyConfig(current) : createDefaultLiquifyConfig();
  }
  const cloned = cloneLiquifyConfig(found.config);
  if (!current) return cloned;
  return {
    ...cloned,
    pinEdges: current.pinEdges,
    strokes: cloned.strokes.map((stroke) => ({ ...stroke, pinEdges: current.pinEdges })),
  };
}

export function detectActiveLiquifyPreset(config: LiquifyConfig): LiquifyPresetId | null {
  if (!config.enabled || config.strokes.length === 0) return null;
  for (const preset of LIQUIFY_PRESETS) {
    const pStrokes = preset.config.strokes;
    if (pStrokes.length !== config.strokes.length) continue;
    let matched = true;
    for (let i = 0; i < pStrokes.length; i += 1) {
      const a = config.strokes[i];
      const b = pStrokes[i];
      if (
        a.mode !== b.mode ||
        Math.abs(a.x - b.x) > 1e-3 ||
        Math.abs(a.y - b.y) > 1e-3 ||
        Math.abs(a.dx - b.dx) > 1e-3 ||
        Math.abs(a.dy - b.dy) > 1e-3 ||
        Math.abs(a.radius - b.radius) > 1e-3 ||
        Math.abs(a.strength - b.strength) > 1
      ) {
        matched = false;
        break;
      }
    }
    if (matched) return preset.id;
  }
  return null;
}

/**
 * Smooth edge-pinning weight in [0, 1]:
 * Strictly 0 at all four normalized boundaries (u=0, u=1, v=0, v=1)
 * and smoothly ramps up to 1 across EDGE_PIN_MARGIN into the interior.
 */
export function computeEdgePinWeight(u: number, v: number): number {
  const borderDist = Math.min(u, 1 - u, v, 1 - v);
  if (borderDist <= 0) return 0;
  if (borderDist >= EDGE_PIN_MARGIN) return 1;
  const t = borderDist / EDGE_PIN_MARGIN;
  return t * t * (3 - 2 * t);
}

function sampleRawGridBilinear(
  dxField: Float32Array,
  dyField: Float32Array,
  gridW: number,
  gridH: number,
  u: number,
  v: number,
): [number, number] {
  const gx = clamp(u, 0, 1) * (gridW - 1);
  const gy = clamp(v, 0, 1) * (gridH - 1);
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const x1 = Math.min(gridW - 1, x0 + 1);
  const y1 = Math.min(gridH - 1, y0 + 1);
  const fx = gx - x0;
  const fy = gy - y0;

  const i00 = y0 * gridW + x0;
  const i10 = y0 * gridW + x1;
  const i01 = y1 * gridW + x0;
  const i11 = y1 * gridW + x1;

  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;

  return [
    dxField[i00] * w00 + dxField[i10] * w10 + dxField[i01] * w01 + dxField[i11] * w11,
    dyField[i00] * w00 + dyField[i10] * w10 + dyField[i01] * w01 + dyField[i11] * w11,
  ];
}

export function sampleDisplacementAtNormalized(
  field: LiquifyDisplacementField,
  u: number,
  v: number,
): [number, number] {
  if (field.isIdentity) return [0, 0];
  return sampleRawGridBilinear(field.dx, field.dy, field.gridW, field.gridH, u, v);
}

/**
 * Compiles non-destructive Liquify strokes onto a deterministic normalized 2D
 * backward displacement mesh (`srcU = u + dx`, `srcV = v + dy`).
 */
export function compileLiquifyDisplacementField(
  config: LiquifyConfig,
  gridW = LIQUIFY_DEFAULT_GRID_SIZE,
  gridH = LIQUIFY_DEFAULT_GRID_SIZE,
): LiquifyDisplacementField {
  const safeW = Math.max(LIQUIFY_MIN_GRID_SIZE, Math.min(LIQUIFY_MAX_GRID_SIZE, Math.round(gridW)));
  const safeH = Math.max(LIQUIFY_MIN_GRID_SIZE, Math.min(LIQUIFY_MAX_GRID_SIZE, Math.round(gridH)));
  const count = safeW * safeH;
  let dxField = new Float32Array(count);
  let dyField = new Float32Array(count);

  if (!hasActiveLiquify(config)) {
    return {
      gridW: safeW,
      gridH: safeH,
      dx: dxField,
      dy: dyField,
      isIdentity: true,
    };
  }

  let nextDx = new Float32Array(count);
  let nextDy = new Float32Array(count);
  const invW = 1 / (safeW - 1);
  const invH = 1 / (safeH - 1);

  for (const stroke of config.strokes) {
    const r = clampLiquifyRadius(stroke.radius);
    const rSq = r * r;
    const strengthNorm = clampLiquifyStrength(stroke.strength) / 100;
    const cx = clamp(stroke.x, 0, 1);
    const cy = clamp(stroke.y, 0, 1);
    const pinStroke = Boolean(stroke.pinEdges || config.pinEdges);

    if (stroke.mode === "reconstruct") {
      for (let gy = 0; gy < safeH; gy += 1) {
        const v = gy * invH;
        const ry = v - cy;
        const rySq = ry * ry;
        if (rySq >= rSq) continue;
        const rowOffset = gy * safeW;
        for (let gx = 0; gx < safeW; gx += 1) {
          const u = gx * invW;
          const rx = u - cx;
          const distSq = rx * rx + rySq;
          if (distSq >= rSq) continue;
          const q = 1 - distSq / rSq;
          const falloff = q * q;
          const keep = 1 - Math.min(1, falloff * strengthNorm);
          const idx = rowOffset + gx;
          dxField[idx] *= keep;
          dyField[idx] *= keep;
        }
      }
      continue;
    }

    for (let gy = 0; gy < safeH; gy += 1) {
      const v = gy * invH;
      const ry = v - cy;
      const rySq = ry * ry;
      const rowOffset = gy * safeW;
      for (let gx = 0; gx < safeW; gx += 1) {
        const idx = rowOffset + gx;
        const u = gx * invW;
        const rx = u - cx;
        const distSq = rx * rx + rySq;
        if (distSq >= rSq) {
          nextDx[idx] = dxField[idx];
          nextDy[idx] = dyField[idx];
          continue;
        }

        const q = 1 - distSq / rSq;
        const falloff = q * q;
        const pinWeight = pinStroke ? computeEdgePinWeight(u, v) : 1;
        if (pinWeight <= 0) {
          nextDx[idx] = dxField[idx];
          nextDy[idx] = dyField[idx];
          continue;
        }

        let stepDx = 0;
        let stepDy = 0;

        if (stroke.mode === "push") {
          const pushWeight = falloff * strengthNorm * pinWeight;
          stepDx = -stroke.dx * pushWeight;
          stepDy = -stroke.dy * pushWeight;
        } else if (stroke.mode === "bloat") {
          const bloatFactor = falloff * strengthNorm * 0.45 * pinWeight;
          stepDx = -rx * bloatFactor;
          stepDy = -ry * bloatFactor;
        } else if (stroke.mode === "pucker") {
          const puckerFactor = falloff * strengthNorm * 0.45 * pinWeight;
          stepDx = rx * puckerFactor;
          stepDy = ry * puckerFactor;
        } else if (stroke.mode === "twirl_cw" || stroke.mode === "twirl_ccw") {
          const dir = stroke.mode === "twirl_cw" ? 1 : -1;
          const angle = dir * falloff * strengthNorm * 0.9 * pinWeight;
          const cosA = Math.cos(angle);
          const sinA = Math.sin(angle);
          // Backward sample by -angle for visual clockwise rotation in screen coords (+Y down)
          const srcRx = rx * cosA + ry * sinA;
          const srcRy = -rx * sinA + ry * cosA;
          stepDx = srcRx - rx;
          stepDy = srcRy - ry;
        }

        if (Math.abs(stepDx) < 1e-8 && Math.abs(stepDy) < 1e-8) {
          nextDx[idx] = dxField[idx];
          nextDy[idx] = dyField[idx];
          continue;
        }

        const [prevDx, prevDy] = sampleRawGridBilinear(
          dxField,
          dyField,
          safeW,
          safeH,
          u + stepDx,
          v + stepDy,
        );
        nextDx[idx] = clamp(stepDx + prevDx, -MAX_DISPLACEMENT_ABS, MAX_DISPLACEMENT_ABS);
        nextDy[idx] = clamp(stepDy + prevDy, -MAX_DISPLACEMENT_ABS, MAX_DISPLACEMENT_ABS);
      }
    }

    const tmpDx = dxField;
    dxField = nextDx;
    nextDx = tmpDx;
    const tmpDy = dyField;
    dyField = nextDy;
    nextDy = tmpDy;
  }

  const intensityScale = clampLiquifyIntensity(config.intensity) / 100;
  let maxAbs = 0;
  for (let gy = 0; gy < safeH; gy += 1) {
    const v = gy * invH;
    const rowOffset = gy * safeW;
    for (let gx = 0; gx < safeW; gx += 1) {
      const idx = rowOffset + gx;
      const pinScale = config.pinEdges ? computeEdgePinWeight(gx * invW, v) : 1;
      const scale = intensityScale * pinScale;
      const vx = dxField[idx] * scale;
      const vy = dyField[idx] * scale;
      dxField[idx] = vx;
      dyField[idx] = vy;
      const absX = Math.abs(vx);
      const absY = Math.abs(vy);
      if (absX > maxAbs) maxAbs = absX;
      if (absY > maxAbs) maxAbs = absY;
    }
  }

  return {
    gridW: safeW,
    gridH: safeH,
    dx: dxField,
    dy: dyField,
    isIdentity: maxAbs < IDENTITY_EPSILON,
  };
}

/**
 * Applies compiled non-destructive Liquify displacement mesh to an RGBA pixel buffer
 * using fast bilinear interpolation. Zero-cost early exit when inactive or identity.
 */
export function applyLiquifyWarpToRgba(
  srcRgba: Uint8ClampedArray,
  width: number,
  height: number,
  config: LiquifyConfig,
  gridSize = LIQUIFY_DEFAULT_GRID_SIZE,
): Uint8ClampedArray {
  if (width <= 0 || height <= 0 || srcRgba.length < width * height * 4) {
    return srcRgba;
  }
  if (!hasActiveLiquify(config)) {
    return srcRgba;
  }

  const field = compileLiquifyDisplacementField(config, gridSize, gridSize);
  if (field.isIdentity) {
    return srcRgba;
  }

  const out = new Uint8ClampedArray(width * height * 4);
  const maxX = Math.max(0, width - 1);
  const maxY = Math.max(0, height - 1);
  const invMaxX = maxX > 0 ? 1 / maxX : 0;
  const invMaxY = maxY > 0 ? 1 / maxY : 0;
  const { gridW, gridH, dx: dxField, dy: dyField } = field;
  const maxGx = gridW - 1;
  const maxGy = gridH - 1;

  for (let py = 0; py < height; py += 1) {
    const v = py * invMaxY;
    const gyF = v * maxGy;
    const gy0 = Math.floor(gyF);
    const gy1 = gy0 < maxGy ? gy0 + 1 : maxGy;
    const gfy = gyF - gy0;
    const oneMinusGfy = 1 - gfy;
    const gRow0 = gy0 * gridW;
    const gRow1 = gy1 * gridW;
    const dstRowOffset = py * width;

    for (let px = 0; px < width; px += 1) {
      const u = px * invMaxX;
      const gxF = u * maxGx;
      const gx0 = Math.floor(gxF);
      const gx1 = gx0 < maxGx ? gx0 + 1 : maxGx;
      const gfx = gxF - gx0;
      const oneMinusGfx = 1 - gfx;

      const w00 = oneMinusGfx * oneMinusGfy;
      const w10 = gfx * oneMinusGfy;
      const w01 = oneMinusGfx * gfy;
      const w11 = gfx * gfy;

      const gi00 = gRow0 + gx0;
      const gi10 = gRow0 + gx1;
      const gi01 = gRow1 + gx0;
      const gi11 = gRow1 + gx1;

      const dispX =
        dxField[gi00] * w00 + dxField[gi10] * w10 + dxField[gi01] * w01 + dxField[gi11] * w11;
      const dispY =
        dyField[gi00] * w00 + dyField[gi10] * w10 + dyField[gi01] * w01 + dyField[gi11] * w11;

      const dstIdx = (dstRowOffset + px) * 4;

      if (Math.abs(dispX) < 1e-7 && Math.abs(dispY) < 1e-7) {
        out[dstIdx] = srcRgba[dstIdx];
        out[dstIdx + 1] = srcRgba[dstIdx + 1];
        out[dstIdx + 2] = srcRgba[dstIdx + 2];
        out[dstIdx + 3] = srcRgba[dstIdx + 3];
        continue;
      }

      const sx = clamp((u + dispX) * maxX, 0, maxX);
      const sy = clamp((v + dispY) * maxY, 0, maxY);

      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const x1 = x0 < maxX ? x0 + 1 : maxX;
      const y1 = y0 < maxY ? y0 + 1 : maxY;
      const fx = sx - x0;
      const fy = sy - y0;
      const oneMinusFx = 1 - fx;
      const oneMinusFy = 1 - fy;

      const pw00 = oneMinusFx * oneMinusFy;
      const pw10 = fx * oneMinusFy;
      const pw01 = oneMinusFx * fy;
      const pw11 = fx * fy;

      const sRow0 = y0 * width;
      const sRow1 = y1 * width;
      const i00 = (sRow0 + x0) * 4;
      const i10 = (sRow0 + x1) * 4;
      const i01 = (sRow1 + x0) * 4;
      const i11 = (sRow1 + x1) * 4;

      out[dstIdx] = Math.round(
        srcRgba[i00] * pw00 + srcRgba[i10] * pw10 + srcRgba[i01] * pw01 + srcRgba[i11] * pw11,
      );
      out[dstIdx + 1] = Math.round(
        srcRgba[i00 + 1] * pw00 +
          srcRgba[i10 + 1] * pw10 +
          srcRgba[i01 + 1] * pw01 +
          srcRgba[i11 + 1] * pw11,
      );
      out[dstIdx + 2] = Math.round(
        srcRgba[i00 + 2] * pw00 +
          srcRgba[i10 + 2] * pw10 +
          srcRgba[i01 + 2] * pw01 +
          srcRgba[i11 + 2] * pw11,
      );
      out[dstIdx + 3] = Math.round(
        srcRgba[i00 + 3] * pw00 +
          srcRgba[i10 + 3] * pw10 +
          srcRgba[i01 + 3] * pw01 +
          srcRgba[i11 + 3] * pw11,
      );
    }
  }

  return out;
}
