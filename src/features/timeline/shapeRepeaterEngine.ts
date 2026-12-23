export type ShapeKind = "circle" | "rounded_rect" | "polygon" | "star" | "capsule" | "radial_line";

export type ArrayLayoutKind = "linear" | "radial" | "grid" | "spiral";

export type SpiralMode = "golden" | "archimedes";

export type RepeaterEasingKind = "linear" | "easeInOut" | "elastic" | "bounce";

export type RepeaterLoopMode = "loop" | "pingpong" | "once";

export interface ShapeRepeaterConfig {
  readonly shape: ShapeKind;
  readonly fillEnabled: boolean;
  readonly fillColorHex: string;
  readonly strokeWidth: number;
  readonly strokeColorHex: string;
  readonly sizePx: number;
  readonly cornerRadiusPct: number;
  readonly polygonSides: number;
  readonly starPoints: number;
  readonly starInnerRatio: number;
  readonly layout: ArrayLayoutKind;
  readonly copies: number;
  readonly originX: number;
  readonly originY: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly scaleStepPct: number;
  readonly rotationStepDeg: number;
  readonly startOpacity: number;
  readonly endOpacity: number;
  readonly hueShiftPerCopyDeg: number;
  readonly lightnessShiftPerCopyPct: number;
  readonly radialRadiusPx: number;
  readonly radialTangentRotate: boolean;
  readonly gridColumns: number;
  readonly gridRowGapPx: number;
  readonly spiralMode: SpiralMode;
  readonly spiralRadiusStepPx: number;
  readonly durationSec: number;
  readonly delayMs: number;
  readonly easing: RepeaterEasingKind;
  readonly loopMode: RepeaterLoopMode;
  readonly bpmSyncEnabled: boolean;
  readonly bpm: number;
  readonly bpmPulseStrength: number;
}

export interface EvaluatedShapeInstance {
  readonly index: number;
  readonly x: number;
  readonly y: number;
  readonly scale: number;
  readonly rotationDeg: number;
  readonly opacity: number;
  readonly fillColorHex: string | null;
  readonly strokeColorHex: string;
  readonly strokeWidth: number;
  readonly progress: number;
  readonly pulseMultiplier: number;
}

export interface EvaluatedShapeRepeater {
  readonly timeSec: number;
  readonly instances: readonly EvaluatedShapeInstance[];
  readonly invisibleWarning: boolean;
  readonly allOnceComplete: boolean;
}

export interface ShapeRepeaterPreset {
  readonly id: string;
  readonly name: string;
  readonly note: string;
  readonly builtIn: boolean;
  readonly config: ShapeRepeaterConfig;
}

export interface ConfigNormalizeResult {
  readonly config: ShapeRepeaterConfig;
  readonly clamped: boolean;
  readonly warnings: readonly string[];
}

export type StrictConfigValidationResult =
  | { readonly ok: true; readonly config: ShapeRepeaterConfig }
  | { readonly ok: false; readonly reason: string };

export interface ExportMetadata {
  readonly presetName?: string;
  readonly note?: string;
  readonly canvasSize?: number;
}

export const SHAPE_REPEATER_VIEWBOX_SIZE = 512;
export const SHAPE_REPEATER_MIN_TIME_SEC = 0;
export const SHAPE_REPEATER_MAX_TIME_SEC = 5;
export const SHAPE_REPEATER_MIN_PNG_SIZE = 128;
export const SHAPE_REPEATER_MAX_PNG_SIZE = 2048;
export const SHAPE_REPEATER_DEFAULT_PNG_SIZE = 512;

export const SHAPE_KIND_OPTIONS: readonly { readonly id: ShapeKind; readonly label: string }[] = [
  { id: "circle", label: "円" },
  { id: "rounded_rect", label: "角丸矩形" },
  { id: "polygon", label: "正多角形" },
  { id: "star", label: "星形" },
  { id: "capsule", label: "カプセル" },
  { id: "radial_line", label: "放射ライン" },
] as const;

export const ARRAY_LAYOUT_OPTIONS: readonly {
  readonly id: ArrayLayoutKind;
  readonly label: string;
}[] = [
  { id: "linear", label: "線形" },
  { id: "radial", label: "放射リング" },
  { id: "grid", label: "2D 格子" },
  { id: "spiral", label: "螺旋" },
] as const;

export const SPIRAL_MODE_OPTIONS: readonly { readonly id: SpiralMode; readonly label: string }[] = [
  { id: "golden", label: "黄金角" },
  { id: "archimedes", label: "アルキメデス" },
] as const;

export const EASING_OPTIONS: readonly {
  readonly id: RepeaterEasingKind;
  readonly label: string;
}[] = [
  { id: "linear", label: "線形" },
  { id: "easeInOut", label: "緩急" },
  { id: "elastic", label: "弾性" },
  { id: "bounce", label: "バウンド" },
] as const;

export const LOOP_MODE_OPTIONS: readonly {
  readonly id: RepeaterLoopMode;
  readonly label: string;
}[] = [
  { id: "loop", label: "ループ" },
  { id: "pingpong", label: "往復" },
  { id: "once", label: "1回" },
] as const;

export const PNG_SIZE_OPTIONS: readonly number[] = [256, 512, 1024, 2048] as const;

const VALID_SHAPES = new Set<string>(SHAPE_KIND_OPTIONS.map((o) => o.id));
const VALID_LAYOUTS = new Set<string>(ARRAY_LAYOUT_OPTIONS.map((o) => o.id));
const VALID_SPIRALS = new Set<string>(SPIRAL_MODE_OPTIONS.map((o) => o.id));
const VALID_EASINGS = new Set<string>(EASING_OPTIONS.map((o) => o.id));
const VALID_LOOPS = new Set<string>(LOOP_MODE_OPTIONS.map((o) => o.id));

const GOLDEN_ANGLE_DEG = 137.50776405003785;
const ARCHIMEDES_ANGLE_STEP_DEG = 28;
const HEX_6_RE = /^#[0-9A-Fa-f]{6}$/;
const HEX_3_RE = /^#[0-9A-Fa-f]{3}$/;
const RESERVED_FILENAME_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i;

// biome-ignore lint/suspicious/noControlCharactersInRegex: XML 1.0 illegal control char guard is intentional
const XML_FORBIDDEN_CTRL_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;

export const DEFAULT_SHAPE_REPEATER_CONFIG: ShapeRepeaterConfig = {
  shape: "rounded_rect",
  fillEnabled: true,
  fillColorHex: "#4B8DF8",
  strokeWidth: 1.5,
  strokeColorHex: "#E6E8EC",
  sizePx: 44,
  cornerRadiusPct: 24,
  polygonSides: 6,
  starPoints: 5,
  starInnerRatio: 0.48,
  layout: "radial",
  copies: 12,
  originX: 256,
  originY: 256,
  offsetX: 28,
  offsetY: 0,
  scaleStepPct: 98,
  rotationStepDeg: 15,
  startOpacity: 1,
  endOpacity: 0.35,
  hueShiftPerCopyDeg: 16,
  lightnessShiftPerCopyPct: 0,
  radialRadiusPx: 128,
  radialTangentRotate: true,
  gridColumns: 4,
  gridRowGapPx: 62,
  spiralMode: "golden",
  spiralRadiusStepPx: 10,
  durationSec: 2,
  delayMs: 60,
  easing: "easeInOut",
  loopMode: "loop",
  bpmSyncEnabled: false,
  bpm: 120,
  bpmPulseStrength: 0.25,
};

