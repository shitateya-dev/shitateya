/**
 * Pure domain math & geometry for:
 * 1. Photoshop/Lightroom-style Interactive Split Before/After Curtain Wipe
 *    (vertical 左右分割 / horizontal 上下分割).
 * 2. Black-Point / Neutral-Gray / White-Point Tone Eyedroppers
 *    (3x3 region average sampling, Levels black/white clamping, and
 *    white-balance temperature/tint color-cast removal aligned with
 *    Shitateya's `applyColorGradeToImageData` color-grade pipeline).
 */

export type SplitCompareMode = "off" | "vertical" | "horizontal";

export interface SplitCompareModeMeta {
  readonly id: SplitCompareMode;
  readonly label: string;
  readonly buttonLabel: string;
  readonly description: string;
}

export const SPLIT_COMPARE_MODES: readonly SplitCompareModeMeta[] = [
  {
    id: "off",
    label: "オフ",
    buttonLabel: "比較カーテン",
    description: "分割比較カーテンをオフにして通常表示へ戻す",
  },
  {
    id: "vertical",
    label: "左右分割",
    buttonLabel: "左右分割",
    description: "左側を原本・右側を調整後として左右カーテンで比較",
  },
  {
    id: "horizontal",
    label: "上下分割",
    buttonLabel: "上下分割",
    description: "上側を原本・下側を調整後として上下カーテンで比較",
  },
];

export const DEFAULT_SPLIT_POSITION = 0.5;
export const MIN_SPLIT_POSITION = 0.05;
export const MAX_SPLIT_POSITION = 0.95;

export type ToneEyedropperMode = "black" | "gray" | "white";

export interface ToneEyedropperOption {
  readonly id: ToneEyedropperMode;
  readonly label: string;
  readonly shortLabel: string;
  readonly swatchHex: string;
  readonly hint: string;
  readonly title: string;
}

export const TONE_EYEDROPPER_OPTIONS: readonly ToneEyedropperOption[] = [
  {
    id: "black",
    label: "黒点スポイト",
    shortLabel: "黒点スポイト",
    swatchHex: "#181a1f",
    hint: "黒点スポイト待機中：最も暗い影をクリックして黒点を設定（Escで解除）",
    title: "画像上の影をクリックしてレベル補正の黒点を自動設定",
  },
  {
    id: "gray",
    label: "中間灰スポイト",
    shortLabel: "中間灰スポイト",
    swatchHex: "#8a9099",
    hint: "中間灰スポイト待機中：無彩色の灰・白壁をクリックして色かぶりを補正（Escで解除）",
    title: "画像上の中間灰をクリックして色温度・ティントのホワイトバランスを自動補正",
  },
  {
    id: "white",
    label: "白点スポイト",
    shortLabel: "白点スポイト",
    swatchHex: "#f4f6fa",
    hint: "白点スポイト待機中：最も明るいハイライトをクリックして白点を設定（Escで解除）",
    title: "画像上のハイライトをクリックしてレベル補正の白点を自動設定",
  },
];

export type RgbTriplet = readonly [number, number, number];

export interface SplitViewportRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** Strict minimum gap between inputBlack and inputWhite (guarantees inputBlack < inputWhite - 10). */
export const MIN_BLACK_WHITE_GAP = 10;
const STRICT_BLACK_WHITE_SEPARATION = MIN_BLACK_WHITE_GAP + 1;
const MAX_SAFE_BLACK_POINT = 200;
const MIN_SAFE_WHITE_POINT = 55;

/**
 * Scale factors matching `applyColorGradeToImageData` in `src/app/canvasRenderer.ts`:
 *   temp = temperature * 28
 *   tint = tint * 22
 *   r' = r + temp + tint * 0.45
 *   g' = g - tint * 0.55
 *   b' = b - temp + tint * 0.45
 */
const RENDERER_TEMPERATURE_SCALE = 28;
const RENDERER_TINT_SCALE = 22;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function clampChannel(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(255, value));
}

