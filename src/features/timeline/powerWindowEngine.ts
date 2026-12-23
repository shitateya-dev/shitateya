export type PowerWindowShape = "oval" | "rectangle" | "linear";

export type PowerWindowPresetId =
  "face_spotlight" | "sky_gradient" | "cinema_vignette" | "product_focus";

export interface PowerWindowGrade {
  exposure: number;
  contrast: number;
  saturation: number;
  temperature: number;
}

export interface PowerWindowConfig {
  enabled: boolean;
  shape: PowerWindowShape;
  centerX: number;
  centerY: number;
  radiusX: number;
  radiusY: number;
  rotationDeg: number;
  feather: number;
  invert: boolean;
  showMaskOverlay: boolean;
  grade: PowerWindowGrade;
}

export interface PowerWindowPresetSpec {
  readonly id: PowerWindowPresetId;
  readonly label: string;
  readonly description: string;
  readonly config: PowerWindowConfig;
}

export const MIN_POWER_WINDOW_FEATHER = 0.01;
export const MAX_POWER_WINDOW_FEATHER = 0.8;
export const MIN_POWER_WINDOW_RADIUS = 0.05;
export const MAX_POWER_WINDOW_RADIUS = 1.0;

export const POWER_WINDOW_SHAPE_OPTIONS: readonly {
  readonly id: PowerWindowShape;
  readonly label: string;
}[] = [
  { id: "oval", label: "楕円" },
  { id: "rectangle", label: "矩形" },
  { id: "linear", label: "線形" },
] as const;

export const POWER_WINDOW_PRESETS: readonly PowerWindowPresetSpec[] = [
  {
    id: "face_spotlight",
    label: "人物スポットライト",
    description: "中央楕円をほんのり明るく浮き立たせます",
    config: {
      enabled: true,
      shape: "oval",
      centerX: 0.5,
      centerY: 0.5,
      radiusX: 0.24,
      radiusY: 0.3,
      rotationDeg: 0,
      feather: 0.28,
      invert: false,
      showMaskOverlay: false,
      grade: {
        exposure: 0.35,
        contrast: 0.08,
        saturation: 0.06,
        temperature: 0.12,
      },
    },
  },
  {
    id: "sky_gradient",
    label: "空グラデーション抑え",
    description: "上部の露出を滑らかに抑えて階調を引き出します",
    config: {
      enabled: true,
      shape: "linear",
      centerX: 0.5,
      centerY: 0.38,
      radiusX: 0.5,
      radiusY: 0.35,
      rotationDeg: 0,
      feather: 0.34,
      invert: false,
      showMaskOverlay: false,
      grade: {
        exposure: -0.55,
        contrast: 0.14,
        saturation: 0.16,
        temperature: -0.18,
      },
    },
  },
  {
    id: "cinema_vignette",
    label: "シネマ周辺減光",
    description: "反転楕円で画面周辺を自然に引き締めます",
    config: {
      enabled: true,
      shape: "oval",
      centerX: 0.5,
      centerY: 0.5,
      radiusX: 0.38,
      radiusY: 0.38,
      rotationDeg: 0,
      feather: 0.36,
      invert: true,
      showMaskOverlay: false,
      grade: {
        exposure: -0.45,
        contrast: 0.1,
        saturation: -0.12,
        temperature: -0.05,
      },
    },
  },
  {
    id: "product_focus",
    label: "商品フォーカス強調",
    description: "中央のコントラストと彩度を引き上げます",
    config: {
      enabled: true,
      shape: "rectangle",
      centerX: 0.5,
      centerY: 0.5,
      radiusX: 0.28,
      radiusY: 0.28,
      rotationDeg: 0,
      feather: 0.24,
      invert: false,
      showMaskOverlay: false,
      grade: {
        exposure: 0.22,
        contrast: 0.26,
        saturation: 0.24,
        temperature: 0.04,
      },
    },
  },
] as const;

const VALID_SHAPES = new Set<PowerWindowShape>(["oval", "rectangle", "linear"]);