export const BUILTIN_SHAPE_REPEATER_PRESETS: readonly ShapeRepeaterPreset[] = [
  {
    id: "builtin_sunburst",
    name: "放射サンバースト",
    note: "黄金色の放射ラインが等間隔で回転するタイトル背景",
    builtIn: true,
    config: {
      ...DEFAULT_SHAPE_REPEATER_CONFIG,
      shape: "radial_line",
      fillEnabled: false,
      fillColorHex: "#F59E0B",
      strokeWidth: 6,
      strokeColorHex: "#FBBF24",
      sizePx: 96,
      layout: "radial",
      copies: 24,
      radialRadiusPx: 112,
      radialTangentRotate: true,
      scaleStepPct: 100,
      rotationStepDeg: 0,
      startOpacity: 0.95,
      endOpacity: 0.45,
      hueShiftPerCopyDeg: 4,
      lightnessShiftPerCopyPct: 0,
      delayMs: 35,
      easing: "easeInOut",
      loopMode: "loop",
      bpmSyncEnabled: false,
    },
  },
  {
    id: "builtin_neon_ring",
    name: "ネオン回転リング",
    note: "多角形が色相シフトしながら弾むネオンリング",
    builtIn: true,
    config: {
      ...DEFAULT_SHAPE_REPEATER_CONFIG,
      shape: "polygon",
      polygonSides: 6,
      fillEnabled: false,
      fillColorHex: "#38BDF8",
      strokeWidth: 3,
      strokeColorHex: "#38BDF8",
      sizePx: 54,
      layout: "radial",
      copies: 16,
      radialRadiusPx: 132,
      radialTangentRotate: true,
      scaleStepPct: 97,
      rotationStepDeg: 12,
      startOpacity: 1,
      endOpacity: 0.4,
      hueShiftPerCopyDeg: 18,
      lightnessShiftPerCopyPct: 0.5,
      delayMs: 45,
      easing: "elastic",
      loopMode: "pingpong",
      bpmSyncEnabled: true,
      bpm: 128,
      bpmPulseStrength: 0.22,
    },
  },
  {
    id: "builtin_dot_grid",
    name: "幾何学ドットグリッド",
    note: "整列した円が波のように時間差スケールする背景グリッド",
    builtIn: true,
    config: {
      ...DEFAULT_SHAPE_REPEATER_CONFIG,
      shape: "circle",
      fillEnabled: true,
      fillColorHex: "#60A5FA",
      strokeWidth: 0,
      strokeColorHex: "#E6E8EC",
      sizePx: 26,
      layout: "grid",
      copies: 25,
      originX: 112,
      originY: 112,
      offsetX: 72,
      offsetY: 0,
      gridColumns: 5,
      gridRowGapPx: 72,
      scaleStepPct: 99,
      rotationStepDeg: 0,
      startOpacity: 0.95,
      endOpacity: 0.35,
      hueShiftPerCopyDeg: 8,
      lightnessShiftPerCopyPct: 0,
      delayMs: 55,
      easing: "easeInOut",
      loopMode: "pingpong",
      bpmSyncEnabled: false,
    },
  },
  {
    id: "builtin_spiral_ribbon",
    name: "螺旋リボン",
    note: "黄金角で星形が外周へ広がる華やかな螺旋演出",
    builtIn: true,
    config: {
      ...DEFAULT_SHAPE_REPEATER_CONFIG,
      shape: "star",
      starPoints: 5,
      starInnerRatio: 0.44,
      fillEnabled: true,
      fillColorHex: "#A855F7",
      strokeWidth: 1,
      strokeColorHex: "#F5F3FF",
      sizePx: 28,
      layout: "spiral",
      copies: 36,
      originX: 256,
      originY: 256,
      spiralMode: "golden",
      spiralRadiusStepPx: 5.5,
      scaleStepPct: 99,
      rotationStepDeg: 10,
      startOpacity: 0.95,
      endOpacity: 0.25,
      hueShiftPerCopyDeg: 9,
      lightnessShiftPerCopyPct: 0.6,
      delayMs: 30,
      easing: "easeInOut",
      loopMode: "loop",
      bpmSyncEnabled: false,
    },
  },
  {
    id: "builtin_focus_lines",
    name: "集中線アクセント",
    note: "画面中央を際立たせるシャープな集中線",
    builtIn: true,
    config: {
      ...DEFAULT_SHAPE_REPEATER_CONFIG,
      shape: "radial_line",
      fillEnabled: false,
      fillColorHex: "#FFFFFF",
      strokeWidth: 4,
      strokeColorHex: "#FFFFFF",
      sizePx: 110,
      layout: "radial",
      copies: 32,
      originX: 256,
      originY: 256,
      radialRadiusPx: 165,
      radialTangentRotate: true,
      scaleStepPct: 100,
      rotationStepDeg: 0,
      startOpacity: 0.95,
      endOpacity: 0.7,
      hueShiftPerCopyDeg: 0,
      lightnessShiftPerCopyPct: 0,
      delayMs: 12,
      easing: "bounce",
      loopMode: "loop",
      bpmSyncEnabled: true,
      bpm: 140,
      bpmPulseStrength: 0.3,
    },
  },
  {
    id: "builtin_pulse_wave",
    name: "パルスウェーブ",
    note: "カプセルが BPM に連動して波打つオーディオ風アクセント",
    builtIn: true,
    config: {
      ...DEFAULT_SHAPE_REPEATER_CONFIG,
      shape: "capsule",
      fillEnabled: true,
      fillColorHex: "#10B981",
      strokeWidth: 1,
      strokeColorHex: "#ECFDF5",
      sizePx: 42,
      layout: "linear",
      copies: 10,
      originX: 84,
      originY: 256,
      offsetX: 38,
      offsetY: 0,
      scaleStepPct: 100,
      rotationStepDeg: 8,
      startOpacity: 0.95,
      endOpacity: 0.45,
      hueShiftPerCopyDeg: 14,
      lightnessShiftPerCopyPct: 0.4,
      delayMs: 85,
      easing: "easeInOut",
      loopMode: "pingpong",
      bpmSyncEnabled: true,
      bpm: 120,
      bpmPulseStrength: 0.35,
    },
  },
];

export const CONFIG_RANGES = {
  strokeWidth: { min: 0, max: 32 },
  sizePx: { min: 4, max: 240 },
  cornerRadiusPct: { min: 0, max: 50 },
  polygonSides: { min: 3, max: 12 },
  starPoints: { min: 3, max: 16 },
  starInnerRatio: { min: 0.1, max: 0.9 },
  copies: { min: 1, max: 128 },
  originX: { min: 0, max: 1000 },
  originY: { min: 0, max: 1000 },
  offsetX: { min: -200, max: 200 },
  offsetY: { min: -200, max: 200 },
  scaleStepPct: { min: 50, max: 150 },
  rotationStepDeg: { min: -180, max: 180 },
  startOpacity: { min: 0, max: 1 },
  endOpacity: { min: 0, max: 1 },
  hueShiftPerCopyDeg: { min: -180, max: 180 },
  lightnessShiftPerCopyPct: { min: -50, max: 50 },
  radialRadiusPx: { min: 0, max: 400 },
  gridColumns: { min: 1, max: 16 },
  gridRowGapPx: { min: -200, max: 200 },
  spiralRadiusStepPx: { min: 0, max: 80 },
  durationSec: { min: 0.2, max: 5 },
  delayMs: { min: 0, max: 250 },
  bpm: { min: 40, max: 240 },
  bpmPulseStrength: { min: 0, max: 1 },
} as const;

export function normalizeZero(value: number): number {
  if (!Number.isFinite(value) || value === 0 || Object.is(value, -0)) {
    return 0;
  }
  return value;
}

export function roundClean(value: number, decimals = 3): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** decimals;
  return normalizeZero(Math.round(value * factor) / factor);
}

export function formatSvgNumber(value: number, decimals = 2): string {
  const cleaned = roundClean(value, decimals);
  if (cleaned === 0) return "0";
  return String(cleaned);
}

export function clampNum(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return normalizeZero(fallback);
  if (value < min) return normalizeZero(min);
  if (value > max) return normalizeZero(max);
  return normalizeZero(value);
}

export function normalizeHexColorInput(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (HEX_6_RE.test(trimmed)) {
    return trimmed.toUpperCase();
  }
  if (HEX_3_RE.test(trimmed)) {
    const r = trimmed[1];
    const g = trimmed[2];
    const b = trimmed[3];
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  return null;
}

export function isStrictHex6Color(raw: unknown): raw is string {
  return typeof raw === "string" && HEX_6_RE.test(raw);
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) {
    return [0, 0, l * 100];
  }
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) {
    h = (gn - bn) / d + (gn < bn ? 6 : 0);
  } else if (max === gn) {
    h = (bn - rn) / d + 2;
  } else {
    h = (rn - gn) / d + 4;
  }
  return [h * 60, s * 100, l * 100];
}