function roundTo(value: number, digits = 2): number {
  const safe = Number.isFinite(value) ? value : 0;
  const factor = 10 ** digits;
  const rounded = Math.round(safe * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function clampSplitPosition(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_SPLIT_POSITION;
  return roundTo(clamp(value, MIN_SPLIT_POSITION, MAX_SPLIT_POSITION), 4);
}

export function cycleSplitCompareMode(mode: SplitCompareMode): SplitCompareMode {
  if (mode === "off") return "vertical";
  if (mode === "vertical") return "horizontal";
  return "off";
}

export function getSplitCompareModeMeta(mode: SplitCompareMode): SplitCompareModeMeta {
  return SPLIT_COMPARE_MODES.find((entry) => entry.id === mode) ?? SPLIT_COMPARE_MODES[0];
}

export function getToneEyedropperOption(mode: ToneEyedropperMode): ToneEyedropperOption {
  return TONE_EYEDROPPER_OPTIONS.find((entry) => entry.id === mode) ?? TONE_EYEDROPPER_OPTIONS[1];
}

export function computeSplitPositionFromPointer(
  mode: Exclude<SplitCompareMode, "off">,
  clientX: number,
  clientY: number,
  rect: SplitViewportRect,
): number {
  if (mode === "vertical") {
    const safeWidth = Math.max(1, Number.isFinite(rect.width) ? rect.width : 1);
    const raw = (clientX - rect.left) / safeWidth;
    return clampSplitPosition(raw);
  }
  const safeHeight = Math.max(1, Number.isFinite(rect.height) ? rect.height : 1);
  const raw = (clientY - rect.top) / safeHeight;
  return clampSplitPosition(raw);
}

export function buildSplitBeforeClipPath(mode: SplitCompareMode, position: number): string {
  if (mode === "off") return "none";
  const clamped = clampSplitPosition(position);
  const trailingPct = roundTo((1 - clamped) * 100, 2);
  if (mode === "vertical") {
    return `inset(0 ${trailingPct}% 0 0)`;
  }
  return `inset(0 0 ${trailingPct}% 0)`;
}

export function computeRec709Luminance(rgb: RgbTriplet): number {
  const r = clampChannel(rgb[0]);
  const g = clampChannel(rgb[1]);
  const b = clampChannel(rgb[2]);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export interface BlackPointAdjustmentResult {
  readonly inputBlack: number;
  readonly luminance: number;
  readonly perChannelInputBlack: {
    readonly r: number;
    readonly g: number;
    readonly b: number;
  };
  readonly summary: string;
}

/**
 * Computes Levels `inputBlack` from a sampled dark shadow pixel.
 * Clamps safely so midtones are not crushed and `inputBlack < inputWhite - 10` always holds.
 */
export function computeBlackPointAdjustment(
  rgb: RgbTriplet,
  currentInputWhite = 255,
): BlackPointAdjustmentResult {
  const r = clampChannel(rgb[0]);
  const g = clampChannel(rgb[1]);
  const b = clampChannel(rgb[2]);
  const safeWhite = Math.round(clamp(currentInputWhite, STRICT_BLACK_WHITE_SEPARATION, 255));
  const maxAllowedBlack = Math.max(
    0,
    Math.min(MAX_SAFE_BLACK_POINT, safeWhite - STRICT_BLACK_WHITE_SEPARATION),
  );
  const luminance = roundTo(computeRec709Luminance([r, g, b]), 1);
  // Slightly conservative (92% of sampled shadow luminance) so shadow detail transitions smoothly
  const inputBlack = Math.round(clamp(Math.floor(luminance * 0.92), 0, maxAllowedBlack));

  return {
    inputBlack,
    luminance,
    perChannelInputBlack: {
      r: Math.round(clamp(Math.floor(r * 0.92), 0, maxAllowedBlack)),
      g: Math.round(clamp(Math.floor(g * 0.92), 0, maxAllowedBlack)),
      b: Math.round(clamp(Math.floor(b * 0.92), 0, maxAllowedBlack)),
    },
    summary: `黒点を基準にシャドウを引き締めました（黒点: ${inputBlack}）`,
  };
}

export interface WhitePointAdjustmentResult {
  readonly inputWhite: number;
  readonly luminance: number;
  readonly perChannelInputWhite: {
    readonly r: number;
    readonly g: number;
    readonly b: number;
  };
  readonly summary: string;
}

/**
 * Computes Levels `inputWhite` from a sampled bright highlight pixel.
 * Clamps safely so highlights clip cleanly to white and `inputBlack < inputWhite - 10` always holds.
 */
export function computeWhitePointAdjustment(
  rgb: RgbTriplet,
  currentInputBlack = 0,
): WhitePointAdjustmentResult {
  const r = clampChannel(rgb[0]);
  const g = clampChannel(rgb[1]);
  const b = clampChannel(rgb[2]);
  const safeBlack = Math.round(clamp(currentInputBlack, 0, 255 - STRICT_BLACK_WHITE_SEPARATION));
  const minAllowedWhite = Math.min(
    255,
    Math.max(MIN_SAFE_WHITE_POINT, safeBlack + STRICT_BLACK_WHITE_SEPARATION),
  );
  const luminance = roundTo(computeRec709Luminance([r, g, b]), 1);
  // Blend luminance with peak channel so bright slightly tinted paper clips cleanly without harsh posterization
  const highlightRef = Math.max(luminance, (Math.max(r, g, b) + luminance) * 0.5);
  const inputWhite = Math.round(clamp(Math.ceil(highlightRef), minAllowedWhite, 255));

  return {
    inputWhite,
    luminance,
    perChannelInputWhite: {
      r: Math.round(clamp(Math.ceil(r), minAllowedWhite, 255)),
      g: Math.round(clamp(Math.ceil(g), minAllowedWhite, 255)),
      b: Math.round(clamp(Math.ceil(b), minAllowedWhite, 255)),
    },
    summary: `白点を基準にハイライトを整えました（白点: ${inputWhite}）`,
  };
}

export interface NeutralGrayBalanceResult {
  readonly deltaTemperature: number;
  readonly deltaTint: number;
  readonly targetTemperature: number;
  readonly targetTint: number;
  readonly rgbGain: {
    readonly r: number;
    readonly g: number;
    readonly b: number;
  };
  readonly neutralizedRgb: [number, number, number];
  readonly summary: string;
}

/**
 * Computes Photoshop/Lightroom-style neutral-gray color-cast removal.
 * Solves the exact linear inverse of Shitateya's `applyColorGradeToImageData`
 * temperature/tint transform so the sampled pixel converges toward neutral gray (R ≈ G ≈ B):
 *   r' - b' = (r - b) + 2 * (deltaTemp * 28) = 0  =>  deltaTemp = (b - r) / 56
 *   (r' + b')/2 - g' = ((r + b)/2 - g) + (deltaTint * 22) = 0  =>  deltaTint = (g - (r + b)/2) / 22
 */
export function computeNeutralGrayBalance(
  rgb: RgbTriplet,
  currentAdjustment?: {
    readonly temperature?: number;
    readonly tint?: number;
  },
): NeutralGrayBalanceResult {
  const r = clampChannel(rgb[0]);
  const g = clampChannel(rgb[1]);
  const b = clampChannel(rgb[2]);

  const currentTemp = clamp(currentAdjustment?.temperature ?? 0, -1, 1);
  const currentTint = clamp(currentAdjustment?.tint ?? 0, -1, 1);

  const rawDeltaTemperature = (b - r) / (2 * RENDERER_TEMPERATURE_SCALE);
  const rawDeltaTint = (g - (r + b) * 0.5) / RENDERER_TINT_SCALE;

  const targetTemperature = roundTo(clamp(currentTemp + rawDeltaTemperature, -1, 1), 2);
  const targetTint = roundTo(clamp(currentTint + rawDeltaTint, -1, 1), 2);

  const deltaTemperature = roundTo(targetTemperature - currentTemp, 2);
  const deltaTint = roundTo(targetTint - currentTint, 2);

  // Multiplicative RGB gain reference for color-balance diagnostics
  const targetGray = Math.max(1, computeRec709Luminance([r, g, b]));
  const rgbGain = {
    r: roundTo(clamp(targetGray / Math.max(1, r), 0.5, 2), 3),
    g: roundTo(clamp(targetGray / Math.max(1, g), 0.5, 2), 3),
    b: roundTo(clamp(targetGray / Math.max(1, b), 0.5, 2), 3),
  };

  // Predict post-correction RGB using the exact renderer equation
  const appliedTemp = deltaTemperature * RENDERER_TEMPERATURE_SCALE;
  const appliedTint = deltaTint * RENDERER_TINT_SCALE;
  const neutralizedRgb: [number, number, number] = [
    Math.round(clampChannel(r + appliedTemp + appliedTint * 0.45)),
    Math.round(clampChannel(g - appliedTint * 0.55)),
    Math.round(clampChannel(b - appliedTemp + appliedTint * 0.45)),
  ];

  return {
    deltaTemperature,
    deltaTint,
    targetTemperature,
    targetTint,
    rgbGain,
    neutralizedRgb,
    summary: "中間灰を基準にホワイトバランスを補正しました",
  };
}

export interface Canvas2DSampleTarget {
  readonly width: number;
  readonly height: number;
  getContext(contextId: "2d"): {
    getImageData(
      sx: number,
      sy: number,
      sw: number,
      sh: number,
    ): {
      readonly data: ArrayLike<number>;
    };
  } | null;
}

/**
 * Samples the average RGB over a `(2*radiusPx + 1) x (2*radiusPx + 1)` region
 * (default `radiusPx = 1` => 3x3 neighborhood) to avoid single-pixel sensor noise.
 */
export function sampleCanvasRegionAverageRgb(
  canvas: Canvas2DSampleTarget | null | undefined,
  x: number,
  y: number,
  radiusPx = 1,
): [number, number, number] | null {
  if (!canvas || canvas.width <= 0 || canvas.height <= 0) return null;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;

  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const safeRadius = Math.max(0, Math.min(8, Math.round(Number.isFinite(radiusPx) ? radiusPx : 1)));
  const cx = Math.min(canvas.width - 1, Math.max(0, Math.round(x)));
  const cy = Math.min(canvas.height - 1, Math.max(0, Math.round(y)));

  const x0 = Math.max(0, cx - safeRadius);
  const y0 = Math.max(0, cy - safeRadius);
  const x1 = Math.min(canvas.width - 1, cx + safeRadius);
  const y1 = Math.min(canvas.height - 1, cy + safeRadius);
  const sampleW = x1 - x0 + 1;
  const sampleH = y1 - y0 + 1;

  try {
    const { data } = ctx.getImageData(x0, y0, sampleW, sampleH);
    const totalPixels = Math.floor(data.length / 4);
    if (totalPixels <= 0) return null;

    let opaqueCount = 0;
    let opaqueR = 0;
    let opaqueG = 0;
    let opaqueB = 0;

    let allR = 0;
    let allG = 0;
    let allB = 0;

    for (let i = 0; i < totalPixels; i += 1) {
      const offset = i * 4;
      const r = Number(data[offset] ?? 0);
      const g = Number(data[offset + 1] ?? 0);
      const b = Number(data[offset + 2] ?? 0);
      const a = Number(data[offset + 3] ?? 255);
      allR += r;
      allG += g;
      allB += b;
      if (a > 0) {
        opaqueCount += 1;
        opaqueR += r;
        opaqueG += g;
        opaqueB += b;
      }
    }

    if (opaqueCount > 0) {
      return [
        Math.round(clampChannel(opaqueR / opaqueCount)),
        Math.round(clampChannel(opaqueG / opaqueCount)),
        Math.round(clampChannel(opaqueB / opaqueCount)),
      ];
    }

    return [
      Math.round(clampChannel(allR / totalPixels)),
      Math.round(clampChannel(allG / totalPixels)),
      Math.round(clampChannel(allB / totalPixels)),
    ];
  } catch {
    return null;
  }
}