function clampRange(value: number, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function clampByteFloat(value: number): number {
  if (value <= 0) return 0;
  if (value >= 255) return 255;
  return value;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x < edge0 ? 0 : 1;
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export function createDefaultPowerWindowConfig(): PowerWindowConfig {
  return {
    enabled: false,
    shape: "oval",
    centerX: 0.5,
    centerY: 0.5,
    radiusX: 0.28,
    radiusY: 0.28,
    rotationDeg: 0,
    feather: 0.25,
    invert: false,
    showMaskOverlay: false,
    grade: {
      exposure: 0,
      contrast: 0,
      saturation: 0,
      temperature: 0,
    },
  };
}

export function clonePowerWindowConfig(config: PowerWindowConfig): PowerWindowConfig {
  return {
    ...config,
    grade: { ...config.grade },
  };
}

export function normalizePowerWindowConfig(raw: unknown): PowerWindowConfig {
  const defaults = createDefaultPowerWindowConfig();
  if (!raw || typeof raw !== "object") {
    return defaults;
  }
  const obj = raw as Record<string, unknown>;
  const rawGrade =
    obj.grade && typeof obj.grade === "object" ? (obj.grade as Record<string, unknown>) : {};

  const shape: PowerWindowShape =
    typeof obj.shape === "string" && VALID_SHAPES.has(obj.shape as PowerWindowShape)
      ? (obj.shape as PowerWindowShape)
      : defaults.shape;

  return {
    enabled: typeof obj.enabled === "boolean" ? obj.enabled : defaults.enabled,
    shape,
    centerX: roundTo(clampRange(obj.centerX as number, 0, 1, defaults.centerX), 3),
    centerY: roundTo(clampRange(obj.centerY as number, 0, 1, defaults.centerY), 3),
    radiusX: roundTo(
      clampRange(
        obj.radiusX as number,
        MIN_POWER_WINDOW_RADIUS,
        MAX_POWER_WINDOW_RADIUS,
        defaults.radiusX,
      ),
      3,
    ),
    radiusY: roundTo(
      clampRange(
        obj.radiusY as number,
        MIN_POWER_WINDOW_RADIUS,
        MAX_POWER_WINDOW_RADIUS,
        defaults.radiusY,
      ),
      3,
    ),
    rotationDeg: Math.round(clampRange(obj.rotationDeg as number, -180, 180, defaults.rotationDeg)),
    feather: roundTo(
      clampRange(
        obj.feather as number,
        MIN_POWER_WINDOW_FEATHER,
        MAX_POWER_WINDOW_FEATHER,
        defaults.feather,
      ),
      3,
    ),
    invert: typeof obj.invert === "boolean" ? obj.invert : defaults.invert,
    showMaskOverlay:
      typeof obj.showMaskOverlay === "boolean" ? obj.showMaskOverlay : defaults.showMaskOverlay,
    grade: {
      exposure: roundTo(clampRange(rawGrade.exposure as number, -2, 2, 0), 3),
      contrast: roundTo(clampRange(rawGrade.contrast as number, -1, 1, 0), 3),
      saturation: roundTo(clampRange(rawGrade.saturation as number, -1, 1, 0), 3),
      temperature: roundTo(clampRange(rawGrade.temperature as number, -1, 1, 0), 3),
    },
  };
}

export function buildPowerWindowPresetConfig(presetId: PowerWindowPresetId): PowerWindowConfig {
  const preset = POWER_WINDOW_PRESETS.find((item) => item.id === presetId);
  return clonePowerWindowConfig(preset ? preset.config : createDefaultPowerWindowConfig());
}

export function getPowerWindowShapeLabel(shape: PowerWindowShape): string {
  return POWER_WINDOW_SHAPE_OPTIONS.find((item) => item.id === shape)?.label ?? "楕円";
}

export type PowerWindowPresetParams = Omit<PowerWindowConfig, "enabled" | "showMaskOverlay">;

export function extractPowerWindowParams(config: PowerWindowConfig): PowerWindowPresetParams {
  const n = normalizePowerWindowConfig(config);
  return {
    shape: n.shape,
    centerX: n.centerX,
    centerY: n.centerY,
    radiusX: n.radiusX,
    radiusY: n.radiusY,
    rotationDeg: n.rotationDeg,
    feather: n.feather,
    invert: n.invert,
    grade: { ...n.grade },
  };
}

export function clonePowerWindowParams(params: PowerWindowPresetParams): PowerWindowPresetParams {
  return {
    ...params,
    grade: { ...params.grade },
  };
}

export function arePowerWindowCoreConfigsEqual(
  a: PowerWindowConfig,
  b: PowerWindowConfig,
): boolean {
  return (
    a.enabled === b.enabled &&
    a.shape === b.shape &&
    a.invert === b.invert &&
    Math.abs(a.centerX - b.centerX) < 1e-3 &&
    Math.abs(a.centerY - b.centerY) < 1e-3 &&
    Math.abs(a.radiusX - b.radiusX) < 1e-3 &&
    Math.abs(a.radiusY - b.radiusY) < 1e-3 &&
    Math.abs(a.rotationDeg - b.rotationDeg) < 0.5 &&
    Math.abs(a.feather - b.feather) < 1e-3 &&
    Math.abs(a.grade.exposure - b.grade.exposure) < 1e-3 &&
    Math.abs(a.grade.contrast - b.grade.contrast) < 1e-3 &&
    Math.abs(a.grade.saturation - b.grade.saturation) < 1e-3 &&
    Math.abs(a.grade.temperature - b.grade.temperature) < 1e-3
  );
}

export function arePowerWindowConfigsEqual(a: PowerWindowConfig, b: PowerWindowConfig): boolean {
  return a.showMaskOverlay === b.showMaskOverlay && arePowerWindowCoreConfigsEqual(a, b);
}

export function countPowerWindowDiffFields(a: PowerWindowConfig, b: PowerWindowConfig): number {
  let count = 0;
  if (a.enabled !== b.enabled) count += 1;
  if (a.shape !== b.shape) count += 1;
  if (a.invert !== b.invert) count += 1;
  if (Math.abs(a.centerX - b.centerX) >= 0.005) count += 1;
  if (Math.abs(a.centerY - b.centerY) >= 0.005) count += 1;
  if (Math.abs(a.radiusX - b.radiusX) >= 0.005) count += 1;
  if (Math.abs(a.radiusY - b.radiusY) >= 0.005) count += 1;
  if (Math.abs(a.rotationDeg - b.rotationDeg) >= 0.5) count += 1;
  if (Math.abs(a.feather - b.feather) >= 0.005) count += 1;
  if (Math.abs(a.grade.exposure - b.grade.exposure) >= 0.005) count += 1;
  if (Math.abs(a.grade.contrast - b.grade.contrast) >= 0.005) count += 1;
  if (Math.abs(a.grade.saturation - b.grade.saturation) >= 0.005) count += 1;
  if (Math.abs(a.grade.temperature - b.grade.temperature) >= 0.005) count += 1;
  return count;
}

export function matchPowerWindowPresetId(config: PowerWindowConfig): PowerWindowPresetId | null {
  if (!config.enabled) return null;
  for (const preset of POWER_WINDOW_PRESETS) {
    if (arePowerWindowCoreConfigsEqual(config, preset.config)) {
      return preset.id;
    }
  }
  return null;
}

export function sanitizePowerWindowParamsWithAudit(raw: unknown): {
  params: PowerWindowPresetParams;
  adjusted: boolean;
} {
  const defaults = extractPowerWindowParams(createDefaultPowerWindowConfig());
  if (!raw || typeof raw !== "object") {
    return { params: defaults, adjusted: true };
  }
  const obj = raw as Record<string, unknown>;
  const rawGrade =
    obj.grade && typeof obj.grade === "object" ? (obj.grade as Record<string, unknown>) : null;
  let adjusted = rawGrade === null;

  const shape: PowerWindowShape =
    typeof obj.shape === "string" && VALID_SHAPES.has(obj.shape as PowerWindowShape)
      ? (obj.shape as PowerWindowShape)
      : (() => {
          adjusted = true;
          return defaults.shape;
        })();

  const checkNum = (
    src: Record<string, unknown>,
    key: string,
    min: number,
    max: number,
    fallback: number,
    digits: number,
  ): number => {
    const val = src[key];
    if (typeof val !== "number" || !Number.isFinite(val) || val < min || val > max) {
      adjusted = true;
      return roundTo(clampRange(val as number, min, max, fallback), digits);
    }
    return roundTo(val, digits);
  };

  const centerX = checkNum(obj, "centerX", 0, 1, defaults.centerX, 3);
  const centerY = checkNum(obj, "centerY", 0, 1, defaults.centerY, 3);
  const radiusX = checkNum(
    obj,
    "radiusX",
    MIN_POWER_WINDOW_RADIUS,
    MAX_POWER_WINDOW_RADIUS,
    defaults.radiusX,
    3,
  );
  const radiusY = checkNum(
    obj,
    "radiusY",
    MIN_POWER_WINDOW_RADIUS,
    MAX_POWER_WINDOW_RADIUS,
    defaults.radiusY,
    3,
  );
  const rotationDeg = Math.round(checkNum(obj, "rotationDeg", -180, 180, defaults.rotationDeg, 0));
  const feather = checkNum(
    obj,
    "feather",
    MIN_POWER_WINDOW_FEATHER,
    MAX_POWER_WINDOW_FEATHER,
    defaults.feather,
    3,
  );

  let invert = defaults.invert;
  if (typeof obj.invert === "boolean") {
    invert = obj.invert;
  } else {
    adjusted = true;
  }

  const g = rawGrade ?? {};
  const grade: PowerWindowGrade = {
    exposure: checkNum(g, "exposure", -2, 2, 0, 3),
    contrast: checkNum(g, "contrast", -1, 1, 0, 3),
    saturation: checkNum(g, "saturation", -1, 1, 0, 3),
    temperature: checkNum(g, "temperature", -1, 1, 0, 3),
  };

  return {
    params: {
      shape,
      centerX,
      centerY,
      radiusX,
      radiusY,
      rotationDeg,
      feather,
      invert,
      grade,
    },
    adjusted,
  };
}

export function hasActivePowerWindowGrade(grade: PowerWindowGrade): boolean {
  return (
    Math.abs(grade.exposure) > 0.001 ||
    Math.abs(grade.contrast) > 0.001 ||
    Math.abs(grade.saturation) > 0.001 ||
    Math.abs(grade.temperature) > 0.001
  );
}

export function isPowerWindowDefault(config: PowerWindowConfig): boolean {
  const defaults = createDefaultPowerWindowConfig();
  return (
    config.enabled === defaults.enabled &&
    config.shape === defaults.shape &&
    Math.abs(config.centerX - defaults.centerX) < 0.001 &&
    Math.abs(config.centerY - defaults.centerY) < 0.001 &&
    Math.abs(config.radiusX - defaults.radiusX) < 0.001 &&
    Math.abs(config.radiusY - defaults.radiusY) < 0.001 &&
    Math.abs(config.rotationDeg - defaults.rotationDeg) < 0.5 &&
    Math.abs(config.feather - defaults.feather) < 0.001 &&
    config.invert === defaults.invert &&
    config.showMaskOverlay === defaults.showMaskOverlay &&
    !hasActivePowerWindowGrade(config.grade)
  );
}

function evaluateMaskInternal(
  dx: number,
  dy: number,
  cos: number,
  sin: number,
  shape: PowerWindowShape,
  invRx: number,
  invRy: number,
  feather: number,
  invert: boolean,
): number {
  const lx = dx * cos - dy * sin;
  const ly = dx * sin + dy * cos;

  let rawMask: number;
  if (shape === "oval") {
    const sdf = Math.hypot(lx * invRx, ly * invRy) - 1;
    rawMask = 1 - smoothstep(-feather, feather, sdf);
  } else if (shape === "rectangle") {
    const qx = Math.abs(lx) * invRx - 1;
    const qy = Math.abs(ly) * invRy - 1;
    const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
    const inside = Math.min(Math.max(qx, qy), 0);
    const sdf = outside + inside;
    rawMask = 1 - smoothstep(-feather, feather, sdf);
  } else {
    const halfBand = feather * 0.5;
    rawMask = 1 - smoothstep(-halfBand, halfBand, ly);
  }

  const mask = invert ? 1 - rawMask : rawMask;
  if (mask <= 0) return 0;
  if (mask >= 1) return 1;
  return mask;
}

/**
 * Pure normalized mask evaluator in `[0, 1]`.
 * Rotates `(nx - centerX, ny - centerY)` by `-rotationDeg`, evaluates smoothstep SDF
 * for `oval`, `rectangle`, or `linear` gradient with `feather` (`0.01..0.8`),
 * and inverts via `1 - m` when `invert === true`.
 */
export function evaluatePowerWindowMask(nx: number, ny: number, config: PowerWindowConfig): number {
  const rad = (-config.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const rx = clampRange(config.radiusX, MIN_POWER_WINDOW_RADIUS, MAX_POWER_WINDOW_RADIUS, 0.28);
  const ry = clampRange(config.radiusY, MIN_POWER_WINDOW_RADIUS, MAX_POWER_WINDOW_RADIUS, 0.28);
  const feather = clampRange(
    config.feather,
    MIN_POWER_WINDOW_FEATHER,
    MAX_POWER_WINDOW_FEATHER,
    0.25,
  );
  return evaluateMaskInternal(
    nx - config.centerX,
    ny - config.centerY,
    cos,
    sin,
    config.shape,
    1 / rx,
    1 / ry,
    feather,
    config.invert,
  );
}

/**
 * Fast in-place RGBA pixel processor applying local exposure / contrast / saturation /
 * temperature strictly weighted by `evaluatePowerWindowMask(nx, ny, config)`.
 * Zero-cost early exit when `!config.enabled`.
 */
export function applyPowerWindowGradeToRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  config: PowerWindowConfig,
): void {
  if (!config.enabled || width <= 0 || height <= 0) return;

  const hasGrade = hasActivePowerWindowGrade(config.grade);
  const showOverlay = config.showMaskOverlay;
  if (!hasGrade && !showOverlay) return;

  const rad = (-config.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const rx = clampRange(config.radiusX, MIN_POWER_WINDOW_RADIUS, MAX_POWER_WINDOW_RADIUS, 0.28);
  const ry = clampRange(config.radiusY, MIN_POWER_WINDOW_RADIUS, MAX_POWER_WINDOW_RADIUS, 0.28);
  const invRx = 1 / rx;
  const invRy = 1 / ry;
  const feather = clampRange(
    config.feather,
    MIN_POWER_WINDOW_FEATHER,
    MAX_POWER_WINDOW_FEATHER,
    0.25,
  );

  const exposureGain = 2 ** clampRange(config.grade.exposure, -2, 2, 0);
  const contrastFactor = 1 + clampRange(config.grade.contrast, -1, 1, 0) * 0.85;
  const satFactor = 1 + clampRange(config.grade.saturation, -1, 1, 0);
  const tempShift = clampRange(config.grade.temperature, -1, 1, 0) * 28;

  const invW = 1 / width;
  const invH = 1 / height;
  const centerX = config.centerX;
  const centerY = config.centerY;
  const shape = config.shape;
  const invert = config.invert;

  for (let y = 0; y < height; y += 1) {
    const dy = (y + 0.5) * invH - centerY;
    const rowOffset = y * width;
    for (let x = 0; x < width; x += 1) {
      const idx = (rowOffset + x) * 4;
      if (idx + 2 >= rgba.length) break;

      const dx = (x + 0.5) * invW - centerX;
      const mask = evaluateMaskInternal(dx, dy, cos, sin, shape, invRx, invRy, feather, invert);

      let outR = rgba[idx];
      let outG = rgba[idx + 1];
      let outB = rgba[idx + 2];

      if (hasGrade && mask > 0) {
        let r = outR * exposureGain + tempShift;
        let g = outG * exposureGain;
        let b = outB * exposureGain - tempShift;

        r = (r - 128) * contrastFactor + 128;
        g = (g - 128) * contrastFactor + 128;
        b = (b - 128) * contrastFactor + 128;

        const gray = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        r = clampByteFloat(gray + (r - gray) * satFactor);
        g = clampByteFloat(gray + (g - gray) * satFactor);
        b = clampByteFloat(gray + (b - gray) * satFactor);

        outR = outR + (r - outR) * mask;
        outG = outG + (g - outG) * mask;
        outB = outB + (b - outB) * mask;
      }

      if (showOverlay) {
        const outside = 1 - mask;
        if (outside > 0.001) {
          // Dim & cool-tint masked-out region so the active window stands out cleanly
          const dimAlpha = outside * 0.48;
          outR = outR * (1 - dimAlpha) + 22 * dimAlpha;
          outG = outG * (1 - dimAlpha) + 30 * dimAlpha;
          outB = outB * (1 - dimAlpha) + 46 * dimAlpha;
        }
        const edgeBand = Math.max(0, 1 - Math.abs(mask - 0.5) * 9);
        if (edgeBand > 0.01) {
          const edgeAlpha = edgeBand * 0.6;
          outR = outR * (1 - edgeAlpha) + 75 * edgeAlpha;
          outG = outG * (1 - edgeAlpha) + 141 * edgeAlpha;
          outB = outB * (1 - edgeAlpha) + 248 * edgeAlpha;
        }
      }

      if ((hasGrade && mask > 0) || showOverlay) {
        rgba[idx] = Math.round(clampByteFloat(outR));
        rgba[idx + 1] = Math.round(clampByteFloat(outG));
        rgba[idx + 2] = Math.round(clampByteFloat(outB));
      }
    }
  }
}