function hslToRgb(hDeg: number, sPct: number, lPct: number): [number, number, number] {
  const h = ((hDeg % 360) + 360) % 360;
  const s = clampNum(sPct / 100, 0, 1, 0);
  const l = clampNum(lPct / 100, 0, 1, 0.5);
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let rp = 0;
  let gp = 0;
  let bp = 0;
  if (h < 60) {
    rp = c;
    gp = x;
  } else if (h < 120) {
    rp = x;
    gp = c;
  } else if (h < 180) {
    gp = c;
    bp = x;
  } else if (h < 240) {
    gp = x;
    bp = c;
  } else if (h < 300) {
    rp = x;
    bp = c;
  } else {
    rp = c;
    bp = x;
  }
  return [
    Math.round(clampNum((rp + m) * 255, 0, 255, 0)),
    Math.round(clampNum((gp + m) * 255, 0, 255, 0)),
    Math.round(clampNum((bp + m) * 255, 0, 255, 0)),
  ];
}

export function shiftHexColorHsl(
  hex: string,
  hueShiftDeg: number,
  lightnessShiftPct: number,
): string {
  const normalized = normalizeHexColorInput(hex) ?? "#4B8DF8";
  if (hueShiftDeg === 0 && lightnessShiftPct === 0) {
    return normalized;
  }
  const r = Number.parseInt(normalized.slice(1, 3), 16);
  const g = Number.parseInt(normalized.slice(3, 5), 16);
  const b = Number.parseInt(normalized.slice(5, 7), 16);
  const [h, s, l] = rgbToHsl(r, g, b);
  const nextH = (((h + (Number.isFinite(hueShiftDeg) ? hueShiftDeg : 0)) % 360) + 360) % 360;
  const nextL = clampNum(
    l + (Number.isFinite(lightnessShiftPct) ? lightnessShiftPct : 0),
    2,
    98,
    l,
  );
  const [nr, ng, nb] = hslToRgb(nextH, s, nextL);
  const toHex = (n: number) => n.toString(16).padStart(2, "0").toUpperCase();
  return `#${toHex(nr)}${toHex(ng)}${toHex(nb)}`;
}

export function normalizeShapeRepeaterConfig(
  input: Partial<ShapeRepeaterConfig>,
): ConfigNormalizeResult {
  const warnings: string[] = [];
  let clamped = false;

  const num = (
    key: keyof typeof CONFIG_RANGES,
    raw: unknown,
    fallback: number,
    integer = false,
  ): number => {
    const range = CONFIG_RANGES[key];
    const parsed = typeof raw === "number" ? raw : Number.NaN;
    if (!Number.isFinite(parsed)) {
      clamped = true;
      warnings.push(`${key} を既定値 ${fallback} へ補正しました。`);
      return normalizeZero(fallback);
    }
    const candidate = integer ? Math.round(parsed) : parsed;
    if (candidate < range.min || candidate > range.max || (integer && candidate !== parsed)) {
      clamped = true;
      const next = clampNum(candidate, range.min, range.max, fallback);
      warnings.push(`${key} を範囲 [${range.min}, ${range.max}] の ${next} へ補正しました。`);
      return normalizeZero(next);
    }
    return normalizeZero(candidate);
  };

  const color = (raw: unknown, fallback: string, label: string): string => {
    if (typeof raw === "string") {
      const normalized = normalizeHexColorInput(raw);
      if (normalized) return normalized;
    }
    clamped = true;
    warnings.push(`${label} を既定色 ${fallback} へ補正しました。`);
    return fallback;
  };

  const d = DEFAULT_SHAPE_REPEATER_CONFIG;
  const shape = VALID_SHAPES.has(String(input.shape)) ? (input.shape as ShapeKind) : d.shape;
  const layout = VALID_LAYOUTS.has(String(input.layout))
    ? (input.layout as ArrayLayoutKind)
    : d.layout;
  const spiralMode = VALID_SPIRALS.has(String(input.spiralMode))
    ? (input.spiralMode as SpiralMode)
    : d.spiralMode;
  const easing = VALID_EASINGS.has(String(input.easing))
    ? (input.easing as RepeaterEasingKind)
    : d.easing;
  const loopMode = VALID_LOOPS.has(String(input.loopMode))
    ? (input.loopMode as RepeaterLoopMode)
    : d.loopMode;

  if (input.shape !== undefined && shape !== input.shape) clamped = true;
  if (input.layout !== undefined && layout !== input.layout) clamped = true;
  if (input.spiralMode !== undefined && spiralMode !== input.spiralMode) clamped = true;
  if (input.easing !== undefined && easing !== input.easing) clamped = true;
  if (input.loopMode !== undefined && loopMode !== input.loopMode) clamped = true;

  const config: ShapeRepeaterConfig = {
    shape,
    fillEnabled: typeof input.fillEnabled === "boolean" ? input.fillEnabled : d.fillEnabled,
    fillColorHex: color(input.fillColorHex ?? d.fillColorHex, d.fillColorHex, "塗り色"),
    strokeWidth: num("strokeWidth", input.strokeWidth ?? d.strokeWidth, d.strokeWidth),
    strokeColorHex: color(input.strokeColorHex ?? d.strokeColorHex, d.strokeColorHex, "線色"),
    sizePx: num("sizePx", input.sizePx ?? d.sizePx, d.sizePx),
    cornerRadiusPct: num(
      "cornerRadiusPct",
      input.cornerRadiusPct ?? d.cornerRadiusPct,
      d.cornerRadiusPct,
    ),
    polygonSides: num("polygonSides", input.polygonSides ?? d.polygonSides, d.polygonSides, true),
    starPoints: num("starPoints", input.starPoints ?? d.starPoints, d.starPoints, true),
    starInnerRatio: num(
      "starInnerRatio",
      input.starInnerRatio ?? d.starInnerRatio,
      d.starInnerRatio,
    ),
    layout,
    copies: num("copies", input.copies ?? d.copies, d.copies, true),
    originX: num("originX", input.originX ?? d.originX, d.originX),
    originY: num("originY", input.originY ?? d.originY, d.originY),
    offsetX: num("offsetX", input.offsetX ?? d.offsetX, d.offsetX),
    offsetY: num("offsetY", input.offsetY ?? d.offsetY, d.offsetY),
    scaleStepPct: num("scaleStepPct", input.scaleStepPct ?? d.scaleStepPct, d.scaleStepPct),
    rotationStepDeg: num(
      "rotationStepDeg",
      input.rotationStepDeg ?? d.rotationStepDeg,
      d.rotationStepDeg,
    ),
    startOpacity: num("startOpacity", input.startOpacity ?? d.startOpacity, d.startOpacity),
    endOpacity: num("endOpacity", input.endOpacity ?? d.endOpacity, d.endOpacity),
    hueShiftPerCopyDeg: num(
      "hueShiftPerCopyDeg",
      input.hueShiftPerCopyDeg ?? d.hueShiftPerCopyDeg,
      d.hueShiftPerCopyDeg,
    ),
    lightnessShiftPerCopyPct: num(
      "lightnessShiftPerCopyPct",
      input.lightnessShiftPerCopyPct ?? d.lightnessShiftPerCopyPct,
      d.lightnessShiftPerCopyPct,
    ),
    radialRadiusPx: num(
      "radialRadiusPx",
      input.radialRadiusPx ?? d.radialRadiusPx,
      d.radialRadiusPx,
    ),
    radialTangentRotate:
      typeof input.radialTangentRotate === "boolean"
        ? input.radialTangentRotate
        : d.radialTangentRotate,
    gridColumns: num("gridColumns", input.gridColumns ?? d.gridColumns, d.gridColumns, true),
    gridRowGapPx: num("gridRowGapPx", input.gridRowGapPx ?? d.gridRowGapPx, d.gridRowGapPx),
    spiralMode,
    spiralRadiusStepPx: num(
      "spiralRadiusStepPx",
      input.spiralRadiusStepPx ?? d.spiralRadiusStepPx,
      d.spiralRadiusStepPx,
    ),
    durationSec: num("durationSec", input.durationSec ?? d.durationSec, d.durationSec),
    delayMs: num("delayMs", input.delayMs ?? d.delayMs, d.delayMs),
    easing,
    loopMode,
    bpmSyncEnabled:
      typeof input.bpmSyncEnabled === "boolean" ? input.bpmSyncEnabled : d.bpmSyncEnabled,
    bpm: num("bpm", input.bpm ?? d.bpm, d.bpm),
    bpmPulseStrength: num(
      "bpmPulseStrength",
      input.bpmPulseStrength ?? d.bpmPulseStrength,
      d.bpmPulseStrength,
    ),
  };

  return { config, clamped, warnings };
}

export function validateStrictShapeRepeaterConfig(raw: unknown): StrictConfigValidationResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, reason: "設定オブジェクトの形式が不正です。" };
  }
  const obj = raw as Record<string, unknown>;

  const requireEnum = (key: string, validSet: Set<string>): string | null => {
    const val = obj[key];
    return typeof val === "string" && validSet.has(val) ? val : null;
  };
  const requireBool = (key: string): boolean | null => {
    const val = obj[key];
    return typeof val === "boolean" ? val : null;
  };
  const requireHex = (key: string): string | null => {
    const val = obj[key];
    return isStrictHex6Color(val) ? val.toUpperCase() : null;
  };
  const requireNum = (key: keyof typeof CONFIG_RANGES, integer = false): number | null => {
    const val = obj[key];
    if (typeof val !== "number" || !Number.isFinite(val)) return null;
    const range = CONFIG_RANGES[key];
    if (val < range.min || val > range.max) return null;
    if (integer && !Number.isInteger(val)) return null;
    return normalizeZero(val);
  };

  const shape = requireEnum("shape", VALID_SHAPES) as ShapeKind | null;
  const layout = requireEnum("layout", VALID_LAYOUTS) as ArrayLayoutKind | null;
  const spiralMode = requireEnum("spiralMode", VALID_SPIRALS) as SpiralMode | null;
  const easing = requireEnum("easing", VALID_EASINGS) as RepeaterEasingKind | null;
  const loopMode = requireEnum("loopMode", VALID_LOOPS) as RepeaterLoopMode | null;
  if (!shape || !layout || !spiralMode || !easing || !loopMode) {
    return { ok: false, reason: "図形・配列・螺旋・イージング・ループ指定が不正です。" };
  }

  const fillEnabled = requireBool("fillEnabled");
  const radialTangentRotate = requireBool("radialTangentRotate");
  const bpmSyncEnabled = requireBool("bpmSyncEnabled");
  if (fillEnabled === null || radialTangentRotate === null || bpmSyncEnabled === null) {
    return { ok: false, reason: "真偽値フラグが不正です。" };
  }

  const fillColorHex = requireHex("fillColorHex");
  const strokeColorHex = requireHex("strokeColorHex");
  if (!fillColorHex || !strokeColorHex) {
    return { ok: false, reason: "色指定は #RRGGBB 形式で指定してください。" };
  }

  const strokeWidth = requireNum("strokeWidth");
  const sizePx = requireNum("sizePx");
  const cornerRadiusPct = requireNum("cornerRadiusPct");
  const polygonSides = requireNum("polygonSides", true);
  const starPoints = requireNum("starPoints", true);
  const starInnerRatio = requireNum("starInnerRatio");
  const copies = requireNum("copies", true);
  const originX = requireNum("originX");
  const originY = requireNum("originY");
  const offsetX = requireNum("offsetX");
  const offsetY = requireNum("offsetY");
  const scaleStepPct = requireNum("scaleStepPct");
  const rotationStepDeg = requireNum("rotationStepDeg");
  const startOpacity = requireNum("startOpacity");
  const endOpacity = requireNum("endOpacity");
  const hueShiftPerCopyDeg = requireNum("hueShiftPerCopyDeg");
  const lightnessShiftPerCopyPct = requireNum("lightnessShiftPerCopyPct");
  const radialRadiusPx = requireNum("radialRadiusPx");
  const gridColumns = requireNum("gridColumns", true);
  const gridRowGapPx = requireNum("gridRowGapPx");
  const spiralRadiusStepPx = requireNum("spiralRadiusStepPx");
  const durationSec = requireNum("durationSec");
  const delayMs = requireNum("delayMs");
  const bpm = requireNum("bpm");
  const bpmPulseStrength = requireNum("bpmPulseStrength");

  if (
    strokeWidth === null ||
    sizePx === null ||
    cornerRadiusPct === null ||
    polygonSides === null ||
    starPoints === null ||
    starInnerRatio === null ||
    copies === null ||
    originX === null ||
    originY === null ||
    offsetX === null ||
    offsetY === null ||
    scaleStepPct === null ||
    rotationStepDeg === null ||
    startOpacity === null ||
    endOpacity === null ||
    hueShiftPerCopyDeg === null ||
    lightnessShiftPerCopyPct === null ||
    radialRadiusPx === null ||
    gridColumns === null ||
    gridRowGapPx === null ||
    spiralRadiusStepPx === null ||
    durationSec === null ||
    delayMs === null ||
    bpm === null ||
    bpmPulseStrength === null
  ) {
    return { ok: false, reason: "数値パラメータが欠落しているか許容範囲外です。" };
  }

  return {
    ok: true,
    config: {
      shape,
      fillEnabled,
      fillColorHex,
      strokeWidth,
      strokeColorHex,
      sizePx,
      cornerRadiusPct,
      polygonSides,
      starPoints,
      starInnerRatio,
      layout,
      copies,
      originX,
      originY,
      offsetX,
      offsetY,
      scaleStepPct,
      rotationStepDeg,
      startOpacity,
      endOpacity,
      hueShiftPerCopyDeg,
      lightnessShiftPerCopyPct,
      radialRadiusPx,
      radialTangentRotate,
      gridColumns,
      gridRowGapPx,
      spiralMode,
      spiralRadiusStepPx,
      durationSec,
      delayMs,
      easing,
      loopMode,
      bpmSyncEnabled,
      bpm,
      bpmPulseStrength,
    },
  };
}

export function applyEasing(kind: RepeaterEasingKind, rawProgress: number): number {
  const t = clampNum(rawProgress, 0, 1, 0);
  if (t === 0 || t === 1) return t;
  switch (kind) {
    case "linear":
      return t;
    case "easeInOut":
      return t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
    case "elastic": {
      const c4 = (2 * Math.PI) / 3;
      return 2 ** (-10 * t) * Math.sin((t * 10 - 0.75) * c4) + 1;
    }
    case "bounce": {
      const n1 = 7.5625;
      const d1 = 2.75;
      let u = t;
      if (u < 1 / d1) {
        return n1 * u * u;
      }
      if (u < 2 / d1) {
        u -= 1.5 / d1;
        return n1 * u * u + 0.75;
      }
      if (u < 2.5 / d1) {
        u -= 2.25 / d1;
        return n1 * u * u + 0.9375;
      }
      u -= 2.625 / d1;
      return n1 * u * u + 0.984375;
    }
  }
}

export function computeBpmPulseMultiplier(
  enabled: boolean,
  bpm: number,
  strength: number,
  timeSec: number,
): number {
  if (!enabled) return 1;
  const safeBpm = clampNum(bpm, 40, 240, 120);
  const safeStrength = clampNum(strength, 0, 1, 0);
  const safeTime = clampNum(timeSec, SHAPE_REPEATER_MIN_TIME_SEC, 3600, 0);
  const value = 1 + safeStrength * 0.5 * (1 - Math.cos((2 * Math.PI * safeBpm * safeTime) / 60));
  return clampNum(value, 1, 2, 1);
}

export function evaluateInstanceProgress(
  timeSec: number,
  index: number,
  durationSec: number,
  delayMs: number,
  loopMode: RepeaterLoopMode,
): number {
  const safeDur = clampNum(durationSec, 0.2, 5, 2);
  const safeDelay = clampNum(delayMs, 0, 250, 0) / 1000;
  const localT = timeSec - index * safeDelay;
  if (!Number.isFinite(localT) || localT < 0) {
    return 0;
  }
  switch (loopMode) {
    case "once":
      return clampNum(localT / safeDur, 0, 1, 0);
    case "loop": {
      const phase = (localT % safeDur) / safeDur;
      return clampNum(phase, 0, 1, 0);
    }
    case "pingpong": {
      const cycle = safeDur * 2;
      const pos = localT % cycle;
      const phase = pos <= safeDur ? pos / safeDur : 1 - (pos - safeDur) / safeDur;
      return clampNum(phase, 0, 1, 0);
    }
  }
}

export function getOnceTotalDurationSec(
  config: Pick<ShapeRepeaterConfig, "copies" | "durationSec" | "delayMs">,
): number {
  const safeCopies = Math.round(clampNum(config.copies, 1, 128, 1));
  const safeDur = clampNum(config.durationSec, 0.2, 5, 2);
  const safeDelay = clampNum(config.delayMs, 0, 250, 0) / 1000;
  return roundClean(safeDur + (safeCopies - 1) * safeDelay, 4);
}

export function evaluateShapeRepeaterAtTime(
  rawConfig: ShapeRepeaterConfig,
  rawTimeSec: number,
): EvaluatedShapeRepeater {
  const { config } = normalizeShapeRepeaterConfig(rawConfig);
  const timeSec = clampNum(rawTimeSec, SHAPE_REPEATER_MIN_TIME_SEC, SHAPE_REPEATER_MAX_TIME_SEC, 0);
  const pulse = computeBpmPulseMultiplier(
    config.bpmSyncEnabled,
    config.bpm,
    config.bpmPulseStrength,
    timeSec,
  );
  const instances: EvaluatedShapeInstance[] = [];
  const baseStepRatio = config.scaleStepPct / 100;
  const invisibleWarning = !config.fillEnabled && config.strokeWidth <= 0;

  for (let i = 0; i < config.copies; i += 1) {
    const rawProgress = evaluateInstanceProgress(
      timeSec,
      i,
      config.durationSec,
      config.delayMs,
      config.loopMode,
    );
    const eased = applyEasing(config.easing, rawProgress);

    let x = config.originX;
    let y = config.originY;
    let baseAngleDeg = 0;

    if (config.layout === "linear") {
      x = config.originX + config.offsetX * i;
      y = config.originY + config.offsetY * i;
    } else if (config.layout === "radial") {
      const radialAngleDeg = i * (360 / config.copies);
      const rad = (radialAngleDeg * Math.PI) / 180;
      x = config.originX + Math.cos(rad) * config.radialRadiusPx;
      y = config.originY + Math.sin(rad) * config.radialRadiusPx;
      if (config.radialTangentRotate) {
        baseAngleDeg = radialAngleDeg;
      }
    } else if (config.layout === "grid") {
      const col = i % config.gridColumns;
      const row = Math.floor(i / config.gridColumns);
      x = config.originX + col * config.offsetX;
      y = config.originY + row * config.gridRowGapPx + col * config.offsetY;
    } else {
      const angleStep =
        config.spiralMode === "golden" ? GOLDEN_ANGLE_DEG : ARCHIMEDES_ANGLE_STEP_DEG;
      const spiralAngleDeg = i * angleStep;
      const rad = (spiralAngleDeg * Math.PI) / 180;
      const r = i * config.spiralRadiusStepPx;
      x = config.originX + Math.cos(rad) * r;
      y = config.originY + Math.sin(rad) * r;
      baseAngleDeg = spiralAngleDeg;
    }

    const cumulativeScale = baseStepRatio ** i;
    const clampedEased = Math.min(1, Math.max(0, eased));
    const animScaleFactor = 1 + 0.28 * Math.sin(clampedEased * Math.PI);
    const scale = clampNum(cumulativeScale * animScaleFactor * pulse, 0.05, 8, 1);

    const animRotationDeg = eased * 360 * (config.layout === "radial" ? 0.25 : 0.125);
    const rotationDeg = normalizeZero(
      baseAngleDeg + config.rotationStepDeg * i + (rawProgress > 0 ? animRotationDeg : 0),
    );

    const rampT = config.copies === 1 ? 0 : i / (config.copies - 1);
    const baseOpacity = config.startOpacity + (config.endOpacity - config.startOpacity) * rampT;
    const opacity = clampNum(baseOpacity * (0.65 + 0.35 * clampedEased), 0, 1, 1);

    const hueShift = config.hueShiftPerCopyDeg * i;
    const lightShift = config.lightnessShiftPerCopyPct * i;
    const fillColorHex = config.fillEnabled
      ? shiftHexColorHsl(config.fillColorHex, hueShift, lightShift)
      : null;
    const strokeColorHex = shiftHexColorHsl(config.strokeColorHex, hueShift, lightShift);
    const strokeWidth = clampNum(config.strokeWidth, 0, 64, 0);

    instances.push({
      index: i,
      x: roundClean(x, 2),
      y: roundClean(y, 2),
      scale: roundClean(scale, 4),
      rotationDeg: roundClean(rotationDeg, 2),
      opacity: roundClean(opacity, 3),
      fillColorHex,
      strokeColorHex,
      strokeWidth: roundClean(strokeWidth, 2),
      progress: roundClean(rawProgress, 4),
      pulseMultiplier: roundClean(pulse, 4),
    });
  }

  const allOnceComplete = config.loopMode === "once" && timeSec >= getOnceTotalDurationSec(config);

  return {
    timeSec: roundClean(timeSec, 3),
    instances,
    invisibleWarning,
    allOnceComplete,
  };
}

export function buildPolygonPoints(sides: number, radius: number): string {
  const safeSides = Math.round(clampNum(sides, 3, 12, 6));
  const safeRadius = clampNum(radius, 1, 2000, 20);
  const pts: string[] = [];
  for (let i = 0; i < safeSides; i += 1) {
    const angle = (i * 2 * Math.PI) / safeSides - Math.PI / 2;
    pts.push(
      `${formatSvgNumber(Math.cos(angle) * safeRadius)},${formatSvgNumber(Math.sin(angle) * safeRadius)}`,
    );
  }
  return pts.join(" ");
}

export function buildStarPoints(points: number, outerRadius: number, innerRatio: number): string {
  const safePoints = Math.round(clampNum(points, 3, 16, 5));
  const safeOuter = clampNum(outerRadius, 1, 2000, 20);
  const safeInner = safeOuter * clampNum(innerRatio, 0.1, 0.9, 0.45);
  const pts: string[] = [];
  const total = safePoints * 2;
  for (let i = 0; i < total; i += 1) {
    const r = i % 2 === 0 ? safeOuter : safeInner;
    const angle = (i * Math.PI) / safePoints - Math.PI / 2;
    pts.push(`${formatSvgNumber(Math.cos(angle) * r)},${formatSvgNumber(Math.sin(angle) * r)}`);
  }
  return pts.join(" ");
}

export function stripXmlForbiddenChars(input: string): string {
  return input.replace(XML_FORBIDDEN_CTRL_RE, "");
}

export function escapeXmlText(input: string): string {
  return stripXmlForbiddenChars(input)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function stripLocalPaths(input: string): string {
  return input
    .replace(/file:\/\/[^\s"'<>]+/gi, "[path-removed]")
    .replace(/\\\\[A-Za-z0-9._-]+\\[^\s"'<>]+/g, "[path-removed]")
    .replace(/[A-Za-z]:\\[^\s"'<>]+/g, "[path-removed]")
    .replace(/~\/[^\s"'<>]+/g, "[path-removed]")
    .replace(/\/(?:Users|home)\/[^\s"'<>]+/g, "[path-removed]");
}

export function sanitizeExportFilename(
  rawBaseName: string,
  extension: "svg" | "png" | "json" | "md" | "csv",
): string {
  const stripped = stripLocalPaths(stripXmlForbiddenChars(rawBaseName ?? ""))
    .replace(/\.\./g, "")
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "")
    .slice(0, 64);
  const base =
    stripped.length === 0 || RESERVED_FILENAME_RE.test(stripped) ? "shape-repeater" : stripped;
  return `${base}.${extension}`;
}

function buildShapeElementSvg(config: ShapeRepeaterConfig, inst: EvaluatedShapeInstance): string {
  const fillAttr = inst.fillColorHex ? inst.fillColorHex : "none";
  const strokeAttr = inst.strokeWidth > 0 ? inst.strokeColorHex : "none";
  const swAttr = formatSvgNumber(inst.strokeWidth, 2);
  const transform = `translate(${formatSvgNumber(inst.x, 2)} ${formatSvgNumber(inst.y, 2)}) rotate(${formatSvgNumber(inst.rotationDeg, 2)}) scale(${formatSvgNumber(inst.scale, 4)})`;
  const opAttr = formatSvgNumber(inst.opacity, 3);
  const half = config.sizePx / 2;

  switch (config.shape) {
    case "circle":
      return `    <circle cx="0" cy="0" r="${formatSvgNumber(half, 2)}" fill="${fillAttr}" stroke="${strokeAttr}" stroke-width="${swAttr}" opacity="${opAttr}" transform="${transform}"/>`;
    case "rounded_rect": {
      const rx = (half * config.cornerRadiusPct) / 50;
      return `    <rect x="${formatSvgNumber(-half, 2)}" y="${formatSvgNumber(-half, 2)}" width="${formatSvgNumber(config.sizePx, 2)}" height="${formatSvgNumber(config.sizePx, 2)}" rx="${formatSvgNumber(rx, 2)}" ry="${formatSvgNumber(rx, 2)}" fill="${fillAttr}" stroke="${strokeAttr}" stroke-width="${swAttr}" opacity="${opAttr}" transform="${transform}"/>`;
    }
    case "polygon":
      return `    <polygon points="${buildPolygonPoints(config.polygonSides, half)}" fill="${fillAttr}" stroke="${strokeAttr}" stroke-width="${swAttr}" opacity="${opAttr}" transform="${transform}"/>`;
    case "star":
      return `    <polygon points="${buildStarPoints(config.starPoints, half, config.starInnerRatio)}" fill="${fillAttr}" stroke="${strokeAttr}" stroke-width="${swAttr}" opacity="${opAttr}" transform="${transform}"/>`;
    case "capsule": {
      const h = config.sizePx * 0.42;
      const rx = h / 2;
      return `    <rect x="${formatSvgNumber(-half, 2)}" y="${formatSvgNumber(-h / 2, 2)}" width="${formatSvgNumber(config.sizePx, 2)}" height="${formatSvgNumber(h, 2)}" rx="${formatSvgNumber(rx, 2)}" ry="${formatSvgNumber(rx, 2)}" fill="${fillAttr}" stroke="${strokeAttr}" stroke-width="${swAttr}" opacity="${opAttr}" transform="${transform}"/>`;
    }
    case "radial_line": {
      if (inst.strokeWidth <= 0 && !inst.fillColorHex) {
        return `    <line x1="${formatSvgNumber(-half, 2)}" y1="0" x2="${formatSvgNumber(half, 2)}" y2="0" stroke="none" stroke-width="0" opacity="0" transform="${transform}"/>`;
      }
      const lineStroke = inst.strokeWidth > 0 ? inst.strokeColorHex : fillAttr;
      const lineWidth = inst.strokeWidth > 0 ? inst.strokeWidth : Math.max(2, config.sizePx * 0.08);
      return `    <line x1="${formatSvgNumber(-half, 2)}" y1="0" x2="${formatSvgNumber(half, 2)}" y2="0" stroke="${lineStroke}" stroke-width="${formatSvgNumber(lineWidth, 2)}" stroke-linecap="round" opacity="${opAttr}" transform="${transform}"/>`;
    }
  }
}

function sanitizeSvgMetadataText(raw: string): string {
  return stripLocalPaths(raw)
    .replace(/\uFEFF/g, "")
    .replace(/\b(?:javascript|vbscript|data)\s*:/gi, "[blocked]:")
    .replace(/https?:\s*\/\//gi, "[external-uri]:")
    .replace(/\/\//g, "/")
    .replace(/-0\.0+(?![0-9])/g, "0");
}

export function buildShapeRepeaterSvg(
  rawConfig: ShapeRepeaterConfig,
  timeSec: number,
  meta?: ExportMetadata,
): string {
  const { config } = normalizeShapeRepeaterConfig(rawConfig);
  const evaluated = evaluateShapeRepeaterAtTime(config, timeSec);
  const size = Math.round(
    clampNum(
      meta?.canvasSize ?? SHAPE_REPEATER_VIEWBOX_SIZE,
      SHAPE_REPEATER_MIN_PNG_SIZE,
      SHAPE_REPEATER_MAX_PNG_SIZE,
      SHAPE_REPEATER_VIEWBOX_SIZE,
    ),
  );
  const titleText = escapeXmlText(
    sanitizeSvgMetadataText(meta?.presetName?.trim() || "Shitateya Shape Repeater"),
  );
  const descParts = [
    `shape=${config.shape}`,
    `layout=${config.layout}`,
    `copies=${config.copies}`,
    `t=${formatSvgNumber(evaluated.timeSec, 3)}s`,
  ];
  if (meta?.note && meta.note.trim().length > 0) {
    descParts.push(sanitizeSvgMetadataText(meta.note.trim()));
  }
  const descText = escapeXmlText(descParts.join(" | "));
  const body = evaluated.instances.map((inst) => buildShapeElementSvg(config, inst)).join("\n");

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" version="1.1" width="${size}" height="${size}" viewBox="0 0 ${SHAPE_REPEATER_VIEWBOX_SIZE} ${SHAPE_REPEATER_VIEWBOX_SIZE}">`,
    `  <title>${titleText}</title>`,
    `  <desc>${descText}</desc>`,
    "  <g>",
    body,
    "  </g>",
    "</svg>",
  ].join("\n");
}

const ALLOWED_SVG_TAGS = new Set([
  "svg",
  "g",
  "title",
  "desc",
  "circle",
  "rect",
  "polygon",
  "path",
  "line",
]);

const ALLOWED_SVG_ATTRS = new Set([
  "xmlns",
  "version",
  "width",
  "height",
  "viewBox",
  "cx",
  "cy",
  "r",
  "x",
  "y",
  "rx",
  "ry",
  "x1",
  "y1",
  "x2",
  "y2",
  "points",
  "d",
  "fill",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "opacity",
  "transform",
]);

export function validateGeneratedSvg(svg: string): {
  readonly ok: boolean;
  readonly issues: readonly string[];
} {
  const issues: string[] = [];
  if (XML_FORBIDDEN_CTRL_RE.test(svg)) {
    issues.push("XML 1.0 禁止制御文字が含まれています。");
  }
  XML_FORBIDDEN_CTRL_RE.lastIndex = 0;

  if (/<!DOCTYPE|<!ENTITY|<!\[CDATA\[|<\?xml-stylesheet/i.test(svg)) {
    issues.push(
      "禁止された XML 宣言・処理命令（DOCTYPE/ENTITY/CDATA/xml-stylesheet）が含まれています。",
    );
  }
  if (/\b(?:javascript|vbscript|data)\s*:/i.test(svg)) {
    issues.push("危険な URI スキームが含まれています。");
  }
  if (/&#(?:x[0-9a-fA-F]+|[0-9]+);/.test(svg)) {
    issues.push("数値実体参照は許可されません。");
  }
  if (/-0\.0+(?![0-9])/.test(svg)) {
    issues.push("負ゼロ表記 (-0.0) が含まれています。");
  }

  const withoutXmlDecl = svg.replace(/^\s*<\?xml\s[^?]*\?>/, "");
  const stack: string[] = [];
  let sawSvgRoot = false;
  let validWidth = false;
  let validHeight = false;
  let validViewBox = false;
  let validXmlns = false;

  const tagRe = /<\s*(\/?)\s*([A-Za-z][A-Za-z0-9:_-]*)([^>]*?)(\/?)>/g;
  for (const match of withoutXmlDecl.matchAll(tagRe)) {
    const isClosing = match[1] === "/";
    const tag = match[2].toLowerCase();
    const attrsRaw = match[3];
    const isSelfClosing = match[4] === "/";
    if (!ALLOWED_SVG_TAGS.has(tag)) {
      issues.push(`非許可要素 <${tag}> が含まれています。`);
    }
    if (isClosing) {
      const expected = stack.pop();
      if (expected !== tag) {
        issues.push(`XML タグの不整合を検出しました（</${tag}>）。`);
      }
      continue;
    }
    if (!isSelfClosing) {
      stack.push(tag);
    }

    const attrRe = /([A-Za-z_:][A-Za-z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let strippedAttrs = attrsRaw;
    for (const attrMatch of attrsRaw.matchAll(attrRe)) {
      strippedAttrs = strippedAttrs.replace(attrMatch[0], " ");
      const name = attrMatch[1];
      const value = attrMatch[2] ?? attrMatch[3] ?? "";
      const lowerName = name.toLowerCase();
      if (lowerName.startsWith("on")) {
        issues.push(`イベント属性 ${name} が含まれています。`);
      } else if (lowerName === "href" || lowerName === "xlink:href") {
        issues.push(`外部参照属性 ${name} が含まれています。`);
      } else if (!ALLOWED_SVG_ATTRS.has(name)) {
        issues.push(`非許可属性 ${name} が含まれています。`);
      } else if (lowerName === "xmlns") {
        if (value !== "http://www.w3.org/2000/svg") {
          issues.push(`不正な xmlns: ${value}`);
        } else if (tag === "svg") {
          validXmlns = true;
        }
      } else if (/(?:https?:|\/\/)/i.test(value)) {
        issues.push(`属性 ${name} に外部 URI が含まれています。`);
      } else if (tag === "svg") {
        if (name === "width") {
          const w = Number(value);
          validWidth = Number.isFinite(w) && w > 0;
        } else if (name === "height") {
          const h = Number(value);
          validHeight = Number.isFinite(h) && h > 0;
        } else if (name === "viewBox") {
          const parts = value.trim().split(/\s+/).map(Number);
          validViewBox =
            parts.length === 4 &&
            parts.every((p) => Number.isFinite(p)) &&
            parts[2] > 0 &&
            parts[3] > 0;
        }
      }
    }
    if (strippedAttrs.trim().length > 0) {
      issues.push(`不正な属性構文を検出しました（<${tag}>）。`);
    }
    if (tag === "svg") {
      sawSvgRoot = true;
    }
  }

  if (stack.length > 0) {
    issues.push(`閉じられていない XML 要素が残っています: ${stack.join(", ")}`);
  }
  if (!sawSvgRoot || !validXmlns) {
    issues.push('xmlns="http://www.w3.org/2000/svg" を持つ <svg> ルートがありません。');
  }
  if (!validWidth || !validHeight) {
    issues.push("<svg> の width / height は正の有限数である必要があります。");
  }
  if (!validViewBox) {
    issues.push("<svg> の viewBox が不正です。");
  }
  return { ok: issues.length === 0, issues };
}

function traceShapePathOnContext(ctx: CanvasRenderingContext2D, config: ShapeRepeaterConfig): void {
  const half = config.sizePx / 2;
  ctx.beginPath();
  switch (config.shape) {
    case "circle":
      ctx.arc(0, 0, half, 0, Math.PI * 2);
      ctx.closePath();
      break;
    case "rounded_rect": {
      const r = (half * config.cornerRadiusPct) / 50;
      const x = -half;
      const y = -half;
      const w = config.sizePx;
      const h = config.sizePx;
      ctx.moveTo(x + r, y);
      ctx.lineTo(x + w - r, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + r);
      ctx.lineTo(x + w, y + h - r);
      ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
      ctx.lineTo(x + r, y + h);
      ctx.quadraticCurveTo(x, y + h, x, y + h - r);
      ctx.lineTo(x, y + r);
      ctx.quadraticCurveTo(x, y, x + r, y);
      ctx.closePath();
      break;
    }
    case "polygon": {
      const safeSides = Math.round(clampNum(config.polygonSides, 3, 12, 6));
      for (let i = 0; i < safeSides; i += 1) {
        const a = (i * 2 * Math.PI) / safeSides - Math.PI / 2;
        const px = Math.cos(a) * half;
        const py = Math.sin(a) * half;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      break;
    }
    case "star": {
      const safePts = Math.round(clampNum(config.starPoints, 3, 16, 5));
      const inner = half * clampNum(config.starInnerRatio, 0.1, 0.9, 0.45);
      for (let i = 0; i < safePts * 2; i += 1) {
        const r = i % 2 === 0 ? half : inner;
        const a = (i * Math.PI) / safePts - Math.PI / 2;
        const px = Math.cos(a) * r;
        const py = Math.sin(a) * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      break;
    }
    case "capsule": {
      const h = config.sizePx * 0.42;
      const r = h / 2;
      const x = -half;
      const y = -h / 2;
      const w = config.sizePx;
      ctx.moveTo(x + r, y);
      ctx.lineTo(x + w - r, y);
      ctx.arc(x + w - r, 0, r, -Math.PI / 2, Math.PI / 2);
      ctx.lineTo(x + r, y + h);
      ctx.arc(x + r, 0, r, Math.PI / 2, (Math.PI * 3) / 2);
      ctx.closePath();
      break;
    }
    case "radial_line":
      ctx.moveTo(-half, 0);
      ctx.lineTo(half, 0);
      break;
  }
}

export function renderShapeRepeaterToCanvas(
  canvas: HTMLCanvasElement,
  rawConfig: ShapeRepeaterConfig,
  timeSec: number,
  targetSizePx = SHAPE_REPEATER_DEFAULT_PNG_SIZE,
):
  | { readonly ok: true; readonly sizePx: number }
  | { readonly ok: false; readonly message: string } {
  const safeSize = Math.round(
    clampNum(
      targetSizePx,
      SHAPE_REPEATER_MIN_PNG_SIZE,
      SHAPE_REPEATER_MAX_PNG_SIZE,
      SHAPE_REPEATER_DEFAULT_PNG_SIZE,
    ),
  );
  canvas.width = safeSize;
  canvas.height = safeSize;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return { ok: false, message: "透過 PNG の描画コンテキスト取得に失敗しました。" };
  }
  const { config } = normalizeShapeRepeaterConfig(rawConfig);
  const evaluated = evaluateShapeRepeaterAtTime(config, timeSec);
  const scaleToCanvas = safeSize / SHAPE_REPEATER_VIEWBOX_SIZE;

  ctx.clearRect(0, 0, safeSize, safeSize);
  ctx.save();
  ctx.scale(scaleToCanvas, scaleToCanvas);

  for (const inst of evaluated.instances) {
    ctx.save();
    ctx.translate(inst.x, inst.y);
    ctx.rotate((inst.rotationDeg * Math.PI) / 180);
    ctx.scale(inst.scale, inst.scale);
    ctx.globalAlpha = inst.opacity;

    traceShapePathOnContext(ctx, config);
    if (config.shape === "radial_line") {
      if (inst.strokeWidth <= 0 && !inst.fillColorHex) {
        ctx.restore();
        continue;
      }
      ctx.strokeStyle =
        inst.strokeWidth > 0 ? inst.strokeColorHex : (inst.fillColorHex ?? config.strokeColorHex);
      ctx.lineWidth = inst.strokeWidth > 0 ? inst.strokeWidth : Math.max(2, config.sizePx * 0.08);
      ctx.lineCap = "round";
      ctx.stroke();
    } else {
      if (inst.fillColorHex) {
        ctx.fillStyle = inst.fillColorHex;
        ctx.fill();
      }
      if (inst.strokeWidth > 0) {
        ctx.strokeStyle = inst.strokeColorHex;
        ctx.lineWidth = inst.strokeWidth;
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  ctx.restore();
  return { ok: true, sizePx: safeSize };
}

export async function exportShapeRepeaterPngBlob(
  rawConfig: ShapeRepeaterConfig,
  timeSec: number,
  targetSizePx = SHAPE_REPEATER_DEFAULT_PNG_SIZE,
  canvasFactory: () => HTMLCanvasElement = () => document.createElement("canvas"),
): Promise<
  | { readonly ok: true; readonly blob: Blob; readonly sizePx: number }
  | { readonly ok: false; readonly message: string }
> {
  const canvas = canvasFactory();
  const rendered = renderShapeRepeaterToCanvas(canvas, rawConfig, timeSec, targetSizePx);
  if (!rendered.ok) {
    return rendered;
  }
  if (typeof canvas.toBlob !== "function") {
    return { ok: false, message: "この環境では透過 PNG エンコードに対応していません。" };
  }
  const blob = await new Promise<Blob | null>((resolve) => {
    try {
      canvas.toBlob((next) => resolve(next), "image/png");
    } catch {
      resolve(null);
    }
  });
  if (!blob) {
    return { ok: false, message: "透過 PNG の生成に失敗しました。" };
  }
  return { ok: true, blob, sizePx: rendered.sizePx };
}

export function sanitizeCsvTextCell(raw: string): string {
  const cleaned = stripLocalPaths(stripXmlForbiddenChars(raw ?? "")).replace(/\uFEFF/g, "");
  const trimmedLeading = cleaned.replace(/^[\s\u3000]+/, "");
  const startsWithCtrl =
    cleaned.length > 0 && (cleaned[0] === "\t" || cleaned[0] === "\r" || cleaned[0] === "\n");
  const needsFormulaGuard =
    startsWithCtrl ||
    (trimmedLeading.length > 0 &&
      (trimmedLeading[0] === "=" ||
        trimmedLeading[0] === "+" ||
        trimmedLeading[0] === "-" ||
        trimmedLeading[0] === "@"));
  const guarded = needsFormulaGuard ? `'${cleaned}` : cleaned;
  return `"${guarded.replace(/"/g, '""')}"`;
}

export function formatCsvNumberCell(raw: number): string {
  const cleaned = normalizeZero(raw);
  return String(cleaned);
}

export function sanitizeMarkdownCell(raw: string): string {
  return stripLocalPaths(stripXmlForbiddenChars(raw ?? ""))
    .replace(/\r?\n/g, " ")
    .replace(/\|/g, "\\|")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]");
}

interface SpecRow {
  readonly key: string;
  readonly label: string;
  readonly value: string | number;
  readonly kind: "text" | "number";
}

function buildSpecRows(
  rawConfig: ShapeRepeaterConfig,
  timeSec: number,
  meta?: ExportMetadata,
): readonly SpecRow[] {
  const { config } = normalizeShapeRepeaterConfig(rawConfig);
  const t = roundClean(
    clampNum(timeSec, SHAPE_REPEATER_MIN_TIME_SEC, SHAPE_REPEATER_MAX_TIME_SEC, 0),
    3,
  );
  return [
    {
      key: "presetName",
      label: "プリセット名",
      value: meta?.presetName ?? "カスタム設定",
      kind: "text",
    },
    { key: "note", label: "メモ", value: meta?.note ?? "", kind: "text" },
    { key: "timeSec", label: "評価時刻(秒)", value: t, kind: "number" },
    { key: "shape", label: "図形種別", value: config.shape, kind: "text" },
    { key: "fillEnabled", label: "塗り", value: config.fillEnabled ? "ON" : "OFF", kind: "text" },
    { key: "fillColorHex", label: "塗り色", value: config.fillColorHex, kind: "text" },
    { key: "strokeWidth", label: "線幅(px)", value: config.strokeWidth, kind: "number" },
    { key: "strokeColorHex", label: "線色", value: config.strokeColorHex, kind: "text" },
    { key: "sizePx", label: "基本サイズ(px)", value: config.sizePx, kind: "number" },
    {
      key: "cornerRadiusPct",
      label: "角丸半径比(%)",
      value: config.cornerRadiusPct,
      kind: "number",
    },
    { key: "polygonSides", label: "正多角形辺数", value: config.polygonSides, kind: "number" },
    { key: "starPoints", label: "星形頂点数", value: config.starPoints, kind: "number" },
    {
      key: "starInnerRatio",
      label: "星形内側半径比",
      value: config.starInnerRatio,
      kind: "number",
    },
    { key: "layout", label: "配列方式", value: config.layout, kind: "text" },
    { key: "copies", label: "複製数", value: config.copies, kind: "number" },
    { key: "originX", label: "基準位置X", value: config.originX, kind: "number" },
    { key: "originY", label: "基準位置Y", value: config.originY, kind: "number" },
    { key: "offsetX", label: "オフセットX(px)", value: config.offsetX, kind: "number" },
    { key: "offsetY", label: "オフセットY(px)", value: config.offsetY, kind: "number" },
    { key: "scaleStepPct", label: "拡大率ステップ(%)", value: config.scaleStepPct, kind: "number" },
    {
      key: "rotationStepDeg",
      label: "回転角ステップ(°)",
      value: config.rotationStepDeg,
      kind: "number",
    },
    { key: "startOpacity", label: "開始不透明度", value: config.startOpacity, kind: "number" },
    { key: "endOpacity", label: "終了不透明度", value: config.endOpacity, kind: "number" },
    {
      key: "hueShiftPerCopyDeg",
      label: "色相シフト(°/複製)",
      value: config.hueShiftPerCopyDeg,
      kind: "number",
    },
    {
      key: "lightnessShiftPerCopyPct",
      label: "明度シフト(%/複製)",
      value: config.lightnessShiftPerCopyPct,
      kind: "number",
    },
    { key: "radialRadiusPx", label: "放射半径(px)", value: config.radialRadiusPx, kind: "number" },
    {
      key: "radialTangentRotate",
      label: "接線回転追従",
      value: config.radialTangentRotate ? "ON" : "OFF",
      kind: "text",
    },
    { key: "gridColumns", label: "格子列数", value: config.gridColumns, kind: "number" },
    { key: "gridRowGapPx", label: "格子行間隔(px)", value: config.gridRowGapPx, kind: "number" },
    { key: "spiralMode", label: "螺旋方式", value: config.spiralMode, kind: "text" },
    {
      key: "spiralRadiusStepPx",
      label: "螺旋成長率(px)",
      value: config.spiralRadiusStepPx,
      kind: "number",
    },
    { key: "durationSec", label: "アニメ周期(秒)", value: config.durationSec, kind: "number" },
    { key: "delayMs", label: "時間差ディレイ(ms)", value: config.delayMs, kind: "number" },
    { key: "easing", label: "イージング", value: config.easing, kind: "text" },
    { key: "loopMode", label: "ループ方式", value: config.loopMode, kind: "text" },
    {
      key: "bpmSyncEnabled",
      label: "BPM同期",
      value: config.bpmSyncEnabled ? "ON" : "OFF",
      kind: "text",
    },
    { key: "bpm", label: "BPM", value: config.bpm, kind: "number" },
    {
      key: "bpmPulseStrength",
      label: "BPMパルス強さ",
      value: config.bpmPulseStrength,
      kind: "number",
    },
  ];
}

export function buildShapeRepeaterCsv(
  rawConfig: ShapeRepeaterConfig,
  timeSec: number,
  meta?: ExportMetadata,
): string {
  const rows = buildSpecRows(rawConfig, timeSec, meta);
  const lines = [
    `${sanitizeCsvTextCell("項目キー")},${sanitizeCsvTextCell("項目名")},${sanitizeCsvTextCell("設定値")}`,
    ...rows.map((row) => {
      const valueCell =
        row.kind === "number"
          ? formatCsvNumberCell(Number(row.value))
          : sanitizeCsvTextCell(String(row.value));
      return `${sanitizeCsvTextCell(row.key)},${sanitizeCsvTextCell(row.label)},${valueCell}`;
    }),
  ];
  return `\uFEFF${lines.join("\r\n")}`;
}

export function buildShapeRepeaterMarkdown(
  rawConfig: ShapeRepeaterConfig,
  timeSec: number,
  meta?: ExportMetadata,
): string {
  const rows = buildSpecRows(rawConfig, timeSec, meta);
  const lines = [
    "# 図形リピーター＆配列クローナー 設定仕様シート",
    "",
    "| 項目キー | 項目名 | 設定値 |",
    "| :--- | :--- | :--- |",
    ...rows.map((row) => {
      const val =
        row.kind === "number"
          ? String(normalizeZero(Number(row.value)))
          : sanitizeMarkdownCell(String(row.value));
      return `| ${sanitizeMarkdownCell(row.key)} | ${sanitizeMarkdownCell(row.label)} | ${val} |`;
    }),
  ];
  return lines.join("\n");
}
